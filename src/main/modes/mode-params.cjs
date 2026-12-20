"use strict";

/**
 * 模式参数映射 — 将 UI 层的模式参数转换为 CLI/API 参数。
 *
 * 用法：在构建命令或 Bridge start 消息时，调用 buildModeParams(mode, sessionId)
 * 将模式配置注入到命令行或 Bridge 协议中。
 */

const { BUILTIN_MODES, HALLUCINATION_MAP, ENERGY_MAP, THINKING_MAP } = require("./mode-defaults.cjs");
const { getMode } = require("./mode-manager.cjs");
const { shellQuote } = require("../protocol.cjs");
const { appendAskConvention } = require("../ask-convention.cjs"); // v3.25.0：ask 约定块注入（三 builder 统一接线）

// v3.24.1：SSH/本机思考挡位合法值域（与 mode-manager validateThinkingLevel 同域）
// v3.24.2：加入 eco 挡（节能零注入；挡位序列 eco 最前）
const THINKING_LEVEL_VALUES = ["eco", "none", "low", "medium", "high"];

/**
 * 清理模型名 — 移除上下文窗口标记等非标准后缀。
 * 例如: "glm-5.1:cloud[1m]" → "glm-5.1:cloud"
 *       "deepseek-chat[128k]" → "deepseek-chat"
 *       "claude-sonnet-4-20250514" → "claude-sonnet-4-20250514"（不变）
 */
function sanitizeModelName(model) {
  if (typeof model !== "string") return model;
  return model.replace(/\[[^\]]*\]$/g, "").trim() || model;
}

/**
 * 根据模式 ID 构建完整的 CLI 参数列表。
 * @param {string} modeId - 模式 ID（内置或自定义）
 * @param {string} prompt - 用户消息
 * @param {string|null} sessionId - 会话 ID（续接时传入）
 * @param {object} config - 连接配置（含 wakeName, workingDirectory, skipPermissions 等）
 * @returns {string} 完整的命令行字符串
 */
function buildCommandWithMode(modeId, prompt, sessionId, config) {
  const mode = resolveMode(modeId, config);
  const args = ["-p", prompt, "--output-format", "stream-json", "--include-partial-messages", "--verbose"];

  // model：清理模型名后缀（如 [1m]），传给 --model 参数
  if (mode.modelConfig?.model) {
    const cleanModel = sanitizeModelName(mode.modelConfig.model);
    if (cleanModel) args.push("--model", cleanModel);
  }

  // maxTokens：不透传 CLI（v3.49.3）——claude CLI 没有 --max-tokens 选项
  // （2.1.x 实测 unknown option '--max-tokens'，直连/本机新会话首聊必炸）；
  // 该字段仅对云端 API 请求体与 Bridge（Agent SDK options.maxTokens）生效，
  // 命令行路径一律不透传，mode.maxTokens 数据本体保留不清理

  // thinkingLevel（v3.49.3 顺修两件）：①官方 claude CLI 根本没有 --thinking-level
  //   （2.1.288/2.1.309 两端 doctor 实测均 unknown option）→ THINKING_MAP 已换值
  //   "--effort <level>"（现行 CLI 思考控制点，合法值 low/medium/high/xhigh/max）；
  //   ②THINKING_MAP 值带空格，此前 push 成单个数组元素 → shellQuote 后成
  //   '--effort medium' 一个 argv → 虚构 unknown option（实测 argv 切分单串不拆）。
  // 拆成「flag + 档位」两个参数传递
  const thinkingFlag = THINKING_MAP[mode.thinkingLevel];
  if (thinkingFlag) {
    const spaceAt = thinkingFlag.indexOf(" ");
    if (spaceAt > 0) {
      args.push(thinkingFlag.slice(0, spaceAt), thinkingFlag.slice(spaceAt + 1));
    } else {
      args.push(thinkingFlag);
    }
  }

  // 权限模式：SSH 直连无法交互确认权限，统一使用 bypassPermissions
  // Bridge 模式通过 onPermissionRequest 回调实现交互式确认
  args.push("--allow-dangerously-skip-permissions", "--permission-mode", "bypassPermissions");

  // 会话续接
  if (sessionId) args.push("--resume", sessionId);

  // v3.25.0：ask_user 约定块注入 + 工作模式提示词（--append-system-prompt，
  // 不污染用户正文、不进 resume 历史）。直接直 CLI 此前从未把 mode.systemPrompt
  // 传给 CLI（既有行为缺陷），本版顺带修复——工作模式提示词与 ask 约定在此路一并对齐生效
  const appendPrompt = appendAskConvention(mode.systemPrompt || "");
  if (appendPrompt.trim()) args.push("--append-system-prompt", appendPrompt);

  const wakeName = String(config.wakeName || "claude").trim();
  const command = [wakeName, ...args].map(shellQuote).join(" ");
  const workingDirectory = String(config.workingDirectory || "").trim();
  return workingDirectory
    ? `cd -- ${shellQuote(workingDirectory)} && exec ${command}`
    : `exec ${command}`;
}

