"use strict";

const fs = require("fs");
const path = require("path");
const { randomUUID } = require("crypto");
const { Client } = require("ssh2");
const {
  JsonLineParser,
  buildClaudeCommand,
  compactEventFromEvent,
  contextLimitFromModel,
  modelFromEvent,
  shellQuote,
  sessionFromEvent,
  thinkingFromEvent,
  textFromEvent,
  usageFromEvent
} = require("./protocol.cjs");
const { buildCommandWithMode, buildBridgeStartWithMode } = require("./modes/mode-params.cjs");
const { friendlyClaudeLaunchError, describeMissingWorkingDirectory } = require("./claude-launch-diagnostics.cjs");
const { readModelSettings, replaceModelSettings, replaceSingleModelSetting, replaceAutoCompactWindowSetting } = require("./model-config.cjs");
const { bridgeCompatibility, parseVersion } = require("./modules/agent/claude/runtime-compatibility.cjs");

const TOOL_PROGRESS_NOTICE_COUNTS = [8, 24];
const MAX_REQUEST_MS = 30 * 60 * 1000;
const SSH_READY_TIMEOUT_MS = 15_000;
const SSH_KEEPALIVE_INTERVAL_MS = 15_000;
const SSH_KEEPALIVE_COUNT_MAX = 3;
const MAX_CONNECT_ATTEMPTS = 3;
const SFTP_OPERATION_TIMEOUT_MS = 30_000;

// ── v3.19.0 F3：SSH 阈值参数化（advanced.ssh 分组，null=自动即以下默认值）──
// 取值路径：getSettings().advancedEffective.ssh（合并默认后的实值）随 getConnection() 返回对象自带；
// 未带的调用方（设备控制/部署流程/直接构造 config）安全回退现状默认。
let TUNABLES = {
  requestTimeoutMs: MAX_REQUEST_MS,          // 单次请求超时（30 分钟）
  connectTimeoutMs: SSH_READY_TIMEOUT_MS,    // SSH ready 超时（15s）
  keepaliveIntervalMs: SSH_KEEPALIVE_INTERVAL_MS, // keepalive 间隔（15s）
  keepaliveCountMax: SSH_KEEPALIVE_COUNT_MAX,     // keepalive 失败判定断线阈值（3）
  reconnectAttempts: MAX_CONNECT_ATTEMPTS,   // 连接重试次数（3）
  reconnectBaseMs: 600,                      // 指数退避基数（600ms 起步封顶 15s）
  sftpTimeoutMs: SFTP_OPERATION_TIMEOUT_MS,  // SFTP/探针/步进超时（30s）
  debugLog: false                            // SSH 流逐事件审计开关（默认关）
};

function applySshTunables(config) {
  const group = config?.advancedEffective?.ssh && typeof config.advancedEffective.ssh === "object" ? config.advancedEffective.ssh : {};
  const num = (value, fallback) => { const n = Number(value); return Number.isFinite(n) && n > 0 ? n : fallback; };
  TUNABLES = {
    requestTimeoutMs: num(group.requestTimeoutMin, MAX_REQUEST_MS / 60000) * 60_000,
    connectTimeoutMs: num(group.connectTimeoutSec, SSH_READY_TIMEOUT_MS / 1000) * 1000,
    keepaliveIntervalMs: num(group.keepaliveSec, SSH_KEEPALIVE_INTERVAL_MS / 1000) * 1000,
    keepaliveCountMax: SSH_KEEPALIVE_COUNT_MAX,
    reconnectAttempts: Number.isInteger(Number(group.reconnectAttempts)) && Number(group.reconnectAttempts) >= 0 && Number(group.reconnectAttempts) <= 10 ? Number(group.reconnectAttempts) : MAX_CONNECT_ATTEMPTS,
    reconnectBaseMs: Number.isFinite(Number(group.reconnectBaseMs)) && Number(group.reconnectBaseMs) >= 100 && Number(group.reconnectBaseMs) <= 30000 ? Number(group.reconnectBaseMs) : 600,
    sftpTimeoutMs: num(group.sftpTimeoutSec, SFTP_OPERATION_TIMEOUT_MS / 1000) * 1000,
    debugLog: Boolean(group.debugLog)
  };
  return TUNABLES;
}

function auditTransportItem(onAudit, item, transport) {
  const payload = item?.value;
  const content = Array.isArray(payload?.message?.content) ? payload.message.content : [];
  onAudit?.({
    transport,
    parser: payload ? "parsed" : item?.raw ? "unparsed" : "empty",
    rawType: payload?.type,
    rawEventType: payload?.event?.type,
    rawContentKind: content.map((entry) => String(entry?.type || "")).filter(Boolean).slice(0, 4).join("_"),
    rawLength: item?.raw ? String(item.raw).length : 0
  });
}

function connect(config, onUnknownHost, onLog = () => {}) {
  return new Promise((resolve, reject) => {
    const client = new Client();
    onLog("ssh_connect_start", { host: config.host, port: config.port, username: config.username ? config.username[0] + "***" : "" });
    const timeout = setTimeout(() => {
      client.end();
      onLog("ssh_connect_timeout", { host: config.host, port: config.port });
      reject(new Error("SSH 连接超时，请检查地址、端口和 NAS 是否在线。"));
    }, TUNABLES.connectTimeoutMs);

    client.once("ready", () => {
      clearTimeout(timeout);
      onLog("ssh_ready", { host: config.host, port: config.port });
      resolve(client);
    });
    client.once("error", (error) => {
      clearTimeout(timeout);
      const message = error.message === "All configured authentication methods failed"
        ? "SSH 账号或密码不正确，请在连接设置中重新填写。"
        : "SSH 连接失败：" + error.message;
      onLog("ssh_error", { host: config.host, port: config.port, error: message });
      reject(new Error(message));
    });
    client.connect({
      host: config.host,
      port: config.port,
      username: config.username,
      password: config.password,
      readyTimeout: TUNABLES.connectTimeoutMs,
      keepaliveInterval: TUNABLES.keepaliveIntervalMs,
      keepaliveCountMax: TUNABLES.keepaliveCountMax,
      hostHash: "sha256",
      hostVerifier: (key) => {
        const fingerprint = `SHA256:${Buffer.from(key, "hex").toString("base64").replace(/=+$/, "")}`;
        if (config.hostFingerprint) {
          const matches = config.hostFingerprint === fingerprint;
          onLog("ssh_host_fingerprint", { fingerprint, matches, previouslyTrusted: true });
          return matches;
        }
        const trusted = onUnknownHost?.(fingerprint) === true;
        onLog("ssh_host_fingerprint", { fingerprint, trusted, previouslyTrusted: false });
        if (trusted) config.hostFingerprint = fingerprint;
        return trusted;
      }
    });
  });
}

async function verifyConnection(config, onUnknownHost, onLog) {
  const client = await connectWithRetry(config, onUnknownHost, onLog);
  try {
    const directory = String(config.workingDirectory || "").trim();
    if (directory) {
      // v3.7.2：工作目录预检——目录不存在时报准确中文错误，不让 SDK 误报 libc 问题
      const directoryCheck = await exec(client, `test -d -- ${shellQuote(directory)}`);
      if (directoryCheck.code !== 0) {
        throw new Error(describeMissingWorkingDirectory(directory, { host: config.host }));
      }
    }
    const prefix = directory ? `cd -- ${shellQuote(directory)} && ` : "";
    const result = await exec(client, `${prefix}${shellQuote(config.wakeName)} --version`);
    onLog?.("claude_version_result", { exitCode: result.code, version: result.stdout.trim(), stderr: result.stderr.trim() });
    if (result.code !== 0) throw new Error(friendlyClaudeLaunchError(result.stderr || "无法运行 Claude 命令。", { host: config.host }));
    return result.stdout.trim() || "已连接";
  } finally {
    client.end();
  }
}

async function getClaudeModelStatus(config, onUnknownHost, onLog) {
  const client = await connectWithRetry(config, onUnknownHost, onLog);
  try {
    const home = (await exec(client, "printf %s \"$HOME\"")).stdout.trim();
    if (!home) throw new Error("无法确定 NAS 的 SSH 主目录。");
    const settingsPath = `${home}/.claude/settings.json`;
    const result = await exec(client, `cat -- ${shellQuote(settingsPath)}`);
    if (result.code !== 0) throw new Error("无法读取目标 NAS 的 Claude 模型配置：" + cleanError(result.stderr));
    const parsed = readModelSettings(result.stdout);
    return {
      model: parsed.model, models: parsed.models, consistent: parsed.consistent, settingsPath,
      // v3.18.0 增量：五项明细 + 自动压缩阈值状态（模型页渲染用）
      entries: parsed.entries, autoCompactWindow: parsed.autoCompactWindow,
      valid: parsed.valid, invalidKeys: parsed.invalidKeys
    };
  } finally { client.end(); }
}

