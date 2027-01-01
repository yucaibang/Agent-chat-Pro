"use strict";
/* ═══════════════════════════════════════════════════════════════════
 * mcp.cjs — MCP（Model Context Protocol）客户端管理器（v3.61.0）
 *
 * 规格（2027-01-01 用户令，竞品对标改进清单第一优先级①，方案 A 拍板）：
 *   基础标准 MCP：stdio + http 两传输；跑通 initialize / tools/list / tools/call
 *   调用流程；支持用户添加本地 MCP 服务（设置页）。全量扩展包、签名校验不做（挂账）。
 *
 * 工具名形态：mcp__<服务slug>__<工具名> —— 与 status-event-normalizer.mcpDisplayLabel
 *   预留显示链兼容（工具行两段式「服务 · 工具」显示）。
 *
 * 数据落盘：mcp-servers.json（dataDirectory 同位，0o600 原子写+损坏备份，对齐 agent-pool
 *   形态）。env（stdio）/ headers（http）可能含用户 token —— safeStorage 加密落盘（同
 *   agent-pool 密钥红线：加密不可用时拒绝保存）；列表 API 永不回传明文。
 *
 * 失败隔离：单个 MCP 服务连不上/超时 → 状态如实上报（error + 消息），不计入工具面、
 *   不炸主链（其余 17 件基础工具照常）。
 * ═══════════════════════════════════════════════════════════════════ */

const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const { randomUUID } = require("crypto");

const MCP_PROTOCOL_VERSION = "2025-06-18";
const MCP_CONNECT_TIMEOUT_MS = 15000;
const MCP_LIST_TIMEOUT_MS = 15000;
const MCP_CALL_TIMEOUT_MS = 300000;   // 工具执行允许长跑（与工具循环体量对齐）
const MCP_MAX_SERVERS = 32;
const MCP_MAX_TOOLS_PER_SERVER = 128;
const MCP_MAX_ARGS = 32;
const MCP_MAX_ARG_LEN = 1024;
const MCP_MAX_ENV_KEYS = 32;
const MCP_MAX_HEADER_KEYS = 16;
const MCP_MAX_DESC_LEN = 2000;
const MCP_STDERR_TAIL = 8 * 1024;
const MCP_JSONRPC = "2.0";

// ── 密文面（对齐 agent-pool encryptSecret/decryptSecret 同机制；cipher 可注入便于单测） ──

function defaultCipher() {
  // 惰性 require electron —— 单测环境（无 electron）可注入 cipher 不触发该分支
  // eslint-disable-next-line global-require
  const { safeStorage, app } = require("electron");
  return {
    encrypt(plain, label) {
      const text = String(plain || "").trim();
      if (!text) return "";
      if (!safeStorage.isEncryptionAvailable()) throw new Error(`${label}：系统加密不可用，无法安全保存，已拒绝。`);
      return safeStorage.encryptString(text).toString("base64");
    },
    decrypt(encoded, label) {
      const value = String(encoded || "").trim();
      if (!value) return "";
      if (!safeStorage.isEncryptionAvailable()) throw new Error(`${label}：系统加密不可用，无法解密。`);
      try {
        return safeStorage.decryptString(Buffer.from(value, "base64"));
      } catch {
        throw new Error(`${label}解密失败（密钥库可能迁移过系统），请重新填写。`);
      }
    },
    userData: () => app.getPath("userData")
  };
}

// ── 服务名与工具名清洗 ──

/** 服务名 → slug（小写、[a-z0-9_-]，禁止连续下划线——避免与前缀分隔符 `__` 歧义） */
function slugifyName(name) {
  return String(name || "").trim().toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 24);
}

/** 工具全名 → { slug, tool }；首个 `__` 分隔，不匹配前缀形态返回 null */
function parseToolName(fullName) {
  const text = String(fullName || "");
  if (!text.startsWith("mcp__")) return null;
  const rest = text.slice(5);
  const separator = rest.indexOf("__");
  if (separator < 0) return null;
  const slug = rest.slice(0, separator);
  const tool = rest.slice(separator + 2);
  if (!slug || !tool) return null;
  return { slug, tool };
}

