"use strict";

/**
 * v3.56.0 守门（工程清单：UI 十项 + 七 bugs + 新功能四件）
 *
 * A 组：云端压缩/附件两新模块行为级（纯 Node require，cloud-chat.cjs 用 require.cache mock 不走网络）
 * B 组：main.cjs 云端压缩接线锚（分流/防重入/两闸/密钥闸三态/落库与事件流/自动压缩绝对阈值/混淆登记）
 * C 组：渲染层新功能与 bugs 锚（欢迎语+居中/新年主题/粘贴上传/录音可视化/图标系统/进度条可读性/样式减负）
 * D 组：版本自洽（package.json ⇄ README badge）
 *
 * 沿用版本级测试架子（test-v3-45-2 同款 passed/failed/failures helper）。
 */

const path = require("path");
const fs = require("fs");
const assert = require("assert");

const ROOT = __dirname;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const mainSrc = read("src/main/main.cjs");
const rendererSrc = read("src/renderer/renderer.js");
const indexSrc = read("src/renderer/index.html");
const stylesSrc = read("src/renderer/styles.css");
const obfSrc = read("scripts/obfuscate.cjs");
const settingsSrc = read("src/main/settings.cjs");
const conversationsSrc = read("src/main/conversations.cjs");

let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { passed++; console.log(`  ✓ ${name}`); })
    .catch((error) => {
      failed++;
      failures.push({ name, message: error.message });
      console.log(`  ✗ ${name}`);
      console.log(`    ${error.message}`);
    });
}

/* ═══ A 组：云端压缩/附件模块行为级 ═══ */

const compact = require(path.join(ROOT, "src/main/cloud-compact.cjs"));
const attachments = require(path.join(ROOT, "src/main/cloud-attachments.cjs"));

// cloud-chat.cjs mock：require.cache 注入（summarizeConversation 函数体内 require——注入后 require 即得 mock）
const cloudChatAbs = require.resolve(path.join(ROOT, "src/main/cloud-chat.cjs"));
const savedCloudChatEntry = (() => {
  try { return require.cache[cloudChatAbs] || null; } catch { return null; }
})();
let lastCompactCall = null;
let compactDeltaScript = null; // (captured, hooks) => any
require.cache[cloudChatAbs] = {
  id: cloudChatAbs,
  filename: cloudChatAbs,
  loaded: true,
  exports: {
    sendCloudChat: async (cfg, messages, hooks) => {
      lastCompactCall = { cfg, messages, hooks };
      if (compactDeltaScript) return compactDeltaScript({ cfg, messages }, hooks);
      return undefined;
    }
  }
};