// v3.18.0 F2：远端模型配置写入公共链（统一改为/单项修改/自动压缩阈值三写法共用）——
// cat 现值 → 派生函数改写 JSON → 【写前备份 settings.json.bak-model，失败即中止】→ SFTP 临时文件原子替换 →
// 读回核对（核对失败抛错，.bak-model 保留可人工恢复）→ 失败清理临时文件，原配置不动。
async function applyRemoteModelSettings(config, mutation, verifyResult, onUnknownHost, onLog) {
  const client = await connectWithRetry(config, onUnknownHost, onLog);
  try {
    const home = (await exec(client, "printf %s \"$HOME\"")).stdout.trim();
    if (!home) throw new Error("无法确定 NAS 的 SSH 主目录。");
    const settingsPath = `${home}/.claude/settings.json`;
    const current = await exec(client, `cat -- ${shellQuote(settingsPath)}`);
    if (current.code !== 0) throw new Error("无法读取目标 NAS 的 Claude 模型配置：" + cleanError(current.stderr));
    let replacement;
    try { replacement = mutation(current.stdout); }
    catch (error) {
      throw new Error(error.message.replace(/Claude settings\.json/g, "目标 NAS 的 Claude 配置"));
    }
    const backupPath = `${settingsPath}.bak-model`;
    const backup = await exec(client, `cp -f -- ${shellQuote(settingsPath)} ${shellQuote(backupPath)}`);
    if (backup.code !== 0) throw new Error("写前备份创建失败（settings.json.bak-model），已中止写入：" + cleanError(backup.stderr));
    const temporaryPath = `${settingsPath}.agent-chat-pro-model-${process.pid}-${Date.now()}.tmp`;
    try {
      const sftp = await openSftp(client);
      try { await writeSftp(sftp, temporaryPath, Buffer.from(replacement.settings, "utf8")); }
      finally { closeSftp(sftp); }
      const promote = await exec(client, [
        `chmod 600 -- ${shellQuote(temporaryPath)}`,
        `mv -- ${shellQuote(temporaryPath)} ${shellQuote(settingsPath)}`
      ].join(" && "));
      if (promote.code !== 0) throw new Error("模型配置未能保存，原配置仍保留：" + cleanError(promote.stderr));
      const verified = getModelStatusFromClient(client, settingsPath);
      const problem = verifyResult(verified, replacement);
      if (problem) throw new Error(problem);
      onLog?.("claude_model_changed", { host: config.host, changedKeys: replacement.changedKeys, backup: backupPath });
      return { ...verified, changedKeys: replacement.changedKeys, backupPath };
    } catch (error) {
      await exec(client, `rm -f -- ${shellQuote(temporaryPath)}`).catch(() => {});
      throw error;
    }
  } finally { client.end(); }
}

async function updateClaudeModel(config, modelName, onUnknownHost, onLog) {
  return applyRemoteModelSettings(
    config,
    (source) => replaceModelSettings(source, String(modelName || "").trim()),
    (verified, replacement) => (!verified.consistent || verified.model !== replacement.model
      ? "模型配置写入后核对失败，请检查五项模型配置。"
      : ""),
    onUnknownHost,
    onLog
  );
}

// v3.18.0 F2：五项单独修改（AO 0.9.6 同语义——只改一项，其余 env 原样保留）
async function updateClaudeModelEntry(config, entryId, modelName, onUnknownHost, onLog) {
  return applyRemoteModelSettings(
    config,
    (source) => replaceSingleModelSetting(source, entryId, modelName),
    (verified, replacement) => {
      const key = replacement.entry.key;
      const after = verified.models[key] || "";
      return after !== replacement.model
        ? `模型配置项写入后核对失败（${key} 应为 ${replacement.model}，实际 ${after || "空"}）。`
        : "";
    },
    onUnknownHost,
    onLog
  );
}

// v3.18.0 F2：自动压缩阈值（auto=删 settings.json 顶层 autoCompactWindow 走官方自动值；AO 0.9.6 同源）
async function updateClaudeAutoCompactWindow(config, value, onUnknownHost, onLog) {
  return applyRemoteModelSettings(
    config,
    (source) => replaceAutoCompactWindowSetting(source, value),
    (verified, replacement) => {
      const after = verified.autoCompactWindow;
      const target = replacement.autoCompactWindow;
      if (target.mode === "auto" && after.mode !== "auto") return "自动压缩阈值写入后核对失败（应回到官方自动值）。";
      if (target.mode === "fixed" && (after.mode !== "fixed" || after.tokens !== target.tokens)) return "自动压缩阈值写入后核对失败。";
      return "";
    },
    onUnknownHost,
    onLog
  );
}

async function getModelStatusFromClient(client, settingsPath) {
  const result = await exec(client, `cat -- ${shellQuote(settingsPath)}`);
  if (result.code !== 0) throw new Error("模型配置写入后无法重新读取：" + cleanError(result.stderr));
  const parsed = readModelSettings(result.stdout);
  return {
    model: parsed.model, models: parsed.models, consistent: parsed.consistent, settingsPath,
    entries: parsed.entries, autoCompactWindow: parsed.autoCompactWindow,
    valid: parsed.valid, invalidKeys: parsed.invalidKeys
  };
}

async function ensureDeviceControlKey(config, deviceId, metadata, onUnknownHost, onLog) {
  const safeId = String(deviceId || "").replace(/[^a-zA-Z0-9-]/g, "").slice(0, 80);
  if (!safeId) throw new Error("无法创建联动设备编号。");
  const client = await connectWithRetry(config, onUnknownHost, onLog);
  try {
    const home = (await exec(client, "printf %s \"$HOME\"")).stdout.trim();
    if (!home) throw new Error("无法确定 NAS 的 SSH 主目录。");
    const directory = `${home}/.agent-orbit/device-control/${safeId}`;
    const privateKeyPath = `${directory}/id_ed25519`;
    const command = [
      "umask 077",
      `mkdir -p -- ${shellQuote(directory)}`,
      `test -f ${shellQuote(privateKeyPath)} || ssh-keygen -q -t ed25519 -N '' -C ${shellQuote(`agent-orbit-${safeId}`)} -f ${shellQuote(privateKeyPath)}`,
      `cat -- ${shellQuote(privateKeyPath + ".pub")}`
    ].join(" && ");
    const result = await exec(client, command);
    if (result.code !== 0) throw new Error(result.stderr || "无法在 NAS 创建联动密钥。");
    const publicKey = result.stdout.trim();
    if (!/^ssh-ed25519 [A-Za-z0-9+/]+={0,3}(?: .*)?$/.test(publicKey)) throw new Error("NAS 返回的联动公钥无效。");
    await writeRemoteJson(client, `${directory}/device.json`, {
      deviceId: safeId,
      hostname: String(metadata?.hostname || ""),
      targetAddress: String(metadata?.targetAddress || ""),
      targetPort: Number(metadata?.targetPort || 22),
      account: "AgentChatProControl",
      port: Number(metadata?.targetPort || 22),
      status: "pairing",
      updatedAt: new Date().toISOString()
    });
    onLog?.("device_control_key_ready", { deviceId: safeId, privateKeyPath });
    return { publicKey, privateKeyPath, deviceId: safeId };
  } finally {
    client.end();
  }
}

async function finalizeDeviceControl(config, key, metadata, onUnknownHost, onLog) {
  const target = String(metadata?.targetAddress || "").trim();
  const targetPort = Number(metadata?.targetPort || 22);
  if (!/^[0-9a-fA-F:.]+$/.test(target)) throw new Error("本机被控地址不是有效 IP。");
  if (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) throw new Error("本机 SSH 端口无效。");
  const directory = key.privateKeyPath.replace(/\\/g, "/").replace(/\/id_ed25519$/, "");
  const knownHosts = `${directory}/known_hosts`;
  const connectScript = `${directory}/connect.sh`;
  const client = await connectWithRetry(config, onUnknownHost, onLog);
  try {
    const scan = await exec(client, [
      `ssh-keyscan -T 8 -p ${targetPort} -H ${shellQuote(target)} > ${shellQuote(knownHosts + ".tmp")} 2>/dev/null`,
      `test -s ${shellQuote(knownHosts + ".tmp")}`,
      `mv -- ${shellQuote(knownHosts + ".tmp")} ${shellQuote(knownHosts)}`,
      `chmod 600 ${shellQuote(knownHosts)}`
    ].join(" && "));
    if (scan.code !== 0) throw new Error("NAS 无法读取这台 Windows 的 SSH 主机指纹，请检查本机地址和防火墙。");
    const destination = `AgentChatProControl@${target}`;
    const sshArguments = `-p ${targetPort} -i ${shellQuote(key.privateKeyPath)} -o BatchMode=yes -o IdentitiesOnly=yes -o PasswordAuthentication=no -o StrictHostKeyChecking=yes -o UserKnownHostsFile=${shellQuote(knownHosts)} ${shellQuote(destination)}`;
    const probe = await exec(client, `ssh ${sshArguments} ${shellQuote("echo AGENT_CHAT_PRO_READY")}`);
    if (probe.code !== 0 || !probe.stdout.includes("AGENT_CHAT_PRO_READY")) {
      throw new Error(probe.stderr.trim() || "NAS 使用专属密钥回连 Windows 失败。");
    }
    // v3.17.0 IP 追踪产品化：connect.sh 模板化为钩子版（metadata 注释行 = 单一事实来源；
    // 失败钩子网络类错误才触发 → resolve-ip.sh 指纹重定位 → 新 IP 重试一次），同时把
    // resolve-ip.sh 作为部署物落到 device-control 通用根目录（幂等覆盖即升级）。
    const resolvePath = `${directory.replace(/\/[^/]+$/, "")}/resolve-ip.sh`;
    const script = buildDeviceConnectScript({ targetUser: "AgentChatProControl", targetPort, targetAddress: target, directory, resolvePath });
    const sftp = await openSftp(client);
    try {
      await writeSftp(sftp, connectScript, Buffer.from(script, "utf8"));
      await writeSftp(sftp, resolvePath, Buffer.from(loadDeviceTemplate("resolve-ip.sh"), "utf8"));
    } finally { closeSftp(sftp); }
    await exec(client, `chmod 700 ${shellQuote(connectScript)} ${shellQuote(resolvePath)}`);
    await writeRemoteJson(client, `${directory}/device.json`, {
      deviceId: key.deviceId,
      hostname: String(metadata?.hostname || ""),
      targetAddress: target,
      account: "AgentChatProControl",
      port: targetPort,
      status: "ready",
      keyPath: key.privateKeyPath,
      connectScript,
      updatedAt: new Date().toISOString()
    });
    onLog?.("device_control_probe_success", { deviceId: key.deviceId, targetAddress: target, connectScript });
    return { ok: true, connectScript, targetAddress: target };
  } finally { client.end(); }
}

