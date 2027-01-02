"use strict";

const { spawn } = require("child_process");
const fs = require("fs");
const http = require("http");
const https = require("https");
const path = require("path");
const { shellQuote } = require("./protocol.cjs");
const { validatedWorkingDirectory } = require("./local.cjs");

/**
 * 云端模式工具集 — cloud 模式 function calling 的执行器
 * - v3.14.0 云办公一期：本机执行（文件工具 workdir 越界防护 + run_command 独立开关）
 * - v3.22.0 云办公二期：NAS Docker 沙箱执行形态（main.cjs 注入 sandboxExecutor 后启用）
 *
 * 安全模型：
 *  - 文件/目录工具一律限制在工作目录内（resolveInsideWorkdir / resolveInsideWorkdirPosix 拦截路径逃逸）
 *  - run_command 独立开关（settings.cloudRunCommandEnabled，默认关），超时 + 输出截断
 *  - web_fetch 仅 http/https，跟随重定向 ≤3，大小/超时上限，HTML 转纯文本
 *  - 工具输出回填 API 前统一截断（MAX_OUTPUT_CHARS），防止上下文爆炸
 *  - 二期沙箱形态：文件/命令执行全部落在 NAS Docker 容器（compose：internal 隔离网络默认断网、
 *    工作卷挂载 /workspace）；容器名固定 sandbox；沙箱开启时主进程本机不再碰这些工具的执行面
 */

const MAX_TOOL_ROUNDS = 25;
const MAX_OUTPUT_CHARS = 8000;
const MAX_FILE_BYTES = 512 * 1024;
const COMMAND_TIMEOUT_MS = 120 * 1000;
const FETCH_TIMEOUT_MS = 30 * 1000;
const MAX_FETCH_BYTES = 2 * 1024 * 1024;
// ── v3.50.0 四件套常量 ──
const SEARCH_TIMEOUT_MS = 60 * 1000;      // search_files 上限（大目录递归）
const SEARCH_MAX_HITS = 100;              // 命中行封顶（防上下文爆炸）
const SEARCH_MAX_CONTEXT = 4;             // 每条命中上下文行封顶
const HTTP_TIMEOUT_MS = 15 * 1000;        // http_request 默认超时
const MAX_HTTP_BYTES = 512 * 1024;        // http_request 响应体封顶
const SEARCH_HTTP_TIMEOUT_MS = 20 * 1000; // web_search 单源超时
// ── v3.52.0 工具二期常量 ──
const IMAGE_TIMEOUT_MS = 30 * 1000;             // image_process 单图上限
const IMAGE_MAX_INPUT_BYTES = 64 * 1024 * 1024; // 输入图 64MB 封顶
const IMAGE_DEFAULT_QUALITY = 80;               // 有损格式默认输出质量
const BROWSER_LOAD_TIMEOUT_MS = 45 * 1000;      // browser_control 页面加载上限
const BROWSER_EVAL_TIMEOUT_MS = 15 * 1000;      // browser_control eval/动作上限

// ── v3.22.0 沙箱常量（容器名固定，工作目录为容器内路径视角）──
const SANDBOX_CONTAINER = "sandbox";
const SANDBOX_WORKDIR = "/workspace";

// ────────────────────────────────────────────
//  工具定义（OpenAI tools 格式；Anthropic 由 cloud-chat.cjs 转换）
// ────────────────────────────────────────────

const FILE_PATH_SCHEMA = {
  type: "object",
  properties: {
    path: { type: "string", description: "工作目录内的相对路径（也接受工作目录内的绝对路径）" }
  },
  required: ["path"]
};


/** v3.24.0 ask_user 未应答超时哨兵（resolve("") 与显式取消分开，杜绝歧义） */
const ASK_USER_TIMEOUT = "__timeout__";
const ASK_USER_STOPPED = "__stopped__";

/**
 * v3.52.1 ask_user 选项归一化（装机实锤修复：部分服务商返回的 options 是对象数组
 *  [{label:"…",description:"…"}]，旧 String(option) 直接产出 "[object Object]" 且 length 校验
 *  照样通过 → 选择卡三个按钮全渲染 [object Object]、点选回填「用户选择：[object Object]」AI 也看不懂）。
 *  归一化规则：字符串/数字/布尔原样转串；对象依次取常见名称字段（label/text/option/name/title/
 *  value/answer/content/desc/description）第一个可读值；完全不可读返回 ""（调用方 filter 后
 *  不足 2 条 → 走「参数不完整」回填，AI 收到提示可重试或改正文说明，界面永不再出 [object Object]）。
 */
function normalizeAskOption(option) {
  if (typeof option === "string") return option.trim();
  if (typeof option === "number" || typeof option === "boolean") return String(option);
  if (option && typeof option === "object") {
    for (const key of ["label", "text", "option", "name", "title", "value", "answer", "content", "desc", "description"]) {
      const value = option[key];
      if (typeof value === "string" && value.trim()) return value.trim();
      if (typeof value === "number" || typeof value === "boolean") return String(value);
    }
  }
  return "";
}

/**
 * v3.24.0 AI 选择题提问应答注册表：
 * 工具循环遇 ask_user 工具调用 → wait(requestId, callId, question, options) 发事件并悬等；
 * 渲染层气泡点选 → IPC ask-user:answer → answer(callId, label) resolve；
 * stop 请求 → cancelAll(requestId) resolve('__stopped__')（工具循环把「用户已停止」如实回填）；
 * 超时（默认 8 分钟）resolve('__timeout__') → 「（用户长时间未应答）」回填，AI 自行决定下一步。
 */
function createAskUserRegistry(timeoutMs = 480000) {
  const waiters = new Map();
  let nextCount = 0;
  function wait(requestId, callId, question, options) {
    return new Promise((resolve) => {
      let timer = null;
      const entry = {
        requestId: String(requestId || ""),
        resolve: (value) => {
          if (!waiters.has(callId)) return;
          waiters.delete(callId);
          if (timer) { clearTimeout(timer); timer = null; }
          resolve(value);
        }
      };
      timer = setTimeout(() => entry.resolve(ASK_USER_TIMEOUT), Math.max(1000, Number(timeoutMs) || 480000));
      // 注意：不加 unref——渲染层悬等的 promise 只有这个 timer 会 resolve，
      // unref 后事件循环空时会整个进程退出（单测静默中止的根因），且常驻主进程不受影响
      waiters.set(String(callId), entry);
      nextCount += 1;
    });
  }
  function pendingCount() { return waiters.size && nextCount; }
  function answer(callId, label) {
    const entry = waiters.get(String(callId));
    if (!entry) return { ok: false, error: "该提问不存在或已应答（可能已超时/已停止）" };
    entry.resolve(String(label || "").trim());
    return { ok: true };
  }
  function cancelAll(requestId) {
    let cancelled = 0;
    for (const [callId, entry] of new Map(waiters).entries()) {
      if (entry.requestId !== String(requestId || "")) continue;
      entry.resolve(ASK_USER_STOPPED);
      cancelled += 1;
    }
    return cancelled;
  }
  function hasPending(callId) { return waiters.has(String(callId)); }
  return { wait, answer, cancelAll, pendingCount, hasPending, ASK_USER_TIMEOUT, ASK_USER_STOPPED };
}

/** v3.24.0 AI 选择题提问约定（拼进云端 system prompt：让 AI 知道何时用 ask_user） */
const ASK_USER_HINT = "\n\n【向用户提问的约定】当任务需要用户在有限选项中做决策（选方案/确认操作/补关键信息）时，且仅当确实需要时，调用 ask_user 工具向用户提出单选问题：question 一句话说明要决策什么，options 提供 2~4 个互斥选项（每个是简短选项名，可带一句话说明用「——」衔接）。不要在正文里罗列选项替代提问；用户选择后你会收到工具结果，再继续任务。";

/** v3.60.0 任务树约定（拼进云端 system prompt：让 AI 知道何时建树、怎么推进、验收纪律） */
const TASK_TREE_HINT = "\n\n【任务树推进的约定】当用户请求可拆解为 3 个以上有明确完成标准的步骤时，先用 task_tree_start 建一棵任务树（面板上用户能看到你的计划并逐节点勾选/验收），再用 task_node_status 逐节点推进，纪律：①一次对话只维护一棵树；②每节点只做该节点目标内的事，做完必须发 verify-request 提交验收（附自检结论 note），不要一次性改完所有节点再报；③被用户打回的节点按反馈修正后 phase=retry 重做，重试预算用尽就如实停下向用户说明，不要硬闯；④policy 只在确实高危的节点才设 ask，不要全树都问；⑤简单任务（单步问答、闲聊、一句话修改）禁止建树，直接做。";
/* v3.53.0 可视化渲染位：教模型在合适时机输出图示块（消息区自动渲染；失败自动回退源码，模型无需兜底） */
const VISUAL_HINT = "\n\n【图示输出的约定（加分项，不强求）】当内容用图更清楚时，优先输出可渲染的图示块而不是纯文字描述，两种块：①流程图/时序图/状态图等用 ```mermaid 代码块（标准 Mermaid 语法，如 graph TD / sequenceDiagram）；②数据图表（柱线饼散点雷达等）用 ```echarts 代码块（内容是单个合法 JSON，值为完整 ECharts option 配置对象，含 series/xAxis 等必要字段，不要裹引号外层）。块前给一两句说明，块后不再重复同样内容；语法必须完整可解析，不确定语法时宁可不用。桌面软件没有联网渲染需求，不要输出第三方图表占位链接。";

/** v3.50.0 技能自生长约定（拼进云端 system prompt：教 AI 何时建议沉淀技能/口令/判断词汇）。
 *  与 ask_user 同款约定块路：AI 输出 ```save_skill 块 → 渲染层沉淀卡 → 用户确认落库。
 *  抑制策略靠本约文字面：同一段对话至多一次、错误收尾不提、仅高复用价值才提。 */
const SAVE_SKILL_HINT = "\n\n【技能沉淀的约定（谨慎使用）】当你识别到本次对话中存在值得长期复用的东西时，可以在任务收尾输出一个 ```save_skill 语言标记的代码块建议用户沉淀（用户确认后才会保存，不会自动生效）。三种类型：kind=skill 记「怎么做某类事的方法/流程/经验」（content 写清楚步骤与要点）；kind=shortcut 记「用户可反复使用的指令模板」（content 写完整指令文本，用户以后从快捷面板一键填入）；kind=preference 记「用户希望你长期遵守的偏好/习惯约定」（content 写成短句，如「写脚本前先备份原文件」）。块格式：首行 JSON（{kind,name,content}），kind/name/content 三字段必填，name 简短（≤20 字），content 精炼（≤800 字）。建议沉淀 skill 类型时可按需追加两个可选字段：tools（该技能干活的工具白名单数组，如 [\"web_search\",\"web_fetch\"]，声明后用户保存的技能就带执行面绑定）与 policy（auto/ask/deny 审批策略，默认 ask；deny=激活该技能期间绑定工具被禁用）。使用约束：同一段对话至多建议一次；任务失败或不完整收尾不提；只在确实高复用价值时提，绝不滥用；闲聊不提。";

/** v3.62.0 技能激活约定（Harness 设计案 s3「技能=工具封装」运行面）：教 AI 用 ```skill_use 块声明激活。
 *  激活后下一轮起工具面按技能绑定收窄（最小权限）；skill_off 取消。激活态随对话存续（重启失效）。 */
