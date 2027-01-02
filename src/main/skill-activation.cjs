"use strict";

/**
 * v3.62.0 技能激活态（Harness 设计案 s3「技能=工具封装」运行面另一半）
 *
 * 语义：库条目的 tools/policy 字段只描述技能的执行面绑定；「激活」是运行态——
 * AI 在对话中输出 ```skill_use 块（{name:"技能名"}）声明严格执行某技能，主进程
 * 每轮从 AI 回复文本里解析块并登记到会话内存；下一轮起 toolDefinitions 按激活
 * 技能的 tools 并集收窄（SKILL_CORE_TOOLS 恒保留，see skills-library.cjs）。
 * ```skill_off（{name}）取消激活；对话结束/应用重启即整体失效，无持久化。
 *
 * 纯函数 + 进程内存，无 IO——单测直吃。
 */

/** 解析 AI 回复里的 skill_use / skill_off 声明块：
 *  支持 ```skill_use ... ``` 与 ~~~skill_use（fence 三/四波浪线不认——与渲染层 save_skill 同口径只认反引号围栏）；
 *  首行 JSON（{name}) 或裸名行均可（{name:"早报"} / 早报）；无名/非法块忽略不报错。
 *  返回 [{ name, action: "use" | "off" }]（按出现顺序，可重复）。 */
function parseSkillUseBlocks(text) {
  const source = String(text || "");
  const actions = [];
  const pattern = /```(skill_use|skill_off)\s*\n([\s\S]*?)(?:```|$)/g;
  let match;
  while ((match = pattern.exec(source)) !== null) {
    const action = match[1] === "skill_off" ? "off" : "use";
    const body = String(match[2] || "").trim();
    if (!body) continue;
    let name = "";
    try {
      // 首行 JSON 形态（{name:"…"}）：解析后拿不到 name = AI 写错形态 → 整块忽略（不猜裸名防误激活）
      const firstLine = body.split("\n").map((line) => line.trim()).find(Boolean) || "";
      if (firstLine.startsWith("{")) {
        const parsed = JSON.parse(firstLine);
        name = String(parsed.name || "").trim();
      }
      // 裸名形态：仅当首行不是 JSON 时按首非空行取名（截 40 字，技能名上限同 MAX_NAME_LEN）
      if (!name && !firstLine.startsWith("{")) {
        const bare = (body.split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("//"))[0] || "").slice(0, 40);
        name = bare.replace(/^[「『"']?|[」』"']?$/g, "").trim();
      }
    } catch { /* 非法块忽略 */ }
    if (name) actions.push({ name, action });
  }
  return actions;
}

/** 激活态仓库（每渲染会话一实例；conversationId 为键） */
function createSkillActivation() {
  /** @type {Map<string, Map<string, "use"|"off">>} conversationId → (skillName → 最近动作) */
  const activeState = new Map();

  return {
    /** 登记 AI 声明块（use/off 按 Skill 名最近动作为准）；未知技能名也登记（过滤阶段查库取条目，取不到=无绑定=不影响面） */
    apply: (conversationId, blocks) => {
      const key = String(conversationId || "");
      if (!key) return { applied: 0 };
      let map = activeState.get(key);
      if (!map) { map = new Map(); activeState.set(key, map); }
      let applied = 0;
      for (const block of (Array.isArray(blocks) ? blocks : [])) {
        const name = String(block.name || "").trim();
        if (!name) continue;
        map.set(name, block.action === "off" ? "off" : "use");
        applied += 1;
      }
      return { applied };
    },
    /** 会话当前激活技能名集（use 动作者） */
    list: (conversationId) => {
      const map = activeState.get(String(conversationId || ""));
      if (!map) return [];
      return [...map.entries()].filter(([, action]) => action === "use").map(([name]) => name);
    },
    /** 会话级清理（对话删除/归档时调用；不调也安全——内存面随重启清） */
    clear: (conversationId) => { activeState.delete(String(conversationId || "")); },
    /** 全清（测试用） */
    reset: () => { activeState.clear(); },
    size: () => activeState.size
  };
}

module.exports = { parseSkillUseBlocks, createSkillActivation };