async function runModuleTests() {
  console.log("\n── A. 云端压缩/附件模块行为级（cloud-chat mock 零网络） ──");

  await test("A1. 常量口径：保留最近 6 条、少于 8 条不压", () => {
    assert.strictEqual(compact.COMPACT_KEEP_RECENT, 6, "COMPACT_KEEP_RECENT 应为 6");
    assert.strictEqual(compact.MIN_HISTORY_FOR_COMPACT, 8, "MIN_HISTORY_FOR_COMPACT 应为 8");
  });

  await test("A2. estimateTokens：空 0、英文约 4 字符/token、中文约 1.5、混合", () => {
    assert.strictEqual(compact.estimateTokens(""), 0, "空文本应为 0");
    assert.strictEqual(compact.estimateTokens("abcd"), 2, "4 latin → ceil(1)+1 = 2");
    assert.strictEqual(compact.estimateTokens("你好"), 3, "2 CJK → ceil(1.334)+1 = 3");
    const mixed = compact.estimateTokens("你好abcd");
    assert.ok(mixed >= 3 && mixed <= 4, `混合 8 字符应落在 3~4，实为 ${mixed}`);
  });

  await test("A3. buildCompactRequestMessages 默认指令：system 原文+【用户/AI】标签+收口指令", () => {
    const messages = compact.buildCompactRequestMessages([
      { role: "user", text: "帮我看看日志" },
      { role: "assistant", text: "日志显示磁盘满" }
    ]);
    assert.strictEqual(messages.length, 4, "system + 2 条历史 + 收口指令");
    assert.ok(messages[0].role === "system" && messages[0].content.includes("压缩成一段紧凑的摘要"), "system=压缩器指令原文");
    assert.strictEqual(messages[1].content, "【用户】帮我看看日志", "user 带标签");
    assert.strictEqual(messages[2].content, "【AI】日志显示磁盘满", "assistant 带 AI 标签");
    assert.strictEqual(messages[3].content, "（以上是完整对话历史。请按系统要求输出压缩摘要。）", "收口指令收尾");
    assert.ok(!messages[0].content.includes("补充要求"), "空指令不追加补充要求");
  });

  await test("A4. buildCompactRequestMessages 自定义指令：system 追加「补充要求（用户自定义）」", () => {
    const messages = compact.buildCompactRequestMessages(
      [{ role: "user", text: "hi" }],
      "只保留代码相关结论"
    );
    assert.ok(messages[0].content.includes("补充要求（用户自定义）：只保留代码相关结论"), "自定义指令应拼接进 system");
  });

  await test("A5. compactableMessages：只摘真实对话文本（draft/工具卡/空文本剔除）", () => {
    const out = compact.compactableMessages({ messages: [
      { role: "user", text: "问题1" },
      { role: "assistant", text: "回答1" },
      { role: "assistant", draft: true, text: "草稿" },
      { role: "tool", text: "工具结果" },
      { role: "user", text: "  " }
    ] });
    assert.strictEqual(out.length, 2, "应只留 user 问题1 + assistant 回答1");
    assert.strictEqual(out[0].text, "问题1");
    assert.strictEqual(out[1].text, "回答1");
  });

  await test("A6. summarizeConversation：流聚合全文、请求消息序列/纯文本配置透传（无 thinking/tools）", async () => {
    let logSeen = null;
    compactDeltaScript = (captured, hooks) => { hooks.onDelta("摘要"); hooks.onDelta("后半"); logSeen = "seen"; };
    const summary = await compact.summarizeConversation(
      { apiKey: "sk", baseURL: "https://x", model: "glm-5.3-flash:cloud", provider: "zhipu", maxTokens: 1024, proxy: "", thinking: "high", tools: [{}] },
      [{ role: "user", text: "历史1" }],
      { onLog: (e, f) => { logSeen = `${e}`; } },
      ""
    );
    assert.strictEqual(summary, "摘要后半", "onDelta 文本应聚合为全文");
    assert.ok(logSeen === "cloud_request" || logSeen === "seen", `onLog 应透传（实为 ${logSeen}）`);
    const cfg = lastCompactCall.cfg;
    assert.strictEqual(cfg.apiKey, "sk", "apiKey 透传");
    assert.strictEqual(cfg.model, "glm-5.3-flash:cloud", "model 透传");
    assert.ok(!("thinking" in cfg) && !("tools" in cfg), "压缩请求零思考注入/零工具（纯文本摘要）");
    assert.ok(Array.isArray(lastCompactCall.messages) && lastCompactCall.messages[0].role === "system", "请求序列以 system 开头");
  });

  await test("A7. summarizeConversation 空产出：如实抛错（不静默成功）", async () => {
    compactDeltaScript = () => {};
    await assert.rejects(
      () => compact.summarizeConversation({ apiKey: "sk", model: "m" }, [{ role: "user", text: "x" }], {}, ""),
      /云端模型未返回摘要内容/
    );
  });

  await test("A8. classifyAttachment 四分态：text/image/binary/无扩展名兜 text", () => {
    assert.strictEqual(attachments.classifyAttachment({ name: "a.txt" }), "text");
    assert.strictEqual(attachments.classifyAttachment({ name: "b.PNG" }), "image", "扩展名大小写不敏感");
    assert.strictEqual(attachments.classifyAttachment({ name: "c.zip" }), "binary");
    assert.strictEqual(attachments.classifyAttachment({ name: "Makefile" }), "text", "无扩展名 → text 兜底");
    assert.strictEqual(attachments.classifyAttachment({ name: "x.yyy", mimeType: "image/webp" }), "image", "mime 优先命中 image");
  });

  await test("A9. prepareCloudAttachments：文本入 textBlocks、控制字符判二进制、超长截断标注", () => {
    const bytes = (s) => Array.from(Buffer.from(s, "utf8"));
    const p1 = attachments.prepareCloudAttachments([{ name: "readme.txt", data: bytes("hello 附件") }]);
    assert.strictEqual(p1.textBlocks.length, 1, "普通文本应入 textBlocks");
    assert.ok(p1.textBlocks[0].includes("附件 readme.txt") && p1.textBlocks[0].includes("hello 附件"), "尾注段=📎 附件名+代码围栏内容");
    // 大量控制字符 → 疑似二进制，不按文本注入
    const p2 = attachments.prepareCloudAttachments([{ name: "junk.log", data: Array.from({ length: 200 }, (_, i) => (i % 2 ? 1 : 4)) }]);
    assert.strictEqual(p2.textBlocks.length, 0, "控制字符超阈不应入 textBlocks");
    assert.ok(p2.notes.some((n) => n.includes("疑似二进制")), "应给二进制嫌疑 note");
    // 超长截断标注
    const long = "x".repeat(200_500);
    const p3 = attachments.prepareCloudAttachments([{ name: "big.txt", data: Array.from(Buffer.from(long)) }]);
    assert.ok(p3.textBlocks[0].includes("内容超长已截断"), "超长应截断并标注");
    assert.ok(p3.textBlocks[0].length < long.length, "注入文本应短于原文");
  });

  await test("A10. prepareCloudAttachments 图片：正常入 images、过大 note、超 4 张 note、二进制引导改模式", () => {
    const png = [0x89, 0x50, 0x4e, 0x47];
    const p1 = attachments.prepareCloudAttachments([
      { name: "a.png", data: png }, { name: "b.png", data: png },
      { name: "c.png", data: png }, { name: "d.png", data: png },
      { name: "e.png", data: png }
    ]);
    assert.strictEqual(p1.images.length, 4, "最多注入 4 张");
    assert.ok(p1.notes.some((n) => n.includes("e.png") && n.includes("最多")), "第 5 张给超限 note");
    assert.strictEqual(p1.images[0].mimeType, "image/png", "缺 mimeType 按 png 兜底");
    const big = Array.from({ length: 10_500_000 }, () => 65); // > 7.5MB base64 上限
    const p2 = attachments.prepareCloudAttachments([{ name: "huge.png", data: big }]);
    assert.strictEqual(p2.images.length, 0, "超大图不注入");
    assert.ok(p2.notes.some((n) => n.includes("huge.png") && n.includes("未注入")), "超大图 note");
    const p3 = attachments.prepareCloudAttachments([{ name: "pack.zip", data: [0x50] }]);
    assert.ok(p3.notes.some((n) => n.includes("改用 SSH 或本机模式")), "二进制附件引导改 SSH/本机模式（bug7 指引如实）");
  });

  await test("A11. applyCloudAttachmentsToMessages OpenAI 形态：content 升数组 text+image_url data URL", () => {
    const messages = [
      { role: "system", content: "sys" },
      { role: "user", content: "看这张图" }
    ];
    const payload = { textBlocks: [], images: [{ name: "a.png", mimeType: "image/png", base64: "QUJD" }], notes: [] };
    attachments.applyCloudAttachmentsToMessages(messages, payload, { provider: "zhipu" });
    const content = messages[1].content;
    assert.ok(Array.isArray(content), "content 应回升为数组");
    assert.strictEqual(content[0].type, "text", "文本块在前");
    assert.strictEqual(content[0].text, "看这张图", "原文保留");
    assert.strictEqual(content[1].type, "image_url", "OpenAI 用 image_url");
    assert.strictEqual(content[1].image_url.url, "data:image/png;base64,QUJD", "data URL 形态");
  });

  await test("A12. applyCloudAttachmentsToMessages Anthropic 形态：image(source base64) 在前 + 文本块殿后", () => {
    const m1 = [{ role: "user", content: "看图" }];
    attachments.applyCloudAttachmentsToMessages(m1, { textBlocks: [], images: [{ name: "a.png", mimeType: "image/png", base64: "QUJD" }], notes: [] }, { provider: "anthropic" });
    const content = m1[0].content;
    assert.ok(Array.isArray(content), "content 应回升为数组");
    // v3.56.1 修复（Bug#4）：纯图片负载（textSuffix 空）旧版丢用户正文，此处不再固化该缺陷——
    // baseText「看图」须保留在 text 块（image 前 + text 后，mergedText=baseText）。
    assert.strictEqual(content.length, 2, "纯图片负载：image + 正文 text 两个块");
    assert.strictEqual(content[0].type, "image", "Anthropic 图片形态");
    assert.deepStrictEqual(content[0].source, { type: "base64", media_type: "image/png", data: "QUJD" }, "source=base64 形态");
    assert.strictEqual(content[1].type, "text", "正文 text 块保留");
    assert.strictEqual(content[1].text, "看图", "纯图片负载正文不丢（v3.56.1 修复）");
    const m2 = [{ role: "user", content: "看图" }];
    attachments.applyCloudAttachmentsToMessages(m2, { textBlocks: ["📎 附件 a.txt：\n```\n内容\n```"], images: [{ name: "a.png", mimeType: "image/png", base64: "QUJD" }], notes: [] }, { provider: "anthropic" });
    assert.strictEqual(m2[0].content[0].type, "image", "图片在前");
    assert.strictEqual(m2[0].content[1].type, "text", "文本块殿后");
    assert.ok(m2[0].content[1].text.includes("附件 a.txt"), "文本块带尾注段");
  });

  await test("A13. applyCloudAttachmentsToMessages 纯文本注入：content 保持字符串（原文本+尾注）", () => {
    const messages = [{ role: "user", content: "帮我看看" }];
    const payload = { textBlocks: ["📎 附件 a.txt：\n```\n内容\n```"], images: [], notes: [] };
    attachments.applyCloudAttachmentsToMessages(messages, payload, { provider: "openai" });
    assert.strictEqual(typeof messages[0].content, "string", "无图片保持字符串");
    assert.ok(messages[0].content.startsWith("帮我看看\n\n📎 附件 a.txt"), "原文+空行+尾注段");
  });

  await test("A14. applyCloudAttachmentsToMessages 空负载/无 lastUser：原样返回（引用相等）", () => {
    const m1 = [{ role: "assistant", content: "x" }];
    const payload = { textBlocks: ["t"], images: [], notes: [] };
    assert.strictEqual(attachments.applyCloudAttachmentsToMessages(m1, payload), m1, "无 user 消息原样");
    const m2 = [{ role: "user", content: "hi" }];
    assert.strictEqual(attachments.applyCloudAttachmentsToMessages(m2, { textBlocks: [], images: [], notes: [] }), m2, "空负载原样");
  });
}

