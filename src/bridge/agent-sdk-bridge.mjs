import { randomUUID } from "node:crypto";
import readline from "node:readline";
import { query } from "@anthropic-ai/claude-agent-sdk";
// v3.53.0 桥面工具注入（in-process MCP）：12 件 ACP 工具以 acptools server 挂进桥面，全转发主进程
import { createBridgeToolsServer } from "./bridge-tools.mjs";

const PROTOCOL_VERSION = 1; // v3.53.0 协议 v2 增量消息（acp_tool_call/Result）不升版本号——旧端收到未知 type 自行忽略
const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const permissions = new Map();
let startConfig;
let activeQuery;
let interruptPending = false;
let turnDelivered = false;
let forceCloseTimer;
// v3.53.0 桥面工具（in-process acptools server + 挂起调用结算）
let bridgeToolsRuntime = null;

const FORCE_CLOSE_AFTER_INTERRUPT_MS = 1_500;

class MessageQueue {
  #items = [];
  #waiters = [];
  #closed = false;

  push(value) {
    if (this.#closed) return false;
    const waiter = this.#waiters.shift();
    if (waiter) waiter({ value, done: false });
    else this.#items.push(value);
    return true;
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    while (this.#waiters.length) this.#waiters.shift()({ value: undefined, done: true });
  }

  async next() {
    if (this.#items.length) return { value: this.#items.shift(), done: false };
    if (this.#closed) return { value: undefined, done: true };
    return new Promise((resolve) => this.#waiters.push(resolve));
  }

  [Symbol.asyncIterator]() { return this; }
}

const messages = new MessageQueue();

function emit(value) {
  process.stdout.write(JSON.stringify(value) + "\n");
}

function scheduleForceClose(reason, delayMs = FORCE_CLOSE_AFTER_INTERRUPT_MS) {
  if (!activeQuery) return;
  if (forceCloseTimer) clearTimeout(forceCloseTimer);
  forceCloseTimer = setTimeout(() => {
    forceCloseTimer = undefined;
    try {
      activeQuery?.close();
      emit({ type: "bridge_query_force_closed", protocolVersion: PROTOCOL_VERSION, reason });
    } catch (error) {
      emit({ type: "bridge_control_error", message: String(error?.message || error) });
    }
  }, delayMs);
  forceCloseTimer.unref?.();
}

function userMessage(text, priority) {
  const value = {
    type: "user",
    message: { role: "user", content: [{ type: "text", text: String(text || "") }] },
    parent_tool_use_id: null,
    shouldQuery: true,
    uuid: randomUUID(),
    timestamp: new Date().toISOString(),
    origin: { kind: "human" }
  };
  if (priority) value.priority = priority;
  return value;
}

function settlePermission(id, decision) {
  const pending = permissions.get(id);
  if (!pending) return;
  permissions.delete(id);
  pending.cleanup();
  if (decision === "allow") pending.resolve({ behavior: "allow", updatedInput: pending.input });
  else pending.resolve({ behavior: "deny", message: "用户拒绝了此工具操作。" });
}

function requestPermission(toolName, toolInput, context) {
  const id = randomUUID();
  emit({ type: "bridge_permission_request", protocolVersion: PROTOCOL_VERSION, id, toolName, input: toolInput });
  return new Promise((resolve) => {
    const abort = () => settlePermission(id, "deny");
    context?.signal?.addEventListener("abort", abort, { once: true });
    permissions.set(id, {
      input: toolInput,
      resolve,
      cleanup: () => context?.signal?.removeEventListener("abort", abort)
    });
  });
}

async function handleControl(value) {
  if (!value || typeof value !== "object") return;
  if (value.type === "start" && !startConfig) {
    startConfig = value;
    return;
  }
  if (value.type === "follow_up") {
    const text = String(value.message || "").trim();
    if (!text || !messages.push(userMessage(text, "next"))) {
      emit({ type: "bridge_follow_up_rejected", protocolVersion: PROTOCOL_VERSION, id: String(value.id || "") });
      return;
    }
    // v3.49.5 群聊桥修复⑤配套：follow_up 接受即开启新一轮，旧一轮的「result 已交付」
    // 语义就此失效——不复位的话，下一轮流中 CLI 真 fatal（start 后没到 result 就崩）
    // 会被 turnDelivered 分支误吞成「已完成的回合」，客户端永远看不到失败原因。
    turnDelivered = false;
    emit({ type: "bridge_follow_up_received", protocolVersion: PROTOCOL_VERSION, id: String(value.id || "") });
    return;
  }
  if (value.type === "close_input") {
    messages.close();
    if (interruptPending) scheduleForceClose("interrupt-input-closed");
    return;
  }
  if (value.type === "permission_result") {
    settlePermission(String(value.id || ""), value.decision === "allow" ? "allow" : "deny");
    return;
  }
  if (value.type === "acp_tool_result") { // v3.53.0 桥面工具结果回写（主进程 executeToolCall 真跑后）
    if (!bridgeToolsRuntime?.settle(value)) {
      emit({ type: "bridge_protocol_error", message: `acp_tool_result 无匹配挂起调用：${String(value?.id || "")}` });
    }
    return;
  }
  if (value.type === "interrupt") {
    interruptPending = true;
    emit({ type: "bridge_interrupt_received", protocolVersion: PROTOCOL_VERSION });
    if (activeQuery) {
      scheduleForceClose("interrupt-timeout");
      await activeQuery.interrupt();
    }
  }
}

input.on("line", (line) => {
  let value;
  try { value = JSON.parse(line); }
  catch {
    emit({ type: "bridge_protocol_error", message: "无法解析客户端控制消息。" });
    return;
  }
  handleControl(value).catch((error) => emit({ type: "bridge_control_error", message: String(error?.message || error) }));
});

input.on("close", () => messages.close());

async function waitForStart() {
  if (startConfig) return startConfig;
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(poll);
      callback(value);
    };
    const timer = setTimeout(() => finish(reject, new Error("等待客户端启动消息超时。")), 15_000);
    const poll = setInterval(() => { if (startConfig) finish(resolve, startConfig); }, 25);
  });
}

/**
 * 清理模型名 — 移除上下文窗口标记等非标准后缀。
 * 例如: "glm-5.1:cloud[1m]" → "glm-5.1:cloud"
 *       "deepseek-chat[128k]" → "deepseek-chat"
 *       "claude-sonnet-4-20250514" → "claude-sonnet-4-20250514"（不变）
 */
function sanitizeModelName(model) {
  if (typeof model !== "string") return model;
  // 移除 [xxx] 后缀（上下文窗口标记）
  return model.replace(/\[[^\]]*\]$/g, "").trim() || model;
}

/**
 * 已知 Claude 模型 ID 前缀。
 * 用于判断用户指定的模型是否是 Claude 原生模型。
 * 如果不是，则需要注入 modelOverrides 确保 Claude Code 内部路径正常工作。
 */
const CLAUDE_MODEL_PREFIXES = ["claude-", "anthropic-"];

/**
 * Claude Code 内部可能使用的模型 ID。
 * 当用户使用非 Claude 模型时，这些 ID 需要通过 modelOverrides 映射到用户的模型，
 * 以确保标题生成（Haiku 路径）、子代理调用等内部操作使用正确的模型名。
 *
 * 覆盖范围：
 * - 当前代（2025）：claude-haiku-4-5, claude-sonnet-4-*, claude-opus-4-*
 * - 上一代（2024）：claude-3-5-haiku, claude-3-5-sonnet, claude-3-opus, claude-3-haiku
 */
const CLAUDE_INTERNAL_MODEL_IDS = [
  // 当前代（2025）
  "claude-haiku-4-5",
  "claude-sonnet-4-20250514",
  "claude-sonnet-4-5",
  "claude-opus-4-20250514",
  "claude-opus-4-5",
  // 上一代（2024）
  "claude-3-5-haiku-20241022",
  "claude-3-5-sonnet-20241022",
  "claude-3-opus-20240229",
  "claude-3-haiku-20240307",
  "claude-3-5-sonnet-20240620",
];

/**
 * 判断模型名是否为 Claude 原生模型。
 * 如果是，则不需要 modelOverrides；如果不是，则需要映射。
 */
function isClaudeModel(model) {
  if (typeof model !== "string" || !model.trim()) return true; // 空或非字符串视为 Claude（不覆盖）
  const lower = model.toLowerCase().trim();
  return CLAUDE_MODEL_PREFIXES.some(prefix => lower.startsWith(prefix));
}

/**
 * 构建模型覆盖映射。
 * 将所有 Claude 内部模型 ID 映射到用户指定的模型，确保 Claude Code 的
 * 标题生成、子代理等内部路径使用正确的模型名。
 *
 * @param {string} userModel - 用户指定的模型名（已清理后缀）
 * @returns {Object} modelOverrides 映射对象
 */
function buildModelOverrides(userModel) {
  const overrides = {};
  for (const claudeId of CLAUDE_INTERNAL_MODEL_IDS) {
    overrides[claudeId] = userModel;
  }
  return overrides;
}

async function main() {
  const start = await waitForStart();
  const automatic = Boolean(start.automatic);
  const options = {
    cwd: String(start.workingDirectory || process.env.HOME || process.cwd()),
    pathToClaudeCodeExecutable: String(start.claudePath || ""),
    resume: start.sessionId ? String(start.sessionId) : undefined,
    permissionMode: automatic ? "bypassPermissions" : "default",
    allowDangerouslySkipPermissions: automatic,
    includePartialMessages: true,
    maxTurns: 20,
    settingSources: ["user", "project", "local"]
  };
  if (!automatic) options.canUseTool = requestPermission;

  // ── v3.53.0 桥面工具注入（in-process MCP）：主进程显式 bridgeTools:true 才挂——旧客户端不发该
  // 字段（默认不挂，桥照旧走 CLI 原生工具）；旧桥收 bridgeTools 字段同样忽略（零破坏）。
  // 工具面 12 件全转发：handler 只 emit {type:"acp_tool_call"} 等主进程结果（settle），真跑在主进程。
  if (start.bridgeTools === true) {
    try {
      bridgeToolsRuntime = createBridgeToolsServer({ emit, timeoutMs: Number(start.bridgeToolTimeoutMs) });
      options.mcpServers = { acptools: bridgeToolsRuntime.server };
      options.allowedTools = ["mcp__acptools__*"];
      emit({ type: "bridge_tools_attached", protocolVersion: PROTOCOL_VERSION, tools: 12 });
    } catch (error) {
      bridgeToolsRuntime = null;
      emit({ type: "bridge_tools_attach_failed", protocolVersion: PROTOCOL_VERSION, message: String(error?.message || error) });
    }
  }

  // ── Pro 扩展参数映射 ──
  if (start.maxTokens && Number.isFinite(Number(start.maxTokens))) {
    options.maxTokens = Number(start.maxTokens);
  }
  if (start.thinkingLevel && ["none", "low", "medium", "high"].includes(start.thinkingLevel)) {
    options.thinkingLevel = start.thinkingLevel;
  }
  const hallucinationMap = { strict: { temperature: 0.3, topP: 0.85 }, standard: { temperature: 0.7, topP: 0.95 }, creative: { temperature: 0.9, topP: 0.98 } };
  const hallucination = hallucinationMap[start.hallucinationControl] || hallucinationMap.standard;
  options.temperature = hallucination.temperature;
  options.topP = hallucination.topP;
  const energyMap = { quality: 200, balanced: 20, economy: 8 };
  if (start.energyPriority && energyMap[start.energyPriority]) {
    options.maxTurns = energyMap[start.energyPriority];
  }
  if (start.systemPrompt && String(start.systemPrompt).trim()) {
    options.systemPrompt = String(start.systemPrompt).trim();
  }

  // ── 模型名全兼容处理 ──
  // 所有模型名都直接传给 Claude Code CLI，不做白名单限制。
  // 清理模型名中的非标准后缀（如 [1m]、[128k] 上下文窗口标记），
  // 这些后缀会导致 Claude Code 报 unrecognized_model 错误。
  // 非Claude模型自动注入 modelOverrides，确保内部路径（标题生成/子代理等）
  // 使用正确的模型名，无需手动修改 settings.json。
  if (start.modelConfig && typeof start.modelConfig === "object") {
    const modelConfig = { ...start.modelConfig };
    if (modelConfig.model && typeof modelConfig.model === "string") {
      const originalModel = modelConfig.model;
      modelConfig.model = sanitizeModelName(modelConfig.model);
      if (originalModel !== modelConfig.model) {
        emit({ type: "bridge_model_sanitized", protocolVersion: PROTOCOL_VERSION, originalModel, sanitizedModel: modelConfig.model });
      }
      // 非Claude模型：自动注入 modelOverrides
      // 将所有 Claude 内部模型 ID 映射到用户模型，
      // 解决标题生成（Haiku路径）等内部操作的 unrecognized_model 错误。
      if (!isClaudeModel(modelConfig.model)) {
        const overrides = buildModelOverrides(modelConfig.model);
        options.settings = {
          ...(options.settings && typeof options.settings === "object" ? options.settings : {}),
          modelOverrides: overrides,
        };
        emit({ type: "bridge_model_overrides_applied", protocolVersion: PROTOCOL_VERSION, model: modelConfig.model, overrideTargets: Object.keys(overrides) });
      }
    }
    Object.assign(options, modelConfig);
  }

  emit({ type: "bridge_ready", protocolVersion: PROTOCOL_VERSION, mode: "streaming-input" });
  messages.push(userMessage(String(start.prompt || "")));
  activeQuery = query({ prompt: messages, options });
  if (interruptPending) await activeQuery.interrupt();

  try {
    for await (const message of activeQuery) {
      emit(message);
      if (message?.type === "result") {
        turnDelivered = true;
        emit({ type: "bridge_turn_complete", protocolVersion: PROTOCOL_VERSION });
      }
    }
  } catch (error) {
    // v3.49.4 群聊桥修复②：打断收口。实测（2026-12-03）CLI 2.1.309 收到 interrupt 后
    // 退出码恒为 1，SDK 0.3.x 的 getProcessExitError 无法区分「打断」与「真崩」，会把
    // 迭代流抛出 fatal（process exited with code 1），旧逻辑随即 main().catch →
    // stderr 写「Agent SDK bridge failed」+ exit 1 → 客户端把打断回合渲染成报错。
    // 打断属于用户主动收口：发 bridge_interrupt_closed 通知客户端按取消语义收尾，
    // 进程以 0 退出，不再制造假 fatal。
    if (interruptPending) {
      emit({ type: "bridge_interrupt_closed", protocolVersion: PROTOCOL_VERSION });
    } else if (turnDelivered) {
      // v3.49.5 群聊桥修复⑤：有产出收口。实证（2026-12-04，99 现场会话 851d39fd + /tmp 对照）：
      // result 完整交付后（receivedTextLength>0、cancelled=false），CLI 进程收尾时仍可能以
      // exit 1 退场——间歇性（正常轮 exit 0 无 close 日志；异常轮才写 claude_command_close）。
      // 对照实验：干净环境（无 MCP）单轮/resume 均 exit 0；现场 CLI 挂 stdio MCP 子进程
      // （tavily-mcp-fork，~/.claude.json 全局 mcpServers），EOF 收尾多走 MCP 清理路径。
      // SDK 0.3.x readMessages 流末尾 waitForExit() 对非零退出码抛 getProcessExitError，
      // 旧逻辑 rethrow → main().catch 写「Agent SDK bridge failed」→ ACP 把已完成的
      // 回合渲染成 fatal 报错（「先正常输出后报错」的远古 bug）。result 已交付=回合实质
      // 完成：发完成确认事件（带退出异常摘要，客户端按成功收口），进程 exit 0。
      emit({ type: "bridge_turn_complete_confirmed", protocolVersion: PROTOCOL_VERSION, exitNote: String(error?.message || error).slice(0, 300) });
    } else {
      throw error;
    }
  } finally {
    if (forceCloseTimer) clearTimeout(forceCloseTimer);
    messages.close();
    for (const id of [...permissions.keys()]) settlePermission(id, "deny");
    // v3.53.0：回合收尾时挂起中的桥面工具调用全部按中断结算（防 Promise 悬空泄漏）
    bridgeToolsRuntime?.abandonPending?.();
    // 仅在 interrupt pending 时 force close，正常结束不需要
    if (interruptPending) activeQuery?.close();
    input.close();
  }
}

main().catch((error) => {
  // v3.49.4 群聊桥修复②：打断路径的迟到异常（force-close 后迭代器残留抛错等）
  // 同样按用户取消收口——exit 0，不写 bridge failed stderr。
  if (interruptPending) {
    process.stdout.write(JSON.stringify({ type: "bridge_interrupt_closed", protocolVersion: PROTOCOL_VERSION }) + "\n");
    return;
  }
  // v3.49.5 群聊桥修复⑤对称收口：finally 段的迟到异常（result 已交付后清理链抛错）
  // 与迭代 catch 的 turnDelivered 分支同语义——回合实质完成，按成功收口 exit 0，
  // 不把已完成回合标成 fatal。经此处的 confirmed 不会与迭代 catch 重复
  // （迭代 catch 收口分支不 rethrow，rethrow 的必然是 turnDelivered=false 的真 fatal）。
  if (turnDelivered) {
    process.stdout.write(JSON.stringify({
      type: "bridge_turn_complete_confirmed",
      protocolVersion: PROTOCOL_VERSION,
      exitNote: String(error?.message || error).slice(0, 300)
    }) + "\n");
    return;
  }
  process.stderr.write(`Agent SDK bridge failed: ${String(error?.stack || error)}\n`);
  process.exitCode = 1;
});