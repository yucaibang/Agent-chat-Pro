"use strict";

/**
 * v3.24.0 模型思考调节（Codex 风格挡位面板）——挡位表 + 四字段族参数映射。
 *
 * 背景调研结论（2026-10-13，官方文档一手交叉验证：DeepSeek/阿里百炼/OpenAI Codex/硅基流动/
 * aiproxy 归一化矩阵）：各家「原生思考挡位」是四字段族并存的现实，不存在统一参数——
 *  ① reasoning_effort（枚举挡位）：OpenAI（minimal~xhigh，挡位随模型各异）、DeepSeek（low/high/max）、
 *     智谱 GLM（七档，默认 max）、xAI Grok（low/high）、Gemini OpenAI 兼容层（none/low/medium/high）
 *  ② thinking.type（开关）：智谱/Kimi（enabled/disabled）、豆包（auto/disabled）、DeepSeek（开关+effort 并存）
 *  ③ enable_thinking（布尔）：阿里百炼（Qwen 系）、硅基流动（Qwen3/GLM-4.6/DeepSeek-V3.2）
 *  ④ thinking_budget（数字）：豆包/Qwen/硅基流动（超限模型立即收输出）
 * 另：Anthropic 原生 Messages 分支走 thinking.budget_tokens（数字挡，≤max_tokens）；
 *  Gemini 3 系 OpenAI 兼容层 reasoning_effort=none/low/high。
 *
 * 设计：resolveThinkingProfile(provider, model) 按服务商+模型返回该模型的「原生挡位集」，
 * 输入栏面板按挡位集渲染滑条；applyOpenAiThinking / applyAnthropicThinking 把用户选的挡位
 * 注入请求体（未命中模型/未选择挡位 → 零注入，绝不给未知端点乱传参数）。
 * SSH/本机 claude 引擎不走此表——走工作模式 thinkingLevel（v3.49.3 起 CLI 落点=--effort，
 * 官方 claude CLI 无 --thinking-level，2.1.288/2.1.309 doctor 实测均 unknown option）。
 */

const SS = { off: "关", minimal: "最低", low: "低", medium: "中", high: "高", xhigh: "超高", ultra: "Ultra", max: "Max", on: "开", auto: "自动", none: "关", dynamic: "动态" };

/** v3.49.0 ECO 挡「真实省」映射（用户实测：默认档 vs eco 档发一个问号 token 仅差 15
 *  ——旧 v3.24.2 语义「eco=零注入」实锤虚假节省：零注入=服务商用其默认思考挡（各家旗舰默认
 *  是高挡思考），与默认档同耗。本版改语义：eco=强制该模型真实最低思考注入。
 *  优先级：off（开关族=关思考，真省零开销）→ minimal（OpenAI 最省挡）→ low（其余 effort 族最省挡）
 *  → 兜底取挡位集首挡。开关族有 off 的（deepseek/zhipu/kimi/glm/qwen/豆包/硅基）直接关思考；
 *  OpenAI 系无 off 映射到 minimal；xAI 只有 low/high 映射到 low。 */
function ecoChoiceFor(levels) {
  const ids = (Array.isArray(levels) ? levels : []).map((l) => l && l.id);
  for (const cand of ["off", "minimal", "low"]) {
    if (ids.includes(cand)) return cand;
  }
  return ids.length ? ids[0] : "";
}

/** 挡位 → UI 标签（label 优先取挡位表自带，缺省查 SS） */
function levelLabel(level) {
  const raw = typeof level === "object" && level !== null ? level : { id: level };
  if (raw.label) return raw.label;
  return `${SS[raw.id] || raw.id}`;
}

/** SSH / 本机 claude 引擎挡位（模式 thinkingLevel 同款语义，none=不传 --effort）
 *  v3.24.2：eco 挡插最前；v3.49.0：eco 改真实省（强制浅思考，旧「零注入=CLI 默认挡」
 *  被用户实测证伪为虚假节省），挡位文案统一 默认/轻度/中等/最高；
 *  v3.49.3：CLI 落点换 --effort（官方无 --thinking-level） */
