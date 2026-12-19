"use strict";
// v3.53.0 桥面工具注入（in-process MCP）——把 ACP 工具面以 SDK MCP server 形态挂进桥链。
//
// 设计定案（ACAP 三期调研）：
//  - 桥零业务逻辑：12 件工具的 handler 一律 emit { type:"acp_tool_call", id, tool, args } 到 main
//    （经 SSH channel），主进程 executeToolCall 真跑后经 acp_tool_result 回写 settle。
//  - 工具集 = cloud-tools 正面 13 件 − ask_user − spawn_agent − run_command + 桥面新增 knowledge_search / desktop_control
//    = 12 件。ask_user/spawn_agent/run_command 不进桥面（桥端 AI 需要用户输入时写正文即可）。
//  - SDK 锁死 0.3.263 不升级（0.3.327 起版本破坏 per-agent mcpServers、0.3.333 改默认投递——不动）。
//  - zod 走 SDK 自带依赖（0.3.263 依赖 zod@^4，npm 安装时提升到 bridge/node_modules，无需额外声明）。
//
// 兼容性：acp_tool_call/Result 为协议 v2 增量消息（不升 PROTOCOL_VERSION）——旧 main 收到未知 type
// 会被既有 handleEvents 提取器忽略（零破坏）；旧桥收到 bridgeTools 字段同样忽略（零破坏）。