/**
 * 构建 Bridge start 消息参数（用于 Bridge 模式）。
 * @param {string} modeId - 模式 ID
 * @param {string} prompt - 用户消息
 * @param {string|null} sessionId - 会话 ID
 * @param {object} config - 连接配置
 * @returns {object} Bridge start 消息对象
 */
function buildBridgeStartWithMode(modeId, prompt, sessionId, config) {
  const mode = resolveMode(modeId, config);
  // 清理 modelConfig 中的模型名后缀（如 [1m]、[128k]），避免 CLI 报 unrecognized_model
  const rawModelConfig = mode.modelConfig || {};
  const modelConfig = { ...rawModelConfig };
  if (modelConfig.model && typeof modelConfig.model === "string") {
    modelConfig.model = sanitizeModelName(modelConfig.model);
  }
  return {
    type: "start",
    prompt,
    automatic: Boolean(mode.skipPermissions),
    workingDirectory: config.workingDirectory || "",
    claudePath: config.wakeName || "claude",
    sessionId: sessionId || "",
    // Pro 扩展参数
    maxTokens: mode.maxTokens,
    thinkingLevel: mode.thinkingLevel,
    hallucinationControl: mode.hallucinationControl,
    energyPriority: mode.energyPriority,
    // v3.25.0：ask_user 约定块随既有 systemPrompt 字段下发（agent-sdk-bridge.mjs
    // L262-263 已实锤识别该字段 → SDK options.systemPrompt），幂等拼接防重复叠加
    systemPrompt: appendAskConvention(mode.systemPrompt || ""),
    // v3.53.0 桥面工具挂载（in-process acptools server;bridge-tools.mjs 同轮部署,旧桥忽略此字段零破坏）
    bridgeTools: Boolean(config.bridgeTools),
    modelConfig
  };
}

/**
 * v3.24.1：挡位偏好覆盖（纯函数供直测）— settings.thinkingChoices.ssh[modeId] 高于模式默认挡位。
 * 挡位属会话偏好（与云端 thinkingChoices.cloud[provider/model] 同构），不写模式定义——
 * v3.24.0 装机 bug 修复：内置工作模式上调整挡位不再撞「内置模式不可修改」守卫。
 * @param {object} mode - 模式对象（应为副本）
 * @param {string} modeId - 工作模式 ID
 * @param {object} thinkingChoices - settings.thinkingChoices（{ ssh: { [modeId]: level } }）
 * @returns {object} 覆盖后的模式对象（无合法偏好时原样返回）
 */
function applyThinkingChoice(mode, modeId, thinkingChoices) {
  if (!mode) return mode;
  // v3.54.4（装机复验「换权限思考挡位被篡改」实锤）：统一键 ssh.default（会话级常量，与工作模式/权限
  // 解耦）→ 旧键 ssh[modeId] → ssh.regular 兼容链——renderer 侧 readSshThinkingLevel 同语义。
  const sshChoices = thinkingChoices?.ssh || {};
  const choice = String(sshChoices.default ?? sshChoices[modeId] ?? sshChoices.regular ?? "").trim();
  if (THINKING_LEVEL_VALUES.includes(choice)) return { ...mode, thinkingLevel: choice };
  return mode;
}

/** 读取 settings.thinkingChoices（settings.cjs 依赖 electron，延迟 require + 兜底，不污染纯函数测试） */
function readThinkingChoices() {
  try { return ((require("../settings.cjs").getSettings() || {}).thinkingChoices) || {}; }
  catch { return {}; }
}

/**
 * 解析模式配置 — 合并内置/自定义模式、全局设置和挡位偏好。
 * @param {string} modeId
 * @param {object} config - 全局连接配置
 * @returns {object} 最终的模式配置
 */