const SSH_LEVELS = [
  { id: "eco", label: "ECO", hint: "真实省 token：强制浅思考（--effort low）" },
  { id: "off", label: "默认", hint: "不传 --effort（CLI 默认）" },
  { id: "low", label: "轻度", hint: "较浅思考，省 token 且更快" },
  { id: "medium", label: "中等", hint: "常规深度（Claude 默认档位）" },
  { id: "high", label: "最高", hint: "最深思考，适合复杂任务" }
];

/** Anthropic 原生分支挡位：预算数字挡（budget_tokens），off=关闭 extended thinking */
const ANTHROPIC_BUDGET = { off: 0, low: 4096, medium: 12288, high: 24576 };

/** 家族注入器：把用户选挡位写进 OpenAI 兼容请求体（body 原地改；choice 无效则不动） */
const INJECTORS = {
  /** 纯 reasoning_effort 枚举（OpenAI/xAI/Gemini 兼容层） */
  reasoning_effort(body, choice, levels) {
    if (!hasChoice(levels, choice)) return false;
    body.reasoning_effort = choice === "off" ? "none" : choice === "dynamic" ? body.reasoning_effort : choice;
    if (choice === "dynamic") delete body.reasoning_effort; // 动态=服务商默认
    return true;
  },
  /** thinking.type 开关（+可选 effort）——OpenAI 兼容 Chat Completions 顶层参数 */
  thinking_type_effort(body, choice, levels, meta) {
    if (!hasChoice(levels, choice)) return false;
    if (choice === "off") {
      body.thinking = { type: "disabled" };
      if (meta.offDeletesEffort) delete body.reasoning_effort;
      return true;
    }
    body.thinking = { type: meta.enabledValue || "enabled" };
    if (meta.effortFor) { const mapped = meta.effortFor(choice); if (mapped) body.reasoning_effort = mapped; }
    return true;
  },
  /** enable_thinking 布尔 + thinking_budget（百炼/硅基流动） */
  enable_thinking_budget(body, choice, levels) {
    if (!hasChoice(levels, choice)) return false;
    if (choice === "off") { body.enable_thinking = false; delete body.thinking_budget; return true; }
    body.enable_thinking = true;
    const level = levels.find((l) => l.id === choice);
    let budget = level && level.budget;
    if (budget === -1) delete body.thinking_budget; // 动态=不限制
    else if (budget) body.thinking_budget = budget;
    return true;
  }
};

function hasChoice(levels, choice) {
  return levels.some((l) => l.id === choice);
}

/**
 * v3.57.0 按图精确挡位表（用户 2027-01-01 供 10 张豆包客户端截图实锤，逐厂商逐型号适—not
 * 一锅端）：模型名特征匹配、跨 provider 生效（豆包聚合端点下的 Kimi/DeepSeek/Qwen/GLM 模型
 * 名照旧带品牌词，直连端点同名命中），命中优先于下方家族兜底链。挡位注入到公开 API 不存在
 * 一一对应枚举的（如豆包客户端「低/中/高」），按该端点真实能力收敛（4.0 思考开关）——
 * 用户拉错挡也不会报错：400 剥思考参数自动重发一次（cloud-chat stripThinkingFrom 兜底）。
 * 无图的型号（MiniMax M4/Air/AirX/FlashX/Luna/Sol 等）保守零臆造：MiniMax 品牌词直接 null。
 * 归一：doubao-seed-2-1-lite 这类「数字-数字」段先并成 2.1（真实模型 id 用 - 代小数点）。
 */
