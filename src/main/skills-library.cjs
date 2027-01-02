"use strict";

const fs = require("fs");
const path = require("path");

/**
 * v3.50.0 技能库（skills library）— 技能自生长的落库与 system prompt 注入
 *
 * 三层沉淀模型（用户拍板「技能/口令/判断词汇」原话落地）：
 *  - skill       给 AI 看的知识卡：按需注入索引行，AI 认为相关时再 read_file 细读（如有工作目录）
 *  - shortcut    给用户用的输入模板：渲染层快捷面板点选填入输入框（不进 prompt）
 *  - preference  用户长期约定/判断词汇：自动全量拼进 system prompt 尾部（知识库积累面）
 *
 * 沉淀链路：AI 按 SAVE_SKILL_HINT 输出 ```save_skill 块 → 渲染层沉淀卡 → 用户点保存 →
 *  IPC skills:save → 本模块落库。容量护栏防 prompt 爆炸（见 LIMITS）。
 */

const FILE_NAME = "skills.json";
const LIMITS = {
  skill: 100,
  shortcut: 60,
  preference: 40
};
const MAX_NAME_LEN = 40;
const MAX_CONTENT_LEN = 8000;
const PROMPT_MAX_SKILLS = 60;   // 注入 system prompt 的技能索引行数上限
const PROMPT_PREF_LINE_LEN = 200; // 单条判断词汇注入截断

// v3.62.0 技能=工具封装（Harness 设计案 s3）：skill 条目可选绑定「执行面」——
// tools（工具白名单）+ policy（三态审批策略）。老条目无字段=undefined（默认不过滤，向后兼容）。
const KINDS = ["skill", "shortcut", "preference"];
const SKILL_POLICIES = ["auto", "ask", "deny"];
const MAX_SKILL_TOOLS = 20;     // 单技能工具白名单上限（防声明爆炸）
const TOOL_NAME_PATTERN = /^[a-zA-Z0-9_.\-]+$/; // 内置工具名 / mcp__服务__工具 形态
/** 激活技能收窄时永远保留的对话元工具（通信刚需——收窄不能把 AI 卡哑） */
const SKILL_CORE_TOOLS = ["ask_user", "rename_conversation"];

function libraryPath(userDataDir) { return path.join(userDataDir, FILE_NAME); }

function emptyLibrary() { return { skill: [], shortcut: [], preference: [] }; }

function normalizeKind(kind) {
  const value = String(kind || "").trim().toLowerCase();
  if (!KINDS.includes(value)) throw new Error(`skill 类型无效：${kind || "(空)"}（可用 skill/shortcut/preference）`);
  return value;
}

function loadLibrary(userDataDir) {
  try {
    const raw = JSON.parse(fs.readFileSync(libraryPath(userDataDir), "utf8"));
    const lib = emptyLibrary();
    for (const kind of KINDS) if (Array.isArray(raw[kind])) lib[kind] = raw[kind];
    return lib;
  } catch {
    return emptyLibrary();
  }
}

/** 原子落盘（tmp+rename，断电不截断——schedule/IDE 保存同型先例） */
function saveLibrary(userDataDir, library) {
  fs.mkdirSync(userDataDir, { recursive: true });
  const target = libraryPath(userDataDir);
  const tmp = `${target}.tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  fs.writeFileSync(tmp, JSON.stringify(library, null, 2), "utf8");
  fs.renameSync(tmp, target);
}

/** 保存一条（重名拒绝；容量护栏）；args={kind,name,content,conversationId?,tools?,policy?}
 *  v3.62.0：kind=skill 时可带 tools（工具白名单，数组/逗号分隔字符串均可）+ policy（auto/ask/deny）。
 *  bindingTools 只对 skill 生效（口令/判断词汇无执行面）；未声明=null 向后兼容。 */
function saveEntry(userDataDir, library, args) {
  const kind = normalizeKind(args.kind);
  const name = String(args.name || "").trim().slice(0, MAX_NAME_LEN);
  if (!name) throw new Error("技能保存缺 name（起个简短名字）。");
  const content = String(args.content || "").trim().slice(0, MAX_CONTENT_LEN);
  if (!content) throw new Error("技能保存缺 content（沉淀的具体内容）。");
  const bucket = library[kind];
  if (bucket.length >= LIMITS[kind]) throw new Error(`${kind} 类已达上限（${LIMITS[kind]} 条），请先在技能面板删除不再需要的条目。`);
  if (bucket.some((entry) => entry.name === name)) throw new Error(`已存在同名${kind === "skill" ? "技能" : kind === "shortcut" ? "口令" : "判断词汇"}「${name}」，换一个名字。`);
  const entry = { id: `skl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, kind, name, content, createdAt: new Date().toISOString() };
  if (kind === "skill") {
    const tools = normalizeSkillTools(args.tools);
    if (tools) entry.tools = tools; // 缺字段不落（老形态零差异，向后兼容）
    const policy = normalizeSkillPolicy(args.policy);
    if (policy) entry.policy = policy;
  }
  bucket.push(entry);
  saveLibrary(userDataDir, library);
  return entry;
}