async function markDeviceControlDisabled(config, status, onUnknownHost, onLog) {
  const privateKeyPath = String(status?.managementKeyPath || "");
  if (!privateKeyPath.endsWith("/id_ed25519")) return false;
  const directory = privateKeyPath.slice(0, -"/id_ed25519".length);
  const client = await connectWithRetry(config, onUnknownHost, onLog);
  try {
    await writeRemoteJson(client, `${directory}/device.json`, {
      deviceId: String(status.deviceId || ""),
      hostname: String(status.hostname || ""),
      targetAddress: String(status.targetAddress || ""),
      account: "AgentChatProControl",
      port: Number(status.targetPort || 22),
      status: "disabled",
      keyPath: privateKeyPath,
      updatedAt: new Date().toISOString()
    });
    await exec(client, `rm -f -- ${shellQuote(directory + "/connect.sh")} ${shellQuote(directory + "/known_hosts")}`);
    return true;
  } finally { client.end(); }
}

async function writeRemoteJson(client, remotePath, value) {
  const sftp = await openSftp(client);
  try { await writeSftp(sftp, remotePath, Buffer.from(JSON.stringify(value, null, 2) + "\n", "utf8")); }
  finally { closeSftp(sftp); }
}

// ── v3.17.0 IP 追踪产品化（F1）────────────────────────────────────────────
// 模板文件进 asar（build.files = src/**）；占位符替换后经 SFTP 写到 NAS。
// 模板内容为静态部署数据（非敏感逻辑），刻意不进混淆清单——保证写到远端脚本逐字节稳定。

function loadDeviceTemplate(name) {
  return fs.readFileSync(path.join(__dirname, "templates", name), "utf8");
}

function buildDeviceConnectScript({ targetUser, targetPort, targetAddress, directory, resolvePath }) {
  let script = loadDeviceTemplate("connect.sh.tpl");
  const values = {
    TARGET_USER: targetUser || "AgentChatProControl",
    TARGET_PORT: Number(targetPort || 22),
    TARGET_IP: String(targetAddress || ""),
    DEV_DIR: String(directory || ""),
    RESOLVE_PATH: String(resolvePath || "")
  };
  for (const [key, value] of Object.entries(values)) {
    script = script.split(`{{${key}}}`).join(String(value));
  }
  return script;
}

async function readDeviceControlIpTrack(config, deviceId, onUnknownHost, onLog) {
  const safeId = String(deviceId || "").replace(/[^a-zA-Z0-9-]/g, "").slice(0, 80);
  if (!safeId) throw new Error("无法识别联动设备编号。");
  const client = await connectWithRetry(config, onUnknownHost, onLog);
  try {
    const home = (await exec(client, 'printf %s "$HOME"', { label: "IP 追踪：解析主目录" })).stdout.trim();
    if (!home) throw new Error("无法确定 NAS 的 SSH 主目录。");
    const logPath = `${home}/.agent-orbit/device-control/${safeId}/ip-track.log`;
    const result = await exec(client, `test -f ${shellQuote(logPath)} && tail -n 5 -- ${shellQuote(logPath)} || true`, { label: "IP 追踪记录", timeoutMs: 20_000 });
    const entries = [];
    for (const line of String(result.stdout || "").split("\n")) {
      const text = line.trim();
      if (!text) continue;
      try { entries.push(JSON.parse(text)); } catch { /* 非法行跳过，不影响其余条目 */ }
    }
    return { deviceId: safeId, logPath, entries };
  } finally { client.end(); }
}

async function getAgentSdkBridgeStatus(config, onUnknownHost, onLog) {
  const client = await connectWithRetry(config, onUnknownHost, onLog);
  const runProbe = (command) => exec(client, command, { label: "增强 Bridge 状态检查", timeoutMs: TUNABLES.sftpTimeoutMs });
  try {
    const home = (await runProbe("printf %s \"$HOME\"")).stdout.trim();
    if (!home) throw new Error("无法确定 NAS 的 SSH 主目录。");
    const bridgePath = `${home}/.agent-orbit/bridge`;
    const nodePath = (await runProbe("command -v node")).stdout.trim();
    const probe = await runProbe([`test -r ${shellQuote(`${bridgePath}/agent-sdk-bridge.mjs`)}`, `test -r ${shellQuote(`${bridgePath}/node_modules/@anthropic-ai/claude-agent-sdk/package.json`)}`, `node --check ${shellQuote(`${bridgePath}/agent-sdk-bridge.mjs`)}`].join(" && "));
    const ready = Boolean(nodePath) && probe.code === 0;
    // 运行时兼容性评估（v3.9.0，Orbit 真实现）：已安装时读取 SDK 版本与 Claude CLI 版本比对
    let compatibility = { state: "not-applicable", label: "当前模式未使用增强 Bridge SDK", checked: false };
    if (ready) {
      try {
        const sdkResult = await runProbe(`cat -- ${shellQuote(`${bridgePath}/node_modules/@anthropic-ai/claude-agent-sdk/package.json`)}`);
        const sdk = JSON.parse(sdkResult.stdout);
        const cliResult = await runProbe("claude --version 2>/dev/null || echo ''");
        compatibility = bridgeCompatibility({
          cliVersion: parseVersion(cliResult.stdout),
          sdkVersion: parseVersion(sdk.version),
          sdkClaudeCodeVersion: parseVersion(sdk.claudeCodeVersion)
        });
      } catch {
        compatibility = { state: "unknown", label: "SDK 或 Claude 版本无法识别，无法判断匹配情况", checked: false };
      }
    }
    return { path: bridgePath, nodeAvailable: Boolean(nodePath), installed: probe.code === 0, ready, detail: ready ? "已安装并通过语法校验" : nodePath ? "未安装或依赖不完整" : "目标 NAS 未找到 Node.js", compatibility };
  } finally { client.end(); }
}