function resolveExactModelProfile(m) {
  const norm = m.replace(/(\d)[-_\s](\d)/g, "$1.$2");
  const version = (v) => new RegExp(String(v).replace(/\./g, "\\."));

  // 豆包 Seed 系：2.2 Turbo 低/中/高（图1/图4）；2.1 Lite 自动/低/中/高（图3，详情默认自动）；
  // 2.1 Pro 低/中/高（图4）；其余 Seed 型号走家族兜底（自动/关）
  if (/(doubao|seed)/.test(norm)) {
    if (version("2.2").test(norm) && /turbo/.test(norm)) return { family: "doubao_exact", model: m, levels: levelsOf("doubao3") };
    if (version("2.1").test(norm) && /lite/.test(norm)) return { family: "doubao_exact", model: m, levels: levelsOf("doubaoLite") };
    if (version("2.1").test(norm) && /pro/.test(norm)) return { family: "doubao_exact", model: m, levels: levelsOf("doubao3") };
    return null;
  }
  // DeepSeek V4 系：低/中/高/极高/最高（图2 V4.1 Flash 实锤、图9 V4 Pro 实锤；V4 同代统一）
  if (/deepseek/.test(norm) && /(v4|4\.1)/.test(norm)) {
    return { family: "deepseek_v4", model: m, levels: levelsOf("effort5") };
  }
  // Kimi：K3.2 Flash 低/高/最高（图5 实锤）；K3.1 系低/中/高/极高/最高（图6 K3.1 Pro 高速
  // 实锤；K3.1 Pro 正体同代同挡位集，仅速度倍率差）；其余 Kimi/K2 系走家族兜底（开关）
  if (/kimi/.test(norm)) {
    if (/k3\.2/.test(norm) && /flash/.test(norm)) return { family: "kimi", model: m, levels: levelsOf("k323") };
    if (/k3\.1/.test(norm)) return { family: "kimi", model: m, levels: levelsOf("effort5") };
    return null;
  }
  // GLM 5 系：低/高/最高（图8 GLM 5.4、图10 GLM 5.3/5.3 Flash 实锤——5.3 Flash 底栏常显
  // 「低」同此集；4.x 系仍走家族开关档）
  if (/glm/.test(norm) && /^\s*[-a-z]*5(\.\d+)?/i.test(norm.slice(norm.indexOf("glm") + 3))) {
    return { family: "zhipu", model: m, levels: levelsOf("glm3") };
  }
  // Qwen 4 Max / 3.8 Max：低/高/极高（图7 实锤；3.8 Max 同族推）；其余 Qwen 走家族链
  if (/qwen/.test(norm) && /(qwen.?4|qwen.?3\.8)/.test(norm) && /max/.test(norm)) {
    return { family: "qwen4", model: m, levels: levelsOf("qwen4") };
  }
  return null;
}

