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

const KINDS = ["skill", "shortcut", "preference"];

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

/** 保存一条（重名拒绝；容量护栏）；args={kind,name,content,conversationId?} */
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
  bucket.push(entry);
  saveLibrary(userDataDir, library);
  return entry;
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
    const rows = skills.slice(0, PROMPT_MAX_SKILLS).map((entry) => `- ${entry.name}：${String(entry.content).split("\n")[0].slice(0, 80)}`);
    segments.push("【已沉淀技能索引】以下是用户积累的做事方法/经验，与你当前任务相关时主动应用其要点：\n" + rows.join("\n") + (skills.length > PROMPT_MAX_SKILLS ? `\n（共 ${skills.length} 条，仅展示前 ${PROMPT_MAX_SKILLS} 条）` : ""));
  }
  return "\n\n" + segments.join("\n\n");
}

module.exports = {
  FILE_NAME,
  LIMITS,
  KINDS,
  normalizeKind,
  loadLibrary,
  saveLibrary,
  saveEntry,
  deleteEntry,
  buildSkillsPrompt,
  kindLabel,
  emptyLibrary
};