/* ═══ B 组：main.cjs 云端压缩接线锚 ═══ */

async function runMainTests() {
  console.log("\n── B. main.cjs 云端压缩接线 ──");

  await test("B1. executeCompact 分流：cloud 不再硬拒，转 executeCloudCompact", () => {
    assert.ok(mainSrc.includes('if (config.connectionMode === "cloud") {'), "cloud 分流分支在册");
    assert.ok(mainSrc.includes('return executeCloudCompact(sender, String(conversationId || ""), instruction, options);'), "分流转云端摘要压缩");
    const compactZone = mainSrc.slice(mainSrc.indexOf("const executeCompact = async"), mainSrc.indexOf("ipcMain.handle", mainSrc.indexOf("const executeCompact = async")));
    assert.ok(!compactZone.includes("没有上下文压缩。"), "executeCompact 活体应不再硬拒云端模式（L2301 注释描述旧版行为不算活代码）");
  });

  await test("B2. 会话防重入与冲突闸：cloud: 前缀 sid + compactingSessions + activeRequests 两闸", () => {
    assert.ok(mainSrc.includes("const sid = `cloud:${conversationId}`;"), "云端防重入键=cloud:对话 id");
    const zone = mainSrc.slice(mainSrc.indexOf("const executeCloudCompact = async"), mainSrc.indexOf("  /**\n   * 执行压缩：独立一次 CLI 调用"));
    assert.ok(zone.includes("compactingSessions.has(sid)"), "防重入闸 1（compactingSessions）");
    assert.ok(zone.includes('some((req) => req.conversationId === conversationId)'), "Agent 回复中禁压缩闸（activeRequests 冲突检查）");
    assert.ok(zone.includes('return { ok: false, event: null, error: "该对话的压缩已在进行中，请稍候。" };'), "防重入拒绝值");
  });

  await test("B3. 两闸与密钥闸三态：MIN_HISTORY + 无会话 + 密钥缺失 + sentinel 同源覆写", () => {
    const zone = mainSrc.slice(mainSrc.indexOf("const executeCloudCompact = async"), mainSrc.indexOf("  /**\n   * 执行压缩：独立一次 CLI 调用"));
    assert.ok(zone.includes('if (history.length < MIN_HISTORY_FOR_COMPACT) throw new Error("对话还很短，不需要压缩。");'), "太短不压");
    assert.ok(zone.includes('throw new Error("请先新建一个对话。");') || mainSrc.includes('throw new Error("请先新建一个对话。");'), "无对话 id 报错");
    // v3.57.0 调整②：全站「连接设置」→「配置设置」
    assert.ok(zone.includes("请先在配置设置中填写云端 AI 密钥。"), "密钥缺失报错");
    assert.ok(zone.includes('String(cloudConfig.model || "") === OFFICIAL_AUTO_SENTINEL'), "sentinel 判别在闸前（官方自动同源覆写）");
    assert.ok(zone.includes("{ ...cloudConfig, ...resolveOfficialAuto(cloudConfig, cloudConfig.officialAuto) }"), "覆写形态与 chat:send 同源");
  });

  await test("B4. 落库与事件流：compactConversationHistory + boundary/finished 三相 + finally 双清", () => {
    const zone = mainSrc.slice(mainSrc.indexOf("const executeCloudCompact = async"), mainSrc.indexOf("  /**\n   * 执行压缩：独立一次 CLI 调用"));
    assert.ok(zone.includes("compactConversationHistory(conversationId, { summary, keepCount: COMPACT_KEEP_RECENT })"), "摘要+最近 N 条落库（原文进档案）");
    assert.ok(zone.includes('phase: "boundary", success: true, preTokens, postTokens'), "boundary 相（估算口径 pre/postTokens）");
    assert.ok(zone.includes("let lastEvent = null;") && zone.includes('if (!(lastEvent && lastEvent.phase === "finished"))'), "catch 终态不翻案（v3.47.0 形态延续）");
    assert.ok(zone.includes("activeRequests.delete(compactId);") && zone.includes("compactingSessions.delete(sid);"), "finally 清两 Map");
    assert.ok(zone.includes("summarizeConversation(sendCloudConfig, history, { onLog: writeLog }, instruction)"), "摘要请求带自定义指令透传");
  });

  await test("B5. 自动压缩 cloud 分支：绝对阈值 150_000（云端无 limit，百分比失效）", () => {
    assert.ok(mainSrc.includes("const CLOUD_AUTO_COMPACT_ABS_TOKENS = 150_000;"), "绝对阈值常量在册");
    assert.ok(mainSrc.includes('if (String(autoSettings.connectionMode || "") === "cloud") {'), "maybeAutoCompact cloud 分支");
    assert.ok(mainSrc.includes("cloudState?.tokens || cloudState.tokens < CLOUD_AUTO_COMPACT_ABS_TOKENS"), "不足阈值静默跳过");
    assert.ok(mainSrc.includes('writeLog("context_compact_auto_triggered", { conversationId, mode: "cloud"'), "云端触发日志（thresholdKind=absolute）");
    assert.ok(mainSrc.indexOf("const CLOUD_AUTO_COMPACT_ABS_TOKENS") < mainSrc.indexOf("const maybeAutoCompact"), "常量声明在 maybeAutoCompact 之前（铁律 §9 静态前置）");
  });

  await test("B6. 混淆登记：两新主进程模块入 medium 清单（防 release 缺件）", () => {
    assert.ok(obfSrc.includes('"main/cloud-attachments.cjs"'), "cloud-attachments.cjs 已登记");
    assert.ok(obfSrc.includes('"main/cloud-compact.cjs"'), "cloud-compact.cjs 已登记");
    assert.ok(conversationsSrc.includes("compactConversationHistory") && conversationsSrc.includes("compactSource: \"cloud-compact\""), "conversations.compactConversationHistory 与摘要标记在册");
  });
}