/** 模型挡位表（匹配链：按图精确表 → provider 精判家族兜底；未命中=null=不支持思考调节） */
function resolveThinkingProfile(provider, model) {
  const p = normalizeProvider(provider);
  const m = String(model || "").toLowerCase().trim();
  if (!m) return null;
  // v3.57.0：按图精确挡位表先行（见 resolveExactModelProfile 注释），未命中走家族兜底链
  const exact = resolveExactModelProfile(m);
  if (exact) return exact;
  // MiniMax 系（M4/M4 高速等，豆包清单有计费率、无挡位图）——终局保守：null（零挡位零注入），
  // 不给家族兜底误挂「自动/关」档（聚合端点注入 thinking 到 MiniMax 模型无实锤依据）
  if (/minimax/.test(m)) return null;
  const isProvider = (ids) => ids.includes(p);

  // Anthropic 原生 Messages 分支（provider=anthropic 或 claude 系模型）
  if (isProvider(["anthropic"]) || /^claude/.test(m)) {
    return { family: "anthropic_budget", model, levels: levelsOf("anthropic") };
  }
  // DeepSeek：thinking.type 开关 + reasoning_effort 三档（low/high/max）
  if (isProvider(["deepseek"]) || /^deepseek/.test(m)) {
    return { family: "deepseek", model, levels: levelsOf("deepseek") };
  }
  // 智谱 GLM：5.x 系七挡（effort+开关并存）；4.x 纯开关闭挡
  if (isProvider(["zhipu"]) || /^glm/.test(m)) {
    const levels = /^glm-?(5|v?\d+\.\d+)/.test(m) && /^glm-?5/.test(m) ? levelsOf("glm5") : levelsOf("glmswitch");
    return { family: "zhipu", model, levels };
  }
  // Kimi（moonshot）：thinking.type 纯开关
  if (isProvider(["moonshot"]) || /^(kimi|moonshot)/.test(m)) {
    return { family: "kimi", model, levels: levelsOf("kimi") };
  }
  // 豆包 Seed 系：thinking.type auto/disabled（Seed 系深思考常开）
  if (isProvider(["doubao"]) || /^doubao/.test(m)) {
    return { family: "doubao", model, levels: levelsOf("doubao") };
  }
  // Gemini：3 系两挡（none/low/high）；2.5 系四挡（兼容层 reasoning_effort）
  if (isProvider(["google"]) || /^gemini/.test(m)) {
    const levels = /^gemini-?3/.test(m) ? levelsOf("gemini3") : levelsOf("gemini2");
    return { family: "google", model, levels };
  }
  // 硅基流动：模型前缀混合（qwen3.5+ / glm-5 / deepseek-v4 → effort 族；qwen3-/glm-4/deepseek-v3.2 → 开关族）
  if (isProvider(["siliconflow"])) {
    if (/^qwen3\.[5-9]/.test(m)) return { family: "siliconflow_effort", model, levels: levelsOf("qwenEffort") };
    if (/^glm-?5/.test(m)) return { family: "siliconflow_effort", model, levels: levelsOf("glm5") };
    if (/^deepseek-?v4/.test(m)) return { family: "siliconflow_effort", model, levels: levelsOf("deepseek") };
    if (/^(qwen3-|glm-?4\.6|deepseek-?v3\.2)/.test(m)) return { family: "siliconflow_switch", model, levels: levelsOf("siliconswitch") };
    return null; // 硅基流动其余模型（非思考类）不注入
  }
  // xAI：grok 系支持 reasoning_effort 两挡（官方实锤 low/high；xai provider 下非 grok 模型零注入）
  if (isProvider(["xai"]) || /^grok/.test(m)) {
    if (!/^grok/.test(m)) return null;
    return { family: "xai", model, levels: levelsOf("xai") };
  }
  // OpenAI：effort 枚举（codex 系/新旗舰附超高挡）
  if (isProvider(["openai"]) || /^(gpt-|o[134])/.test(m)) {
    const levels = levelsOf("openai", m);
    if (!levels) return null;
    return { family: "openai", model, levels };
  }
  // 阿里百炼（qwen provider）：Qwen 系 enable_thinking + thinking_budget
  if (isProvider(["qwen", "dashscope"]) || /^qwen/.test(m)) {
    if (/^qwen3\.[5-9]/.test(m)) return { family: "qwen", model, levels: levelsOf("qwenEffort") };
    return { family: "qwen", model, levels: levelsOf("qwenSwitch") };
  }
  return null; // custom / 未知模型零注入（防未知端点拒收非标参数）
}

function normalizeProvider(provider) {
  return String(provider || "").trim().toLowerCase();
}

/**
 * v3.35.7 群聊思考面板「预计消耗倍数」表（用户需求：群内成员档位叠在输入栏面板里、
 * 每节下方显示预计消耗倍数）。口径：相对「无思考注入」请求的 token 总消耗倍率估算
 * （思考 token 演进档位成本单调上升；off/on/开 关系型挡位=不注入基准 ×1）。
 * 纯 UI 展示值，不参与注入/计费（真实计费依服务商账单）。
 */
const LEVEL_COST = {
  off: 1, on: 1, none: 1, dynamic: 1, eco: 1,           // 不注入/开关类 = 基准倍数
  minimal: 1.1,
  low: 1.6,
  medium: 2.5,
  high: 4,
  xhigh: 6,
  ultra: 8,
  max: 10
};

/** 挡位集出口统一盖 cost 章（群聊面板按 cost 渲染「预计消耗倍数 ×N」） */
function withCost(levels) {
  return (Array.isArray(levels) ? levels : []).map((l) => ({ ...l, cost: l.cost ?? LEVEL_COST[l.id] ?? 1 }));
}