/** 前端显示名（与 mcpDisplayLabel 同口径的两段式） */
function toolLabel(fullName) {
  const parsed = parseToolName(fullName);
  if (!parsed) return String(fullName || "");
  return `${parsed.slug} · ${parsed.tool}`;
}

// ── 配置归一 ──

/**
 * normalizeMcpServerInput(input, existing, cipher, { requireKeyFields })
 * - 新建（existing=null）：name/command 或 url 必填；环境/头加密
 * - 更新（existing 传入）：id/createdAt 保留；env/headers：undefined=保留旧、对象（含空 {}）=覆盖
 */
function normalizeMcpServerInput(input, existing, cipher) {
  const label = "MCP 服务";
  const nameRaw = String(input?.name || existing?.displayName || "").trim();
  const slugFromName = slugifyName(nameRaw || existing?.name || "");
  if (!slugFromName) throw new Error(`${label}名称必填（将转为小写字母/数字/短横线，2~24 字符）。`);
  const transport = input?.transport || existing?.transport;
  if (!["stdio", "http"].includes(transport)) throw new Error(`传输类型必须是 stdio 或 http（收到 ${String(transport || "空")}）。`);
  const maxServers = MCP_MAX_SERVERS;

  const out = {
    id: existing?.id || randomUUID(),
    name: slugFromName,
    displayName: nameRaw.slice(0, 48),
    transport,
    enabled: input?.enabled === undefined ? (existing?.enabled ?? true) : Boolean(input.enabled),
    confirm: input?.confirm === undefined ? (existing?.confirm ?? true) : Boolean(input.confirm),
    createdAt: existing?.createdAt || Date.now()
  };

  if (transport === "stdio") {
    const command = String(input?.command ?? existing?.command ?? "").trim();
    if (!command) throw new Error("stdio 服务的启动命令（command）必填，例如 npx -y <mcp-server>。");
    if (command.length > 256) throw new Error("command 过长（>256 字符）。");
    out.command = command;
    const rawArgs = input?.args ?? existing?.args;
    const args = Array.isArray(rawArgs) ? rawArgs.map((piece) => String(piece ?? "").trim()).filter(Boolean) : [];
    if (args.length > MCP_MAX_ARGS) throw new Error(`args 最多 ${MCP_MAX_ARGS} 段。`);
    for (const piece of args) {
      if (piece.length > MCP_MAX_ARG_LEN) throw new Error(`args 单段过长（>${MCP_MAX_ARG_LEN} 字符）。`);
    }
    out.args = args;
    const envPatch = input?.env;
    if (envPatch === undefined) {
      out.envEnc = existing?.envEnc || "";
    } else {
      const cleanEnv = cleanStringMap(envPatch, MCP_MAX_ENV_KEYS, "env");
      out.envEnc = Object.keys(cleanEnv).length ? cipher.encrypt(JSON.stringify(cleanEnv), `${label}「${slugFromName}」的环境变量`) : "";
    }
    out.url = "";
  } else {
    const url = String(input?.url ?? existing?.url ?? "").trim();
    if (!/^https?:\/\//i.test(url)) throw new Error("http 服务的 URL 必填且以 http/https 开头。");
    if (url.length > 512) throw new Error("URL 过长（>512 字符）。");
    out.url = url;
    const headersPatch = input?.headers;
    if (headersPatch === undefined) {
      out.headersEnc = existing?.headersEnc || "";
    } else {
      const cleanHeaders = cleanStringMap(headersPatch, MCP_MAX_HEADER_KEYS, "headers");
      out.headersEnc = Object.keys(cleanHeaders).length ? cipher.encrypt(JSON.stringify(cleanHeaders), `${label}「${slugFromName}」的请求头`) : "";
    }
    out.command = "";
    out.args = [];
    out.envEnc = "";
  }

  if (existing) {
    out.id = existing.id;
    out.createdAt = existing.createdAt || out.createdAt;
  }
  return { server: out, maxServers };
}

/** 键值对清洗（键名 trim 非空、值字符串化；上限外丢键不计——超出即抛错交给调用方口径统一） */
function cleanStringMap(input, maxKeys, label) {
  const out = {};
  if (!input || typeof input !== "object") return out;
  const entries = Object.entries(input).filter(([key, value]) => String(key).trim() && value !== undefined && value !== null);
  if (maxKeys && entries.length > maxKeys) throw new Error(`${label} 键数超过上限 ${maxKeys}。`);
  for (const [key, value] of entries) out[String(key).trim()] = String(value);
  return out;
}

/** 环境键数探针（解密计数，失败按 0 计——列表探针永不因密文问题炸链） */
function rawKeyProbe(enc, cipher) {
  if (!enc) return {};
  try {
    return JSON.parse(cipher.decrypt(enc, "MCP 环境变量") || "{}") || {};
  } catch {
    return {};
  }
}

// ── 传输层 ──

/** stdio 会话：子进程 + 行分隔 JSON-RPC 帧 + 悬等 pending 表 */
function openStdioSession(server, decryptedEnv) {
  const child = spawn(server.command, server.args || [], {
    shell: false,           // 参数数组直传，不走 shell —— 防注入红线
    env: { ...process.env, ...decryptedEnv },
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"]
  });
  const session = {
    kind: "stdio", server, child,
    pending: new Map(), nextId: 1,
    protocolVersion: "", sessionId: "",
    stderrTail: "", state: "connected", closed: false
  };
  let buf = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buf += chunk;
    let newline = buf.indexOf("\n");
    while (newline >= 0) {
      const line = buf.slice(0, newline).trim();
      buf = buf.slice(newline + 1);
      if (line) handleInboundMessage(session, line);
      newline = buf.indexOf("\n");
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    session.stderrTail = (session.stderrTail + chunk).slice(-MCP_STDERR_TAIL);
  });
  child.on("error", (error) => {
    session.state = "dead";
    rejectAllPending(session, new Error(`MCP 服务进程异常：${error.message}`));
  });
  child.on("exit", (code) => {
    session.state = session.state === "dead" ? "dead" : `exited:${code ?? "sig"}`;
    rejectAllPending(session, new Error(`MCP 服务进程已退出（code=${code ?? "sig"}）${session.stderrTail ? `；stderr 尾部：${session.stderrTail.slice(-300)}` : ""}`));
  });
  session.send = (message) => {
    if (session.closed || !child.stdin.writable) throw new Error("MCP 服务进程已不可写（可能已退出）。");
    child.stdin.write(`${JSON.stringify(message)}\n`);
  };
  session.close = () => {
    if (session.closed) return;
    session.closed = true;
    session.state = "closed";
    rejectAllPending(session, new Error("MCP 服务已停止。"));
    try { child.kill(); } catch {}
    // 3 秒兜底：SIGTERM 不动的进程升级 SIGKILL
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, 3000);
    timer.unref?.();
  };
  return session;
}