/* ═══ C 组：渲染层新功能与 bugs 锚 ═══ */

async function runRendererTests() {
  console.log("\n── C. 渲染层新功能与 bugs ──");

  await test("C1. 空态落地页：composer-centered 居中 + 三组欢迎语 + 时段合并池（新功能①②）", () => {
    assert.ok(rendererSrc.includes("main.classList.toggle(\"composer-centered\", centered)"), "居中态 toggle 在册");
    assert.ok(rendererSrc.includes('!elements.composer?.classList?.contains("group-mode")'), "群聊布局豁免居中（零回归面）");
    assert.ok(rendererSrc.includes('const base = ["今天我们干什么？", "我们从哪开始？"];'), "日常两选一");
    assert.ok(rendererSrc.includes('const morning = ["hi! 早起的鸟儿", "这么早？还是你吗？"];'), "早组");
    assert.ok(rendererSrc.includes('const night = ["hi！夜猫子", "还在挣？干完睡觉！"];'), "夜组");
    assert.ok(rendererSrc.includes("hour >= 5 && hour < 11 ? base.concat(morning) : (hour >= 22 || hour < 5 ? base.concat(night) : base)"), "时段合并池（早 5-11 / 深夜 22-5）");
    const callSites = (rendererSrc.match(/updateEmptyLanding\(\);/g) || []).length;
    assert.strictEqual(callSites, 4, `updateEmptyLanding 调用点应为 4（addMessage/loadConversation/setWorkspace/删除空对话），实为 ${callSites}`);
    assert.ok(rendererSrc.includes("function updateEmptyLanding() {"), "定义在册");
  });

  await test("C2. 新年主题：三态按钮 + 毛玻璃 RGB + styles 变量块（新功能③，效果待用户确认）", () => {
    assert.ok(indexSrc.includes('id="theme-newyear" data-theme-value="newyear"'), "新年红按钮在册");
    assert.ok(indexSrc.includes("新年红（v3.56.0 新增，效果待你确认）"), "副标题注明效果待确认");
    assert.ok(rendererSrc.includes('--main-bg-rgb", "42, 18, 20"') || rendererSrc.includes('"42, 18, 20"'), "毛玻璃 RGB 已加 newyear 分支");
    assert.ok(stylesSrc.includes(':root[data-theme="newyear"] {'), "styles 变量块在册");
    assert.ok((rendererSrc.match(/querySelectorAll\("#appearance-dialog \[data-theme-value\]"\)/g) || []).length >= 2, "三态主题统一接线（active/apply 两处遍历，不再 dark/light 两行单独挂——v3.56.0）");
    assert.ok(settingsSrc.includes('input.theme || previous.theme || "dark"'), "theme 直通持久化（无白名单挡路）");
  });

  await test("C3. 粘贴上传：paste 监听收集文件项 → addFiles（新功能④，仅有文件时 preventDefault）", () => {
    assert.ok(rendererSrc.includes('addEventListener("paste", (event) => {'), "paste 监听在册");
    assert.ok(rendererSrc.includes("clipboardData?.items"), "剪贴板 items 读取");
    assert.ok(rendererSrc.includes('item.kind !== "file"'), "只收集文件项");
    // v3.56.1（Bug#6）混合内容守卫：同剪贴板「文本+图片」并存时交还浏览器默认贴字，不再吞文本
    assert.ok(rendererSrc.includes("if (pasted.length && !hasText) {"), "仅「有文件且无文本条目」时接管（混合内容贴字不吞）");
    assert.ok(rendererSrc.includes("event.preventDefault();") && rendererSrc.includes("addFiles(pasted);"), "接管时 preventDefault 并走 addFiles");
  });

  await test("C4. 录音可视化（bug①）：28 根波形条 + RMS 滚动窗口 + rAF 驱动 + 时长标签", () => {
    assert.ok(rendererSrc.includes("const VOICE_VISUALIZER_BARS = 28;"), "28 根波形条");
    assert.ok(rendererSrc.includes("voiceSession.levels.push(Math.sqrt(sum / channel.length))"), "帧 RMS 入滚动缓冲");
    assert.ok(rendererSrc.includes("function voiceVisualizerShow()") && rendererSrc.includes("function voiceVisualizerHide()"), "show/hide helper 在册");
    assert.ok(rendererSrc.includes("voiceVisualizeRaf = requestAnimationFrame(renderVoiceWave);"), "rAF 驱动重绘");
    assert.ok(rendererSrc.includes("voiceTimeLabel.textContent = `${elapsed.toFixed(1)}s`"), "时长随 250ms 检查刷新");
    assert.ok(rendererSrc.includes("voiceVisualizerHide(); // v3.56.0（bug1）：录音结束/取消/进入识别态都收起可视化条"), "各收口路径统一收起");
    assert.ok(indexSrc.includes('id="voice-visualizer"') && indexSrc.includes('id="voice-wave"') && indexSrc.includes('id="voice-time"'), "三元素结构在册");
  });

  await test("C5. 线性图标系统（UI②）：LINEAR_ICON_BODY + iconSvg helper + SVG 静态内嵌（两处同源）", () => {
    assert.ok(rendererSrc.includes("const LINEAR_ICON_BODY = {"), "14 图标 body 常量表");
    assert.ok(rendererSrc.includes("function iconSvg(name, size = 14)") || rendererSrc.includes("function iconSvg("), "iconSvg helper");
    assert.ok(rendererSrc.includes('function setButtonIconLabel(button, iconName, text, size = 14)'), "setButtonIconLabel helper");
    assert.ok(rendererSrc.includes('setButtonIconLabel(voiceButton, "mic", "听说")'), "voiceIdle 图标化");
    assert.ok(!indexSrc.includes("🎤 听说"), "index.html 旧 🎤 表情应已替换");
    assert.ok(!indexSrc.includes(">🧩 技能</button>") && !indexSrc.includes("🛡 权限</button>") && !indexSrc.includes("🔍 一键检测本机 Agent"), "四处表情图标全部 SVG 化");
    assert.ok(rendererSrc.includes('.lini') || stylesSrc.includes(".lini {"), "SVG 对齐类 .lini 在册");
  });

  await test("C6. 上下文进度条可读性（bug④）：M 档两位小数 + 语义化文案 + 悬停解释", () => {
    assert.ok(rendererSrc.includes("toFixed(n % 1_000_000 === 0 ? 0 : 2)"), "M 档两位小数（1.50M 形态，小数点不可再误读）");
    assert.ok(rendererSrc.includes("读作一点五 M，不是十五 M"), "悬停解释在册（15M 误读根治）");
    assert.ok(rendererSrc.includes("上下文 ${"), "语义化行文案");
  });

  await test("C7. N2N 部署主次（UI⑥）+ 语音可视化结构样式 + 滚动条不挤布局（UI③）", () => {
    assert.ok(/id="n2n-deploy-run" class="primary"/.test(indexSrc.replace(/\n/g, " ")), "部署按钮=同区唯一主按钮");
    assert.ok(stylesSrc.includes(".voice-visualizer {"), "可视化条样式在册");
    assert.ok(stylesSrc.includes("scrollbar-gutter: stable"), "滚动条 gutter 稳定（不挤布局）");
  });

  await test("C8. 样式减负（UI①④⑦）：渐变发光收敛 + 减层 + 字号归并抽查", () => {
    assert.ok(stylesSrc.includes("#b03a2e") || stylesSrc.includes("#c3473a"), "pw-confirm 纯色化（去发光渐变）");
    assert.ok(!/font-size: 9\.5px/.test(stylesSrc), "9.5px 应归并到 10px");
    assert.ok(!/font-size: 11\.5px/.test(stylesSrc), "11.5px 应归并到 11px");
    assert.ok(!/font-size: 13\.5px/.test(stylesSrc), "13.5px 应归并到 13px");
    assert.ok(stylesSrc.includes(".main.composer-centered"), "居中形态样式在册");
  });
}