function resolveMode(modeId, config) {
  const fallback = BUILTIN_MODES.regular;
  // v3.24.1：保证副本——fallback 是 BUILTIN_MODES 常量引用，后续字段覆盖不得污染内置常量。
  // v3.45.5 教训：接入节点级 override 时曾把下方尾部 return 改成对 const 绑定重赋值——
  //   严格模式运行时必炸（Assignment to constant variable，本机引擎/SSH 直连每轮必炸），
  //   守门 A 组行为级真跑当场揪出；const→let 恢复原语义（字段覆盖+偏好替换均不炸）
  let mode = { ...(getMode(modeId) || fallback) };

  // 全局 skipPermissions 可以覆盖模式设置
  if (config?.skipPermissions && !mode.skipPermissions) {
    mode.skipPermissions = true;
    mode.permissionMode = "bypassPermissions";
  }

  // v3.24.1：挡位偏好覆盖（SSH/Bridge/本机三链共用此汇聚点；未调整时用模式默认挡位）
  // v3.45.5 群成员节点级挡位（最高优先）：workgroup-chat 的 runRunnerMemberTurn 以池节点
  // thinkingLevel 随行（cloud 成员的 thinking.choice 注入同语义——每成员独立挡位不互相污染）。
  // 合法值域校验（与 THINKING_LEVEL_VALUES 同域），空/非法=不覆盖，回退会话偏好或模式默认。
  mode = applyThinkingChoice(mode, modeId, readThinkingChoices());
  const override = String(config?.thinkingLevelOverride || "").trim();
  if (THINKING_LEVEL_VALUES.includes(override)) return { ...mode, thinkingLevel: override };
  return mode;
}

/**
 * 获取幻觉抑制参数（用于未来 API 模式）。
 * @param {string} level - strict | standard | creative
 * @returns {{ temperature: number, topP: number }}
 */
function getHallucinationParams(level) {
  return HALLUCINATION_MAP[level] || HALLUCINATION_MAP.standard;
}

/**
 * 获取能耗优先参数（用于未来 API 模式）。
 * @param {string} priority - quality | balanced | economy
 * @returns {{ maxTurns: number|null }}
 */
function getEnergyParams(priority) {
  return ENERGY_MAP[priority] || ENERGY_MAP.balanced;
}

/**
 * 构建本地模式 CLI 参数数组（用于 spawn 调用）。
 * 注意：-p 标志不带参数值，prompt 通过 stdin 传入。
 * @param {string} modeId - 模式 ID
 * @param {string|null} sessionId - 会话 ID
 * @param {object} config - 连接配置
 * @returns {string[]} CLI 参数数组（不含命令名）
 */
function buildLocalArgsWithMode(modeId, sessionId, config) {
  const mode = resolveMode(modeId, config);
  const args = ["-p", "--output-format", "stream-json", "--include-partial-messages", "--verbose"];

  // model：清理模型名后缀（如 [1m]），传给 --model 参数
  if (mode.modelConfig?.model) {
    const cleanModel = sanitizeModelName(mode.modelConfig.model);
    if (cleanModel) args.push("--model", cleanModel);
  }

  // maxTokens：不透传 CLI（v3.49.3）——claude CLI 没有 --max-tokens 选项
  // （2.1.x 实测 unknown option '--max-tokens'，直连/本机新会话首聊必炸）；
  // 该字段仅对云端 API 请求体与 Bridge（Agent SDK options.maxTokens）生效，
  // 命令行路径一律不透传，mode.maxTokens 数据本体保留不清理

  // thinkingLevel（v3.49.3 顺修两件）：①官方 claude CLI 根本没有 --thinking-level
  //   （2.1.288/2.1.309 两端 doctor 实测均 unknown option）→ THINKING_MAP 已换值
  //   "--effort <level>"（现行 CLI 思考控制点，合法值 low/medium/high/xhigh/max）；
  //   ②THINKING_MAP 值带空格，此前 push 成单个数组元素 → shellQuote 后成
  //   '--effort medium' 一个 argv → 虚构 unknown option（实测 argv 切分单串不拆）。
  // 拆成「flag + 档位」两个参数传递
  const thinkingFlag = THINKING_MAP[mode.thinkingLevel];
  if (thinkingFlag) {
    const spaceAt = thinkingFlag.indexOf(" ");
    if (spaceAt > 0) {
      args.push(thinkingFlag.slice(0, spaceAt), thinkingFlag.slice(spaceAt + 1));
    } else {
      args.push(thinkingFlag);
    }
  }

  // 权限模式：本机模式同样无法交互确认权限，统一使用 bypassPermissions
  args.push("--allow-dangerously-skip-permissions", "--permission-mode", "bypassPermissions");

  // 会话续接
  if (sessionId) args.push("--resume", sessionId);

  // v3.25.0：ask_user 约定块注入 + 工作模式提示词（--append-system-prompt；
  // 本机 claude 引擎此前同样从未传 mode.systemPrompt，本版顺带修复对齐）
  const appendPrompt = appendAskConvention(mode.systemPrompt || "");
  if (appendPrompt.trim()) args.push("--append-system-prompt", appendPrompt);

  return args;
}

module.exports = { buildCommandWithMode, buildBridgeStartWithMode, buildLocalArgsWithMode, resolveMode, applyThinkingChoice, getHallucinationParams, getEnergyParams, sanitizeModelName };