const SKILL_USE_HINT = "\n\n【技能激活的约定】你看到的技能索引里，带「执行面：…」标注的是用户绑定过工具白名单的技能：当你确定本轮任务就是严格按该技能行事时，先输出一个 ```skill_use 代码块声明激活（首行 JSON：{\"name\":\"技能名\"}），从下一轮起工具清单将按该技能的最小权限收窄（只保留对话交互必备工具与该技能绑定的工具）；任务完成或要退出该技能约束时输出 ```skill_off（同格式）取消。纪律：①只在确信按绑定工具行事时激活，激活后不要尝试调用清单里没有的工具；②未绑定执行面的普通技能不需要激活，直接应用其要点即可；③不激活时工具面保持原样，不会因不激活而受影响。";

// v3.63.0 「AI 大战 PowerShell」三方治理（调研存档：资料库/调研存档/AI-PowerShell引号大战-2027-01-02.md）：
// run_command 在 Windows 主机的 shell 写死 cmd.exe——模型靠猜 shell 间歇性输出 PowerShell 语法（业界同款，
// openai/codex#9581 同型），在 CMD 下引号被吃/不认 cmdlet 后反复横跳。治理=①工具 description 如实告知 shell
// 事实与脚本纪律（模型每轮可见）②群成员环境段（main.cjs cloudEnvironmentNote）补同款句 ③执行入口语法预检：
// 命令明显是 PowerShell 语法时不执行、报人话引导（按 CMD 语法重写 或 写 .ps1 后 powershell -NoProfile
// -ExecutionPolicy Bypass -File 跑）。注意：预检不是审批闸、不替代/不压 run_command 审批（审批在
// executeToolCall 层先行）——它只对「在 CMD 里必炸的语法」提前拦截，为的是省掉注定失败的轮次。
const RUN_COMMAND_SHELL_NOTE = "Windows 主机上本工具的命令 shell 是 cmd.exe（不是 PowerShell）：PowerShell 语法（Get-Content 等 cmdlet、$() 子表达式、-ErrorAction 等专有参数）会解析失败且引号规则不同。纪律：简单命令直接写（git/npm/node/curl/dir/type/copy 等）；复杂逻辑（多步处理/文本替换/结构化筛选）先用写文件工具在工作目录写一个 .ps1，再执行 powershell -NoProfile -ExecutionPolicy Bypass -File 文件名.ps1；带引号的 JSON 等长参数优先写入文件再传路径，避免多层引号被 shell 吃掉。";

/** v3.63.0 PowerShell 语法样态预检（纯函数·低误报设计）：
 *  规则集仅收 CMD 解析下基本不可能合法的三类样态——
 *  ① cmdlet 动词-名词整词（Get-Content / Set-ItemProperty / Out-Null …，要求「动词-大写字母开头名词」词边界）
 *  ② $( 子表达式（CMD 无此语法；且命令含 powershell/pwsh 字样时整体跳过检测=显式起 PS 子进程是合法通道)
 *  ③ PowerShell 专有参数（-ErrorAction/-NoProfile…）
 *  返回 { detected: boolean, samples: string[] }——samples 是命中的字面（用于人话报错举例，最多 3 个）。 */