/* ═══ D 组：版本自洽 ═══ */

async function runVersionTests() {
  console.log("\n── D. 版本自洽 ──");
  await test("D1. package.json ≥3.56.1 且 README badge 动态自洽", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
    // v3.57.0 起 ≥ 门（向后兼容）：后续轮 bump 不再破此锚（54-3 同款手法）
    const parts = String(pkg.version).split(".").map(Number);
    const semverGe = (v, b) => v[0] > b[0] || (v[0] === b[0] && (v[1] > b[1] || (v[1] === b[1] && v[2] >= b[2])));
    assert.ok(semverGe(parts, [3, 56, 1]), `package.json 应 ≥3.56.1（现 ${pkg.version}）`);
    const readme = read("README.md");
    assert.strictEqual((readme.match(/badge\/version-([\d.]+)-blue\.svg/) || [])[1], pkg.version, "README 版本 badge 自洽");
    const testFiles = fs.readdirSync(ROOT).filter((f) => /^test-.*\.cjs$/.test(f)).length;
    assert.ok(readme.includes(`tests-${testFiles}%20files%20green`), `README 测试数 badge = ${testFiles} 件（实况动态）`);
  });
}

(async () => {
  console.log("\n════ test-v3-56-0 · v3.56.0 守门 ════");
  await runModuleTests();
  await runMainTests();
  await runRendererTests();
  await runVersionTests();
  console.log(`\n━━━ test-v3-56-0 共 ${passed + failed} 项 · 通过 ${passed} · 失败 ${failed} ━━━`);
  process.exit(failed ? 1 : 0);
})().catch((error) => {
  console.error("runner 崩溃:", error);
  process.exit(2);
});