async function installAgentSdkBridge(config, files, onUnknownHost, onLog) {
  const safeFiles = normalizeBridgeFiles(files);
  const client = await connectWithRetry(config, onUnknownHost, onLog);
  const runStep = async (stage, command, timeoutMs = TUNABLES.sftpTimeoutMs) => {
    onLog?.("agent_sdk_bridge_install_stage", { host: config.host, stage });
    return exec(client, command, { label: `增强 Bridge：${stage}`, timeoutMs });
  };
  try {
    const home = (await runStep("resolve-home", "printf %s \"$HOME\"")).stdout.trim();
    if (!home) throw new Error("无法确定 NAS 的 SSH 主目录。");
    const nodePath = (await runStep("check-node", "command -v node")).stdout.trim();
    const npmPath = (await runStep("check-npm", "command -v npm")).stdout.trim();
    if (!nodePath || !npmPath) throw new Error("目标 NAS 缺少 Node.js 或 npm，无法安装增强 Bridge。");
    const base = `${home}/.agent-orbit`;
    const target = `${base}/bridge`;
    const staging = `${base}/bridge.staging-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const backup = `${base}/bridge.backup-${Date.now()}`;
    const prepared = await runStep("prepare-staging", `mkdir -p -- ${shellQuote(base)} && rm -rf -- ${shellQuote(staging)} && mkdir -p -- ${shellQuote(staging)}`);
    if (prepared.code !== 0) throw new Error(cleanError(prepared.stderr) || "无法准备 Bridge 安装目录。");
    onLog?.("agent_sdk_bridge_install_stage", { host: config.host, stage: "upload-files" });
    const sftp = await openSftp(client);
    try { for (const file of safeFiles) await writeSftp(sftp, `${staging}/${file.name}`, file.data); } finally { closeSftp(sftp); }
    const dependencies = await runStep("install-dependencies", `cd -- ${shellQuote(staging)} && npm ci --omit=dev --ignore-scripts --no-audit --no-fund`, 120_000);
    if (dependencies.code !== 0) {
      await runStep("cleanup-failed-staging", `rm -rf -- ${shellQuote(staging)}`);
      throw new Error(cleanError(dependencies.stderr) || "Bridge 依赖安装失败，请检查 NAS 的 npm 网络与权限。");
    }
    const check = await runStep("validate-files", `node --check ${shellQuote(`${staging}/agent-sdk-bridge.mjs`)} && test -r ${shellQuote(`${staging}/node_modules/@anthropic-ai/claude-agent-sdk/package.json`)}`);
    if (check.code !== 0) {
      await runStep("cleanup-invalid-staging", `rm -rf -- ${shellQuote(staging)}`);
      throw new Error(cleanError(check.stderr) || "Bridge 文件校验失败，未替换现有版本。");
    }
    const promote = await runStep("promote", [`rm -rf -- ${shellQuote(backup)}`, `if test -e ${shellQuote(target)}; then mv -- ${shellQuote(target)} ${shellQuote(backup)}; fi`, `mv -- ${shellQuote(staging)} ${shellQuote(target)}`, `rm -rf -- ${shellQuote(backup)}`].join(" && "));
    if (promote.code !== 0) throw new Error(cleanError(promote.stderr) || "Bridge 安装完成前无法切换到新版本。");
    onLog?.("agent_sdk_bridge_install_success", { host: config.host, path: target });
    return { ...(await getAgentSdkBridgeStatus(config, onUnknownHost, onLog)), updated: true };
  } catch (error) {
    onLog?.("agent_sdk_bridge_install_failed", { host: config.host, error });
    throw error;
  } finally { client.end(); }
}

async function uninstallAgentSdkBridge(config, onUnknownHost, onLog) {
  const client = await connectWithRetry(config, onUnknownHost, onLog);
  try {
    const home = (await exec(client, "printf %s \"$HOME\"")).stdout.trim();
    if (!home) throw new Error("无法确定 NAS 的 SSH 主目录。");
    const target = `${home}/.agent-orbit/bridge`;
    const removed = await exec(client, `rm -rf -- ${shellQuote(target)}`);
    if (removed.code !== 0) throw new Error(cleanError(removed.stderr) || "无法移除增强 Bridge。");
    onLog?.("agent_sdk_bridge_uninstall_success", { host: config.host, path: target });
    return { ...(await getAgentSdkBridgeStatus(config, onUnknownHost, onLog)), removed: true };
  } finally { client.end(); }
}

function normalizeBridgeFiles(files) {
  // v3.53.0：+bridge-tools.mjs（与主进程 bundledBridgeFiles 四件清单同步）
  const expected = new Set(["agent-sdk-bridge.mjs", "bridge-tools.mjs", "package.json", "package-lock.json"]);
  if (!Array.isArray(files) || files.length !== expected.size) throw new Error("客户端 Bridge 文件不完整。");
  const normalized = files.map((file) => ({ name: String(file?.name || ""), data: Buffer.from(file?.data || []) }));
  if (normalized.some((file) => !expected.has(file.name) || !file.data.length) || new Set(normalized.map((file) => file.name)).size !== expected.size) throw new Error("客户端 Bridge 文件校验失败。");
  return normalized;
}

function runClaude(config, message, sessionId, attachments = [], callbacks = {}) {
  // v3.19.0 F3：从 config.advanced（main.cjs 注入 advancedEffective）刷新本轮超时/重连/keepalive
  applySshTunables(config);
  let client;
  let channel;
  let cancelled = false;
  let cancellationMessage = "已停止生成。";
  let interruptTimer;
  let requestTimer;
  let bridgeMode = false;
  let bridgeCapabilityChecked = false;
  let uploaded = [];
  const announcedToolProgress = new Set();
  let bridgeCloseTimer;
  let currentTurnText = "";
  let lastTurnText = "";
  const bufferedStreamInputs = [];
  const pendingFollowUps = new Map();

  function settleFollowUp(id, accepted) {
    const pending = pendingFollowUps.get(id);
    if (!pending) return;
    pendingFollowUps.delete(id);
    clearTimeout(pending.timer);
    pending.resolve(Boolean(accepted));
  }

  function rejectPendingFollowUps() {
    for (const id of [...pendingFollowUps.keys()]) settleFollowUp(id, false);
    while (bufferedStreamInputs.length) bufferedStreamInputs.shift().resolve(false);
  }

  function cancellationError() {
    const error = new Error(cancellationMessage);
    error.cancelled = true;
    return error;
  }

  function interruptRemote(reason, message) {
    if (cancelled) return;
    cancelled = true;
    cancellationMessage = message || "已停止生成。";
    callbacks.onLog?.("claude_cancel_requested", { reason, hasChannel: Boolean(channel) });
    if (!channel) return;
    if (!bridgeMode) {
      callbacks.onLog?.("claude_direct_cancel", { reason });
      try { channel.close(); } catch { /* The direct CLI stream may already be closing. */ }
      return;
    }
    try {
      channel.write(JSON.stringify({ type: "interrupt" }) + "\n");
      callbacks.onLog?.("claude_interrupt_sent", { reason });
    } catch (error) {
      callbacks.onLog?.("claude_interrupt_send_failed", { reason, error });
    }
    interruptTimer = setTimeout(() => {
      callbacks.onLog?.("claude_interrupt_timeout", { reason });
      try { channel?.close(); } catch { /* Bridge may already be closing. */ }
    }, 10_000);
    interruptTimer.unref?.();
  }

  function closeBridgeInputSoon(delayMs = 900) {
    if (!bridgeMode || !channel || bridgeCloseTimer) return;
    bridgeCloseTimer = setTimeout(() => {
      bridgeCloseTimer = undefined;
      if (!channel) return;
      try {
        channel.write(JSON.stringify({ type: "close_input" }) + "\n");
        callbacks.onLog?.("claude_stream_input_closed", {});
      } catch (error) {
        callbacks.onLog?.("claude_stream_input_close_failed", { error });
      }
    }, delayMs);
    bridgeCloseTimer.unref?.();
  }

  function writeBridgeFollowUp(text, id = randomUUID()) {
    if (!channel || cancelled) return Promise.resolve(false);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingFollowUps.delete(id);
        callbacks.onLog?.("claude_follow_up_ack_timeout", { id, textLength: text.length });
        resolve(false);
      }, 8_000);
      timer.unref?.();
      pendingFollowUps.set(id, { resolve, timer });
      try {
        channel.write(JSON.stringify({ type: "follow_up", id, message: text }) + "\n");
        callbacks.onLog?.("claude_follow_up_sent", { id, textLength: text.length });
      } catch (error) {
        callbacks.onLog?.("claude_follow_up_send_failed", { id, error });
        settleFollowUp(id, false);
      }
    });
  }

  function pushFollowUp(text) {
    if (!text || cancelled) return Promise.resolve(false);
    if (bridgeCloseTimer) {
      clearTimeout(bridgeCloseTimer);
      bridgeCloseTimer = undefined;
    }
    if (!bridgeCapabilityChecked || (bridgeMode && !channel)) {
      return new Promise((resolve) => {
        bufferedStreamInputs.push({ text, resolve });
        callbacks.onLog?.("claude_stream_input_buffered", { textLength: text.length, buffered: bufferedStreamInputs.length });
      });
    }
    if (!bridgeMode) return Promise.resolve(false);
    return writeBridgeFollowUp(text);
  }

  async function auditExecutionTarget() {
    try {
      const result = await exec(client, "hostname");
      callbacks.onAudit?.({ transport: "ssh", eventType: "lifecycle", executionTarget: result.stdout.trim() });
    } catch {
      callbacks.onAudit?.({ transport: "ssh", eventType: "lifecycle" });
    }
  }

  const operation = (async () => {
    requestTimer = setTimeout(() => interruptRemote(
      "request_timeout",
      `本次请求已运行 ${Math.round(TUNABLES.requestTimeoutMs / 60000)} 分钟，客户端为防止无限消耗已自动停止。`
    ), TUNABLES.requestTimeoutMs);
    requestTimer.unref?.();
    callbacks.onStatus?.("connecting");
    client = await connectWithRetry(config, callbacks.onUnknownHost, callbacks.onLog, callbacks.onStatus);
    if (cancelled) throw cancellationError();
    callbacks.onStatus?.("connected");
    await auditExecutionTarget();
    let parser = new JsonLineParser();
    uploaded = await uploadAttachments(client, attachments, callbacks.conversationId, callbacks.onUploadProgress);
    if (cancelled) throw cancellationError();
    const attachmentNote = uploaded.length
      ? buildAttachmentNote(uploaded)
      : "";
    const home = (await exec(client, "printf %s \"$HOME\"")).stdout.trim();
    if (!home) throw new Error("无法确定 NAS 的 SSH 主目录。");
    const bridgePath = `${home}/.agent-orbit/bridge/agent-sdk-bridge.mjs`;
    const bridgeCheck = await exec(client, [
      `test -r ${shellQuote(bridgePath)}`,
      `test -r ${shellQuote(`${home}/.agent-orbit/bridge/node_modules/@anthropic-ai/claude-agent-sdk/package.json`)}`,
      `node --check ${shellQuote(bridgePath)}`,
      "printf READY"
    ].join(" && "));
    bridgeMode = bridgeCheck.stdout.trim() === "READY";
    bridgeCapabilityChecked = true;
    // v3.7.2：工作目录预检——目录不存在时远端 SDK 会误报 libc 问题（实测
    // 2026-09-19：workingDirectory 不存在 → SDK 套 libc 模板），提前拦截。
    const workingDirectory = String(config.workingDirectory || "").trim();
    if (workingDirectory) {
      const directoryCheck = await exec(client, `test -d -- ${shellQuote(workingDirectory)}`);
      if (directoryCheck.code !== 0) {
        throw new Error(describeMissingWorkingDirectory(workingDirectory, { host: config.host }));
      }
    }
    const wakeName = String(config.wakeName || "claude").trim();
    let resolvedClaude = "";
    if (bridgeMode) {
      resolvedClaude = (await exec(client, `command -v -- ${shellQuote(wakeName)}`)).stdout.trim();
      if (!resolvedClaude) throw new Error(`NAS 找不到 Agent 唤醒命令：${wakeName}`);
    }
    const directPrompt = message + attachmentNote;
    if (!bridgeMode) rejectPendingFollowUps();
    const command = bridgeMode
      ? `node ${shellQuote(bridgePath)}`
      : buildCommandWithMode(config.workModeId || "regular", directPrompt, sessionId, config);
    if (!bridgeMode) {
      callbacks.onLog?.("bridge_unavailable_direct_fallback", { bridgePath, wakeName });
    }
    callbacks.onLog?.("claude_command_start", {
      hasSession: Boolean(sessionId),
      attachmentCount: uploaded.length,
      wakeName: config.wakeName,
      workingDirectory: config.workingDirectory || "",
      transport: bridgeMode ? "agent-sdk-bridge" : "direct-cli",
      command,
      bridgeMode
    });
    let stderr = "";
    let responseText = "";
    let nextSessionId = "";
    let usage;
    const tools = new Map();
    const outputPaths = new Set();

    try {
      await executeCommand();
    } catch (error) {
      if (!error.connectionFailure || responseText || tools.size || nextSessionId || cancelled) throw error;
      callbacks.onLog?.("ssh_stream_reconnect", { error: error.message, safeToRetry: true });
      callbacks.onStatus?.("reconnecting");
      client.end();
      await new Promise((resolve) => setTimeout(resolve, 600));
      client = await connectWithRetry(config, callbacks.onUnknownHost, callbacks.onLog, callbacks.onStatus);
      callbacks.onStatus?.("connected");
      await auditExecutionTarget();
      parser = new JsonLineParser();
      stderr = "";
      await executeCommand();
    }

    const files = await inspectRemoteFiles(client, [...outputPaths], new Set(uploaded.map((file) => file.path)));
    return { sessionId: nextSessionId || sessionId, text: responseText, lastTurnText, files, tools: [...tools.values()], usage };

    function handleEvents(events) {
      for (const item of events) {
        if (TUNABLES.debugLog) auditTransportItem(callbacks.onAudit, item, bridgeMode ? "ssh-bridge" : "ssh-direct");
        if (!item.value) continue;
        if (item.value.type === "bridge_ready") continue;
        if (bridgeCloseTimer && !cancelled && ["assistant", "system"].includes(item.value.type)) {
          clearTimeout(bridgeCloseTimer);
          bridgeCloseTimer = undefined;
          callbacks.onLog?.("claude_stream_input_next_turn_started", {});
        }
        if (item.value.type === "bridge_follow_up_received") {
          const id = String(item.value.id || "");
          settleFollowUp(id, true);
          callbacks.onLog?.("claude_follow_up_accepted", { id });
          continue;
        }
        if (item.value.type === "bridge_follow_up_rejected") {
          const id = String(item.value.id || "");
          settleFollowUp(id, false);
          callbacks.onLog?.("claude_follow_up_rejected", { id });
          continue;
        }
        if (item.value.type === "bridge_interrupt_received") {
          if (interruptTimer) clearTimeout(interruptTimer);
          callbacks.onLog?.("claude_interrupt_ack", {});
          callbacks.onStatus?.("stopping");
          closeBridgeInputSoon(0);
          continue;
        }
        if (item.value.type === "bridge_permission_request") {
          callbacks.onPermissionRequest?.(item.value).then((allowed) => {
            channel?.write(JSON.stringify({
              type: "permission_result",
              id: item.value.id,
              decision: allowed ? "allow" : "deny"
            }) + "\n");
          }).catch(() => {
            channel?.write(JSON.stringify({ type: "permission_result", id: item.value.id, decision: "deny" }) + "\n");
          });
          continue;
        }
        if (item.value.type === "bridge_query_force_closed") {
          callbacks.onLog?.("claude_query_force_closed", { reason: item.value.reason || "interrupt-timeout" });
          callbacks.onStatus?.("stopped");
          continue;
        }
        // v3.53.0 桥面工具：桥端 in-process MCP 全转发主进程（onBridgeToolCall → executeToolCall 真跑），结果回写信道
        if (item.value.type === "acp_tool_call") {
          const call = item.value;
          callbacks.onLog?.("acp_tool_call", { id: call.id, tool: call.tool, argsPreview: JSON.stringify(call.args || {}).slice(0, 200) });
          callbacks.onToolEvent?.({ name: call.tool, input: call.args, status: "started", bridgeTool: true });
          Promise.resolve(callbacks.onBridgeToolCall?.(call) ?? { ok: false, text: "主进程未注入桥面工具执行器。" })
            .then((result) => {
              channel?.write(JSON.stringify({
                type: "acp_tool_result",
                id: String(call.id || ""),
                ok: result?.ok !== false,
                text: String(result?.text ?? result ?? "")
              }) + "\n");
              callbacks.onLog?.("acp_tool_result", { id: call.id, tool: call.tool, ok: result?.ok !== false, length: String(result?.text ?? "").length });
              callbacks.onToolEvent?.({ name: call.tool, status: result?.ok !== false ? "completed" : "failed", bridgeTool: true });
            })
            .catch((error) => {
              channel?.write(JSON.stringify({ type: "acp_tool_result", id: String(call.id || ""), ok: false, text: String(error?.message || error).slice(0, 2000) }) + "\n");
              callbacks.onLog?.("acp_tool_result_failed", { id: call.id, error: String(error?.message || error) });
              callbacks.onToolEvent?.({ name: call.tool, status: "failed", bridgeTool: true });
            });
          continue;
        }
        // v3.49.5 群聊桥修复⑤：桥端「result 已交付但 CLI 退场 exit≠0」的完成确认事件。
        // 桥端发此事件后进程以 0 退出，本回合按成功收口（close(0) resolve）；事件本身
        // 挂日志仅供排障回溯（对照 v3.49.4 修复④同教训：事件是否到达必须可回溯）。
        if (item.value.type === "bridge_turn_complete_confirmed") {
          callbacks.onLog?.("claude_bridge_turn_complete_confirmed", {
            exitNote: String(item.value.exitNote || "").slice(0, 200),
            receivedTextLength: responseText.length
          });
          continue;
        }
        const text = textFromEvent(item.value);
        if (text) {
          responseText += text;
          currentTurnText += text;
          callbacks.onDelta?.(text);
        }
        // v3.24.0 思考过程：extended thinking 增量透传（渲染层折叠块实时刷新，随消息落库）
        const thinking = thinkingFromEvent(item.value);
        if (thinking) callbacks.onThinking?.(thinking);
        const foundSession = sessionFromEvent(item.value);
        if (foundSession && foundSession !== nextSessionId) {
          nextSessionId = foundSession;
          callbacks.onSessionId?.(foundSession);
        }
        const foundUsage = usageFromEvent(item.value);
        if (foundUsage) {
          usage = foundUsage;
          callbacks.onUsage?.(usage);
        }
        const foundModel = modelFromEvent(item.value);
        if (foundModel) {
          callbacks.onModelChange?.({ model: foundModel, contextLimit: contextLimitFromModel(foundModel) });
        }
        const compactEvent = compactEventFromEvent(item.value);
        if (compactEvent) {
          callbacks.onCompactEvent?.(compactEvent);
        }
        const previousToolCount = tools.size;
        handleToolPayload(item.value, tools, outputPaths, callbacks.onToolEvent);
        if (tools.size > previousToolCount) {
          for (const count of TOOL_PROGRESS_NOTICE_COUNTS) {
            if (tools.size >= count && !announcedToolProgress.has(count)) {
              announcedToolProgress.add(count);
              callbacks.onLog?.("claude_tool_progress_notice", {
                count,
                responseStarted: Boolean(responseText),
                message: `Agent 已连续执行 ${count} 个操作，仍在继续；如需停止请点击停止按钮。`
              });
              callbacks.onStatus?.("continuing");
            }
          }
        }
        if (item.value.type === "result" && !currentTurnText && item.value.result) {
          const resultText = String(item.value.result);
          responseText += resultText;
          currentTurnText = resultText;
          callbacks.onDelta?.(resultText);
        }
        if (item.value.type === "result" && bridgeMode) {
          lastTurnText = currentTurnText;
          callbacks.onTurnComplete?.({ text: currentTurnText, pendingTurns: 0, sessionId: nextSessionId || sessionId || "", usage });
          currentTurnText = "";
          closeBridgeInputSoon();
        }
      }
    }

    function executeCommand() {
      return bridgeMode ? executeBridge() : executeDirect();
    }

    // v3.49.4 群聊桥修复③：CLI 退场分类收口。
    // 实测（2026-12-03 群聊排障）：CLI 2.1.309 被打断后退出码恒为 1，SDK 0.3.x 会把它
    // 包装成 fatal（「Claude Code process exited with code 1」），stderr 里还附着全程累积的
    // [claude-code:unrecognized_model] 标题生成噪音（generate_session_title 的 haiku 路径、
    // sdk 路径的 [1m] 上下文标记——两者都是后端 ollama 不认模型名的噪音，CLI 内部自行吞掉）。
    // 旧逻辑 exitCode!==0 一律把 stderr 全文（含 stack trace）friendlyClaudeLaunchError 后
    // 抛给 UI → 群聊成员气泡被大段英文报错轰炸 → 用户观感「输出之前先报错」。
    // 三类收口：productive（本回合已有产出）按完成收口不炸失败气泡；
    // model-adapter-noise（零产出+模型适配噪音）给中文短提示；其余走原 friendly 路径。
    function classifyClaudeExitFailure(stderrText) {
      if (responseText || tools.size || nextSessionId) return "productive";
      if (/unrecognized_model|generate_session_title/i.test(stderrText)) return "model-adapter-noise";
      return "fatal";
    }

    const MODEL_ADAPTER_NOISE_HINT =
      "Claude 在会话启动阶段未能识别当前模型名（标题生成/上下文标记所致），本回合未收到回复。"
      + "可直接重发消息；若反复出现，请在设置中把模型名改为不带 [1m]/[128k] 后缀的标准名称。";

    function executeDirect() {
      return new Promise((resolve, reject) => {
        if (cancelled) return reject(cancellationError());
        client.exec(command, { pty: false }, (error, stream) => {
          if (error) return reject(asConnectionFailure(error));
          channel = stream;
          stream.on("data", (data) => handleEvents(parser.push(data)));
          stream.stderr.on("data", (data) => { stderr += data.toString("utf8"); });
          stream.on("error", (error) => reject(asConnectionFailure(error)));
          stream.on("close", (code) => {
            if (channel === stream) channel = undefined;
            handleEvents(parser.finish());
            const stderrText = cleanError(stderr);
            callbacks.onLog?.("claude_command_close", {
              exitCode: code,
              cancelled,
              receivedTextLength: responseText.length,
              sessionId: nextSessionId || sessionId || "",
              stderr: stderrText,
              transport: "direct-cli"
            });
            if (cancelled) return reject(cancellationError());
            if (code === undefined || code === null) return reject(asConnectionFailure(new Error("SSH 数据流意外中断。")));
            if (code !== 0) {
              // v3.49.4 群聊桥修复③：退场分类收口（见 classifyClaudeExitFailure）
              const outcome = classifyClaudeExitFailure(stderrText);
              if (outcome === "productive") {
                callbacks.onLog?.("claude_exit_noisy_but_productive", { exitCode: code, stderrPreview: stderrText.slice(0, 300), receivedTextLength: responseText.length, toolCount: tools.size });
                return resolve();
              }
              if (outcome === "model-adapter-noise") return reject(new Error(MODEL_ADAPTER_NOISE_HINT));
              return reject(new Error(friendlyClaudeLaunchError(stderrText || `Claude 已退出（代码 ${code}）。`, { host: config.host })));
            }
            resolve();
          });
        });
      });
    }

    function executeBridge() {
      return new Promise((resolve, reject) => {
        if (cancelled) return reject(cancellationError());
        client.exec(command, { pty: false }, (error, stream) => {
          if (error) return reject(asConnectionFailure(error));
          channel = stream;
          const startPrompt = message + attachmentNote;
          // v3.49.4 群聊桥修复①：start 消息改经 buildBridgeStartWithMode 构建。
          // 旧手写形态把 modelConfig/thinkingLevel/maxTokens/systemPrompt/hallucinationControl/
          // energyPriority 全部丢在门外——桥端已备好的 sanitizeModelName + modelOverrides
          // （Claude 内部 ID → 用户模型，救标题生成的 haiku 路径）从未生效，等价于沉睡代码。
          // automatic/claudePath/workingDirectory 沿用既有行为覆盖（与 mode 数据解耦，权限审批形态不变）。
          const startMessage = buildBridgeStartWithMode(config.workModeId || "regular", startPrompt, sessionId, config);
          startMessage.automatic = Boolean(config.skipPermissions);
          startMessage.claudePath = resolvedClaude;
          startMessage.workingDirectory = config.workingDirectory || home;
          stream.write(JSON.stringify(startMessage) + "\n");
          const followUps = bufferedStreamInputs.splice(0);
          for (const followUp of followUps) {
            writeBridgeFollowUp(followUp.text).then(followUp.resolve);
          }
          if (cancelled) stream.write(JSON.stringify({ type: "interrupt" }) + "\n");
          stream.on("data", (data) => handleEvents(parser.push(data)));
          stream.stderr.on("data", (data) => { stderr += data.toString("utf8"); });
          stream.on("error", (error) => reject(asConnectionFailure(error)));
          stream.on("close", (code) => {
            if (channel === stream) channel = undefined;
            if (interruptTimer) clearTimeout(interruptTimer);
            if (bridgeCloseTimer) clearTimeout(bridgeCloseTimer);
            rejectPendingFollowUps();
            handleEvents(parser.finish());
            const stderrText = cleanError(stderr);
            callbacks.onLog?.("claude_command_close", {
              exitCode: code,
              cancelled,
              receivedTextLength: responseText.length,
              sessionId: nextSessionId || sessionId || "",
              stderr: stderrText
            });
            if (cancelled) return reject(cancellationError());
            if (code === undefined || code === null) return reject(asConnectionFailure(new Error("SSH 数据流意外中断。")));
            if (code !== 0) {
              // v3.49.4 群聊桥修复③：退场分类收口（见 classifyClaudeExitFailure）
              const outcome = classifyClaudeExitFailure(stderrText);
              if (outcome === "productive") {
                callbacks.onLog?.("claude_exit_noisy_but_productive", { exitCode: code, stderrPreview: stderrText.slice(0, 300), receivedTextLength: responseText.length, toolCount: tools.size });
                return resolve();
              }
              if (outcome === "model-adapter-noise") return reject(new Error(MODEL_ADAPTER_NOISE_HINT));
              return reject(new Error(friendlyClaudeLaunchError(stderrText || `Claude 已退出（代码 ${code}）。`, { host: config.host })));
            }
            resolve();
          });
        });
      });
    }
  })().finally(async () => {
    if (requestTimer) clearTimeout(requestTimer);
    if (interruptTimer) clearTimeout(interruptTimer);
    if (bridgeCloseTimer) clearTimeout(bridgeCloseTimer);
    rejectPendingFollowUps();
    if (client && uploaded.length) await cleanupRemoteAttachments(client, uploaded).catch(() => {});
    client?.end();
  });

  return {
    promise: operation,
    cancel() {
      interruptRemote("user", "已停止生成。");
    },
    pushFollowUp(message) {
      return pushFollowUp(message);
    }
  };
}

function asConnectionFailure(error) {
  const result = error instanceof Error ? error : new Error(String(error));
  result.connectionFailure = true;
  return result;
}

async function uploadAttachments(client, attachments, conversationId, onProgress) {
  if (!attachments.length) return [];
  const home = (await exec(client, "printf %s \"$HOME\"")).stdout.trim();
  if (!home) throw new Error("无法确定 NAS 的 SSH 主目录，附件未上传。");
  const safeFolder = String(conversationId || "default").replace(/[^a-zA-Z0-9-]/g, "");
  const remoteDirectory = `${home}/.agent-orbit/uploads/${safeFolder}`;
  const created = await exec(client, `mkdir -p -- ${shellQuote(remoteDirectory)}`);
  if (created.code !== 0) throw new Error(created.stderr || "无法在 NAS 创建附件目录。");
  const sftp = await openSftp(client);
  const uploaded = [];
  try {
    for (const [index, file] of attachments.entries()) {
      const name = safeRemoteFileName(file.name || `attachment-${index + 1}`);
      const remotePath = `${remoteDirectory}/${Date.now()}-${index + 1}-${name}`;
      const data = Buffer.from(file.data);
      await writeSftp(sftp, remotePath, data, (sent) => onProgress?.({
        index,
        name: file.name,
        sent,
        total: data.length,
        overall: (index + (data.length ? sent / data.length : 1)) / attachments.length
      }));
      uploaded.push({ path: remotePath, name: file.name, mimeType: file.mimeType || mimeFromPath(file.name) });
    }
    return uploaded;
  } catch (error) {
    closeSftp(sftp);
    await cleanupRemoteAttachments(client, uploaded).catch(() => {});
    throw error;
  } finally { closeSftp(sftp); }
}

async function cleanupRemoteAttachments(client, uploaded) {
  const paths = (uploaded || []).map((file) => file?.path).filter(isSafeRemotePath);
  if (!paths.length) return false;
  const directories = [...new Set(paths.map((remotePath) => remotePath.slice(0, remotePath.lastIndexOf("/"))))];
  const command = `rm -f -- ${paths.map(shellQuote).join(" ")}`
    + (directories.length ? `; rmdir -- ${directories.map(shellQuote).join(" ")} 2>/dev/null || true` : "");
  await exec(client, command);
  return true;
}

function openSftp(client) {
  return withTimeout("SFTP 连接", TUNABLES.sftpTimeoutMs,
    () => new Promise((resolve, reject) => client.sftp((error, sftp) => error ? reject(error) : resolve(sftp))),
    () => client.end());
}

function writeSftp(sftp, remotePath, data, onProgress) {
  return withTimeout("SFTP 上传", TUNABLES.sftpTimeoutMs, () => new Promise((resolve, reject) => {
    const stream = sftp.createWriteStream(remotePath, { mode: 0o600 });
    stream.once("error", reject);
    stream.once("close", resolve);
    let offset = 0;
    const writeNext = () => {
      while (offset < data.length) {
        const end = Math.min(offset + 64 * 1024, data.length);
        const ready = stream.write(data.subarray(offset, end));
        offset = end;
        onProgress?.(offset);
        if (!ready) return stream.once("drain", writeNext);
      }
      stream.end();
    };
    writeNext();
  }), () => closeSftp(sftp));
}

async function connectWithRetry(config, onUnknownHost, onLog, onStatus) {
  let lastError;
  for (let attempt = 1; attempt <= TUNABLES.reconnectAttempts; attempt += 1) {
    try {
      return await connect(config, onUnknownHost, onLog);
    } catch (error) {
      lastError = error;
      if (!isTransientConnectionError(error) || attempt === TUNABLES.reconnectAttempts) throw error;
      const maximumDelayMs = Math.min(15_000, TUNABLES.reconnectBaseMs * (2 ** (attempt - 1)));
      const delayMs = Math.floor(Math.random() * (maximumDelayMs + 1));
      onLog?.("ssh_reconnect_attempt", { host: config.host, attempt: attempt + 1, maxAttempts: TUNABLES.reconnectAttempts, delayMs, error: error.message });
      onStatus?.("reconnecting");
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

function isTransientConnectionError(error) {
  const value = String(error?.message || error);
  if (/密码|账号|authentication|指纹|host key/i.test(value)) return false;
  return /ECONNREFUSED|ECONNRESET|EPIPE|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|连接超时|socket.*(?:closed|ended)/i.test(value);
}

function buildAttachmentNote(files) {
  const lines = files.map((file) => `- 原始文件名：${JSON.stringify(String(file.name || "附件"))}\n  NAS 路径：${JSON.stringify(String(file.path || ""))}`);
  const images = files.filter((file) => String(file.mimeType).startsWith("image/"));
  let note = "\n\n用户附加了以下已上传到 NAS 的本地文件。请按 NAS 路径读取；原始文件名只用于识别：\n" + lines.join("\n");
  if (images.length) {
    note += "\n\n硬性要求：不要用 Read 读取图片。请逐张运行 image-decoder 技能的独立脚本："
      + "python3 /home/demo-user/.claude/skills/image-decoder/scripts/decode_image.py <图片路径>，"
      + "只读取脚本返回的文字描述，再回答用户。";
  }
  if (files.length > images.length) note += "\n普通文本或代码文件可按需使用 Read 工具读取。";
  return note;
}

function safeRemoteFileName(value) {
  const fallback = "attachment";
  const normalized = String(value || fallback)
    .normalize("NFC")
    .replace(/[\\/\x00-\x1F\x7F]/g, "_")
    .trim();
  const candidate = normalized && !/^\.+$/.test(normalized) ? normalized : fallback;
  let result = "";
  let bytes = 0;
  for (const character of candidate) {
    const size = Buffer.byteLength(character, "utf8");
    if (bytes + size > 180) break;
    result += character;
    bytes += size;
  }
  return result || fallback;
}

function handleToolPayload(payload, tools, outputPaths, onToolEvent) {
  const block = payload?.event?.content_block;
  if (payload?.type === "stream_event" && payload.event?.type === "content_block_start" && block?.type === "tool_use") {
    const tool = { id: block.id, name: block.name, status: "running", input: block.input || {} };
    tools.set(tool.id, tool);
    onToolEvent?.(tool);
  }
  if (payload?.type === "assistant") {
    for (const content of payload.message?.content || []) {
      if (content.type !== "tool_use") continue;
      const tool = { id: content.id, name: content.name, status: "running", input: content.input || {} };
      tools.set(tool.id, tool);
      if (["Write", "Edit", "NotebookEdit"].includes(content.name)) collectOutputPath(content.input, outputPaths);
      onToolEvent?.(tool);
    }
  }
  if (payload?.type === "user") {
    for (const content of payload.message?.content || []) {
      if (content.type !== "tool_result") continue;
      const prior = tools.get(content.tool_use_id) || { id: content.tool_use_id, name: "工具" };
      const tool = { ...prior, status: content.is_error ? "failed" : "completed", result: summarizeToolResult(content.content) };
      tools.set(tool.id, tool);
      const filePath = payload.tool_use_result?.filePath;
      if (filePath && ["Write", "Edit", "NotebookEdit"].includes(prior.name)) outputPaths.add(filePath);
      if (prior.name === "Bash") collectPathsFromText(content.content, outputPaths);
      onToolEvent?.(tool);
    }
  }
  if (payload?.type === "result") {
    for (const denial of payload.permission_denials || []) {
      const id = denial.tool_use_id || denial.toolUseId || `denied-${tools.size}`;
      const prior = tools.get(id) || { id, name: denial.tool_name || denial.toolName || "工具" };
      const tool = { ...prior, status: "denied", result: "未获得执行权限" };
      tools.set(id, tool);
      onToolEvent?.(tool);
    }
  }
}

function collectOutputPath(input, paths) {
  for (const key of ["file_path", "path", "notebook_path"]) {
    const value = input?.[key];
    if (typeof value === "string" && (path.posix.isAbsolute(value) || path.win32.isAbsolute(value))) paths.add(value);
  }
}

function summarizeToolResult(content) {
  const value = typeof content === "string" ? content : JSON.stringify(content || "");
  return value.replace(/\s+/g, " ").slice(0, 180);
}

function collectPathsFromText(content, paths) {
  const value = typeof content === "string" ? content : JSON.stringify(content || "");
  const matches = value.match(/(?:[A-Za-z]:[\\/]|\/)(?:[^\s'"`<>|]+[\\/])*[^\s'"`<>|]+\.(?:png|jpe?g|gif|webp|pdf|txt|md|json|csv|zip|docx|xlsx|pptx)/gi) || [];
  matches.forEach((filePath) => paths.add(filePath.replace(/[),.;:]+$/, "")));
}