/** 挡位集构造（集中定义便于单测断言「挡位随模型各异」） */
function levelsOf(kind, extra) {
  return withCost(levelsRaw(kind, extra));
}

function levelsRaw(kind, extra) {
  switch (kind) {
    case "anthropic":
      return [
        { id: "off", label: "关", hint: "关闭扩展思考（默认）" },
        { id: "low", label: "低", hint: "思考预算 4096" },
        { id: "medium", label: "中", hint: "思考预算 12288" },
        { id: "high", label: "高", hint: "思考预算 24576（自动钳进 max_tokens）" }
      ];
    case "deepseek":
      return [
        { id: "off", label: "关", hint: "thinking.type=disabled" },
        { id: "low", label: "低", hint: "reasoning_effort=low" },
        { id: "high", label: "高", hint: "reasoning_effort=high（官方默认）" },
        { id: "max", label: "Max", hint: "reasoning_effort=max（最深思考）" }
      ];
    case "glm5":
      return [
        { id: "off", label: "关", hint: "thinking.type=disabled" },
        { id: "low", label: "低" },
        { id: "medium", label: "中" },
        { id: "high", label: "高" },
        { id: "xhigh", label: "超高" },
        { id: "ultra", label: "Ultra" },
        { id: "max", label: "Max", hint: "智谱默认挡" }
      ];
    case "glmswitch":
    case "kimi":
      return [
        { id: "off", label: "关", hint: "thinking.type=disabled" },
        { id: "on", label: "开", hint: "thinking.type=enabled（默认）" }
      ];
    case "siliconswitch":
      return [
        { id: "off", label: "关", hint: "enable_thinking=false" },
        { id: "on", label: "开", hint: "enable_thinking=true（默认）" }
      ];
    case "doubao":
      return [
        { id: "auto", label: "自动", hint: "thinking.type=auto（默认）" },
        { id: "off", label: "关", hint: "thinking.type=disabled" }
      ];
    case "gemini3":
      return [
        { id: "off", label: "关", hint: "reasoning_effort=none" },
        { id: "low", label: "低" },
        { id: "high", label: "高" }
      ];
    case "gemini2":
      return [
        { id: "off", label: "关", hint: "reasoning_effort=none" },
        { id: "low", label: "低" },
        { id: "medium", label: "中" },
        { id: "high", label: "高" }
      ];
    // ── v3.57.0 按图精确挡位集（挡位名称/数量逐厂商对齐客户端 UI，非一锅端）──
    case "doubao3": // 豆包 2.2 Turbo / 2.1 Pro（图1/图4）：低/中/高
      return [
        { id: "low", label: "低" },
        { id: "medium", label: "中" },
        { id: "high", label: "高" }
      ];
    case "doubaoLite": // 豆包 2.1 Lite（图3）：自动/低/中/高（详情默认显示自动）
      return [
        { id: "auto", label: "自动", hint: "默认（模型自行决定思考深度）" },
        { id: "low", label: "低" },
        { id: "medium", label: "中" },
        { id: "high", label: "高" }
      ];
    case "effort5": // DeepSeek V4 系（图2/图9）与 Kimi K3.1 系（图6）：低/中/高/极高/最高
      return [
        { id: "low", label: "低" },
        { id: "medium", label: "中", hint: "注入为模型默认深度" },
        { id: "high", label: "高" },
        { id: "xhigh", label: "极高", hint: "API 无独立枚举，注入与「高」同档" },
        { id: "max", label: "最高" }
      ];
    case "k323": // Kimi K3.2 Flash（图5）：低/高/最高
      return [
        { id: "low", label: "低" },
        { id: "high", label: "高" },
        { id: "max", label: "最高" }
      ];
    case "glm3": // GLM 5 系（图8/图10）：低/高/最高
      return [
        { id: "low", label: "低" },
        { id: "high", label: "高" },
        { id: "max", label: "最高", hint: "智谱默认挡" }
      ];
    case "qwen4": // Qwen 4 Max / 3.8 Max（图7）：低/高/极高（预算阶梯收尾=不限）
      return [
        { id: "low", label: "低", hint: "思考预算 1024", budget: 1024 },
        { id: "high", label: "高", hint: "思考预算 32768", budget: 32768 },
        { id: "xhigh", label: "极高", hint: "不设预算上限（交给服务商）", budget: -1 }
      ];
    case "openai": {
      const m = String(extra || "").toLowerCase();
      const levels = [
        { id: "minimal", label: "最低", hint: "近乎不思考，最快最省" },
        { id: "low", label: "低" },
        { id: "medium", label: "中", hint: "默认挡" },
        { id: "high", label: "高" }
      ];
      // Codex 系/新旗舰支持 Extra high（调研实锤：挡位随模型各异）
      if (/codex/.test(m) || /gpt-5\.[1-9]/.test(m)) levels.push({ id: "xhigh", label: "超高", hint: "仅部分模型支持" });
      return levels;
    }
    case "xai":
      return [
        { id: "low", label: "低", hint: "reasoning_effort=low" },
        { id: "high", label: "高", hint: "reasoning_effort=high（官方仅 low/high 两挡）" }
      ];
    case "qwenEffort":
      return [
        { id: "off", label: "关", hint: "enable_thinking=false" },
        { id: "low", label: "低", hint: "思考预算 1024", budget: 1024 },
        { id: "medium", label: "中", hint: "思考预算 8192", budget: 8192 },
        { id: "high", label: "高", hint: "思考预算 32768", budget: 32768 }
      ];
    case "qwenSwitch":
      return [
        { id: "off", label: "关", hint: "enable_thinking=false" },
        { id: "on", label: "开", hint: "enable_thinking=true（默认思考，预算交给服务商）" }
      ];
    default:
      return [];
  }
}

