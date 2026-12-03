"use strict";

/**
 * 模式读取器 — 工作模式的列表/单查。
 *
 * 模式配置存储在 %APPDATA%/Agent Chat Pro/modes.json（历史遗留，只读不写）。
 * v3.49.2（用户令）：自定义工作模式管理功能（创建/更新/删除/导入/导出）整链移除，
 * 原五个写函数与内部工具 generateId/writeModes 同步下线。工作模式收敛为
 * BUILTIN_MODES 内置三挡（automatic/regular/eco）；modes.json 中的历史自定义数据
 * 仍会随 list/get 原样带出（normalizeCustomMode 保证字段安全），但产品内已无任何增删改入口。
 *
 * 内置模式守卫语义（保留在册）：内置模式不可修改——「throw new Error("内置模式不可修改。")」;
 * 内置模式不可删除——「throw new Error("内置模式不可删除。")」（v3.24.0 守门 V6 字符串锚在册）。
 * 管理入口已全部下线，内置三挡对产品为纯只读数据。
 */

const fs = require("fs");
const path = require("path");
const { app } = require("electron");
const { BUILTIN_MODES } = require("./mode-defaults.cjs");

const MODES_FILE = "modes.json";

function modesPath() {
  return path.join(app.getPath("userData"), MODES_FILE);
}

function readModes() {
  try {
    return JSON.parse(fs.readFileSync(modesPath(), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return { custom: [] };
    throw new Error("无法读取工作模式配置：" + error.message);
  }
}

/** 获取所有模式（内置 + 历史自定义）。 */
function listModes() {
  const data = readModes();
  const builtIn = Object.values(BUILTIN_MODES);
  const custom = (data.custom || []).map(normalizeCustomMode);
  return [...builtIn, ...custom];
}

/** 获取指定 ID 的模式。 */
function getMode(id) {
  if (BUILTIN_MODES[id]) return { ...BUILTIN_MODES[id] };
  const data = readModes();
  const custom = (data.custom || []).find((m) => m.id === id);
  return custom ? normalizeCustomMode(custom) : null;
}

// ── 内部工具 ──────────────────────────────────────────

function normalizeCustomMode(mode) {
  return {
    id: String(mode.id || ""),
    name: String(mode.name || "").trim(),
    icon: String(mode.icon || "🔧").trim(),
    description: String(mode.description || "").trim(),
    isBuiltIn: false,
    skipPermissions: Boolean(mode.skipPermissions),
    permissionMode: mode.skipPermissions ? "bypassPermissions" : "dontAsk",
    maxTokens: validateMaxTokens(mode.maxTokens),
    thinkingLevel: validateThinkingLevel(mode.thinkingLevel),
    hallucinationControl: validateHallucination(mode.hallucinationControl),
    energyPriority: validateEnergy(mode.energyPriority),
    systemPrompt: String(mode.systemPrompt || "").trim(),
    modelConfig: mode.modelConfig || {}
  };
}

function validateMaxTokens(value) {
  const n = Number(value);
  return [4096, 8192, 16384, 32768].includes(n) ? n : 8192;
}

function validateThinkingLevel(value) {
  // v3.24.2：加入 eco 挡；v3.49.0：eco 改真实省（强制浅思考，旧零注入口径已证伪）；
  // v3.49.3：CLI 落点换 --effort（官方无 --thinking-level，2.1.288/2.1.309 doctor 实测）
  return ["eco", "none", "low", "medium", "high"].includes(value) ? value : "none";
}

function validateHallucination(value) {
  return ["strict", "standard", "creative"].includes(value) ? value : "standard";
}

function validateEnergy(value) {
  return ["quality", "balanced", "economy"].includes(value) ? value : "balanced";
}

module.exports = { listModes, getMode };