async function inspectRemoteFiles(client, candidates, uploadedPaths) {
  if (!candidates.length) return [];
  const sftp = await openSftp(client);
  const files = [];
  try {
    for (const remotePath of [...new Set(candidates)].slice(0, 20)) {
      if (uploadedPaths.has(remotePath) || !isSafeRemotePath(remotePath)) continue;
      try {
        const stat = await sftpStat(sftp, remotePath);
        if (!stat.isFile()) continue;
        files.push({
          remotePath,
          name: remotePath.split("/").pop() || "文件",
          size: stat.size,
          mimeType: mimeFromPath(remotePath),
          isImage: mimeFromPath(remotePath).startsWith("image/") && mimeFromPath(remotePath) !== "image/svg+xml"
        });
      } catch { /* File may have been temporary or removed by Claude. */ }
    }
  } finally { closeSftp(sftp); }
  return files;
}

function sftpStat(sftp, remotePath) {
  return withTimeout("SFTP 文件状态查询", TUNABLES.sftpTimeoutMs,
    () => new Promise((resolve, reject) => sftp.stat(remotePath, (error, stat) => error ? reject(error) : resolve(stat))),
    () => closeSftp(sftp));
}

function isSafeRemotePath(remotePath) {
  return typeof remotePath === "string" && remotePath.startsWith("/") && remotePath.length < 4096 && !remotePath.includes("\0");
}