/** 通用入站消息分派（按 id 匹配 pending；通知/服务器主动请求忽略——基础版不做服务器反向调用） */
function handleInboundMessage(session, rawLine) {
  let message;
  try {
    message = JSON.parse(rawLine);
  } catch {
    return; // 非 JSON 行（如某些 stdio 包装器打印的日志）静默忽略
  }
  if (!message || typeof message !== "object") return;
  if (message.id === undefined || message.id === null) return;         // 通知，忽略
  const pending = session.pending.get(message.id);
  if (!pending) return;
  session.pending.delete(message.id);
  clearTimeout(pending.timer);
  if (message.error) {
    pending.reject(new Error(`MCP 服务返回错误（${message.error.code ?? "?"}）：${message.error.message || "无详情"}`));
  } else {
    pending.resolve(message.result);
  }
}

function rejectAllPending(session, error) {
  for (const pending of session.pending.values()) {
    clearTimeout(pending.timer);
    pending.reject(error);
  }
  session.pending.clear();
}

/** http 会话：Streamable HTTP（单 endpoint POST，响应 JSON 或 SSE 流均解析） */
function openHttpSession(server, decryptedHeaders) {
  const session = {
    kind: "http", server,
    headers: decryptedHeaders,
    pending: new Map(), nextId: 1,
    protocolVersion: "", sessionId: "",
    stderrTail: "", state: "connected", closed: false
  };
  session.send = message => session; // http 无常驻信道；真请求在 request() 里做
  session.close = () => { session.state = "closed"; session.closed = true; rejectAllPending(session, new Error("MCP 服务已停止。")); };
  return session;
}