/** v3.62.0 工具白名单清洗（纯函数）：数组（元素含逗号分隔样态也拆开）/字符串均吃；
 *  超 ${MAX_SKILL_TOOLS} 截断、非法名丢弃、去重；空净集返回 null（=未绑定，向后兼容）。 */
function normalizeSkillTools(raw) {
  const pool = Array.isArray(raw) ? raw : String(raw || "").split(",");
  const seen = new Set();
  for (const item of pool) {
    const name = String(item || "").trim();
    if (!name || !TOOL_NAME_PATTERN.test(name) || seen.has(name)) continue;
    seen.add(name);
    if (seen.size >= MAX_SKILL_TOOLS) break;
  }
  return seen.size ? [...seen] : null;
}

/** v3.62.0 审批策略清洗（纯函数）：auto/ask/deny 三字面；未声明/非法=null（=按 ask 现状） */
function normalizeSkillPolicy(raw) {
  const value = String(raw || "").trim().toLowerCase();
  return SKILL_POLICIES.includes(value) ? value : null;
}

/** v3.62.0 保留面计算（纯函数·守门点）：激活技能集 → 允许工具名单 Set——
 *  = SKILL_CORE_TOOLS ∪ 各绑定技能 tools 并集（含 mcp__ 前缀名直接放行）；
 *  全无绑定 = null（调用方不过滤=原样，老技能/未绑定技能不改变工具面）。 */
function skillAllowedToolNames(activeSkillEntries) {
  const entries = (Array.isArray(activeSkillEntries) ? activeSkillEntries : []).filter((entry) => entry && Array.isArray(entry.tools) && entry.tools.length);
  if (!entries.length) return null;
  const allowed = new Set(SKILL_CORE_TOOLS);
  for (const entry of entries) for (const name of entry.tools) allowed.add(String(name));
  return allowed;
}

/** v3.62.0 交集过滤（纯函数）：按 skillAllowedToolNames 名单过滤 OpenAI tools 定义面 */
function filterToolDefsBySkill(toolDefs, activeSkillEntries) {
  const allowed = skillAllowedToolNames(activeSkillEntries);
  if (!allowed) return toolDefs;
  return (Array.isArray(toolDefs) ? toolDefs : []).filter((def) => {
    const name = def && def.function ? def.function.name : "";
    return name && allowed.has(name);
  });
}

function deleteEntry(userDataDir, library, id) {
  for (const kind of KINDS) {
    const index = library[kind].findIndex((entry) => entry.id === String(id || "").trim());
    if (index >= 0) {
      const [removed] = library[kind].splice(index, 1);
      saveLibrary(userDataDir, library);
      return removed;
    }
  }
  throw new Error(`找不到要删除的条目（id: ${id}）。`);
}

/** kind 中文名 */
function kindLabel(kind) {
  return kind === "skill" ? "技能" : kind === "shortcut" ? "口令" : "判断词汇";
}

/** system prompt 注入段：判断词汇全文 + 技能索引行（口令不进 prompt；空库返回 ""）
 *  形态与 ASK_USER_HINT/plan 约定段同风格；幂等（main.cjs 每轮重建 prompt 无重复风险） */
function buildSkillsPrompt(library) {
  if (!library) return "";
  const prefs = (library.preference || []).filter((entry) => entry && entry.content);
  const skills = (library.skill || []).filter((entry) => entry && entry.name);
  if (!prefs.length && !skills.length) return "";
  const segments = [];
  if (prefs.length) {
    segments.push("【用户长期偏好（判断词汇，务必遵守）】\n" + prefs.map((entry, index) => `${index + 1}. ${String(entry.content).slice(0, PROMPT_PREF_LINE_LEN)}`).join("\n"));
  }
  if (skills.length) {
    // v3.62.0：带执行面绑定的技能在索引行标注绑定工具与激活方式（技能=工具封装 s3）
    const rows = skills.slice(0, PROMPT_MAX_SKILLS).map((entry) => {
      const base = `- ${entry.name}：${String(entry.content).split("\n")[0].slice(0, 80)}`;
      if (Array.isArray(entry.tools) && entry.tools.length) {
        const policyNote = entry.policy === "deny" ? "；声明期内这些工具对我禁用" : entry.policy === "auto" ? "；声明期内自动放行" : "";
        return `${base}（执行面：${entry.tools.join("/")}${policyNote}；严格执行该技能前先输出 \`\`\`skill_use 块声明激活）`;
      }
      return base;
    });
    segments.push("【已沉淀技能索引】以下是用户积累的做事方法/经验，与你当前任务相关时主动应用其要点：\n" + rows.join("\n") + (skills.length > PROMPT_MAX_SKILLS ? `\n（共 ${skills.length} 条，仅展示前 ${PROMPT_MAX_SKILLS} 条）` : ""));
  }
  return "\n\n" + segments.join("\n\n");
}

module.exports = {
  FILE_NAME,
  LIMITS,
  KINDS,
  SKILL_POLICIES,
  SKILL_CORE_TOOLS,
  MAX_SKILL_TOOLS,
  normalizeKind,
  normalizeSkillTools,
  normalizeSkillPolicy,
  skillAllowedToolNames,
  filterToolDefsBySkill,
  loadLibrary,
  saveLibrary,
  saveEntry,
  deleteEntry,
  buildSkillsPrompt,
  kindLabel,
  emptyLibrary
};
