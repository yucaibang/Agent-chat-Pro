"use strict";

/**
 * 云端模式附件注入（v3.56.0，用户令 bug7「云端模式AI无法读用户上传的文件」）
 *
 * 实锤：旧链 attachments 在 cloud 分支只落元数据（name/size/mimeType 进 writeLog + addUserMessage
 * 只存文件名）——buildMessages 仅带 msg.text，AI 收到的消息序列零附件内容=云端模式 AI 永远看不到
 * 用户上传的东西（SSH/本机链附件会写盘交给 CLI，云端无 CLI 无文件系统，靠消息注入）。
 *
 * 注入策略（当轮请求注入、不落库正文——历史消息重复膨胀防）：
 *  ① 文本/代码类 → 尾注段「📎 附件 filename:\n```…内容```」（每件 ≤ 200,000 字符，超出截断标注）
 *  ② 图片类     → 视觉消息格式（OpenAI 形态 image_url data URL / Anthropic 形态 base64 source），
 *                 附加到消息序列最后一条 user 消息（content 升数组形态）
 *  ③ 其他二进制 → 注入文件名+大小+指引说明（云端 API 通道无法解析压缩包/文档等二进制格式，
 *                 需求方改 SSH/本机模式由 AI 直接读文件）
 * 群聊链暂不注入（群成员轮云消息由 workgroup-chat 组装，后续版本再接）。
 */

const TEXT_EXTENSIONS = new Set([
  "txt", "md", "markdown", "json", "jsonl", "csv", "tsv", "log", "xml", "yml", "yaml",
  "js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "rb", "go", "rs", "java", "kt", "c", "h",
  "cpp", "hpp", "cs", "php", "sh", "bash", "zsh", "ps1", "bat", "cmd", "sql", "ini", "conf",
  "toml", "properties", "env", "vue", "svelte", "astro", "scss", "less", "tex", "rst", "toml"
]);

// v3.56.1 修复（装机前自查 Bug#5 附带）：移除 "bmp"，mime 判定收窄到双通道支持集。
// Anthropic 视觉通道仅支持 image/{jpeg,png,gif,webp}；OpenAI 兼容通道同样不支持 bmp/heic/svg
// 直接读图。旧版 mime 分支 `mime.startsWith("image/")` 把 image/bmp、image/heic、image/tiff、
// image/avif、image/svg+xml 一律当图片 base64 注入 → Anthropic 必 400。修后：
// ① 扩展名白名单同步移除 bmp（bmp → image/bmp 不在白名单 → 落 binary 分支，如实引导改 SSH/本机）；
// ② mime 判定改为支持集白名单（SUPPORTED_IMAGE_MIMES），其余 image/* 亦落 binary。
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp"]);
const SUPPORTED_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/jpg", "image/gif", "image/webp"]);

const MAX_TEXT_CHARS = 200_000;     // 单文本附件注入上限（截断标注，不静默丢弃）
const MAX_IMAGES = 4;               // 视觉消息图片数量上限（超限列 skip 提示）
const MAX_IMAGE_BASE64_CHARS = 10_485_760; // 单图 base64 上限（≈7.5MB 原始字节；防超大截图拖爆请求）

const decodeUtf8 = (bytes) => {
  try { return Buffer.from(bytes).toString("utf8"); } catch { return ""; }
};

const hasBomOrBinary = (text) => {
  // 粗检二进制：UTF-8 解码后出现大量控制字符（排除常见空白）视为二进制
  let control = 0;
  const window = text.slice(0, 4096);
  for (const ch of window) {
    const code = ch.charCodeAt(0);
    if (code < 9 || (code > 13 && code < 32) || code === 127) control += 1;
  }
  return control / Math.max(1, window.length) > 0.1;
};

const extOf = (name) => {
  const match = String(name || "").toLowerCase().match(/\.([a-z0-9]+)$/);
  return match ? match[1] : "";
};

function classifyAttachment(file) {
  const name = String(file?.name || "未命名附件");
  const ext = extOf(name);
  const mime = String(file?.mimeType || "").toLowerCase();
  if (IMAGE_EXTENSIONS.has(ext) || SUPPORTED_IMAGE_MIMES.has(mime)) return "image";
  if (TEXT_EXTENSIONS.has(ext) || mime.startsWith("text/") || ext === "" || mime === "application/json") return "text";
  return "binary";
}

/** 单位可读 */
function humanSize(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1_048_576) return `${(n / 1_048_576).toFixed(1)} MB`;
  if (n >= 1_024) return `${(n / 1_024).toFixed(1)} KB`;
  return `${n} B`;
}

/**
 * 组装云端附件注入负载。
 * @param {Array<{name, mimeType, data: ArrayBuffer|Uint8Array}>} attachments
 * @returns {{ textBlocks: string[], images: Array<{name, mimeType, base64}>, notes: string[] }}
 */