/**
 * OpenAI 兼容请求体注入（buildChatBody 末尾调用；未命中/无 choice/无效 choice=零注入）
 * v3.49.0：ECO 挡不再零注入（虚假节省实测实锤）——映射到该模型真实最低挡：
 * 开关族→off（关思考最省）、OpenAI 系→minimal、xAI 等→low；
 * @returns {boolean} 是否发生注入（供测试断言与日志）
 */
function applyOpenAiThinking(body, context) {
  let { provider, model, choice } = context || {};
  if (!body || typeof body !== "object" || !choice) return false;
  const profile = resolveThinkingProfile(provider, model);
  if (!profile) return false;
  if (choice === "eco") choice = ecoChoiceFor(profile.levels) || choice; // ECO=真实最低挡注入
  const { family, levels } = profile;
  switch (family) {
    case "anthropic_budget":
      return false; // Anthropic 原生体只在 applyAnthropicThinking 注入
    case "openai":
    case "xai":
      return INJECTORS.reasoning_effort(body, choice, levels);
    case "google":
      return INJECTORS.reasoning_effort(body, choice, levels);
    case "deepseek":
      return INJECTORS.thinking_type_effort(body, choice, levels, {
        enabledValue: "enabled",
        effortFor: (c) => (["low", "high", "max"].includes(c) ? c : "")
      });
    case "deepseek_v4": // v3.57.0 按图五挡（低/中/高/极高/最高）：公开 API 无「中/极高」独立枚举，按能力收敛
      return INJECTORS.thinking_type_effort(body, choice, levels, {
        enabledValue: "enabled",
        effortFor: (c) => ({ low: "low", high: "high", xhigh: "high", max: "max" }[c] || "")
      });
    case "doubao_exact": // v3.57.0 豆包 Seed 系按图挡位：低/中/高=enabled、自动=auto、关=disabled
      if (!hasChoice(levels, choice)) return false;
      if (choice === "auto") { body.thinking = { type: "auto" }; return true; }
      return INJECTORS.thinking_type_effort(body, choice, levels, { enabledValue: "enabled" });
    case "qwen4": // v3.57.0 Qwen 4/3.8 Max 三挡：enable_thinking + 预算阶梯（低 1024/高 32768/极高不限）
      return INJECTORS.enable_thinking_budget(body, choice, levels);
    case "zhipu":
      return INJECTORS.thinking_type_effort(body, choice, levels, {
        enabledValue: "enabled",
        effortFor: (c) => (["off", "on"].includes(c) ? "" : c) // GLM-4.x 纯开关不带 effort
      });
    case "kimi":
      return INJECTORS.thinking_type_effort(body, choice, levels, { enabledValue: "enabled" });
    case "doubao":
      return INJECTORS.thinking_type_effort(body, choice, levels, { enabledValue: "auto" });
    case "siliconflow_switch":
      return INJECTORS.enable_thinking_budget(body, choice, levels); // 调研实锤：qwen3-/glm-4.6/deepseek-v3.2 用 enable_thinking 布尔
    case "qwen":
    case "siliconflow_effort":
      if (/^qwen3\.[5-9]/.test(String(model).toLowerCase())) {
        return INJECTORS.enable_thinking_budget(body, choice, levels);
      }
      if (family === "siliconflow_effort" && /^deepseek-?v4/.test(String(model).toLowerCase())) {
        return INJECTORS.thinking_type_effort(body, choice, levels, {
          enabledValue: "enabled",
          effortFor: (c) => (["low", "high", "max"].includes(c) ? c : "")
        });
      }
      if (family === "siliconflow_effort" && /^glm-?5/.test(String(model).toLowerCase())) {
        return INJECTORS.thinking_type_effort(body, choice, levels, { enabledValue: "enabled" });
      }
      return INJECTORS.enable_thinking_budget(body, choice, levels);
    default:
      return false;
  }
}