function detectPowerShellSyntax(command) {
  const text = String(command || "");
  if (!text) return { detected: false, samples: [] };
  if (/powershell|pwsh/i.test(text)) return { detected: false, samples: [] }; // 显式调用 powershell/pwsh=合法通道，不预检
  const PATTERNS = [
    /\b(?:Get|Set|New|Remove|Copy|Move|Join|Select|Where|ForEach|Sort|Measure|Test|ConvertTo|ConvertFrom|Out|Write|Read|Add|Clear|Tee|Compare|Split)-[A-Z][A-Za-z]+(?:\b|)/g,
    /\$\(/g,
    /(?:^|\s)-(?:ErrorAction|ErrorVariable|WarningAction|InformationAction|ExpandProperty|StrictMode|NoNewline|NoProfile)\b/g
  ];
  const samples = [];
  for (const pattern of PATTERNS) {
    const match = text.match(pattern);
    if (match) samples.push(...match.slice(0, 3));
  }
  return { detected: samples.length > 0, samples: samples.slice(0, 3) };
}

/** 返回 OpenAI tools 格式定义；allowCommand=false 时不注册 run_command */
function toolDefinitions(allowCommand, desktopControlEnabled = false) {
  const tools = [
    {
      // v3.24.0 AI 选择题提问：聊天气泡内嵌选择题卡片，用户点选后作为工具结果回传继续工具循环
      type: "function",
      function: {
        name: "ask_user",
        description: "在聊天气泡中向用户提出一个单选问题（选择题）。仅当需要用户在明确选项中做决策时使用：不要用于闲聊或开放式咨询（开放式问题直接写在正文里即可）。",
        parameters: {
          type: "object",
          properties: {
            question: { type: "string", description: "一句完整的问题（说明在决策什么、各选项差别）" },
            options: {
              type: "array",
              items: { type: "string", description: "一个选项：短选项名，可带「——」衔接的补充说明" },
              minItems: 2,
              maxItems: 4
            }
          },
          required: ["question", "options"]
        }
      }
    },
    {
      // v3.57.0 AI 改对话名（用户令「任何模式下AI可编辑当前对话的名称“任何时候”」）：
      // 云端单聊=主 Agent 改当前对话；群聊=成员改当前群对话（对话元数据工具，与工作目录/沙箱
      // 无关，executeToolCall 公共区分派）。SSH/本机=Claude CLI 黑盒直连，无工具注入，物理边界
      type: "function",
      function: {
        name: "rename_conversation",
        description: "把当前对话改名为更贴切的标题（基于对话已确认的主线内容）。用户明确要求改对话名时必须使用；也可以在对话主线明朗后主动使用以整理命名。标题一句话，不加句号、引号或日期前后缀。",
        parameters: {
          type: "object",
          properties: {
            title: { type: "string", description: "新的对话标题（一句话，≤80 字）" }
          },
          required: ["title"]
        }
      }
    },
    {
      // v3.35.6 子 Agent 包工头（模块四）：把子任务派给 Agent 池内的云端成员执行，
      // 结果经 tool 消息回填继续；白名单/熔断/换脑/层级锁死在主进程 executeSubAgent 收口
      type: "function",
      function: {
        name: "spawn_agent",
        description: "把一个明确的子任务派给子 Agent（Sub-Agent）执行（如资料整理、总结、翻译等可独立完成的工作）。子任务描述要自包含：说明完整要做什么与期望产出形式。不要把需要读写本机文件或执行命令的工作派出去（子 Agent 只会用云端模型思考）。",
        parameters: {
          type: "object",
          properties: {
            task: { type: "string", description: "自包含的子任务描述（拿不到你的上文也能执行）" },
            agent: { type: "string", description: "目标子 Agent：Agent 池内成员名（@开头）或成员 id；缺省由系统自动指派" },
            expect: { type: "string", description: "期望产出形式，如「500 字内中文摘要」" }
          },
          required: ["task"]
        }
      }
    },
    {
      // v3.60.0 任务树 Harness 化（设计案 s2 方向①）：一次提交整棵计划树（Plan→Act→Verify），
      // 状态/重试预算/树上限收口在主进程 task-tree.cjs；用户验收（认可/打回）走面板悬等
      type: "function",
      function: {
        name: "task_tree_start",
        description: "创建一棵任务计划树（Plan→Act→Verify），用于多步骤长任务的计划展示与逐节点验收。仅当任务可拆解为 3 个以上有明确完成标准的步骤时使用；简单任务、单步问答、闲聊禁止建树。nodes 按执行顺序给出（可两层嵌套表示子步骤），每个节点 title 是一句话目标、detail 写清楚怎么做与完成标准。建树成功后必须用 task_node_status 逐节点执行（phase=start 开始，做完发 verify-request 提交验收，被用户打回则按反馈修正后重做），不得跳过验收一步改完所有节点。",
        parameters: {
          type: "object",
          properties: {
            objective: { type: "string", description: "整棵树的总目标（一句话）" },
            nodes: {
              type: "array",
              description: "计划节点列表（按执行顺序；每节点 {id,title,detail}，id 用 n1/n2 这样简短唯一标识）",
              items: {
                type: "object",
                properties: {
                  id: { type: "string", description: "节点唯一标识，如 n1、n2" },
                  title: { type: "string", description: "节点目标（一句话，用户在面板上看的就是它）" },
                  detail: { type: "string", description: "做法与完成标准（可选，≤500 字）" },
                  policy: { type: "string", enum: ["auto", "ask"], description: "auto=直接执行（默认）；ask=执行前需用户批准（仅高危节点用）" },
                  retryBudget: { type: "number", description: "最大尝试次数（默认 2，范围 1~5）" },
                  children: { type: "array", description: "子步骤节点（同结构，最多嵌套 4 层）" }
                },
                required: ["id", "title"]
              }
            }
          },
          required: ["objective", "nodes"]
        }
      }
    },
    {
      // v3.60.0 任务树推进工具：AI 报告节点状态变化；verify-request 悬等用户验收（认可/打回），
      // 超时=自动认可（防用户离场整树卡死）；审批（policy=ask）在 phase=start 时送批
      type: "function",
      function: {
        name: "task_node_status",
        description: "推进任务树单节点：phase=start（开始执行该节点，policy=ask 的节点此刻送用户批准）；做完用 phase=verify-request 提交验收并附自检结论 note（验收超时视为自动通过）；verify-pass/verify-fail 用于用户已确认的场景；phase=retry 重做被打回的节点（遵守重试预算，预算用尽整树停滞要向用户说明）。每个节点完成验收后，工具结果里会告知下一个待执行节点，按它继续。",
        parameters: {
          type: "object",
          properties: {
            nodeId: { type: "string", description: "目标节点 id（task_tree_start 时你给的 id）" },
            phase: { type: "string", enum: ["start", "verify-request", "verify-pass", "verify-fail", "retry"], description: "状态推进动作" },
            note: { type: "string", description: "自检结论/失败原因/给用户的一句话说明（verify-request 必附，≤300 字）" }
          },
          required: ["nodeId", "phase"]
        }
      }
    },
    {
      type: "function",
      function: {
        name: "read_file",
        description: "读取工作目录内文本文件的内容（最大 512KB，超出截断）。",
        parameters: FILE_PATH_SCHEMA
      }
    },
    {
      type: "function",
      function: {
        name: "write_file",
        description: "在工作目录内创建或覆盖写入文本文件（自动创建父目录）。仅用于新建文件或整份重写；对已有文件做局部改动请优先用 edit_file 精确替换。",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "工作目录内的相对路径" },
            content: { type: "string", description: "要写入的完整文本内容" }
          },
          required: ["path", "content"]
        }
      }
    },
    {
      // v3.64.0 精确替换式编辑（「同模型不同软件」优化线·编辑方式项）：改动只传「旧串→新串」，
      // 省掉整份重写的双倍 token 与 read 截断后写回丢尾的破坏面；唯一命中语义保证不误伤其他部分
      type: "function",
      function: {
        name: "edit_file",
        description: "对工作目录内已存在的文本文件做精确替换式编辑——局部改动首选，不要用 write_file 整份重写（省 token 且不会误伤文件其他部分）。old_string 必须与文件中的原文严格一致（含缩进、空行、换行）且在文件中唯一命中；命中多处以歧义拒绝执行（请多带几行上下文使其唯一），找不到也会拒绝（请先 read_file 核对实际内容）。new_string 为替换后的新内容，可为空串=删除该段；想在某处插入新内容时，把 old_string 设为锚点串、new_string 设为「锚点原文+新内容」即可。文件超过 512KB 不可用本工具。",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "工作目录内的相对路径（也接受工作目录内的绝对路径）" },
            old_string: { type: "string", description: "要被替换的原文（与文件内容严格一致，含缩进与换行；必须唯一命中）" },
            new_string: { type: "string", description: "替换后的新内容（可为空串=删除该段）" }
          },
          required: ["path", "old_string", "new_string"]
        }
      }
    },
    {
      type: "function",
      function: {
        name: "list_directory",
        description: "列出工作目录内某文件夹的内容（默认列出工作目录根）。",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "工作目录内的相对文件夹路径，缺省为工作目录根" }
          }
        }
      }
    },
    {
      type: "function",
      function: {
        name: "web_fetch",
        description: "抓取网页并转为纯文本（http/https，跟随重定向，最大 2MB）。",
        parameters: {
          type: "object",
          properties: {
            url: { type: "string", description: "完整的 http/https URL" }
          },
          required: ["url"]
        }
      }
    },
    {
      // v3.50.0 内容搜索：read_file 只能读已知路径，本工具=在工作目录里按正则找文件内容（聪明度根基）
      type: "function",
      function: {
        name: "search_files",
        description: "在工作目录内按正则搜索文件内容（跨子目录递归，返回「文件:行号:行内容」命中清单）。不知道确切文件名/位置时先用它找到东西，再用 read_file 细读。",
        parameters: {
          type: "object",
          properties: {
            pattern: { type: "string", description: "正则表达式（如 config|settings 或 TODO.*修复）" },
            path: { type: "string", description: "搜索起点文件夹（工作目录内相对路径，缺省为工作目录根）" },
            glob: { type: "string", description: "文件名过滤通配（如 *.js、*.md；*=任意字符，? 单字符，** 跨层）" },
            case_insensitive: { type: "boolean", description: "忽略大小写（默认 false）" },
            max_results: { type: "integer", description: "命中行上限（默认 100，封顶 100）" }
          },
          required: ["pattern"]
        }
      }
    },
    {
      // v3.50.0 网页搜索 / v3.52.0 加固：key 型源可插拔（填 key 才启用）+相关性校验（错页自动换源）
      type: "function",
      function: {
        name: "web_search",
        description: "搜索网页并返回「标题/URL/摘要」清单（不知道确切网址时用；自动做结果相关性校验，错抓自动换源）。仅当 web_search 失败时改用 web_fetch 直抓已知 URL。不要用它查时效性事实后不再核对原文——关键结论应 web_fetch 二次确认。",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "搜索关键词（可含引号短语）" },
            max_results: { type: "integer", description: "结果条数上限（默认 8，封顶 15）" }
          },
          required: ["query"]
        }
      }
    },
    {
      // v3.50.0 通用 REST：够得着家里世界（NAS/网盘/自建服务/IoT API）
      type: "function",
      function: {
        name: "http_request",
        description: "对任意 http/https 端点发起 REST 请求（家庭 NAS 服务/Docker 管理 API/自建服务的标准调用法）。返回状态码+响应头摘要+响应体（512KB 截断）。仅支持 http/https 协议。",
        parameters: {
          type: "object",
          properties: {
            url: { type: "string", description: "完整 URL（含 http:// 或 https://）" },
            method: { type: "string", description: "GET/POST/PUT/DELETE/PATCH/HEAD（默认 GET）" },
            headers: { type: "object", description: "请求头键值对（如 {\"Authorization\": \"Bearer xxx\"}）" },
            body: { type: "string", description: "请求体文本（POST/PUT 时用；JSON 请求请把 Content-Type 写进 headers）" },
            timeout_ms: { type: "integer", description: "超时毫秒数（默认 15000，上限 60000）" }
          },
          required: ["url"]
        }
      }
    },
    {
      // v3.50.0 定时任务（NAS 打烊工人闭环：AI 自建→调度器到点自动跑→完成走系统通知）
      type: "function",
      function: {
        name: "schedule_task",
        description: "创建或管理定时任务：到点后应用会把任务的 prompt 自动发送到绑定的会话让 AI 继续执行（如每天 8:00 巡检日志、每隔 30 分钟检查下载目录）。应用关机/退出时任务不会被执行，重新打开后从下一个到达点继续。",
        parameters: {
          type: "object",
          properties: {
            action: { type: "string", description: "create / list / delete / toggle（默认 create）" },
            name: { type: "string", description: "任务名（如「每日日志巡检」；创建必填）" },
            mode: { type: "string", description: "every=每隔 N 分钟 / daily=每天固定时刻（创建必填）" },
            interval_minutes: { type: "integer", description: "every 模式的间隔分钟数（≥1，≤1440）" },
            daily_time: { type: "string", description: "daily 模式的时刻 HH:MM（24 小时制，如 08:30）" },
            prompt: { type: "string", description: "到点自动发送给 AI 的指令文本（创建必填，写清楚到点要做的事）" },
            task_name: { type: "string", description: "list/delete/toggle 时指定目标任务名或返回的 id" },
            enabled: { type: "boolean", description: "创建时是否立即启用（默认 true）" }
          }
        }
      }
    },
    {
      // v3.52.0 图片处理（sharp 内置——缩放/转格式/旋转/元数据，零外部依赖）
      type: "function",
      function: {
        name: "image_process",
        description: "处理本机模式的图片文件：缩放(resize)/格式转换(convert)/旋转(rotate)/读取元数据(meta)。仅本机模式可用（沙箱模式暂不支持）。输出写回工作目录内的指定路径。",
        parameters: {
          type: "object",
          properties: {
            action: { type: "string", description: "resize / convert / rotate / meta（省略时按是否带 format 自动判断：有 format 走 convert，否则 meta）" },
            input: { type: "string", description: "输入图片路径（工作目录内相对路径）" },
            output: { type: "string", description: "输出图片路径（省略=输入同目录加 _processed 后缀）" },
            width: { type: "integer", description: "resize 目标宽度（只给宽度则高度按比例）" },
            height: { type: "integer", description: "resize 目标高度" },
            fit: { type: "string", description: "resize 适配：inside(不变形) / cover(裁切填满) / contain(留白填满)，默认 inside" },
            angle: { type: "integer", description: "rotate 角度 0~359 顺时针（常用 90/180/270）" },
            format: { type: "string", description: "convert 目标格式：jpeg / png / webp / avif / tiff" },
            quality: { type: "integer", description: "输出质量 1~100（默认 80；仅 jpeg/webp/avif/tiff 生效）" }
          },
          required: ["input"]
        }
      }
    },
    {
      // v3.52.0 浏览器操作（Electron 内置渲染引擎——隐藏窗口打开网页/执行脚本/读 DOM/截图/点按/填表）
      type: "function",
      function: {
        name: "browser_control",
        description: "操作一个应用内置的隐藏浏览器窗口：打开网页、读取页面内容、执行 JS、截图、点按元素、填写输入框。登录态独立持久保存（与主应用隔离）。适用于：需要真实浏览器环境渲染的页面（JS 重网页）、查看页面截图、自动化网页操作。纯静态页面优先用 web_fetch（更轻）。",
        parameters: {
          type: "object",
          properties: {
            action: { type: "string", description: "open(打开/导航) / snapshot(读页面结构文本) / eval(执行 JS 并返回结果) / screenshot(截图存盘) / click(点按 CSS 选择器) / type(填写输入框) / close(关闭窗口)" },
            url: { type: "string", description: "open 时的完整网址（仅 http/https）" },
            selector: { type: "string", description: "click/type 的 CSS 选择器" },
            text: { type: "string", description: "type 要填入的文本" },
            script: { type: "string", description: "eval 要执行的 JS 表达式（在页面上下文，返回值须可序列化；上限 32KB）" },
            path: { type: "string", description: "screenshot 的保存路径（工作目录内相对路径，省略=browser-<时间戳>.png）" },
            wait_ms: { type: "integer", description: "open 后额外等待毫秒数（默认 800，上限 15000；JS 重页面给大些）" }
          },
          required: ["action"]
        }
      }
    },
    {
      // v3.53.0 内置知识库（应用自带检索：FTS5 trigram + 向量双路 RRF 融合，与沙箱无关——本机能力）
      type: "function",
      function: {
        name: "knowledge_search",
        description: "在用户内置知识库中检索资料。知识库是应用维护的本地文档库（用户放入 .md/.txt 的参考资料、笔记、文档）。返回与问题最相关的片段和出处文件。适用于：回答涉及用户资料/内部文档/已有笔记的问题前先查这里。没有命中的内容不要编造。",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "检索问题或关键词（自然语言短语，如「春节放假安排」「机房空调维护步骤」）" },
            k: { type: "integer", description: "返回条数（默认 6，上限 20）" }
          },
          required: ["query"]
        }
      }
    }
  ];
  if (desktopControlEnabled) {
    tools.push({
      // v3.53.0 桌面控制（robotjs N-API——截屏/点按/键入/滚动；写类动作需用户桌面级授权弹窗，TTL 10 分钟）
      type: "function",
      function: {
        name: "desktop_control",
        description: "在用户桌面执行有限的键鼠操作：截屏、鼠标点击（坐标）、输入文本、按键（如 F5 / enter / ctrl+a）、滚动。适用于：操控本机桌面应用、点击确认弹窗、简单桌面自动化。写类动作（点击/输入/按键/滚动）每次会话首次执行需要用户在弹窗中授权（10 分钟内同会话免重复授权）。禁止用于绕过用户授权或执行破坏性操作；系统键（win/meta）与组合键白名单强制限制。",
        parameters: {
          type: "object",
          properties: {
            action: { type: "string", description: "screenshot(截主屏存工作目录) / click(点按坐标) / type_string(输入文本) / type_key(按键) / scroll(滚轮)" },
            x: { type: "integer", description: "click 的屏幕横坐标（像素）" },
            y: { type: "integer", description: "click 的屏幕纵坐标（像素）" },
            button: { type: "string", description: "click 的鼠标键：left（默认）/ right / middle" },
            double_click: { type: "boolean", description: "click 是否双击（默认 false）" },
            text: { type: "string", description: "type_string 的输入内容（≤2000 字符；非 ASCII 受键盘布局限制）" },
            key: { type: "string", description: "type_key 的按键名（如 a / enter / f5 / escape；单个键，禁 win/meta 等系统键）" },
            modifiers: { type: "array", items: { type: "string" }, description: "type_key 的组合键（仅 control/shift/alt，如 [\"control\",\"a\"]）" },
            dx: { type: "integer", description: "scroll 的横向步数（负=向左）" },
            dy: { type: "integer", description: "scroll 的纵向步数（正=向下，负=向上）" },
            path: { type: "string", description: "screenshot 的保存文件名（工作目录内相对路径，省略=desktop-<时间戳>.png）" }
          },
          required: ["action"]
        }
      }
    });
  }
  if (allowCommand) {
    tools.push({
      type: "function",
      function: {
        name: "run_command",
        description: `${RUN_COMMAND_SHELL_NOTE}\n在工作目录内执行一条命令并返回输出（默认 2 分钟超时）。仅限用户明确开启。`,
        parameters: {
          type: "object",
          properties: {
            command: { type: "string", description: "要执行的命令行" }
          },
          required: ["command"]
        }
      }
    });
  }
  return tools;
}

/** OpenAI tools 定义 → Anthropic tools 格式 */
function toAnthropicTools(openAiTools) {
  return openAiTools.map((tool) => ({
    name: tool.function.name,
    description: tool.function.description,
    input_schema: tool.function.parameters
  }));
}

// ────────────────────────────────────────────
//  路径安全
// ────────────────────────────────────────────

/** 把工具传入的路径解析到工作目录内；逃逸即抛错 */
function resolveInsideWorkdir(workdir, relativePath) {
  const base = path.resolve(workdir);
  const raw = String(relativePath || "").trim() || ".";
  const target = path.resolve(base, raw);
  const rel = path.relative(base, target);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`路径超出工作目录范围：${raw}（工作目录 ${base}）`);
  }
  return target;
}

