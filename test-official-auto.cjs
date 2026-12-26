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
  let message = "";
  try { resolveOfficialAuto({ model: OFFICIAL_AUTO_SENTINEL }, { apiKey: "" }); }
  catch (error) { message = error.message; }
  assert.ok(/官方自动/.test(message) && /密钥/.test(message), `应为中文缺密钥提示，实得：${message}`);
});
t("拉取端点：officialAuto 挂 OpenAI 官方 /models（bearer）", () => {
  assert.strictEqual((PULL_ENDPOINTS.officialAuto || {}).url, `${OFFICIAL_AUTO_BASE_URL}/models`);
  assert.strictEqual((PULL_ENDPOINTS.officialAuto || {}).auth, "bearer");
});

console.log(`\n官方自动（official-auto）测试：${pass}/6 全绿`);