function mimeFromPath(filePath) {
  const extension = String(filePath).toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || "";
  return ({ png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", pdf: "application/pdf", txt: "text/plain", md: "text/markdown", json: "application/json", csv: "text/csv", zip: "application/zip", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation" })[extension] || "application/octet-stream";
}

async function readRemoteFile(config, remotePath, maximumBytes, onUnknownHost, onLog) {
  if (!isSafeRemotePath(remotePath)) throw new Error("远程文件路径无效。");
  const client = await connectWithRetry(config, onUnknownHost, onLog);
  try {
    const sftp = await openSftp(client);
    try {
      const stat = await sftpStat(sftp, remotePath);
      if (!stat.isFile()) throw new Error("远程路径不是文件。");
      if (stat.size > maximumBytes) throw new Error(`文件超过 ${Math.round(maximumBytes / 1024 / 1024)} MB，无法直接预览。`);
      return await readSftp(sftp, remotePath, stat.size);
    } finally { closeSftp(sftp); }
  } finally { client.end(); }
}

async function downloadRemoteFile(config, remotePath, localPath, onUnknownHost, onLog) {
  if (!isSafeRemotePath(remotePath)) throw new Error("远程文件路径无效。");
  const temporary = `${localPath}.agent-chat-pro-part-${process.pid}`;
  const client = await connectWithRetry(config, onUnknownHost, onLog);
  try {
    const sftp = await openSftp(client);
    try {
      await fastGet(sftp, remotePath, temporary);
      fs.copyFileSync(temporary, localPath);
      fs.rmSync(temporary, { force: true });
    } finally { closeSftp(sftp); }
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  } finally { client.end(); }
  return localPath;
}