// v3.64.0 截断改头尾双保留（「同模型不同软件」优化线·失败反馈项）：命令报错信息（编译/测试失败、
// stack trace、npm error 汇总）几乎都落在输出尾部——旧形态只保留头部，长输出时 AI 恰好看不到真正的
// 错误行，只能瞎猜或原样重跑（无谓轮次+烧钱）。改为头部留上下文 + 尾部留错误 + 中段一行简注；
// 总长仍在 MAX_OUTPUT_CHARS 预算内（注记从尾部预算扣，不膨胀）。
const TRUNCATE_NOTE_BUDGET = 80; // 中段简注的字符预算（「…[中间省略 N 字符，输出共 M 字符]…」≤60 字符，留余量）
function truncateOutput(value) {
  const text = String(value ?? "");
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  const headChars = Math.floor(MAX_OUTPUT_CHARS * 0.4);
  const tailChars = Math.max(1, MAX_OUTPUT_CHARS - headChars - TRUNCATE_NOTE_BUDGET);
  const omitted = text.length - headChars - tailChars;
  return `${text.slice(0, headChars)}\n…[中间省略 ${omitted} 字符，输出共 ${text.length} 字符]…\n${text.slice(-tailChars)}`;
}

// ────────────────────────────────────────────
//  文件 / 目录工具
// ────────────────────────────────────────────

function toolReadFile(args, workdir) {
  const target = resolveInsideWorkdir(workdir, args.path);
  const stat = fs.statSync(target);
  if (stat.isDirectory()) throw new Error(`"${args.path}" 是文件夹，请用 list_directory 列出内容。`);
  let content = fs.readFileSync(target, "utf8");
  if (Buffer.byteLength(content, "utf8") > MAX_FILE_BYTES) {
    content = Buffer.from(content, "utf8").subarray(0, MAX_FILE_BYTES).toString("utf8") + "\n[文件过大，已截断到 512KB]";
  }
  return content || "（空文件）";
}

function toolWriteFile(args, workdir) {
  if (typeof args.content !== "string") throw new Error("write_file 缺少 content 参数。");
  const target = resolveInsideWorkdir(workdir, args.path);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, args.content, "utf8");
  return `已写入 ${target}（${Buffer.byteLength(args.content, "utf8")} 字节）。`;
}

/** v3.64.0 精确替换式编辑（edit_file 本机形态；沙箱形态见下方 sandboxEditFile）：
 *  old_string 必须「严格一致 + 唯一命中」——0 命中拒绝（提示先 read_file 核对）、≥2 命中拒绝
 *  （要求扩上下文使唯一）。两种拒绝都发生在读内存阶段，文件保持原样（无半写态、不丢尾）。
 *  new_string 可为空串（=删除该段）；行号给人话反馈（命中处 1 基行号）。 */
function toolEditFile(args, workdir) {
  if (typeof args.old_string !== "string" || !args.old_string) throw new Error("edit_file 缺少 old_string 参数（要被替换的原文，需与文件内容严格一致）。");
  if (typeof args.new_string !== "string") throw new Error("edit_file 缺少 new_string 参数（替换后的新内容，可为空串=删除该段）。");
  const target = resolveInsideWorkdir(workdir, args.path);
  const stat = fs.statSync(target);
  if (stat.isDirectory()) throw new Error(`"${args.path}" 是文件夹，edit_file 只能编辑文件。`);
  if (stat.size > MAX_FILE_BYTES) throw new Error(`"${args.path}" 超过 512KB，edit_file 不支持大文件；如需整份重写请用 write_file（注意 read_file 只能读到 512KB）。`);
  const text = fs.readFileSync(target, "utf8");
  const oldString = args.old_string;
  const first = text.indexOf(oldString);
  if (first === -1) {
    throw new Error(`旧内容在「${args.path}」中没有找到（edit_file 要求与文件内容严格一致，含缩进、空行与换行）。文件未被修改。请先用 read_file 读取该文件核对实际内容（注意空格/引号/换行差异），再重试 edit_file。`);
  }
  let occurrences = 1;
  for (let cursor = first + oldString.length; true;) {
    const next = text.indexOf(oldString, cursor);
    if (next === -1) break;
    occurrences += 1;
    cursor = next + 1;
  }
  if (occurrences > 1) {
    throw new Error(`旧内容在「${args.path}」中命中 ${occurrences} 处，位置有歧义，edit_file 已拒绝执行，文件未被修改。请在 old_string 里多带几行上下文使其在文件中唯一，再重试。`);
  }
  const before = text.slice(0, first);
  const lineNo = before.split("\n").length; // 命中起始行（1 基）
  fs.writeFileSync(target, before + args.new_string + text.slice(first + oldString.length), "utf8");
  return `已精确替换 ${args.path} 第 ${lineNo} 行附近（1 处，${oldString.length} 字符 → ${args.new_string.length} 字符），文件其余部分未动。`;
}

function toolListDirectory(args, workdir) {
  const target = resolveInsideWorkdir(workdir, args?.path || ".");
  const entries = fs.readdirSync(target, { withFileTypes: true });
  if (!entries.length) return "（空文件夹）";
  return entries
    .slice(0, 500)
    .map((entry) => `${entry.isDirectory() ? "[目录]" : "[文件]"} ${entry.name}`)
    .join("\n") + (entries.length > 500 ? `\n[仅显示前 500 项，共 ${entries.length} 项]` : "");
}

// ────────────────────────────────────────────
//  命令执行（独立开关）
// ────────────────────────────────────────────

function toolRunCommand(args, workdir) {
  const command = String(args.command || "").trim();
  if (!command) throw new Error("run_command 缺少 command 参数。");
  // v3.63.0 PowerShell 语法样态预检（兜底通道；非审批闸——run_command 的审批已在 executeToolCall 层先行放行，
  // 本预检不 deny、不触碰任何铁闸/红闸，只对「在 cmd.exe 下基本必炸的语法样态」提前拦截省掉注定失败的轮次；
  // 仅 Windows 分支，POSIX/沙箱通道无此问题不检；命令含 powershell/pwsh 字样=显式起 PS 子进程，合法不拦）。
  if (process.platform === "win32") {
    const psCheck = detectPowerShellSyntax(command);
    if (psCheck.detected) {
      throw new Error([
        `本机命令执行走 cmd.exe shell，检测到 PowerShell 语法样态（如：${psCheck.samples.join("、")}），该命令在 cmd.exe 下会解析失败而不会按 PowerShell 语义执行。请二选一：`,
        "①按 cmd.exe 语法改写后重试（注意 cmd 的引号与 %变量% 规则）；",
        "②复杂逻辑改走脚本：用写文件工具在工作目录写一个 .ps1 脚本，再执行 powershell -NoProfile -ExecutionPolicy Bypass -File 文件名.ps1。"
      ].join("\n"));
    }
  }
  return new Promise((resolve, reject) => {
    const isWindows = process.platform === "win32";
    const shell = isWindows ? "cmd.exe" : "/bin/sh";
    const shellArgs = isWindows ? ["/d", "/s", "/c", command] : ["-c", command];
    const child = spawn(shell, shellArgs, { cwd: workdir, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch { /* 进程已退出 */ }
      reject(new Error(`命令执行超时（${Math.round(COMMAND_TIMEOUT_MS / 1000)} 秒），已终止。`));
    }, COMMAND_TIMEOUT_MS);
    child.stdout.on("data", (data) => { output += data.toString("utf8"); });
    child.stderr.on("data", (data) => { output += data.toString("utf8"); });
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`命令启动失败：${error.message}`));
    });
    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const text = cleanAnsi(output).trim();
      resolve(`退出码 ${code}${text ? `\n${truncateOutput(text)}` : "\n（无输出）"}`);
    });
  });
}

// ────────────────────────────────────────────
//  v3.22.0 云办公二期：NAS Docker 沙箱执行形态
//  执行通道 = main.cjs 注入的 sandboxExecutor.run({command, timeoutMs, stdin})：经 SSH 发 NAS `docker exec`
//  容器内路径视角（/workspace），与命令工具同一目录世界——Agent 对路径的认知在两个工具间保持一致
// ────────────────────────────────────────────

/** POSIX 路径越界护栏（容器内 /workspace 视角；path.posix 在 Windows 主进程同样按 POSIX 语义计算） */
function resolveInsideWorkdirPosix(workdir, relativePath) {
  const base = path.posix.resolve(workdir);
  const raw = String(relativePath || "").trim() || ".";
  if (raw.includes("\u0000")) throw new Error(`路径包含非法字符：${JSON.stringify(raw.slice(0, 80))}`);
  const target = path.posix.resolve(base, raw);
  const rel = path.posix.relative(base, target);
  if (rel.startsWith("..") || path.posix.isAbsolute(rel)) {
    throw new Error(`路径超出工作目录范围：${raw}（沙箱工作目录 ${base}）`);
  }
  return target;
}

async function sandboxReadFile(executor, args) {
  const target = resolveInsideWorkdirPosix(SANDBOX_WORKDIR, args.path);
  let result;
  try {
    result = await executor.run({
      command: `docker exec ${SANDBOX_CONTAINER} cat -- ${shellQuote(target)}`,
      timeoutMs: COMMAND_TIMEOUT_MS
    });
  } catch (error) {
    throw new Error(`沙箱读取失败：${error.message}`);
  }
  if (result.code !== 0) {
    throw new Error(`读取失败（沙箱内 ${target}）：${firstLine(result.stderr) || "文件不存在或不可读"}`);
  }
  let content = result.stdout;
  if (Buffer.byteLength(content, "utf8") > MAX_FILE_BYTES) {
    content = Buffer.from(content, "utf8").subarray(0, MAX_FILE_BYTES).toString("utf8") + "\n[文件过大，已截断到 512KB]";
  }
  return content || "（空文件）";
}

async function sandboxWriteFile(executor, args) {
  if (typeof args.content !== "string") throw new Error("write_file 缺少 content 参数。");
  const target = resolveInsideWorkdirPosix(SANDBOX_WORKDIR, args.path);
  // 内容经 stdin 流入容器内 cat 重定向——不占命令行长度，shell 不解析内容，无注入面
  const script = `cat -- > ${shellQuote(target)}`;
  let result;
  try {
    result = await executor.run({
      command: `docker exec -i ${SANDBOX_CONTAINER} sh -c ${shellQuote(script)}`,
      stdin: args.content,
      timeoutMs: COMMAND_TIMEOUT_MS
    });
  } catch (error) {
    throw new Error(`沙箱写入失败：${error.message}`);
  }
  if (result.code !== 0) {
    throw new Error(`写入失败（沙箱内 ${target}）：${firstLine(result.stderr) || "目录不可写"}`);
  }
  const bytes = Buffer.byteLength(args.content, "utf8");
  return `已写入 ${target}（${bytes} 字节）。`;
}

/** v3.64.0 edit_file 沙箱形态：容器内 node 执行精确替换（node20-slim 镜像自带 node；
 *  脚本常量+argv 传参+stdin 走 JSON——old/new 内容不进命令行无引号/注入面，对齐 sandboxWriteFile 流式形态）。
 *  宿主与容器侧错误语义同源：容器 node 脚本按退出码+stderr 前缀报告，宿主映射成与 toolEditFile 同文案的人话。 */