function parseSseFrames(raw) {
  // SSE 帧：按空行分块，块内 data: 行拼接（多行 data 以 \n 相连）；非 data 行忽略
  const messages = [];
  for (const block of String(raw).split(/\r?\n\r?\n/)) {
    const dataLines = block.split(/\r?\n/).filter((line) => line.startsWith("data:"));
    if (!dataLines.length) continue;
    const payload = dataLines.map((line) => line.slice(5).replace(/^ /, "")).join("\n");
    try {
      messages.push(JSON.parse(payload));
    } catch { /* 半截帧忽略 */ }
  }
  return messages;
}

/** 从 SSE 流中取回匹配请求 id 的响应（服务器也可能插入无 id 通知——忽略） */
function pickSseResponse(raw, requestId) {
  for (const message of parseSseFrames(raw)) {
    if (message && String(message.id) === String(requestId)) return message;
  }
  return null;
}

// ── 管理器 ──

function createMcpManager({ dataDir, cipher } = {}) {
  const crypto = cipher || defaultCipher();
  const storagePath = dataDir
    ? path.join(dataDir, "mcp-servers.json")
    : path.join((crypto.userData ? crypto.userData() : "."), "mcp-servers.json");

  const servers = [];                  // 配置（env/headers 只存密文）
  const sessions = new Map();          // id → 会话（stdio/http）
  const toolsCache = new Map();        // id → [{name,description,inputSchema}]
  const statusCache = new Map();       // id → { status:"connected"|"error"|"disabled", error, toolCount, connectedAt }

  function load() {
    try {
      const value = JSON.parse(fs.readFileSync(storagePath, "utf8"));
      const list = Array.isArray(value?.servers) ? value.servers : [];
      for (const raw of list.slice(0, MCP_MAX_SERVERS)) {
        try {
          servers.push(normalizeMcpServerInput({}, { ...raw }, crypto).server);
        } catch { /* 单条坏数据跳过，不炸整体 */ }
      }
    } catch (error) {
      if (error.code !== "ENOENT") {
        const backup = `${storagePath}.corrupt-${new Date().toISOString().replace(/[:.]/g, "-")}.bak`;
        try { fs.renameSync(storagePath, backup); } catch { /* 备份失败不阻断 */ }
      }
    }
  }

  function persist() {
    const temporary = `${storagePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    fs.mkdirSync(path.dirname(storagePath), { recursive: true });
    fs.writeFileSync(temporary, JSON.stringify({ servers: servers.map(({ envEnc, headersEnc, ...rest }) => ({
      ...rest, envEnc: envEnc || "", headersEnc: headersEnc || ""
    })) }, null, 2), { encoding: "utf8", mode: 0o600, flag: "wx" });
    fs.renameSync(temporary, storagePath);
  }

  function findServer(id) {
    return servers.find((server) => server.id === id) || null;
  }

  function setStatus(id, patch) {
    const previous = statusCache.get(id) || { status: "error", error: "", toolCount: 0, connectedAt: 0 };
    statusCache.set(id, { ...previous, ...patch });
  }

  function disconnect(id) {
    const session = sessions.get(id);
    if (session?.close) {
      try { session.close(); } catch { /* 关闭失败不阻断 */ }
    }
    sessions.delete(id);
    // 工具缓存跟随连接失效：断开的服务不进工具面
    toolsCache.delete(id);
    setStatus(id, { status: "disabled", error: "已停用", toolCount: 0, connectedAt: 0 });
  }

  async function withTimeout(promise, timeoutMs, label) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label}超时（${timeoutMs}ms）`)), timeoutMs);
    });
    try {
      return await Promise.race([promise, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  function requestViaStdio(session, method, params, timeoutMs) {
    const id = session.nextId++;
    const message = { jsonrpc: MCP_JSONRPC, id, method, ...(params !== undefined ? { params } : {}) };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        session.pending.delete(id);
        reject(new Error(`MCP ${method} 超时（${timeoutMs}ms）`));
      }, timeoutMs);
      timer.unref?.();
      session.pending.set(id, { resolve, reject, timer });
      try {
        session.send(message);
      } catch (error) {                 // stdin 写失败：立即撤销悬等
        clearTimeout(timer);
        session.pending.delete(id);
        reject(error);
      }
    });
  }

  async function requestViaHttp(session, method, params, timeoutMs) {
    const id = session.nextId++;
    const message = { jsonrpc: MCP_JSONRPC, id, method, ...(params !== undefined ? { params } : {}) };
    const headers = {
      "Content-Type": "application/json",
      "Accept": "application/json, text/event-stream",
      ...session.headers
    };
    if (session.sessionId) headers["mcp-session-id"] = session.sessionId;
    const response = await withTimeout(
      fetch(session.server.url, { method: "POST", headers, body: JSON.stringify(message) }),
      timeoutMs, `MCP ${method}（HTTP）`
    );
    const sid = response.headers?.get?.("mcp-session-id");
    if (sid) session.sessionId = sid;
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(`MCP HTTP ${response.status}：${body.slice(0, 300) || response.statusText || ""}`);
    }
    const contentType = String(response.headers?.get?.("content-type") || "");
    const raw = await response.text();
    let inbound;
    if (contentType.includes("text/event-stream")) {
      inbound = pickSseResponse(raw, id);
    } else {
      try { inbound = JSON.parse(raw); } catch { inbound = null; }
      if (inbound && String(inbound.id) !== String(id)) inbound = null;   // id 不匹配视为非本请求响应
    }
    if (!inbound) throw new Error(`MCP HTTP 响应中未取到与请求 id=${id} 匹配的消息（SSE 流过短或服务端直接回空）。`);
    if (inbound.error) throw new Error(`MCP 服务返回错误（${inbound.error.code ?? "?"}）：${inbound.error.message || "无详情"}`);
    return inbound.result;
  }

  function request(session, method, params, timeoutMs) {
    return session.kind === "stdio"
      ? requestViaStdio(session, method, params, timeoutMs)
      : requestViaHttp(session, method, params, timeoutMs);
  }

  /** initialized 通知（无 id 消息；stdio=帧直写，http=单发 POST 不要求响应匹配——宽松语义） */
  async function notifyInitialized(session, timeoutMs) {
    const message = { jsonrpc: MCP_JSONRPC, method: "notifications/initialized" };
    if (session.kind === "stdio") {
      session.send(message);
      return;
    }
    const headers = { "Content-Type": "application/json", "Accept": "application/json, text/event-stream", ...session.headers };
    if (session.sessionId) headers["mcp-session-id"] = session.sessionId;
    await withTimeout(fetch(session.server.url, { method: "POST", headers, body: JSON.stringify(message) }), timeoutMs, "MCP initialized 通知");
    // 通知不做响应匹配（服务端可回 202 空 body）——送达即成，失败也不阻断
  }

  /** 连接并拉取工具清单（含 initialize 握手 + initialized 通知 + tools/list + 工具清洗） */
  async function connectServer(server, { timeoutMs = MCP_CONNECT_TIMEOUT_MS } = {}) {
    disconnectQuietly(server.id);
    setStatus(server.id, { status: "connecting", error: "", toolCount: 0 });
    const decryptedEnv = server.transport === "stdio" ? decryptStringMap(server.envEnc) : null;
    const decryptedHeaders = server.transport === "http" ? decryptStringMap(server.headersEnc) : null;
    const session = server.transport === "stdio"
      ? openStdioSession(server, decryptedEnv || {})
      : openHttpSession(server, decryptedHeaders || {});
    try {
      const initialize = await request(session, "initialize", {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "Agent-Chat-Pro", version: String(process.env.npm_package_version || "3.61.0") }
      }, timeoutMs);
      if (!initialize || typeof initialize !== "object") throw new Error("initialize 未返回对象（服务可能不是标准 MCP）。");
      session.protocolVersion = String(initialize.protocolVersion || "");
      if (!session.protocolVersion) throw new Error("服务未回传 protocolVersion。");
      try { await notifyInitialized(session, timeoutMs); } catch { /* 通知失败不阻断（部分实现不要求） */ }
      const toolList = await request(session, "tools/list", {}, MCP_LIST_TIMEOUT_MS);
      const tools = sanitizeToolList(Array.isArray(toolList?.tools) ? toolList.tools : [], server);
      sessions.set(server.id, session);
      toolsCache.set(server.id, tools);
      setStatus(server.id, { status: "connected", error: "", toolCount: tools.length, connectedAt: Date.now(), protocolVersion: session.protocolVersion });
      return { tools, protocolVersion: session.protocolVersion };
    } catch (error) {
      try { session.close?.(); } catch {}
      sessions.delete(server.id);
      toolsCache.delete(server.id);   // 连接失败=缓存工具一并失效（否则旧面继续入库=错）
      setStatus(server.id, { status: "error", error: String(error?.message || error).slice(0, 400), toolCount: 0, connectedAt: 0 });
      throw error;
    }
  }

  function disconnectQuietly(id) {
    const previous = sessions.get(id);
    if (previous) {
      try { previous.close?.(); } catch {}
      sessions.delete(id);
      // 旧 session 的 pending 已被 reject；不清 toolCache（重连成功后刷新）
    }
  }

  /** 工具清单清洗：重名剔除/上限截断/description 截断/inputSchema 兜底 + mcp__ 前缀全名组装 */
  function sanitizeToolList(rawTools, server) {
    const seen = new Set();
    const out = [];
    let dropped = 0;
    for (const raw of rawTools) {
      const toolName = String(raw?.name || "").trim();
      if (!toolName || /[^\w.\-]/.test(toolName)) { dropped += 1; continue; }   // 非法工具名剔除
      const fullName = `mcp__${server.name}__${toolName}`;
      if (seen.has(fullName)) { dropped += 1; continue; }
      if (out.length >= MCP_MAX_TOOLS_PER_SERVER) { dropped += 1; continue; }
      seen.add(fullName);
      const schema = raw?.inputSchema && typeof raw.inputSchema === "object" && !Array.isArray(raw.inputSchema)
        ? raw.inputSchema
        : { type: "object", properties: {} };
      if (schema.type !== "object") schema.type = "object";
      out.push({
        name: fullName,
        displayName: toolName,
        description: `[MCP·${server.displayName || server.name}] ${String(raw?.description || "").slice(0, MCP_MAX_DESC_LEN)}`,
        inputSchema: schema,
        serviceConfirm: server.confirm === true
      });
    }
    if (dropped > 0) setStatus(server.id, { dropped: dropped });
    return out;
  }

  function decryptStringMap(enc) {
    if (!enc) return {};
    try {
      const value = JSON.parse(crypto.decrypt(enc, "MCP 变量/头") || "{}");
      return value && typeof value === "object" ? value : {};
    } catch (error) {
      throw new Error(`MCP 配置解密失败：${error.message}`);
    }
  }

  /** 惰性确保连接（已连直接用；未连/死线重连一次） */
  async function ensureConnected(server, { refreshTools = false } = {}) {
    let session = sessions.get(server.id);
    const needsTools = refreshTools || !toolsCache.get(server.id)?.length;
    const alive = session && session.state === "connected";
    if (!alive || needsTools) {
      // http 会话无子进程存活概念——工具缓存缺失时重拉清单即可（复用旧会话 sessionId）
      const { tools } = await connectServer(server);
      session = sessions.get(server.id);
      return { session, tools };
    }
    return { session, tools: toolsCache.get(server.id) || [] };
  }

  // ── 对外 API ──

  /** 服务配置列表（脱敏：env/headers 永不回传明文，只给存在性探针） */
  function list() {
    return servers.map((server) => {
      const status = statusCache.get(server.id) || {
        status: server.enabled ? "idle" : "disabled", error: "", toolCount: 0, connectedAt: 0
      };
      return {
        id: server.id,
        name: server.name,
        displayName: server.displayName,
        transport: server.transport,
        command: server.transport === "stdio" ? server.command : "",
        url: server.transport === "http" ? server.url : "",
        argCount: Array.isArray(server.args) ? server.args.length : 0,
        hasEnv: Boolean(server.envEnc),
        hasHeaders: Boolean(server.headersEnc),
        enabled: server.enabled,
        confirm: server.confirm === true,
        createdAt: server.createdAt,
        status: server.enabled ? (status.status || "idle") : "disabled",
        error: status.error || "",
        toolCount: status.toolCount || 0,
        connectedAt: status.connectedAt || 0
      };
    });
  }

  /** 已连接服务的工具面（openAI function 形态，与 toolDefinitions 输出同构可 concat） */
  function toolDefinitions() {
    const defs = [];
    for (const server of servers) {
      if (!server.enabled) continue;
      const tools = toolsCache.get(server.id) || [];
      for (const tool of tools) {
        defs.push({
          type: "function",
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.inputSchema
          }
        });
      }
    }
    return defs;
  }

  function resolveTool(fullName) {
    const parsed = parseToolName(fullName);
    if (!parsed) return null;
    const server = servers.find((item) => item.name === parsed.slug) || null;
    if (!server) return null;
    const tools = toolsCache.get(server.id) || [];
    const tool = tools.find((item) => item.name === fullName) || null;
    if (!tool) return null;
    return { server, tool };
  }

  /** 断线自愈：缓存未命中（会话死/缓存清）时重连一次再查——AI 调挂了的 MCP 工具自动复活，
   *  而不是要求用户去设置页手动重连；重连失败如实 null（调用方走「不可用」引导） */
  async function resolveAfterReconnect(fullName) {
    const parsed = parseToolName(fullName);
    if (!parsed) return null;
    const server = servers.find((item) => item.name === parsed.slug);
    if (!server || !server.enabled) return null;
    try {
      await ensureConnected(server);
    } catch {
      return resolveTool(fullName);
    }
    return resolveTool(fullName);
  }

  /** 工具执行：解析全名 → 确保连接 → tools/call → 文本化结果 */
  async function callTool(fullName, args, { timeoutMs = MCP_CALL_TIMEOUT_MS } = {}) {
    if (!resolveTool(fullName)) {
      throw new Error(`MCP 工具不可用：${toolLabel(fullName)}（服务未连接或工具不存在；请在设置中重连服务）`);
    }
    const parsed = parseToolName(fullName);
    const server = servers.find((item) => item.name === parsed.slug);
    const { session } = await ensureConnected(server);
    const toolName = parsed.tool;
    let result;
    try {
      result = await request(session, "tools/call", { name: toolName, arguments: args && typeof args === "object" ? args : {} }, timeoutMs);
    } catch (error) {
      // 执行失败且服务疑似死亡（stdio 已退出/http 网络异常）→ 不自动重试（避免幂等性不明重复执行）
      throw new Error(`MCP 工具执行失败：${String(error?.message || error).slice(0, 400)}`);
    }
    const text = contentToText(result);
    if (result && result.isError === true) {
      throw new Error(`MCP 工具返回错误：${text.slice(0, 600)}`);
    }
    return text;
  }

  /** 工具结果文本化（content 数组拼接；type=text 直取文本，其余注记） */
  function contentToText(result) {
    if (!result || typeof result !== "object") return String(result ?? "");
    const contentList = Array.isArray(result.content) ? result.content : [];
    const parts = contentList.map((piece) => {
      if (!piece || typeof piece !== "object") return "";
      if (piece.type === "text") return String(piece.text || "");
      if (piece.type === "resource") return `[资源 ${piece.resource?.uri || piece.resource?.title || piece.name || "无标识"}（MCP）]`;
      if (piece.type === "image") return "[图片数据（MCP 已返回，本端暂不渲染）]";
      if (piece.type === "audio") return "[音频数据（MCP）]";
      return `[${piece.type || "unknown"} 内容片段（MCP）]`;
    });
    let text = parts.filter(Boolean).join("\n").trim();
    if (!text && result.structuredContent) text = JSON.stringify(result.structuredContent, null, 1).slice(0, 4000);
    return text || "（MCP 服务返回空内容）";
  }

  /** 保存（新增/更新）：配置合法性 + 持久化；变更后断开旧会话（下次构建工具面/测试时重连） */
  async function save(input) {
    const existing = input?.id ? findServer(input.id) : null;
    const maxServers = MCP_MAX_SERVERS;
    if (!existing && servers.length >= maxServers) throw new Error(`MCP 服务最多 ${maxServers} 个。`);
    const { server } = normalizeMcpServerInput(input, existing, crypto);
    const index = servers.findIndex((item) => item.id === server.id);
    if (index >= 0) {
      servers[index] = server;
    } else {
      servers.push(server);
    }
    persist();
    // 名称/传输变更 → 旧缓存作废（disconnect 含工具缓存清除——保存失败不残留旧工具面）
    disconnect(server.id);
    if (server.enabled) {
      try {
        const { tools } = await connectServer(server);
        return { ok: true, id: server.id, status: "connected", toolCount: tools.length, tools: tools.map((tool) => ({ name: tool.name, label: toolLabel(tool.name) })) };
      } catch (error) {
        return { ok: false, id: server.id, status: "error", error: String(error?.message || error).slice(0, 400) };
      }
    }
    return { ok: true, id: server.id, status: "disabled", toolCount: 0, tools: [] };
  }

  /** 连接测试（不落盘）：临时构造连接拉工具清单，回显可读清单 */
  async function testServer(input) {
    const { server } = normalizeMcpServerInput(input, null, crypto);
    try {
      const result = await connectServer(server);
      return {
        ok: true,
        protocolVersion: result.protocolVersion,
        toolCount: result.tools.length,
        tools: result.tools.map((tool) => ({ name: tool.name, label: toolLabel(tool.name), description: String(tool.description || "").slice(0, 120) }))
      };
    } catch (error) {
      return { ok: false, error: String(error?.message || error).slice(0, 400) };
    } finally {
      // 测试用的临时 server 拿到的是新随机 id，与正式仓内同配置条目不同 id——
      // 这里只清临时会话，不动已连接的正式服务
      disconnectQuietly(server.id);
    }
  }

  async function setEnabled(id, enabled) {
    const server = findServer(id);
    if (!server) throw new Error("MCP 服务不存在或已删除。");
    server.enabled = Boolean(enabled);
    persist();
    if (!server.enabled) {
      disconnect(id);
      return { ok: true, status: "disabled" };
    }
    try {
      const { tools } = await connectServer(server);
      return { ok: true, status: "connected", toolCount: tools.length };
    } catch (error) {
      return { ok: false, status: "error", error: String(error?.message || error).slice(0, 400) };
    }
  }

  function remove(id) {
    const index = servers.findIndex((item) => item.id === id);
    if (index < 0) throw new Error("MCP 服务不存在或已删除。");
    disconnect(id);
    servers.splice(index, 1);
    persist();
    return { ok: true };
  }

  async function reconnect(id) {
    const server = findServer(id);
    if (!server) throw new Error("MCP 服务不存在或已删除。");
    if (!server.enabled) return { ok: false, status: "disabled", error: "服务已停用，先启用再重连。" };
    try {
      const { tools } = await connectServer(server);
      return { ok: true, status: "connected", toolCount: tools.length, tools: tools.map((tool) => ({ name: tool.name, label: toolLabel(tool.name) })) };
    } catch (error) {
      return { ok: false, status: "error", error: String(error?.message || error).slice(0, 400) };
    }
  }

  function closeAll() {
    for (const session of sessions.values()) {
      try { session.close?.(); } catch {}
    }
    sessions.clear();
  }

  load();
  return {
    list, save, remove, setEnabled, reconnect, testServer,
    toolDefinitions, resolveTool, resolveAfterReconnect, callTool, ensureConnected,
    closeAll,
    _internals: { slugifyName, parseToolName, contentToText, parseSseFrames, pickSseResponse, sanitizeToolList, requestViaStdio }
  };
}

module.exports = {
  createMcpManager,
  normalizeMcpServerInput,
  slugifyName,
  parseToolName,
  toolLabel,
  MCP_PROTOCOL_VERSION,
  MCP_MAX_SERVERS,
  MCP_MAX_TOOLS_PER_SERVER,
  MCP_CALL_TIMEOUT_MS,
  MCP_CONNECT_TIMEOUT_MS,
  MCP_LIST_TIMEOUT_MS
};