/**
 * SFTP 层「资源不存在」判定（v3.48.1 抽出导出，dev-ide.cjs createRemoteFile 同族语义）。
 * ⚠ ssh2 的 SFTP 错误 code 是**协议数字**（SSH_FX_NO_SUCH_FILE=2），不是 Node 文件系统风格的
 * "ENOENT" 字符串——v3.47.0 初版 createRemoteFile 只判字符串常量，把「不存在」当异常上抛，
 * SSH 侧新建文件对不存在路径（正常场景）恒炸；此处双形态兼容（数字码 / ENOENT / message）。
 */
function isSshResourceMissing(error) {
  if (!error) return false;
  return error.code === 2 || error.code === "ENOENT" || /no such file/i.test(String(error.message || ""));
}

// ── v3.47.0 开发面板 IDE 编辑（SFTP 原位读写面）────────────────────────
// 骨架沿用 readRemoteFile/connectWithRetry 同族：连接→openSftp→操作→finally 双层收尾。
// 注意：这组函数的路径校验只做「绝对路径+无 \0」基础面（isSafeRemotePath），工作目录内的
// 逃逸防护由 dev-ide.cjs 的护栏（assertInsidePosix）负责——两层各司其职。
// v3.48.1 加固：writeRemoteFile 事务化（临时件+改名替换）——直写流式覆盖在 ENOSPC/
// 断连半程会把原文件截断成半文件（IDE 保存丢用户原文）；改名用 OpenSSH posix-rename
// 原子覆盖、不支持时退传统 rename→目标存在拒→unlink+rename（失败面与旧直写等价不更差）。

/** 同目录临时件后缀（与 downloadRemoteFile 先例同族；dev-ide 列表按此过滤不显自产临时件） */
function sftpTemporaryPath(remotePath) {
  return `${remotePath}.agent-chat-pro-part-${process.pid}`;
}

function sftpUnlink(sftp, target) {
  return new Promise((resolve, reject) => sftp.unlink(target, (error) => error ? reject(error) : resolve()));
}

/** 覆盖目标改名：posix-rename 扩展（OpenSSH≥6.5 原子覆盖）→ 传统 rename → unlink+rename */
async function renameSftpReplace(sftp, from, to) {
  try {
    await new Promise((resolve, reject) => {
      try { sftp.ext_openssh_rename(from, to, (error) => error ? reject(error) : resolve()); }
      catch (error) { reject(error); } // 服务器不支持扩展=同步抛，转传统改名
    });
    return;
  } catch { /* 无 posix-rename=继续 */ }
  try {
    await new Promise((resolve, reject) => sftp.rename(from, to, (error) => error ? reject(error) : resolve()));
    return;
  } catch { /* 传统 rename 对已存在目标拒（SSH_FX_FAILURE）=继续 unlink+改名 */ }
  await sftpUnlink(sftp, to);
  await new Promise((resolve, reject) => sftp.rename(from, to, (error) => error ? reject(error) : resolve()));
}

async function statRemoteFile(config, remotePath, onUnknownHost, onLog) {
  if (!isSafeRemotePath(remotePath)) throw new Error("远程路径无效。");
  const client = await connectWithRetry(config, onUnknownHost, onLog);
  try {
    const sftp = await openSftp(client);
    try {
      const stat = await sftpStat(sftp, remotePath);
      return { size: Number(stat.size || 0), isFile: Boolean(stat.isFile && stat.isFile()), isDirectory: Boolean(stat.isDirectory && stat.isDirectory()) };
    } finally { closeSftp(sftp); }
  } finally { client.end(); }
}

async function writeRemoteFile(config, remotePath, data, onUnknownHost, onLog) {
  if (!isSafeRemotePath(remotePath)) throw new Error("远程文件路径无效。");
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const client = await connectWithRetry(config, onUnknownHost, onLog);
  try {
    const sftp = await openSftp(client);
    try {
      // v3.48.1 事务写：先写同目录临时件再覆盖改名（直写半程失败=原文件被截断）
      const temporary = sftpTemporaryPath(remotePath);
      try {
        await writeSftp(sftp, temporary, payload);
      } catch (error) {
        try { await sftpUnlink(sftp, temporary); } catch { /* 收尾尽力 */ }
        throw error;
      }
      try {
        await renameSftpReplace(sftp, temporary, remotePath);
      } catch (error) {
        try { await sftpUnlink(sftp, temporary); } catch { /* 收尾尽力 */ }
        throw error;
      }
    } finally { closeSftp(sftp); }
  } finally { client.end(); }
  return payload.length;
}