const SANDBOX_EDIT_SCRIPT = [
  "const fs = require(\"fs\");",
  "const target = process.argv[1] || \"\";",
  "let payload = \"\";",
  "process.stdin.setEncoding(\"utf8\");",
  "process.stdin.on(\"data\", (d) => { payload += d; });",
  "process.stdin.on(\"end\", () => {",
  "  try {",
  "    const parsed = JSON.parse(payload);",
  "    const oldString = String(parsed.old_string ?? \"\");",
  "    const newString = String(parsed.new_string ?? \"\");",
  "    if (!oldString) { process.stderr.write(\"EMPTY_OLD\"); process.exit(6); }",
  "    const st = fs.statSync(target);",
  "    if (st.isDirectory()) { process.stderr.write(\"IS_DIR\"); process.exit(7); }",
  "    if (st.size > 512 * 1024) { process.stderr.write(\"TOO_BIG\"); process.exit(5); }",
  "    const text = fs.readFileSync(target, \"utf8\");",
  "    const first = text.indexOf(oldString);",
  "    if (first === -1) { process.stderr.write(\"OLD_NOT_FOUND\"); process.exit(3); }",
  "    let occurrences = 1;",
  "    for (let cursor = first + oldString.length; true;) {",
  "      const next = text.indexOf(oldString, cursor);",
  "      if (next === -1) break;",
  "      occurrences += 1;",
  "      cursor = next + 1;",
  "    }",
  "    if (occurrences > 1) { process.stderr.write(\"OLD_AMBIGUOUS:\" + occurrences); process.exit(4); }",
  "    const before = text.slice(0, first);",
  "    const lineNo = before.split(\"\\n\").length;",
  "    fs.writeFileSync(target, before + newString + text.slice(first + oldString.length), \"utf8\");",
  "    process.stdout.write(\"OK:\" + lineNo);",
  "  } catch (e) {",
  "    process.stderr.write(String(e && e.message ? e.message : e));",
  "    process.exit(1);",
  "  }",
  "});"
].join("\n");

/** 容器侧错误码 → 与 toolEditFile 同文案的人话（语义两形态一致，防两边行为漂移） */
function sandboxEditError(target, result) {
  const errText = firstLine(result.stderr) || "";
  if (errText.startsWith("OLD_NOT_FOUND")) {
    return `旧内容在「${target}」中没有找到（edit_file 要求与文件内容严格一致，含缩进、空行与换行）。文件未被修改。请先用 read_file 读取该文件核对实际内容，再重试 edit_file。`;
  }
  if (errText.startsWith("OLD_AMBIGUOUS:")) {
    const count = parseInt(errText.slice("OLD_AMBIGUOUS:".length), 10);
    return `旧内容在「${target}」中命中 ${Number.isFinite(count) ? count : "多"} 处，位置有歧义，edit_file 已拒绝执行，文件未被修改。请在 old_string 里多带几行上下文使其在文件中唯一，再重试。`;
  }
  if (errText.startsWith("TOO_BIG")) return `「${target}」超过 512KB，edit_file 不支持大文件；如需整份重写请用 write_file（注意 read_file 只能读到 512KB）。`;
  if (errText.startsWith("IS_DIR")) return `「${target}」是文件夹，edit_file 只能编辑文件。`;
  return `编辑失败（沙箱内 ${target}）：${errText || "未知错误"}`;
}

async function sandboxEditFile(executor, args) {
  if (typeof args.old_string !== "string" || !args.old_string) throw new Error("edit_file 缺少 old_string 参数（要被替换的原文，需与文件内容严格一致）。");
  if (typeof args.new_string !== "string") throw new Error("edit_file 缺少 new_string 参数（替换后的新内容，可为空串=删除该段）。");
  const target = resolveInsideWorkdirPosix(SANDBOX_WORKDIR, args.path);
  let result;
  try {
    result = await executor.run({
      command: `docker exec -i ${SANDBOX_CONTAINER} node -e ${shellQuote(SANDBOX_EDIT_SCRIPT)} ${shellQuote(target)}`,
      stdin: JSON.stringify({ old_string: args.old_string, new_string: args.new_string }),
      timeoutMs: COMMAND_TIMEOUT_MS
    });
  } catch (error) {
    throw new Error(`沙箱编辑失败：${error.message}`);
  }
  if (result.code !== 0) {
    throw new Error(sandboxEditError(target, result));
  }
  const out = String(result.stdout || "").trim();
  const lineMatch = /^OK:(\d+)$/.exec(out);
  if (!lineMatch) throw new Error(`编辑结果异常（沙箱内 ${target}）：${out || "（无输出）"}`);
  return `已精确替换 ${target} 第 ${lineMatch[1]} 行附近（1 处，${args.old_string.length} 字符 → ${args.new_string.length} 字符），文件其余部分未动。`;
}

async function sandboxListDirectory(executor, args) {
  const target = resolveInsideWorkdirPosix(SANDBOX_WORKDIR, args?.path || ".");
  // find 不套容器 shell，参数固定无注入面；printf 的 \t/\n 由 find 转义（单引号内 shell 不展开）
  let result;
  try {
    result = await executor.run({
      command: `docker exec ${SANDBOX_CONTAINER} find ${shellQuote(target)} -maxdepth 1 -mindepth 1 -printf '%y\\t%f\\n'`,
      timeoutMs: COMMAND_TIMEOUT_MS
    });
  } catch (error) {
    throw new Error(`沙箱目录列举失败：${error.message}`);
  }
  if (result.code !== 0) {
    throw new Error(`目录列举失败（沙箱内 ${target}）：${firstLine(result.stderr) || "目录不存在"}`);
  }
  const entries = result.stdout.split("\n").map((line) => {
    const cut = line.indexOf("\t");
    return cut > 0 ? { type: line.slice(0, cut), name: line.slice(cut + 1) } : null;
  }).filter(Boolean).filter((entry) => entry.name);
  if (!entries.length) return "（空文件夹）";
  return entries
    .slice(0, 500)
    .map((entry) => `${entry.type === "d" ? "[目录]" : "[文件]"} ${entry.name}`)
    .join("\n") + (entries.length > 500 ? `\n[仅显示前 500 项，共 ${entries.length} 项]` : "");
}

async function sandboxRunCommand(executor, args) {
  const commandText = String(args.command || "").trim();
  if (!commandText) throw new Error("run_command 缺少 command 参数。");
  let result;
  try {
    result = await executor.run({
      command: `docker exec -w ${shellQuote(SANDBOX_WORKDIR)} ${SANDBOX_CONTAINER} /bin/sh -c ${shellQuote(commandText)}`,
      timeoutMs: COMMAND_TIMEOUT_MS
    });
  } catch (error) {
    throw new Error(`沙箱命令执行失败：${error.message}`);
  }
  const text = cleanAnsi(`${result.stdout}${result.stderr}`).trim();
  return `退出码 ${result.code}${text ? `\n${truncateOutput(text)}` : "\n（无输出）"}`;
}

function firstLine(value) {
  const text = String(value || "").trim();
  return text.split("\n")[0] || "";
}

// ────────────────────────────────────────────
//  v3.50.0 内容搜索（search_files）
// ────────────────────────────────────────────