/**
 * Anthropic 原生 Messages 请求体注入（buildAnthropicBody 末尾调用）
 * 挡位→thinking.budget_tokens（数字挡）；off=不注入 thinking（官方默认关闭）。
 * v3.49.0：ECO 挡同语义走 off——Claude 官方默认关闭扩展思考，不注入即零思考开销（真实省）。
 * budget 必须 < max_tokens（官方硬约束），超限自动钳到 max_tokens - 1024，最低 1024。
 * @returns {boolean}
 */
function applyAnthropicThinking(body, context) {
  const { provider, model, choice: rawChoice, maxTokens } = context || {};
  // v3.49.0：ECO→off 归一（Claude 关扩展思考=零思考开销=真实省，挡位集无 eco 由这里收敛）
  const eco = rawChoice === "eco";
  const choice = eco ? "off" : rawChoice;
  if (!body || typeof body !== "object" || !choice || choice === "off") return false;
  const profile = resolveThinkingProfile(provider, model);
  if (!profile || profile.family !== "anthropic_budget") return false;
  if (!hasChoice(profile.levels, choice)) return false;
  const budget = ANTHROPIC_BUDGET[choice] || 0;
  if (!budget) return false;
  const maxTokensNum = Number(body.max_tokens || maxTokens || 4096);
  const headroom = maxTokensNum - 1024; // 官方约束 budget < max_tokens，留 1024 输出余量
  if (headroom < 1024) return false; // max_tokens 太小放不下最小心智预算（1024），放弃注入
  body.thinking = { type: "enabled", budget_tokens: Math.min(budget, headroom) };
  return true;
}

/** 挡位记忆归一（settings.thinkingChoices：仅允许对象/字符串值，防呆不防语义） */
function normalizeThinkingChoices(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const out = {};
  for (const key of Object.keys(input)) {
    if (!key) continue;
    const value = input[key];
    if (typeof value === "string") out[key] = value.slice(0, 32);
    else if (value === null || value === undefined) out[key] = "";
    else if (typeof value === "object") {
      const nested = {};
      for (const k of Object.keys(value)) if (typeof value[k] === "string") nested[k] = value[k].slice(0, 32);
      if (Object.keys(nested).length) out[key] = nested;
    }
  }
  return out;
}

module.exports = {
  SSH_LEVELS,
  ANTHROPIC_BUDGET,
  levelLabel,
  resolveThinkingProfile,
  ecoChoiceFor,
  applyOpenAiThinking,
  applyAnthropicThinking,
  normalizeThinkingChoices
};