import { z } from "zod";
import { createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";

const TOOL_CALL_TIMEOUT_MS_DEFAULT = 120_000;

/** 12 件桥面工具定义（zod raw shape）。
 *  v3.53.3 自查修复（发现 B）：字段名/语义必须与主进程 cloud-tools.cjs toolDefinitions 契约逐字对齐
 *  （执行端 executeToolCall 只认契约字段名——v3.53.0 桥面 schema 四件自创字段（image_process 的
 *  path/op/degrees/path_out、search_files 的 query、schedule_task 的 op/schedule/message/id、
 *  web_search 的 count）全被执行端无视=桥链调用必炸或参数被吞；max_chars 等主进程不消费的
 *  虚参数一律删除。真跑在主进程，schema 只是桥端 AI 的取参契约——两端同源才闭环）。 */
export function buildToolDefinitions() {
  const text = (d) => z.string().describe(d);
  const int = (d) => z.number().int().optional().describe(d);
  return [
    {
      name: "read_file",
      description: "读取工作目录内文本文件的内容（最大 512KB，超出截断）。",
      schema: { path: text("工作目录内的相对路径（也接受工作目录内的绝对路径）") }
    },
    {
      name: "write_file",
      description: "在工作目录内创建或覆盖写入文本文件（自动创建父目录）。",
      schema: { path: text("工作目录内的相对路径"), content: text("要写入的完整文本内容") }
    },
    {
      name: "list_directory",
      description: "列出工作目录内某文件夹的内容（默认列出工作目录根）。",
      schema: { path: text("工作目录内的相对文件夹路径，缺省为工作目录根").optional() }
    },
    {
      name: "web_fetch",
      description: "抓取网页并转为纯文本（http/https，跟随重定向，最大 2MB）。JS 重页面建议改用 browser_control。",
      schema: { url: text("完整的 http/https URL") }
    },
    {
      name: "search_files",
      description: "在工作目录内按正则搜索文件内容（跨子目录递归，返回「文件:行号:行内容」命中清单）。不知道确切文件名/位置时先用它找到东西，再用 read_file 细读。",
      schema: {
        pattern: text("正则表达式（如 config|settings 或 TODO.*修复）"),
        path: text("搜索起点文件夹（工作目录内相对路径，缺省为工作目录根）").optional(),
        glob: text("文件名过滤通配（如 *.js、*.md；*=任意字符，? 单字符，** 跨层）").optional(),
        case_insensitive: z.boolean().optional().describe("忽略大小写（默认 false）"),
        max_results: int("命中行上限（默认 100，封顶 100）")
      }
    },
    {
      name: "web_search",
      description: "搜索网页并返回「标题/URL/摘要」清单（不知道确切网址时用）。仅当 web_search 失败时改用 web_fetch 直抓已知 URL。",
      schema: {
        query: text("搜索关键词（可含引号短语）"),
        max_results: int("结果条数上限（默认 8，封顶 15）")
      }
    },
    {
      name: "http_request",
      description: "对任意 http/https 端点发起 REST 请求（家内 NAS 服务/自建 API 的标准调用法）。返回状态码+响应头摘要+响应体（512KB 截断）。",
      schema: {
        url: text("完整 URL（含 http:// 或 https://）"),
        method: text("GET/POST/PUT/DELETE/PATCH/HEAD（默认 GET）").optional(),
        headers: z.record(z.string(), z.string()).optional().describe("请求头键值对（如 {\"Authorization\": \"Bearer xxx\"}）"),
        body: text("请求体文本（POST/PUT 时用；JSON 请求请把 Content-Type 写进 headers）").optional(),
        timeout_ms: int("超时毫秒数（默认 15000，上限 60000）")
      }
    },
    {
      name: "schedule_task",
      description: "创建或管理定时任务：到点后应用会把任务的 prompt 自动发送到绑定的会话让 AI 继续执行（如每天 8:00 巡检日志）。应用关机/退出时任务不会被执行，重新打开后从下一个到达点继续。",
      schema: {
        action: text("create / list / delete / toggle（默认 create）").optional(),
        name: text("任务名（如「每日日志巡检」；创建必填）").optional(),
        mode: text("every=每隔 N 分钟 / daily=每天固定时刻（创建必填）").optional(),
        interval_minutes: int("every 模式的间隔分钟数（≥1，≤1440）"),
        daily_time: text("daily 模式的时刻 HH:MM（24 小时制，如 08:30）").optional(),
        prompt: text("到点自动发送给 AI 的指令文本（创建必填，写清楚到点要做的事）").optional(),
        task_name: text("list/delete/toggle 时指定目标任务名或返回的 id").optional(),
        enabled: z.boolean().optional().describe("创建时是否立即启用（默认 true）")
      }
    },
    {
      name: "image_process",
      description: "处理工作目录内的图片文件：缩放(resize)/格式转换(convert)/旋转(rotate)/读取元数据(meta)（sharp 引擎，仅本机模式可用）。输出写回工作目录内的指定路径。",
      schema: {
        action: text("resize / convert / rotate / meta（省略时按是否带 format 自动判断：有 format 走 convert，否则 meta）").optional(),
        input: text("输入图片路径（工作目录内相对路径）"),
        output: text("输出图片路径（省略=输入同目录加 _processed 后缀）").optional(),
        width: int("resize 目标宽度（只给宽度则高度按比例）"),
        height: int("resize 目标高度"),
        fit: text("resize 适配：inside(不变形) / cover(裁切填满) / contain(留白填满)，默认 inside").optional(),
        angle: int("rotate 角度 0~359 顺时针（常用 90/180/270）"),
        format: text("convert 目标格式：jpeg / png / webp / avif / tiff").optional(),
        quality: int("输出质量 1~100（默认 80；仅 jpeg/webp/avif/tiff 生效）")
      }
    },
    {
      name: "browser_control",
      description: "操作 ACP 内置隐藏浏览器窗口：打开网页/读取结构/执行 JS/截图/点按元素/填表（登录态独立持久）。纯静态页面优先用 web_fetch（更轻）。",
      schema: {
        action: text("open(打开/导航) / snapshot(读页面结构文本) / eval(执行 JS 并返回结果) / screenshot(截图存盘) / click(点按 CSS 选择器) / type(填写输入框) / close(关闭窗口)"),
        url: text("open 时的完整网址（仅 http/https）").optional(),
        selector: text("click/type 的 CSS 选择器").optional(),
        text: text("type 要填入的文本").optional(),
        script: text("eval 要执行的 JS 表达式（在页面上下文，返回值须可序列化；上限 32KB）").optional(),
        path: text("screenshot 的保存路径（工作目录内相对路径，省略=browser-<时间戳>.png）").optional(),
        wait_ms: int("open 后额外等待毫秒数（默认 800，上限 15000；JS 重页面给大些）")
      }
    },
    {
      name: "knowledge_search",
      description: "在 ACP 内置知识库（用户资料库）中检索相关片段与出处。没有命中的内容不要编造。",
      schema: {
        query: text("检索问题或关键词"),
        k: int("返回条数（默认 6，上限 20）")
      }
    },
    {
      name: "desktop_control",
      description: "在用户桌面执行有限键鼠操作：截屏/点击（坐标）/输入/按键/滚动。写类动作需用户桌面级授权（首次弹窗）。禁系统键。",
      schema: {
        action: text("screenshot(截主屏存工作目录) / click(点按坐标) / type_string(输入文本) / type_key(按键) / scroll(滚轮)"),
        x: int("click 的屏幕横坐标（像素）"),
        y: int("click 的屏幕纵坐标（像素）"),
        button: text("click 的鼠标键：left（默认）/ right / middle").optional(),
        double_click: z.boolean().optional().describe("click 是否双击（默认 false）"),
        text: text("type_string 的输入内容（≤2000 字符；非 ASCII 受键盘布局限制）").optional(),
        key: text("type_key 的按键名（如 a / enter / f5 / escape；单个键，禁 win/meta 等系统键）").optional(),
        modifiers: z.array(z.string()).optional().describe("type_key 的组合键（仅 control/shift/alt，如 [\"control\",\"a\"]）"),
        dx: int("scroll 的横向步数（负=向左）"),
        dy: int("scroll 的纵向步数（正=向下，负=向上）"),
        path: text("screenshot 的保存文件名（工作目录内相对路径，省略=desktop-<时间戳>.png）").optional()
      }
    }
  ];
}

let callSeq = 0;

/**
 * 创建桥面 MCP server（in-process）。
 * @param {object} params
 * @param {(event: object) => void} params.emit - 桥的 stdout 出向 emit（经 SSH channel）
 * @returns {{ server: object, settle: (payload: object) => boolean, abandonPending: () => void }}
 */
export function createBridgeToolsServer({ emit, timeoutMs } = {}) {
  const pending = new Map(); // id -> { resolve, timer }
  const limit = Number.isFinite(Number(timeoutMs)) && timeoutMs > 0 ? Number(timeoutMs) : TOOL_CALL_TIMEOUT_MS_DEFAULT;

  const settle = (payload) => {
    const id = String(payload?.id || "");
    const entry = pending.get(id);
    if (!entry) return false;
    pending.delete(id);
    clearTimeout(entry.timer);
    const ok = payload?.ok !== false;
    const body = String(payload?.text ?? "");
    entry.resolve({
      content: [{ type: "text", text: body || (ok ? "OK" : "工具执行失败（无详情）。") }],
      isError: ok ? undefined : true
    });
    return true;
  };

  /** 回合收尾/进程清理：挂起中的调用全部按失败结算，防悬空 Promise 泄内存。 */
  const abandonPending = (note = "回合已结束") => {
    for (const [, entry] of pending) clearTimeout(entry.timer);
    for (const [id, entry] of pending) {
      entry.resolve({ content: [{ type: "text", text: `ACP 工具调用中断：${note}` }], isError: true });
    }
    pending.clear();
  };

  // SDK 0.3.263 实锤（sdk.mjs LYe）：tools 为数组、每项 {name, description, inputSchema: zodRawShape, handler}——
  // tool() helper 只是薄包装，本处直接构造同形态（等价）。
  const tools = buildToolDefinitions().map((def) => ({
    name: def.name,
    description: def.description,
    inputSchema: def.schema,
    handler: async (args) => {
      const id = `acp-${Date.now().toString(36)}-${(callSeq += 1)}`;
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          resolve({ content: [{ type: "text", text: `ACP 工具 ${def.name} 调用超时（${Math.round(limit / 1000)}s）。请缩小任务范围或稍后重试。` }], isError: true });
        }, limit);
        pending.set(id, { resolve, timer });
        try {
          emit({ type: "acp_tool_call", id, tool: def.name, args: args ?? {} });
        } catch (error) {
          clearTimeout(timer);
          pending.delete(id);
          resolve({ content: [{ type: "text", text: `ACP 工具调用发送失败：${String(error?.message || error)}` }], isError: true });
        }
      });
    }
  }));

  const server = createSdkMcpServer({ name: "acptools", version: "3.53.0", tools });
  return { server, settle, abandonPending };
}