/** 迷你 glob → 正则（* = 非跨层任意、** = 跨层任意、? = 单字符；其他字符按普通字符转义） */
function globToRegExp(glob) {
  let out = "";
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i];
    if (ch === "*" && glob[i + 1] === "*") {
      const next = glob[i + 2];
      // "**/" 语义=零或多层目录；裸 "**" 同任意字符
      if (next === "/" || next === "\\") { i += 2; out += "(?:.*/)?"; continue; }
      out += ".*";
      continue;
    }
    if (ch === "*") { out += "[^/\\\\]*"; continue; }
    if (ch === "?") { out += "[^/\\\\]"; continue; }
    out += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`, "i");
}

/** 探测二进制：前 1KB 内出现 NUL 即判二进制 */
function looksBinary(buffer) {
  const probe = buffer.subarray(0, 1024);
  return probe.includes(0);
}

/** 相对路径显示 + 大小写不敏感的 glob 匹配（对文件名做） */
function fileMatchesGlob(relativePath, globRe) {
  if (!globRe) return true;
  const base = relativePath.split(/[/\\]/).pop() || relativePath;
  return globRe.test(base);
}

/** 收集工作目录内的候选文件（相对起点递归；跳过二进制；单文件 512KB 截断同 read_file）
 *  v3.50.2 修复（Bug C）：改 fs.promises.readdir 异步递归——旧版同步 readdirSync 无让出无上限，
 *  大工作区（node_modules 数十万文件）会冻结主进程全部窗口（v3.47.0 同步写冻结同型教训重演风险）。
 *  每目录 await 让出主进程事件循环，另加 SEARCH_MAX_FILES 条目上限快速止损；超限 truncated=true
 *  由调用方在结果尾部注记提示缩小范围。 */
const SEARCH_MAX_FILES = 5000; // 候选文件收集上限

async function collectCandidateFiles(root, startRel, globRe) {
  const startAbs = resolveInsideWorkdir(root, startRel || ".");
  const files = [];
  const walk = async (dir, rel) => {
    if (files.length >= SEARCH_MAX_FILES) return; // 超限即止（截断态由最终判定统一产出）
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); }
    catch { return; }
    for (const entry of entries) {
      if (files.length >= SEARCH_MAX_FILES) return;
      if (entry.isSymbolicLink()) continue; // 软链不追（防环+防越界出工作区）
      const abs = path.join(dir, entry.name);
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(abs, relPath);
      else if (entry.isFile() && fileMatchesGlob(relPath, globRe)) files.push({ abs, relPath });
    }
  };
  await walk(path.resolve(startAbs), path.relative(path.resolve(root), path.resolve(startAbs)).split(path.sep).join("/") || "");
  const truncated = files.length >= SEARCH_MAX_FILES;
  // 起点=单文件时直接检索它本身（readdir 对文件会抛错→walk 空手而归；用户点名目标时 glob 不再过滤）
  let startStat;
  try { startStat = await fs.promises.stat(startAbs); } catch { return { files, startAbs, truncated }; }
  if (startStat.isFile()) {
    files.unshift({ abs: path.resolve(startAbs), relPath: path.relative(path.resolve(root), path.resolve(startAbs)).split(path.sep).join("/") || path.basename(String(startAbs)) });
  }
  return { files, startAbs, truncated };
}

/** 通用行级搜索：把「正则→行号→命中行（带上下文）」做成可复用，本机分支直用 */
function searchLines(text, pattern, caseInsensitive) {
  const flags = ["g", "u", caseInsensitive ? "i" : ""].filter(Boolean).join("");
  let regex;
  try { regex = new RegExp(pattern, flags); }
  catch (error) { throw new Error(`search_files 正则无效：${error.message}`); }
  return regex;
}

async function toolSearchFiles(args, workdir) {
  const pattern = String(args.pattern || "").trim();
  if (!pattern) throw new Error("search_files 缺少 pattern 参数。");
  const caseInsensitive = Boolean(args.case_insensitive);
  const globRe = args.glob ? globToRegExp(String(args.glob)) : null;
  const maxResults = Math.min(100, Math.max(1, Number(args.max_results) || 100));
  const regex = searchLines(pattern, pattern, caseInsensitive);
  // v3.50.2 修复（Bug C）：收集改异步；截断态在结果尾部注记，防用户误以为全量已检
  const { files, startAbs, truncated } = await collectCandidateFiles(workdir, args.path, globRe);
  const capNote = truncated ? `\n[目录扫描已达候选上限 ${SEARCH_MAX_FILES} 个文件——大目录已截断，请缩小 path 或用 glob 收窄范围，以免漏检]` : "";
  if (!files.length) return `（没有匹配该过滤条件的文件）${capNote}`;
  const startTime = Date.now();
  const lines = [];
  let total = 0;
  for (const file of files) {
    if (Date.now() - startTime > SEARCH_TIMEOUT_MS) {
      lines.push(`[搜索超时（${Math.round(SEARCH_TIMEOUT_MS / 1000)} 秒），已返回部分结果——请缩小 glob/path 范围重试]`);
      break;
    }
    let stat;
    try { stat = fs.statSync(file.abs); } catch { continue; }
    if (stat.size > MAX_FILE_BYTES * 4) continue; // >2MB 的大文件跳过（防内存/CPU 失控）
    let buffer;
    try { buffer = fs.readFileSync(file.abs); } catch { continue; }
    if (looksBinary(buffer)) continue;
    let content = buffer.toString("utf8");
    if (Buffer.byteLength(content, "utf8") > MAX_FILE_BYTES) content = Buffer.from(content, "utf8").subarray(0, MAX_FILE_BYTES).toString("utf8");
    const fileLines = content.split(/\r?\n/);
    regex.lastIndex = 0;
    for (let i = 0; i < fileLines.length && total < maxResults; i += 1) {
      regex.lastIndex = 0;
      if (!regex.test(fileLines[i])) continue;
      const from = Math.max(0, i - SEARCH_MAX_CONTEXT);
      const to = Math.min(fileLines.length - 1, i + SEARCH_MAX_CONTEXT);
      for (let j = from; j <= to; j += 1) {
        lines.push(`${file.relPath}:${j + 1}:${fileLines[j].slice(0, 400)}`);
        total += 1;
        if (total >= maxResults) break;
      }
      lines.push("");
    }
    if (total >= maxResults) break;
  }
  if (!lines.length) return `（无命中：${pattern}，起点 ${startAbs}）${capNote}`;
  return lines.join("\n").trim() + (total >= maxResults ? `\n[命中已达上限 ${maxResults} 行——如需更多请加 glob/max_results 或缩小 path]` : "") + capNote;
}

async function sandboxSearchFile(executor, args) {
  const pattern = String(args.pattern || "").trim();
  if (!pattern) throw new Error("search_files 缺少 pattern 参数。");
  const target = resolveInsideWorkdirPosix(SANDBOX_WORKDIR, args.path || ".");
  const maxResults = Math.min(100, Math.max(1, Number(args.max_results) || 100));
  const contextLines = SEARCH_MAX_CONTEXT;
  // 容器内 GNU grep：-r 递归 / -n 行号 / -F 固定串仅当正则传不过去时兜底（一律走正则 -E）
  const flags = ["-r", "-n", "-E", `-C ${contextLines}`, "-m", String(maxResults)];
  if (args.case_insensitive) flags.splice(2, 0, "-i");
  let shellPattern = pattern;
  try { new RegExp(pattern); } catch (error) { throw new Error(`search_files 正则无效：${error.message}`); }
  const globArg = args.glob ? `--include=${shellQuote(String(args.glob))}` : "";
  let result;
  try {
    result = await executor.run({
      command: `docker exec ${SANDBOX_CONTAINER} grep ${flags.join(" ")} ${globArg} ${shellQuote(shellPattern)} ${shellQuote(target)}`,
      timeoutMs: SEARCH_TIMEOUT_MS
    });
  } catch (error) {
    throw new Error(`沙箱搜索失败：${error.message}`);
  }
  if (result.code !== 0 && result.code !== 1) { // grep: 0=有命中 1=无命中 其余=异常
    throw new Error(`沙箱搜索失败（容器内 ${target}）：${firstLine(result.stderr) || "grep 异常"}`);
  }
  const text = `${result.stdout}${result.stderr ? "" : ""}`.trim();
  if (!text) return `（无命中：${pattern}，沙箱起点 ${target}）`;
  return truncateOutput(text.replace(/\/workspace\//g, "")) + `\n[沙箱 grep 命中已达上限——如需更多请加 --include 或缩小 path]`;
}

function cleanAnsi(value) {
  return String(value || "")
    .replace(/\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)/g, "")
    .replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, "");
}

// ────────────────────────────────────────────
//  网页抓取
// ────────────────────────────────────────────

function decodeEntities(text) {
  return text
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'");
}

function htmlToText(html) {
  return decodeEntities(
    String(html || "")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, "\n")
      .replace(/<[^>]+>/g, "")
  ).replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

function fetchUrlOnce(url, redirectCount = 0) {
  return new Promise((resolve, reject) => {
    const requester = url.startsWith("https:") ? https : http;
    const request = requester.get(url, { headers: { "User-Agent": "AgentChatPro/3.14.0 (+web_fetch)" }, timeout: FETCH_TIMEOUT_MS }, (response) => {
      const status = response.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
        response.resume();
        if (redirectCount >= 3) return reject(new Error("重定向次数过多（>3）。"));
        const next = new URL(response.headers.location, url).toString();
        return resolve(fetchUrlOnce(next, redirectCount + 1));
      }
      if (status !== 200) {
        response.resume();
        return reject(new Error(`HTTP ${status}`));
      }
      const chunks = [];
      let size = 0;
      response.on("data", (chunk) => {
        size += chunk.length;
        if (size > MAX_FETCH_BYTES) {
          request.destroy();
          return reject(new Error(`响应超过 ${Math.round(MAX_FETCH_BYTES / 1024 / 1024)}MB 上限。`));
        }
        chunks.push(chunk);
      });
      response.on("end", () => resolve({ body: Buffer.concat(chunks), contentType: String(response.headers["content-type"] || "") }));
      response.on("error", reject);
    });
    request.on("timeout", () => {
      request.destroy();
      reject(new Error(`请求超时（${Math.round(FETCH_TIMEOUT_MS / 1000)} 秒）。`));
    });
    request.on("error", reject);
  });
}

async function toolWebFetch(args) {
  const url = String(args.url || "").trim();
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error(`无效 URL：${url}`); }
  if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("仅支持 http/https 协议。");
  const { body, contentType } = await fetchUrlOnce(url);
  const text = contentType.includes("html") || contentType.includes("text/") || contentType.includes("json")
    ? htmlToText(body.toString("utf8"))
    : `[非文本内容：${contentType || "未知类型"}，${body.length} 字节]`;
  if (!text) return "（页面无文本内容）";
  return truncateOutput(text);
}

// ────────────────────────────────────────────
//  v3.50.0 网页搜索（web_search）— 可插拔源，无 key 优先；全源失败如实报错降级 web_fetch
// ────────────────────────────────────────────

/** 无 key 搜索源注册表（按序尝试；国内可达性=实现轮实测点，源失败自动换下一个） */
const SEARCH_SOURCES = [
  // v3.50.0 bing 默认源（99 NAS 实测：DuckDuckGo 国内不可达实锤=8s 超时恒走降级；cn.bing.com 0.2s 可达，
  // search 页实抓 10 个 b_algo 块 h2/a/摘要三件全命中）——duckduckgo 保留为备选源（海外环境可用）
  {
    id: "bing-html",
    label: "Bing",
    buildRequest: (query) => ({
      url: "https://cn.bing.com/search?q=" + encodeURIComponent(query) + "&count=20",
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36", "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8" }
    }),
    // 结果形态：<li class="b_algo" …><h2 …><a href="真实URL">标题</a></h2> … <p>摘要</p></li>
    parse: (html) => {
      const results = [];
      const blocks = html.split('<li class="b_algo"').slice(1);
      for (const block of blocks) {
        const h2 = /<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(block);
        if (!h2) continue;
        const title = decodeEntities(h2[2].replace(/<[^>]+>/g, "")).trim();
        if (!title) continue;
        const para = /<p[^>]*>([\s\S]*?)<\/p>/.exec(block);
        results.push({
          url: h2[1],
          title,
          snippet: para ? decodeEntities(para[1].replace(/<[^>]+>/g, "")).trim().slice(0, 300) : undefined
        });
        if (results.length >= 15) break;
      }
      return results;
    }
  },
  {
    id: "duckduckgo-html",
    label: "DuckDuckGo",
    buildRequest: (query) => ({
      url: "https://html.duckduckgo.com/html/?q=" + encodeURIComponent(query),
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36", "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8" }
    }),
    // 结果形态：<a class="result__a" href="…">标题</a> + <a class="result__snippet">摘要</a>（href 可能是 //duckduckgo.com/l/?uddg=<编码后的真实URL>
    parse: (html) => {
      const results = [];
      const linkRe = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
      let match;
      while ((match = linkRe.exec(html)) !== null) {
        const hrefRaw = match[1];
        let href = hrefRaw;
        const uddg = /[?&]uddg=([^&"]+)/.exec(hrefRaw);
        if (uddg) href = decodeURIComponent(uddg[1]); // 跳板链接还原真实目标
        if (href.startsWith("//")) href = `https:${href}`;
        const title = decodeEntities(match[2].replace(/<[^>]+>/g, "")).trim();
        results.push({ url: href, title });
        if (results.length >= 15) break;
      }
      // 摘要：与链接顺序对应的 result__snippet 块
      const snippetRe = /<a[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/g;
      let idx = 0;
      let snippet;
      while ((snippet = snippetRe.exec(html)) !== null) {
        if (results[idx]) results[idx].snippet = decodeEntities(snippet[1].replace(/<[^>]+>/g, "")).trim().slice(0, 300);
        idx += 1;
        if (idx >= results.length) break;
      }
      return results;
    }
  }
];

/** 搜索源抓取（v3.50.0 bing 源接入顺修：301/302/307/308 一次手动跟随——Node http.get 原生不跟随） */
function fetchSearchSource(parsedUrl, headers, depth = 0) {
  return new Promise((resolve, reject) => {
    const req = (parsedUrl.protocol === "https:" ? https : http).get(parsedUrl, { headers, timeout: SEARCH_HTTP_TIMEOUT_MS }, (response) => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location && depth < 1) {
        response.resume();
        try { return resolve(fetchSearchSource(new URL(response.headers.location, parsedUrl), headers, depth + 1)); }
        catch (error) { return reject(new Error(`重定向解析失败：${error.message}`)); }
      }
      if (response.statusCode !== 200) { response.resume(); return reject(new Error(`HTTP ${response.statusCode}`)); }
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve({ body: Buffer.concat(chunks) }));
      response.on("error", reject);
    });
    req.on("timeout", () => { req.destroy(); reject(new Error("搜索源响应超时")); });
    req.on("error", reject);
  });
}

// ── v3.52.0 key 型搜索源（可插拔：settings 里填 key 才启用；不填=纯免费链）──
const KEY_SEARCH_SOURCES = [
  {
    id: "bocha",
    label: "博查",
    providerMatch: "bocha",
    buildRequest: (query, key) => ({
      url: "https://api.bochaai.com/v1/web-search",
      method: "POST",
      headers: { "Authorization": `Bearer ${key}`, "Content-Type": "application/json" },
      // 99 NAS 免费试用可得；响应 Bing 兼容结构
      body: JSON.stringify({ query, count: 10, summary: true })
    }),
    parse: (text) => {
      const json = JSON.parse(text);
      const value = json?.webPages?.value || [];
      return value.slice(0, 15).map((item) => ({
        url: item.url,
        title: String(item.name || "").trim(),
        snippet: String(item.summary || item.snippet || "").slice(0, 300)
      })).filter((item) => item.url && item.title);
    }
  },
  {
    id: "serper",
    label: "Serper",
    providerMatch: "serper",
    buildRequest: (query, key) => ({
      url: "https://google.serper.dev/search",
      method: "POST",
      headers: { "X-API-KEY": key, "Content-Type": "application/json" },
      body: JSON.stringify({ q: query, num: 10 })
    }),
    parse: (text) => {
      const json = JSON.parse(text);
      const organic = json?.organic || [];
      return organic.slice(0, 15).map((item) => ({
        url: item.link,
        title: String(item.title || "").trim(),
        snippet: String(item.snippet || "").slice(0, 300)
      })).filter((item) => item.url && item.title);
    }
  }
];

/** 搜索结果统一格式化（免费源与 key 源共用形态） */
function formatSearchResults(results, maxResults) {
  return results.slice(0, maxResults).map((item, index) => `${index + 1}. ${item.title}\n   ${item.url}${item.snippet ? `\n   ${item.snippet}` : ""}`).join("\n");
}

/** query 关键 token 提取（中文=相邻字 bigram；latin/数字=词；单字中文兜底原字） */
function searchTokens(query) {
  const tokens = new Set();
  const normalized = String(query || "").toLowerCase();
  const words = normalized.match(/[a-z0-9]{2,}/g) || [];
  for (const word of words) tokens.add(word);
  const cjk = normalized.match(/[一-鿿]+/g) || [];
  for (const run of cjk) {
    if (run.length === 1) { tokens.add(run); continue; }
    for (let i = 0; i < run.length - 1; i += 1) tokens.add(run.slice(i, i + 2));
  }
  return tokens;
}

/** 相关性粗校验：结果标题+摘要至少命中一个 query token（防 bing 无 cookie 会话偶发的推荐页错抓） */
function looksRelevant(tokens, results) {
  if (!tokens.size) return true; // 提不出 token（纯符号/单字）不过滤
  return results.some((item) => {
    const text = `${item.title || ""} ${item.snippet || ""}`.toLowerCase();
    for (const token of tokens) { if (text.includes(token)) return true; }
    return false;
  });
}

async function toolWebSearch(args, context) {
  const query = String(args.query || "").trim();
  if (!query) throw new Error("web_search 缺少 query 参数。");
  const maxResults = Math.min(15, Math.max(3, Number(args.max_results) || 8));
  const failures = [];
  const tokens = searchTokens(query);

  // v3.52.0：key 型源优先（settings 配置 provider+key 才启用；key 源为结构化结果，不做相关性过滤）
  const searchKey = String(context?.searchKey || "").trim();
  const provider = String(context?.searchProvider || "auto").trim().toLowerCase();
  const order = [...SEARCH_SOURCES];
  if (searchKey && provider !== "auto") {
    const keySource = KEY_SEARCH_SOURCES.find((source) => source.providerMatch === provider);
    if (keySource) order.unshift(keySource);
  }
  for (const source of order) {
    try {
      const isKeySource = Boolean(source.providerMatch);
      if (isKeySource && (!searchKey || source.providerMatch !== provider)) continue;
      const request = source.buildRequest(query, searchKey);
      let body;
      if (request.method === "POST") {
        body = await new Promise((resolve, reject) => {
          const parsedUrl = new URL(request.url);
          const req = (parsedUrl.protocol === "https:" ? https : http).request(parsedUrl, { method: "POST", headers: request.headers, timeout: SEARCH_HTTP_TIMEOUT_MS }, (response) => {
            if (response.statusCode !== 200) { response.resume(); return reject(new Error(`HTTP ${response.statusCode}`)); }
            const chunks = [];
            response.on("data", (chunk) => chunks.push(chunk));
            response.on("end", () => resolve(Buffer.concat(chunks)));
            response.on("error", reject);
          });
          req.on("timeout", () => { req.destroy(); reject(new Error("搜索源响应超时")); });
          req.on("error", reject);
          req.end(request.body || "");
        });
      } else {
        body = (await fetchSearchSource(new URL(request.url), request.headers)).body;
      }
      let parsed;
      try { parsed = source.parse(body.toString("utf8")).filter((item) => item.url && item.title); }
      catch { throw new Error("源返回了无法解析的结果"); }
      if (!parsed.length) throw new Error("源返回了零结果");
      if (!isKeySource && !looksRelevant(tokens, parsed)) {
        // v3.52.0 错页判定：免费源结果与 query 全无 token 相交 → 疑似推荐页/错抓，换下一源
        failures.push(`${source.label}: 疑似错页（结果与查询无相关性），已自动换源`);
        continue;
      }
      return formatSearchResults(parsed, maxResults);
    } catch (error) {
      failures.push(`${source.label}: ${error.message}`);
    }
  }
  throw new Error(`所有搜索源都失败了（${failures.join("；")}）。可改用 web_fetch 直抓已知 URL，或稍后重试。`);
}

// ────────────────────────────────────────────
//  v3.52.0 图片处理（image_process）— sharp 内置引擎；仅本机模式（沙箱分支如实拒绝）
// ────────────────────────────────────────────
const IMAGE_FORMATS = new Set(["jpeg", "jpg", "png", "webp", "avif", "tiff"]);

function lazySharp() {
  try { return require("sharp"); }
  catch (error) { throw new Error(`图片处理引擎不可用（sharp）：${error.message}`); }
}

// v3.62.0：输出格式编码能力探测（真机 sharp prebuilt 差异面——avif/tiff 非恒在；原实现 toFile 半路
// 才抛黑盒 libvips 报错。探测=1x1 像素试编码，进程级缓存按格式；失败如实人话报错并给替代格式建议）
const FORMAT_PROBE_CACHE = new Map();
async function probeFormatSupport(sharp, format) {
  const key = String(format || "").toLowerCase();
  if (FORMAT_PROBE_CACHE.has(key)) return FORMAT_PROBE_CACHE.get(key);
  let supported = true;
  try {
    await sharp({ create: { width: 1, height: 1, channels: 3, background: { r: 1, g: 1, b: 1 } } })
      .toFormat(key)
      .toBuffer();
  } catch {
    supported = false; // 该格式编码组件缺位（常见 avif=libheif 缺）
  }
  FORMAT_PROBE_CACHE.set(key, supported);
  return supported;
}

const FORMAT_FALLBACK_HINT = { avif: "webp", tiff: "png" }; // 缺组件时的替代格式建议

function imageOutputPath(inputPath, format) {
  const dir = path.dirname(inputPath);
  const ext = path.extname(inputPath);
  const stem = path.basename(inputPath, ext);
  const outExt = format ? `.${format === "jpeg" ? "jpg" : format}` : ext || ".png";
  return path.join(dir, `${stem}_processed${outExt}`);
}

async function toolImageProcess(args, workdir) {
  if (!args.input) throw new Error("image_process 缺少 input 参数。");
  const inputPath = resolveInsideWorkdir(workdir, String(args.input));
  const inputStat = fs.statSync(inputPath);
  if (inputStat.isDirectory()) throw new Error(`"${args.input}" 是文件夹，请填具体图片文件。`);
  if (inputStat.size > IMAGE_MAX_INPUT_BYTES) throw new Error(`输入图片过大（约 ${Math.round(inputStat.size / 1048576)}MB），上限 64MB。`);
  const format = args.format ? String(args.format).toLowerCase() : "";
  if (format && !IMAGE_FORMATS.has(format)) throw new Error(`不支持的输出格式：${format}（支持 jpeg/png/webp/avif/tiff）`);
  const action = String(args.action || (format ? "convert" : "meta")).trim().toLowerCase();
  const sharp = lazySharp();

  // meta：只读元数据，零写入
  if (action === "meta") {
    const meta = await sharp(inputPath).metadata();
    return JSON.stringify({
      format: meta.format, width: meta.width, height: meta.height,
      space: meta.space, size_bytes: meta.size, has_alpha: Boolean(meta.hasAlpha)
    }, null, 2);
  }

  let pipeline = sharp(inputPath);
  if (action === "resize") {
    const width = Number(args.width) || undefined;
    const height = Number(args.height) || undefined;
    if (!width && !height) throw new Error("resize 需要 width 或 height 至少一个。");
    const fit = ["cover", "contain", "inside"].includes(String(args.fit)) ? String(args.fit) : "inside";
    pipeline = pipeline.resize({ width, height, fit, withoutEnlargement: true });
  } else if (action === "rotate") {
    const angle = Number(args.angle);
    if (!Number.isFinite(angle) || angle < 0 || angle > 359) throw new Error("rotate 需要 angle（0~359，顺时针）。");
    pipeline = pipeline.rotate(angle);
  } else if (action !== "convert") {
    throw new Error(`不支持的 action：${action}（支持 resize/convert/rotate/meta）`);
  }

  const quality = Math.min(100, Math.max(1, Number(args.quality) || IMAGE_DEFAULT_QUALITY));
  const outputTarget = args.output
    ? resolveInsideWorkdir(workdir, String(args.output))
    : imageOutputPath(inputPath, format);
  // 输出格式：显式 format 优先，否则按 output 后缀推断（resize/rotate 后转存新格式也成立）
  const outExt = path.extname(outputTarget).slice(1).toLowerCase();
  const targetFormat = format || (outExt === "jpg" ? "jpeg" : (IMAGE_FORMATS.has(outExt) ? outExt : ""));
  if (targetFormat) {
    // v3.62.0：动笔前探测目标格式编码能力，缺组件如实人话报错+替代建议（不再半成品文件+黑盒栈）
    if (!(await probeFormatSupport(sharp, targetFormat))) {
      const alt = FORMAT_FALLBACK_HINT[targetFormat];
      throw new Error(`本机图片引擎不支持输出 ${targetFormat.toUpperCase()}（编码组件缺位，与 sharp 构建有关）。${alt ? `建议改用 ${alt}（结果兼容，体积略大）` : "建议改用 jpeg 或 png"}。`);
    }
    pipeline = pipeline.toFormat(targetFormat, { quality });
  }
  await pipeline.toFile(outputTarget, { timeout: IMAGE_TIMEOUT_MS });
  const outMeta = await sharp(outputTarget).metadata();
  return `已处理完成 → ${outputTarget}\n格式=${outMeta.format} 尺寸=${outMeta.width}x${outMeta.height}`;
}

// ────────────────────────────────────────────
//  v3.50.0 通用 REST（http_request）— 家里世界调用面
// ────────────────────────────────────────────

/** 私有网段判定（RFC1918+环回+链路本地；IPv6 简判唯一本地段 fe80::/10 与 fc00::/7） */
function isPrivateHost(hostname) {
  const host = String(hostname || "").toLowerCase();
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".lan") || host.endsWith(".home") || host === "::1") return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 10 || a === 127) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    if (a === 0) return true;
    return false;
  }
  if (host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) return true;
  return false;
}

const HTTP_ALLOWED_HEADERS = new Set(["accept", "accept-language", "authorization", "content-type", "user-agent", "cookie", "x-api-key", "range", "if-match", "if-none-match"]);

async function toolHttpRequest(args, context) {
  const url = String(args.url || "").trim();
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error(`无效 URL：${url}`); }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("http_request 仅支持 http/https 协议。");
  // SSRF 折中（NAS 场景）：内网是刚需默认放行；settings.cloudHttpAllowPrivate 关掉后内网拒绝。
  const allowPrivate = context?.allowPrivateNetwork !== false; // 默认 true（未注入视为放行）
  if (!allowPrivate && isPrivateHost(parsed.hostname)) {
    throw new Error(`http_request 已禁止访问内网地址（${parsed.hostname}）。如需访问家中 NAS/自建服务，请在设置中开启「允许访问内网」。`);
  }
  const method = String(args.method || "GET").toUpperCase();
  if (!["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD"].includes(method)) throw new Error(`不支持的 HTTP 方法：${method}`);
  const headers = { "User-Agent": "AgentChatPro/3.50.0 (+http_request)", "Accept": "*/*" };
  if (args.headers && typeof args.headers === "object" && !Array.isArray(args.headers)) {
    for (const [key, value] of Object.entries(args.headers)) {
      const name = String(key || "").trim();
      if (!name || !HTTP_ALLOWED_HEADERS.has(name.toLowerCase())) continue; // 白名单外丢弃（防 host/content-length 注入）
      headers[name] = String(value ?? "");
    }
  }
  const timeoutMs = Math.min(60000, Math.max(1000, Number(args.timeout_ms) || HTTP_TIMEOUT_MS));
  const hasBody = ["POST", "PUT", "PATCH"].includes(method) && typeof args.body === "string" && args.body.length > 0;
  return new Promise((resolve, reject) => {
    const request = (parsed.protocol === "https:" ? https : http).request(parsed, { method, headers, timeout: timeoutMs }, (response) => {
      const chunks = [];
      let size = 0;
      response.on("data", (chunk) => {
        size += chunk.length;
        if (size <= MAX_HTTP_BYTES) chunks.push(chunk);
      });
      response.on("end", () => {
        let bodyText = Buffer.concat(chunks).toString("utf8");
        if (size > MAX_HTTP_BYTES) bodyText += `\n[响应体超过 ${Math.round(MAX_HTTP_BYTES / 1024)}KB，已截断，总大小 ${size} 字节]`;
        const headerLines = Object.entries(response.headers).slice(0, 12).map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join("; ") : value}`);
        const contentType = String(response.headers["content-type"] || "");
        const isTextLike = !contentType || contentType.startsWith("text/") || /json|xml|javascript|csv|html|x-www-form-urlencoded|plain/i.test(contentType);
        const display = isTextLike ? (bodyText || "（空响应体）") : `[二进制或非文本响应：${contentType}，${size} 字节（内容不展示）]`;
        resolve(`HTTP ${response.statusCode} ${response.statusMessage || ""}\n${headerLines.join("\n")}\n\n${display}`);
      });
      response.on("error", reject);
    });
    request.on("timeout", () => { request.destroy(); reject(new Error(`请求超时（${Math.round(timeoutMs / 1000)} 秒）。`)); });
    request.on("error", reject);
    if (hasBody) request.write(args.body);
    request.end();
  });
}

