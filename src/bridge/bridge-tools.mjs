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

/** 12 件桥面工具定义（zod raw shape）。字段与主进程 cloud-tools.cjs OpenAI 定义保持同义。 */
function buildToolDefinitions() {
  const text = (d) => z.string().describe(d);
  return [
    {
      name: "read_file",
      description: "读取工作目录内一个文本文件的内容（≤512KB；二进制会被拒绝）。",
      schema: { path: text("文件相对路径（工作目录内）"), max_chars: z.number().int().optional().describe("最大返回字符数（默认 200000）") }
    },
    {
      name: "write_file",
      description: "在工作目录内写入一个文本文件（整文件覆盖写；路径须在工作目录内）。",
      schema: { path: text("文件相对路径"), content: text("要写入的完整内容") }
    },
    {
      name: "list_directory",
      description: "列出工作目录内一个目录的条目（名称/类型/大小）。",
      schema: { path: text("目录相对路径（空=工作目录根）").optional() }
    },
    {
      name: "web_fetch",
      description: "抓取一个网页/接口并返回正文文本（静态抓取，带 UA；JS 重页面建议 browser_control）。",
      schema: { url: text("完整网址（http/https）"), max_chars: z.number().int().optional().describe("最大返回字符数") }
    },
    {
      name: "search_files",
      description: "在工作目录内按关键词递归搜索文本文件（grep，返回匹配行与文件）。",
      schema: { query: text("搜索关键词（正则或字面）"), pattern: text("文件名 glob 限制，如 *.md").optional() }
    },
    {
      name: "web_search",
      description: "联网搜索（免费聚合链或用户配置的 Key 服务），返回标题/摘要/链接列表。",
      schema: { query: text("搜索问题"), count: z.number().int().optional().describe("返回条数（默认 6）") }
    },
    {
      name: "http_request",
      description: "发起一次 HTTP 请求并返回状态与响应体（可访问用户内网=http_request 的 NAS 场景刚需）。",
      schema: {
        url: text("完整网址（http/https）"),
        method: text("GET/POST/PUT/DELETE（默认 GET）").optional(),
        headers: z.record(z.string(), z.string()).optional().describe("请求头键值对"),
        body: text("请求体文本（POST/PUT 时）").optional()
      }
    },
    {
      name: "schedule_task",
      description: "创建/列出/删除用户的定时任务（ACP 本机能力，与沙箱无关）。",
      schema: {
        op: text("create/list/delete（默认 create）").optional(),
        name: text("任务名（create/delete 必填）").optional(),
        schedule: text("间隔或每日时刻（如 every 30m / 09:00 daily）").optional(),
        message: text("到点发送给 AI 的消息").optional(),
        mode_id: text("工作模式 ID（可选）").optional(),
        id: text("任务 ID（delete 用）").optional()
      }
    },
    {
      name: "image_process",
      description: "处理工作目录内图片：缩放/裁剪/旋转/格式转换/元信息（sharp 引擎）。",
      schema: {
        op: text("info/resize/rotate/convert").optional(),
        path: text("图片相对路径"),
        width: z.number().int().optional(),
        height: z.number().int().optional(),
        degrees: z.number().optional().describe("rotate 角度"),
        format: text("convert 目标格式（png/jpeg/webp/avif）").optional(),
        path_out: text("输出文件名（默认 <名>-<op>.<ext>）").optional()
      }
    },
    {
      name: "browser_control",
      description: "操作 ACP 内置隐藏浏览器：打开网页/读取结构/执行 JS/截图/点按/填表（登录态独立持久）。",
      schema: {
        action: text("open/snapshot/eval/screenshot/click/type/close"),
        url: text("open 的完整网址").optional(),
        selector: text("click/type 的 CSS 选择器").optional(),
        text: text("type 填入的文本").optional(),
        script: text("eval 的 JS 表达式（页面上下文，≤32KB）").optional(),
        path: text("screenshot 保存路径（工作目录内）").optional(),
        wait_ms: z.number().int().optional().describe("open 后额外等待毫秒（默认 800）")
      }
    },
    {
      name: "knowledge_search",
      description: "在 ACP 内置知识库（用户资料库）中检索相关片段与出处。没有命中的内容不要编造。",
      schema: {
        query: text("检索问题或关键词"),
        k: z.number().int().optional().describe("返回条数（默认 6，上限 20）")
      }
    },
    {
      name: "desktop_control",
      description: "在用户桌面执行有限键鼠操作：截屏/点击（坐标）/输入/按键/滚动。写类动作需用户桌面级授权（首次弹窗）。禁系统键。",
      schema: {
        action: text("screenshot/click/type_string/type_key/scroll"),
        x: z.number().int().optional().describe("click 横坐标（像素）"),
        y: z.number().int().optional().describe("click 纵坐标（像素）"),
        button: text("left/right/middle（默认 left）").optional(),
        double_click: z.boolean().optional(),
        text: text("type_string 内容（≤2000 字符）").optional(),
        key: text("type_key 按键名（如 enter/f5/a）").optional(),
        modifiers: z.array(z.string()).optional().describe("组合键（仅 control/shift/alt）"),
        dx: z.number().int().optional().describe("scroll 横向步数"),
        dy: z.number().int().optional().describe("scroll 纵向步数（正=向下）"),
        path: text("screenshot 保存文件名（工作目录内）").optional()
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