/** v3.50.3（IDE 补账）：父目录逐级序列（纯函数，浅→深）——SFTP 无 recursive mkdir。
 *  从目标文件的 dirname 向上收集到根（/）为止（不含 /）；调用方从浅到深逐级 mkdir，已存在跳过。
 *  工作目录必然存在（路径已先过 assertInsidePosix），所以最深也只建到工作目录之下的缺级。 */
function sftpParentDirs(remotePath) {
  const dirs = [];
  let dir;
  try { dir = path.posix.dirname(String(remotePath || "")); } catch { return dirs; }
  for (let depth = 0; depth < 30 && dir && dir !== "/" && dir !== "."; depth += 1) {
    dirs.unshift(dir); // 浅→深
    const parent = path.posix.dirname(dir);
    if (parent === dir) break; // dirname 不再变=到根（防死循环保险层）
    dir = parent;
  }
  return dirs;
}

/** v3.50.3（IDE 补账）：逐级确保远端父目录存在——不存在才 mkdir，已存在跳过；
 *  mkdir 的「已存在」竞态（他人并发建）复核 stat 在则忽略，其余错误如实上抛。 */
async function mkdirSftpParents(sftp, remotePath) {
  const dirs = sftpParentDirs(remotePath);
  for (const target of dirs) {
    try {
      await sftpStat(sftp, target);
      continue; // 已存在 → 跳过
    } catch (error) {
      if (!isSshResourceMissing(error)) throw error; // 非「不存在」异常如实上抛
    }
    try {
      await new Promise((resolve, reject) => sftp.mkdir(target, (error) => error ? reject(error) : resolve()));
    } catch (error) {
      try { await sftpStat(sftp, target); continue; } catch { throw error; } // 竞态：复核在则忽略
    }
  }
}

async function createRemoteFile(config, remotePath, onUnknownHost, onLog) {
  if (!isSafeRemotePath(remotePath)) throw new Error("远程文件路径无效。");
  const client = await connectWithRetry(config, onUnknownHost, onLog);
  try {
    const sftp = await openSftp(client);
    try {
      // v3.48.1 修复：存在即拒（wx 语义）——不存在=正常新建场景继续，不能当异常上抛。
      // ssh2 的 SFTP 错误 code 是协议数字（NO_SUCH_FILE=2），旧判只认 "ENOENT" 字符串常量，
      // 把「不存在」也当异常透传 → SSH 侧新建文件恒炸（守门装置假 ENOENT 形态掩盖了它）。
      try {
        await sftpStat(sftp, remotePath);
        throw new Error("该路径已存在文件或目录。");
      } catch (error) {
        if (!isSshResourceMissing(error)) throw error;
      }
      // v3.50.3（IDE 补账）：先建父目录链再写文件（与本地 create 的 recursive mkdir 同语义）
      await mkdirSftpParents(sftp, remotePath);
      await writeSftp(sftp, remotePath, Buffer.alloc(0));
    } finally { closeSftp(sftp); }
  } finally { client.end(); }
  return remotePath;
}

/** v3.50.3（IDE 补账）：删除远端文件（树行 🗑）——目录拒（防误删整棵树；目录清理走 AI 工具链） */
async function deleteRemoteFile(config, remotePath, onUnknownHost, onLog) {
  if (!isSafeRemotePath(remotePath)) throw new Error("远程文件路径无效。");
  const client = await connectWithRetry(config, onUnknownHost, onLog);
  try {
    const sftp = await openSftp(client);
    try {
      let stat;
      try {
        stat = await sftpStat(sftp, remotePath);
      } catch (error) {
        if (isSshResourceMissing(error)) throw new Error("文件不存在或已被删除。");
        throw error;
      }
      if (stat.isDirectory && stat.isDirectory()) throw new Error("这是目录，删除暂只支持文件（目录请先用 AI 的 rm 命令清理）。");
      await new Promise((resolve, reject) => sftp.unlink(remotePath, (error) => error ? reject(error) : resolve()));
    } finally { closeSftp(sftp); }
  } finally { client.end(); }
  return remotePath;
}

/** v3.50.3（IDE 补账）：重命名/移动远端文件（树行 ✏️）——目录拒+目标已存在拒+目标父链先确保 */
async function renameRemoteFile(config, from, to, onUnknownHost, onLog) {
  if (!isSafeRemotePath(from) || !isSafeRemotePath(to)) throw new Error("远程路径无效。");
  if (from === to) throw new Error("新路径与原路径相同。");
  const client = await connectWithRetry(config, onUnknownHost, onLog);
  try {
    const sftp = await openSftp(client);
    try {
      let fromStat;
      try {
        fromStat = await sftpStat(sftp, from);
      } catch (error) {
        if (isSshResourceMissing(error)) throw new Error("原文件不存在或已被删除。");
        throw error;
      }
      if (fromStat.isDirectory && fromStat.isDirectory()) throw new Error("这是目录，重命名暂只支持文件（目录请先用 AI 命令改名）。");
      let toStat = null;
      try { toStat = await sftpStat(sftp, to); }
      catch (error) { if (!isSshResourceMissing(error)) throw error; }
      if (toStat) throw new Error("目标路径已存在文件或目录。");
      await mkdirSftpParents(sftp, to); // 目标新父目录（重命名/移动到不存在子目录）先补链
      await renameSftpReplace(sftp, from, to);
    } finally { closeSftp(sftp); }
  } finally { client.end(); }
  return to;
}

async function listRemoteDir(config, remotePath, onUnknownHost, onLog) {
  if (!isSafeRemotePath(remotePath)) throw new Error("远程目录路径无效。");
  const client = await connectWithRetry(config, onUnknownHost, onLog);
  try {
    const sftp = await openSftp(client);
    try {
      const entries = await new Promise((resolve, reject) => sftp.readdir(remotePath, (error, list) => error ? reject(error) : resolve(list)));
      const items = [];
      for (const entry of entries || []) {
        const name = String(entry?.filename || entry?.name || "");
        if (!name) continue;
        let type = "file";
        let size = 0;
        const stat = entry.stats;
        if (stat) {
          if (typeof stat.isDirectory === "function" && stat.isDirectory()) type = "dir";
          size = Number(stat.size || 0);
        }
        items.push({ name, type, size });
      }
      return items;
    } finally { closeSftp(sftp); }
  } finally { client.end(); }
}

function readSftp(sftp, remotePath, _expectedSize) {
  return withTimeout("SFTP 文件读取", TUNABLES.sftpTimeoutMs, () => new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    const stream = sftp.createReadStream(remotePath);
    stream.on("data", (chunk) => { chunks.push(chunk); total += chunk.length; });
    stream.once("error", reject);
    stream.once("end", () => resolve(Buffer.concat(chunks, total)));
  }), () => closeSftp(sftp));
}

function fastGet(sftp, remotePath, localPath) {
  return withTimeout("SFTP 文件下载", TUNABLES.sftpTimeoutMs,
    () => new Promise((resolve, reject) => sftp.fastGet(remotePath, localPath, {}, (error) => error ? reject(error) : resolve())),
    () => closeSftp(sftp));
}

function closeSftp(sftp) {
  try { sftp?.end(); } catch { /* The channel may already be closed after a timeout. */ }
}

function withTimeout(label, timeoutMs, operation, onTimeout) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback(value);
    };
    const timer = setTimeout(() => {
      try { onTimeout?.(); } catch { /* Preserve the original timeout error. */ }
      finish(reject, new Error(`${label} 超时（${Math.round(timeoutMs / 1000)} 秒），已关闭当前传输，请检查网络后重试。`));
    }, timeoutMs);
    Promise.resolve().then(operation).then(
      (value) => finish(resolve, value),
      (error) => finish(reject, error)
    );
  });
}

function exec(client, command, options = {}) {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let stream;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      callback(value);
    };
    const timeoutMs = Number(options.timeoutMs || 0);
    let timer;
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        try { stream?.close(); } catch { /* The SSH channel may not have opened. */ }
        finish(reject, new Error(`${options.label || "远程操作"}超时（${Math.round(timeoutMs / 1000)} 秒），请检查 NAS 网络、权限或 npm 依赖源。`));
      }, timeoutMs);
    }
    client.exec(command, (error, openedStream) => {
      if (error) return finish(reject, error);
      stream = openedStream;
      // v3.22.0：stdin 支持（write_file 内容经 stdin 流入沙箱容器内 cat 重定向——EOF 触发远端结束）
      if (options.stdin != null) {
        try { stream.end(String(options.stdin)); } catch { /* EOF 发送失败由后续 close 兜底 */ }
      }
      stream.on("data", (data) => { stdout += data.toString("utf8"); });
      stream.stderr.on("data", (data) => { stderr += data.toString("utf8"); });
      stream.on("error", (streamError) => finish(reject, streamError));
      stream.on("close", (code) => finish(resolve, { code, stdout, stderr }));
    });
  });
}

function cleanError(value) {
  return value.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, "").trim();
}

module.exports = { buildAttachmentNote, buildDeviceConnectScript, connect, cleanupRemoteAttachments, connectWithRetry, createRemoteFile, deleteRemoteFile, downloadRemoteFile, ensureDeviceControlKey, exec, finalizeDeviceControl, getAgentSdkBridgeStatus, getClaudeModelStatus, handleToolPayload, installAgentSdkBridge, isSshResourceMissing, listRemoteDir, loadDeviceTemplate, markDeviceControlDisabled, mimeFromPath, mkdirSftpParents, readDeviceControlIpTrack, readRemoteFile, renameRemoteFile, runClaude, safeRemoteFileName, sftpParentDirs, shellQuote, statRemoteFile, uninstallAgentSdkBridge, updateClaudeAutoCompactWindow, updateClaudeModel, updateClaudeModelEntry, verifyConnection, withTimeout, writeRemoteFile, writeSftp };