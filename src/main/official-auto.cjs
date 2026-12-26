"use strict";

// v3.55.0「官方自动」：云端模式模型选择器的跨厂商常驻选项（任意服务商下都显示）。
// 选中即切 OpenAI 官方旗舰通道 —— baseURL 固定官方端点、密钥走独立加密存储面
//（officialAutoApiKeyEncrypted，与云端密钥同款 safeStorage 链）、模型默认现役 mini 档可手填。
//
// 设计拍板（用户 2026-12-26）：「API 则作为云端模式的模型选项，叫做"官方自动"，任意厂商都显示」。
// - sentinel = "__official_auto__"：程序注入的模型选项值（非用户自由文本，无注入面）；
//   落 settings.cloudAiModel 后由本模块解析点覆写云端通道四字段（provider/baseURL/apiKey/model）。
// - 代理沿用用户已存代理设置（cloudConfig.proxy 原样透传，OpenAI 直连不通时走 ACP 代理面）。
// - 密钥缺失时报中文错误（不静默降级到当前服务商——「官方自动」语义就是官方通道）。

const OFFICIAL_AUTO_SENTINEL = "__official_auto__";
const OFFICIAL_AUTO_BASE_URL = "https://api.openai.com/v1";
const OFFICIAL_AUTO_DEFAULT_MODEL = "gpt-5.4-mini";
/** 渲染层/日志里的友好显示名（顶行、气泡、下拉）。 */
const OFFICIAL_AUTO_LABEL = "官方自动（OpenAI 旗舰）";

/**
 * 官方自动解析点（纯函数，单测直吃）。
 * @param {object} cloudConfig - getCloudAiConfig() 返回面（至少含 model）
 * @param {{apiKey?, model?}} officialAuto - settings 的官方自动段
 * @returns {null | {provider:"openai", baseURL:string, apiKey:string, model:string}}
 *   null = 非官方自动（不干预，调用方沿用原通道）
 * @throws 密钥未配置时中文错误（调用方 catch → 发送失败展示）
 */
function resolveOfficialAuto(cloudConfig, officialAuto) {
  const model = String((cloudConfig || {}).model || "");
  if (model !== OFFICIAL_AUTO_SENTINEL) return null;
  const apiKey = String((officialAuto || {}).apiKey || "").trim();
  if (!apiKey) {
    throw new Error("「官方自动」尚未配置 API 密钥：请到 设置中心 → 云端 AI → 官方自动 填入 OpenAI 密钥。");
  }
  const oaModel = String((officialAuto || {}).model || "").trim() || OFFICIAL_AUTO_DEFAULT_MODEL;
  return {
    provider: "openai",
    baseURL: OFFICIAL_AUTO_BASE_URL,
    apiKey,
    model: oaModel
  };
}

module.exports = {
  OFFICIAL_AUTO_SENTINEL,
  OFFICIAL_AUTO_BASE_URL,
  OFFICIAL_AUTO_DEFAULT_MODEL,
  OFFICIAL_AUTO_LABEL,
  resolveOfficialAuto
};