// ────────────────────────────────────────────
//  v3.50.0 定时任务（schedule_task）— 调度在主进程 task-scheduler.cjs，经注入执行器调用
// ────────────────────────────────────────────

/**
 * 执行一次工具调用。
 * @param {{id?:string, name:string, arguments:string|object}} call
 * @param {{workdir?:string, allowCommand:boolean, onLog?:Function,
 *   sandboxExecutor?:{enabled:boolean, run:Function},
 *   schedulerExecutor?:{run:Function},
 *   allowPrivateNetwork?:boolean}} context
 *   - v3.22.0：context.sandboxExecutor 存在且 enabled 时，文件/命令工具走 NAS Docker 沙箱执行；
 *     workdir 校验跳过（工作目录固定为容器内 /workspace，由沙箱工作卷挂载）。
 *   - v3.50.0：context.schedulerExecutor.run(args) 主进程定时任务调度器执行器（schedule_task；
 *     单聊/群聊两链都注入）；context.allowPrivateNetwork=false 时 http_request 拒绝内网地址
 *     （默认放行=NAS 场景刚需，settings.cloudHttpAllowPrivate 全局开关）。
 * @returns {Promise<string>} 回填给 API 的工具结果文本
 */
async function executeToolCall(call, context) {
  let args = call.arguments;
  if (typeof args === "string") {
    const raw = args.trim();
    try { args = raw ? JSON.parse(raw) : {}; } catch {
      throw new Error(`工具参数不是合法 JSON：${raw.slice(0, 120)}`);
    }
  }
  args = args || {};
  const name = String(call.name || "");
  context?.onLog?.("cloud_tool_call", { name, arguments: JSON.stringify(args).slice(0, 300) });

  // ── v3.54.0 审批闸（「真正做到高危审批/按需审批」——v3.25.1 语义定位至今补执行端）：
  // run_command 执行前过 context.approvalGate（main.cjs 注入，SSH/本机 CLI 链不注入=bypass 语义不变）；
  // 拒绝不 throw（防断工具循环），返回「未获得执行权限」让模型自行改道 ──
  if (name === "run_command" && context?.approvalGate) {
    const gated = await context.approvalGate({ name, args });
    if (!gated || gated.allow === false) {
      const denyText = `未获得执行权限：${(gated && gated.message) || "用户在审批中拒绝了本次命令执行。"}`;
      context?.onLog?.("cloud_tool_denied", { name, command: String(args?.command || "").slice(0, 200) });
      return denyText;
    }
  }

  // ── v3.62.0 技能级审批策略（Harness 设计案 s3）：激活技能声明 deny 的绑定工具执行即拒。
  // 只做收窄加强（deny=技能激活期禁用），auto 同 ask 等效（不压 run_command 审批闸与 MCP
  // 确认卡——Harness 红线：任何方向不绕「完全权限需确认」铁闸，见设计案不做清单）。
  if (context?.skillApprovalFor) {
    const verdict = context.skillApprovalFor(name);
    if (verdict === "deny") {
      context?.onLog?.("cloud_tool_denied", { name, via: "skill-policy-deny" });
      return `未执行：工具「${name}」已被当前激活技能声明为禁用（技能级最小权限生效中）。如确需使用，请先输出 \`\`\`skill_off 取消相关技能激活，或请用户调整该技能的审批策略。`;
    }
    // "ask" 与 "auto" 均放行到后续原生闸（run_command gate / MCP confirm 各自负责）
  }

  // ── v3.57.0 对话元数据工具（与工作目录/沙箱无关——公共区分派，单聊/群聊/沙箱形态均可达） ──
  if (name === "rename_conversation") {
    if (!context?.renameConversation) throw new Error("该环境未注入改名能力（SSH/本机 CLI 直连不支持 AI 改名，请在历史面板手动改）。");
    if (!context?.conversationId) throw new Error("当前上下文没有绑定对话，无法改名。");
    const title = String(args?.title || "").replace(/\s+/g, " ").trim().slice(0, 80);
    if (!title) throw new Error("新的对话名称不能为空。");
    const renamed = context.renameConversation(context.conversationId, title);
    return JSON.stringify({ ok: true, title: renamed?.title || title });
  }

  // ── v3.22.0 沙箱分支：NAS Docker exec 通道（main.cjs 注入 sandboxExecutor） ──
  if (context?.sandboxExecutor?.enabled) {
    const executor = { run: context.sandboxExecutor.run };
    switch (name) {
      case "read_file": return sandboxReadFile(executor, args);
      case "write_file": return sandboxWriteFile(executor, args);
      case "edit_file": return sandboxEditFile(executor, args); // v3.64.0 精确替换（容器内 node，同一 /workspace 世界）
      case "list_directory": return sandboxListDirectory(executor, args);
      case "search_files": return sandboxSearchFile(executor, args); // v3.50.0：容器内 grep，与文件工具同一 /workspace 世界
      case "web_fetch": return toolWebFetch(args); // 容器默认断网，抓网仍由 ACP 本机承担
      case "web_search": return toolWebSearch(args, context); // 容器默认断网，搜索同走 ACP 本机
      case "http_request": return toolHttpRequest(args, context); // 容器默认断网，REST 同走 ACP 本机（可触内网=NAS 场景刚需）
      case "schedule_task": return context?.schedulerExecutor?.run(args) ?? Promise.reject(new Error("定时任务能力未就绪（调度器未注入）。"));
      case "image_process": return Promise.reject(new Error("图片处理仅支持本机模式（sharp 引擎在本机，沙箱容器暂不支持）。用本机模式切回工作目录后再试。"));
      case "browser_control": // v3.52.0：浏览器窗口是 ACP 本机能力，与沙箱无关（截图等落盘走 ACP 本机工作目录，executor 内部持有）
        if (!context?.browserExecutor?.run) throw new Error("浏览器操作能力未就绪。");
        return context.browserExecutor.run(args);
      case "knowledge_search": // v3.53.0：知识库是 ACP 本机能力（主进程检索），与沙箱无关；只读不落盘
        if (!context?.knowledgeSearch?.run) throw new Error("知识库检索能力未就绪。");
        return context.knowledgeSearch.run(args);
      case "desktop_control": // v3.53.0：桌面控制是 ACP 本机能力（robotjs），沙箱容器无桌面——仅本机开启时注册
        if (!context?.desktopExecutor?.run) throw new Error("桌面控制能力未就绪或未开启。");
        return context.desktopExecutor.run(args);
      case "run_command": // v3.53.0（沙箱命令走 docker exec sh -c；case 体曾被本轮 Edit 事故吞为 fall-through——回归测试抓回补上）
        if (!context?.allowCommand) throw new Error("命令执行未开启。请在设置中开启「允许执行命令」（有安全风险）。");
        return sandboxRunCommand(context.sandboxExecutor, args);
      default:
        throw new Error(`未知工具：${name}`);
    }
  }

  // ── 一期本机分支（兼容回退：未启用沙箱时行为不变） ──
  const workdir = validatedWorkingDirectory(context?.workdir);
  if (!workdir) throw new Error("未配置云端模式工作目录，请先在设置中填写。");
  switch (name) {
    case "read_file": return toolReadFile(args, workdir);
    case "write_file": return toolWriteFile(args, workdir);
    case "edit_file": return toolEditFile(args, workdir); // v3.64.0 精确替换式编辑
    case "list_directory": return toolListDirectory(args, workdir);
    case "search_files": return toolSearchFiles(args, workdir); // v3.50.0
    case "web_fetch": return toolWebFetch(args);
    case "web_search": return toolWebSearch(args, context); // v3.50.0 / v3.52.0 key 源+相关性校验（context.searchKey/searchProvider 由 main.cjs 注入）
    case "http_request": return toolHttpRequest(args, context); // v3.50.0（context.allowPrivateNetwork 由 main.cjs 注入）
    case "schedule_task": // v3.50.0（调度器是 ACP 本机能力，与沙箱无关——两分支同路）
      if (!context?.schedulerExecutor?.run) throw new Error("定时任务能力未就绪（调度器未注入）。");
      return context.schedulerExecutor.run(args);
    case "image_process": return toolImageProcess(args, workdir); // v3.52.0（仅本机模式）
    case "browser_control": // v3.52.0（浏览器窗口是 ACP 本机能力，与沙箱无关——两分支同路；workdir 由 main.cjs 注入端闭包持有）
      if (!context?.browserExecutor?.run) throw new Error("浏览器操作能力未就绪。");
      return context.browserExecutor.run(args);
    case "knowledge_search": // v3.53.0（知识库是 ACP 本机能力，与沙箱无关——两分支同路）
      if (!context?.knowledgeSearch?.run) throw new Error("知识库检索能力未就绪。");
      return context.knowledgeSearch.run(args);
    case "desktop_control": // v3.53.0（桌面控制是 ACP 本机能力——仅本机开启时注册；写类动作 desktop-agent 内再过授权）
      if (!context?.desktopExecutor?.run) throw new Error("桌面控制能力未就绪或未开启。");
      return context.desktopExecutor.run(args);
    case "run_command":
      if (!context?.allowCommand) throw new Error("命令执行未开启。请在设置中开启「允许执行命令」（有安全风险）。");
      return toolRunCommand(args, workdir);
    default:
      throw new Error(`未知工具：${name}`);
  }
}

module.exports = {
  detectPowerShellSyntax,
  MAX_FILE_BYTES,
  MAX_OUTPUT_CHARS,
  MAX_TOOL_ROUNDS,
  SANDBOX_CONTAINER,
  SANDBOX_WORKDIR,
  ASK_USER_HINT,
  SAVE_SKILL_HINT,
  SKILL_USE_HINT,
  SEARCH_MAX_HITS,
  SEARCH_MAX_FILES,
  SEARCH_SOURCES,
  collectCandidateFiles,
  createAskUserRegistry,
  TASK_TREE_HINT,
  normalizeAskOption,
  ASK_USER_TIMEOUT,
  ASK_USER_STOPPED,
  executeToolCall,
  resolveInsideWorkdir,
  resolveInsideWorkdirPosix,
  globToRegExp,
  isPrivateHost,
  toAnthropicTools,
  toolDefinitions,
  toolEditFile,
  truncateOutput
};