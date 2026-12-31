"use strict";

/**
 * 云端上下文压缩（v3.56.0，用户令 bug5「云端模式无法压缩上下文」）
 *
 * 实锤：executeCompact 旧版 cloud 模式硬拒绝（「云端模式直连 API，没有上下文压缩。」）；
 * 自动压缩 maybeAutoCompact 依赖 state.limit（仅 SSH/本机 init 事件提供），云端 limit=0 恒不触发。
 * 云端真实现=摘要压缩：构造一次摘要请求（历史 messages 喂给当前云端模型），产出摘要后
 * 主进程用「摘要系统消息+最近 N 条原消息」替换落库历史（conversations.compactConversationHistory）。
 * 摘要请求复用 sendCloudChat（思考挡位等注入不受影响——压缩请求不带 thinking，直连默认参数）。
 */

const COMPACT_KEEP_RECENT = 6; // 压缩后保留的最近消息条数
const MIN_HISTORY_FOR_COMPACT = 8; // 少于此条数不压（太短压了没收益）

const COMPACT_SYSTEM_PROMPT = "你是一个对话上下文压缩器。请把你收到的对话历史压缩成一段紧凑的摘要，供后续对话作为背景信息使用。保留：用户的目标与需求、已完成的工作与结论、重要决定、关键文件/命令/技术细节、未完成事项。丢弃寒暄与冗余。直接输出摘要正文，不要任何开场白或解释。";

const COMPACT_USER_INSTRUCTION = "（以上是完整对话历史。请按系统要求输出压缩摘要。）";

/** token 粗估（与渲染层 estimateTokens 同算法：英文约 4 字符/token，中文约 1.5，混合约 2.5）——
 * 压缩后 postTokens 上报/进度条重置用（云端无 CLI 边界事件，只能估算口径）。 */
function estimateTokens(text) {
  if (!text) return 0;
  let cjk = 0, latin = 0;
  for (const ch of String(text)) {
    if (/[一-鿿㐀-䶿　-〿＀-￯]/.test(ch)) cjk++;
    else if (/\S/.test(ch)) latin++;
  }
  return Math.ceil(cjk / 1.5 + latin / 4 + 1);
}

/** 普通历史消息（跳过工具卡片/plan/思考/空文本——只摘真实对话文本） */
function compactableMessages(conversation) {
  const messages = Array.isArray(conversation?.messages) ? conversation.messages : [];
  return messages.filter((msg) => {
    if (msg.role !== "user" && !(msg.role === "assistant" && !msg.draft)) return false;
    return String(msg.text || "").trim().length > 0;
  });
}

/**
 * 构造摘要请求消息序列（OpenAI 形态；Anthropic 由 sendCloudChat 的 buildAnthropicBody 统一转写）。
 * @param {Array} history - compactableMessages 输出
 * @param {string} instruction - 用户自定义压缩指令（compactInstruction 设置；空=默认指令）
 */
function buildCompactRequestMessages(history, instruction = "") {
  const systemPrompt = String(instruction || "").trim()
    ? `${COMPACT_SYSTEM_PROMPT}\n\n补充要求（用户自定义）：${String(instruction).trim()}`
    : COMPACT_SYSTEM_PROMPT;
  const messages = [{ role: "system", content: systemPrompt }];
  for (const msg of history) {
    const label = msg.role === "user" ? "用户" : "AI";
    messages.push({ role: "user", content: `【${label}】${msg.text}` });
  }
  messages.push({ role: "user", content: COMPACT_USER_INSTRUCTION });
  return messages;
}

/**
 * 执行云端摘要：流式请求收全文（压缩无副作用，无需思考注入/工具）。
 * @param {object} cloudConfig - getCloudAiConfig() 结果（可能已 sentinel 覆写）
 * @param {Array} history - 普通历史消息
 * @param {object} hooks - { onLog?(event, fields) }
 * @param {string} instruction - 用户自定义压缩指令（可空）
 * @returns {Promise<string>} 摘要文本
 */
async function summarizeConversation(cloudConfig, history, hooks = {}, instruction = "") {
  const { sendCloudChat } = require("./cloud-chat.cjs");
  const messages = buildCompactRequestMessages(history, instruction);
  let summary = "";
  // sendCloudChat 直接返回挂 cancel 的 promise（v3.56.0 核实：cloud-chat.cjs L540 return promise）
  // 压缩请求零思考注入/零工具=纯文本摘要（tools/thinking 字段不传，buildChatBody 不会带）
  await sendCloudChat(
    { apiKey: cloudConfig.apiKey, baseURL: cloudConfig.baseURL, model: cloudConfig.model, provider: cloudConfig.provider, maxTokens: cloudConfig.maxTokens, proxy: cloudConfig.proxy },
    messages,
    {
      onDelta: (text) => { summary += String(text || ""); },
      onReasoning: () => {},
      onStatus: () => {},
      onUsage: () => {},
      onLog: (event, fields) => hooks.onLog?.(event, fields)
    }
  );
  const text = String(summary || "").trim();
  if (!text) throw new Error("云端模型未返回摘要内容，请稍后重试。");
  return text;
}

module.exports = {
  COMPACT_KEEP_RECENT,
  MIN_HISTORY_FOR_COMPACT,
  buildCompactRequestMessages,
  compactableMessages,
  estimateTokens,
  summarizeConversation
};
