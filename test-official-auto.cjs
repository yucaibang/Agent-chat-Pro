"use strict";
// v3.55.0「官方自动」测试：跨厂商旗舰通道解析点全态（sentinel 覆写/默认兜底/缺 key 中文错/不干预）
const assert = require("assert");
const {
  OFFICIAL_AUTO_SENTINEL, OFFICIAL_AUTO_BASE_URL, OFFICIAL_AUTO_DEFAULT_MODEL, resolveOfficialAuto
} = require("./src/main/official-auto.cjs");
const { PULL_ENDPOINTS } = require("./src/main/cloud-models.cjs");

let pass = 0;
const t = (name, fn) => {
  try { fn(); pass += 1; console.log(`  ✅ ${name}`); }
  catch (error) { console.error(`  ❌ ${name}: ${error.message}`); process.exitCode = 1; }
};

t("sentinel/端点常量形态（渲染层与主进程对齐）", () => {
  assert.strictEqual(OFFICIAL_AUTO_SENTINEL, "__official_auto__");
  assert.strictEqual(OFFICIAL_AUTO_BASE_URL, "https://api.openai.com/v1");
  assert.strictEqual(OFFICIAL_AUTO_DEFAULT_MODEL.length > 0, true);
});
t("非 sentinel 返回 null（不干预原服务商通道）", () => {
  assert.strictEqual(resolveOfficialAuto({ model: "glm-4.7-flash" }, { apiKey: "k1" }), null);
  assert.strictEqual(resolveOfficialAuto({}, null), null);
});
t("sentinel + 有 key → 通道覆写四字段（provider/baseURL/apiKey/model）", () => {
  const r = resolveOfficialAuto({ model: OFFICIAL_AUTO_SENTINEL }, { apiKey: "  k1  ", model: "gpt-5.4-pro" });
  assert.strictEqual(r.provider, "openai");
  assert.strictEqual(r.baseURL, OFFICIAL_AUTO_BASE_URL);
  assert.strictEqual(r.apiKey, "k1"); // trim 语义
  assert.strictEqual(r.model, "gpt-5.4-pro");
});
t("sentinel + 未填模型 → 默认旗舰档兜底", () => {
  const r = resolveOfficialAuto({ model: OFFICIAL_AUTO_SENTINEL }, { apiKey: "k1", model: "" });
  assert.strictEqual(r.model, OFFICIAL_AUTO_DEFAULT_MODEL);
});
t("sentinel + key 缺失 → 中文错误（不静默降级当前服务商）", () => {
  // v3.57.0 内嵌密钥：本机（构建机）=实测命中内置 key（key 缺失分支走不到）；
  // 其他环境=中文报错。两环境都自洽通过。
  // v3.58.0：壳文件在场≠key 可用（embedded 的 loader 桥依赖 asar 派生件 jsc/.enc，工作树壳
  // require 失败=管线收尾清派生件后的正常态）——「在场」以 require 实测为准
  const hasEmbedded = (() => {
    try { return Boolean(String(require("./src/main/official-auto-embedded.cjs").apiKey || "").trim()); } catch { return false; }
  })();
  if (hasEmbedded) {
    const r = resolveOfficialAuto({ model: OFFICIAL_AUTO_SENTINEL }, { apiKey: "" });
    assert.ok(r, "构建机/装机有内置 key 时未自填应命中内置");
  } else {
    assert.throws(() => resolveOfficialAuto({ model: OFFICIAL_AUTO_SENTINEL }, { apiKey: "" }), /尚未配置 API 密钥/, "无内置且未自填应中文报错");
  }
});
t("拉取端点：officialAuto 挂 OpenAI 官方 /models（bearer）", () => {
  assert.strictEqual((PULL_ENDPOINTS.officialAuto || {}).url, `${OFFICIAL_AUTO_BASE_URL}/models`);
  assert.strictEqual((PULL_ENDPOINTS.officialAuto || {}).auth, "bearer");
});

// ── v3.55.0 自查修复形态守门（装机前自查轮）────────────────────────────
// 行为级守门覆盖到 official-auto.cjs 与 cloud-models.cjs；main.cjs/renderer.js 挂 electron
// 依赖链不可直接 require，接线类修复用「源码锚点唯一性 + 声明顺序」形态守门（v3.50.2 先例）。
const fs = require("fs");
const path = require("path");
const readSrc = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8");