function prepareCloudAttachments(attachments) {
  const textBlocks = [];
  const images = [];
  const notes = [];
  for (const file of Array.isArray(attachments) ? attachments : []) {
    const name = String(file?.name || "未命名附件");
    const bytes = file?.data ? new Uint8Array(file.data) : new Uint8Array();
    const kind = classifyAttachment(file);
    if (kind === "image") {
      const base64 = Buffer.from(bytes).toString("base64");
      if (!base64 || base64.length > MAX_IMAGE_BASE64_CHARS) {
        notes.push(`⚠ 图片「${name}」过大（${humanSize(bytes.length)}，云端通道单图上限约 7.5MB），未注入。`);
        continue;
      }
      if (images.length >= MAX_IMAGES) {
        notes.push(`⚠ 图片「${name}」未注入（云端通道单轮最多 ${MAX_IMAGES} 张）。`);
        continue;
      }
      // 兜底 mime 按 .jpg 扩展归一为正规 image/jpeg（Anthropic media_type 认 image/jpeg）
      const mime = String(file?.mimeType || "").toLowerCase() || (extOf(name) === "jpg" ? "image/jpeg" : `image/${extOf(name) || "png"}`);
      images.push({ name, mimeType: mime, base64 });
      continue;
    }
    if (kind === "text") {
      const text = decodeUtf8(bytes);
      if (hasBomOrBinary(text)) {
        notes.push(`⚠ 文件「${name}」疑似二进制内容（${humanSize(bytes.length)}），未按文本注入。`);
        continue;
      }
      const clipped = text.length > MAX_TEXT_CHARS ? `${text.slice(0, MAX_TEXT_CHARS)}\n…（内容超长已截断，全文 ${humanSize(text.length)}）` : text;
      textBlocks.push(`📎 附件 ${name}：\n\`\`\`\n${clipped}\n\`\`\``);
      continue;
    }
    // binary（压缩包/office 文档/pdf 等）
    notes.push(`⚠ 附件「${name}」（${humanSize(bytes.length)}）为二进制格式，云端 AI 通道无法读取其内容；需要 AI 直接处理文件时请改用 SSH 或本机模式。`);
  }
  return { textBlocks, images, notes };
}

/**
 * 把负载附加到消息序列最后一条 user 消息。
 * OpenAI 形态：content 升数组 [...{type:"text"}, ...{type:"image_url"}]；
 * Anthropic 形态：content 升数组 [...{type:"image"}, ...{type:"text"}]（惯例图片在前）。
 * 无图片：content 仍为字符串（原文本+尾注段）。
 * @returns {Array} 原 messages（就地/新数组以调用方为准——这里返回原数组引用，主进程当轮用后即弃）
 */
function applyCloudAttachmentsToMessages(messages, payload, options = {}) {
  const provider = String(options.provider || options.channel || "").toLowerCase();
  const list = Array.isArray(messages) ? messages : [];
  const lastUser = (() => {
    for (let i = list.length - 1; i >= 0; i--) if (list[i]?.role === "user") return list[i];
    return null;
  })();
  if (!lastUser) return list;
  if (!payload || (!payload.textBlocks?.length && !payload.images?.length && !payload.notes?.length)) return list;

  const textSuffix = [
    ...(payload.textBlocks || []),
    ...(payload.notes || [])
  ].join("\n\n");

  const isAnthropic = provider === "anthropic";
  const baseText = typeof lastUser.content === "string" ? lastUser.content : "";
  const textBlocks = Array.isArray(lastUser.content)
    ? (lastUser.content.filter((block) => block?.type === "text").map((block) => block.text || ""))
    : [baseText];

  if (isAnthropic) {
    const blocks = [];
    for (const image of payload.images || []) {
      blocks.push({ type: "image", source: { type: "base64", media_type: image.mimeType, data: image.base64 } });
    }
    // v3.56.1 修复（装机前自查 Bug#4）：纯图片负载（无文本附件/notes → textSuffix 空）时旧版
    // 不 push 任何 text 块 = 用户正文（textBlocks[0]）整体丢失，AI 只看到图不知道要干什么。
    // 修：textSuffix 或 baseText 任一存在都保留 text 块（与 OpenAI 分支同口径——两分支行为对齐）。
    const mergedText = `${textBlocks[0] || ""}${textSuffix ? `\n\n${textSuffix}` : ""}`;
    if (mergedText) blocks.push({ type: "text", text: mergedText }); // mergedText 为空（无正文无尾注）不 push 空块——Anthropic 拒空 text 块
    lastUser.content = blocks;
    return list;
  }

  // OpenAI 形态（含所有 OpenAI 兼容服务商）
  const blocks = [];
  for (const image of payload.images || []) {
    blocks.push({ type: "image_url", image_url: { url: `data:${image.mimeType};base64,${image.base64}` } });
  }
  const mergedText = `${textBlocks[0] || ""}${textSuffix ? `\n\n${textSuffix}` : ""}`;
  if (blocks.length) {
    blocks.unshift({ type: "text", text: mergedText });
    lastUser.content = blocks;
  } else if (textSuffix) {
    lastUser.content = `${baseText}\n\n${textSuffix}`;
  }
  return list;
}

module.exports = {
  applyCloudAttachmentsToMessages,
  classifyAttachment,
  prepareCloudAttachments,
  TEXT_EXTENSIONS,
  IMAGE_EXTENSIONS
};