const expectOnce = (src, gate, needle) => {
  const count = src.split(needle).length - 1;
  assert.strictEqual(count, 1, `[${gate}] 锚应恰现 1 次，实得 ${count}：${needle}`);
};
const expectTwice = (src, gate, needle) => {
  const count = src.split(needle).length - 1;
  assert.strictEqual(count, 2, `[${gate}] 锚应恰现 2 次，实得 ${count}：${needle}`);
};
const expectOrder = (src, gate, needles) => {
  let pos = -1;
  for (const needle of needles) {
    const at = src.indexOf(needle, pos + 1);
    assert.ok(at > pos, `[${gate}] 顺序断言失败（后锚早于前锚）：${needle}`);
    pos = at;
  }
};

const mainSrc = readSrc("src/main/main.cjs");
const rendererSrc = readSrc("src/renderer/renderer.js");

t("自查修复①②锚：闸三态前移 + 覆写唯一 + isAnthropicProvider 按覆写后通道且先声明", () => {
  expectTwice(mainSrc, "修复①", "let sendCloudConfig = cloudConfig;"); // v3.56.0：executeCloudCompact 同源闸三态（chat:send + cloud:compact 双路）
  expectOnce(mainSrc, "修复①", 'const isOfficialAuto = String(cloudConfig.model || "") === OFFICIAL_AUTO_SENTINEL;');
  expectOnce(mainSrc, "修复②", 'let isAnthropicProvider = sendCloudConfig.provider === "anthropic";');
  // 消费点两处（工具循环 L1801/L1914 消息组装），不断言唯一性，只断言顺序（声明先于首个消费点）
  // TDZ 顺序：覆写声明 → isAnthropicProvider 声明 → 工具闭包首个消费点
  expectOrder(mainSrc, "修复②", [
    "let sendCloudConfig = cloudConfig;",
    'let isAnthropicProvider = sendCloudConfig.provider === "anthropic";',
    "if (isAnthropicProvider) {"
  ]);
});

t("自查修复①锚：旧覆写块已删（无重复判定残留）", () => {
  expectTwice(mainSrc, "修复①-旧块", "sendCloudConfig = { ...cloudConfig, ...resolveOfficialAuto"); // v3.56.0：云端压缩路同源覆写
});

t("自查修复⑤锚：connection:test 哨兵按 officialAuto 覆写（不再带厂商密钥+哨兵验证）", () => {
  expectOnce(mainSrc, "修复⑤", 'if (String(config.model || "") === OFFICIAL_AUTO_SENTINEL) {');
  expectOnce(mainSrc, "修复⑤", "Object.assign(config, resolveOfficialAuto(config, savedConfig.officialAuto));");
});

t("自查修复③①锚：浮层拉取切 officialAuto + 厂商回退守卫 + 旗舰项写独立模型域", () => {
  expectOnce(rendererSrc, "修复③①", 'const isAutoFetch = String(currentModel) === OFFICIAL_AUTO_SENTINEL;');
  expectOnce(rendererSrc, "修复③①", 'const fetchProvider = isAutoFetch ? "officialAuto" : provider;');
  expectOnce(rendererSrc, "修复③①", "if (!models && !isAutoFetch && Array.isArray");
  expectOnce(rendererSrc, "修复③①", "officialAutoModel: pickValue");
  expectOrder(rendererSrc, "修复③①", [
    "const isAutoFetch = String(currentModel) === OFFICIAL_AUTO_SENTINEL;",
    'const fetchProvider = isAutoFetch ? "officialAuto" : provider;',
    "officialAutoModel: pickValue"
  ]);
});

t("自查修复③②锚：设置页拉取切 officialAuto + 防 key 抢先 + pullModels 放行", () => {
  expectOnce(rendererSrc, "修复③②", "const isOfficialAutoFetch = modelSelected === OFFICIAL_AUTO_SENTINEL;");
  expectOnce(rendererSrc, "修复③②", 'const fetchProvider = isOfficialAutoFetch ? "officialAuto" : provider;');
  expectOnce(rendererSrc, "修复③②", "const apiKey = isOfficialAutoFetch ? \"\" :");
  expectOnce(rendererSrc, "修复③②", "(!isOfficialAutoFetch && config.pullModels === false)");
});

t("自查修复④锚：composeThinkButton 中文标签短路（不含全大写转写）+ 非 sentinel 保持转写", () => {
  expectOnce(rendererSrc, "修复④", 'const name = String(model || "") === OFFICIAL_AUTO_SENTINEL ? OFFICIAL_AUTO_LABEL : formatThinkModelName(model);');
});

console.log(`\n官方自动（official-auto）测试：${pass}/12 全绿`);
