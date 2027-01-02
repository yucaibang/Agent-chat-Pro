"use strict";

/**
 * v3.56.1 守门（装机前代码自查出品轮：6 处实锤修复）
 *
 * A 组：cloud-chat/coud-attachments 真跑（纯 Node require 零网络——纯函数 buildAnthropicBody/
 *       toAnthropicMessages/applyCloudAttachmentsToMessages/prepareCloudAttachments 直接消费，
 *       不 mock）
 * B 组：main.cjs / renderer.js 源码锚（自动压缩喂链、合帧 finalized 守卫、粘贴混合内容）
 * D 组：版本自洽（package.json ⇄ README badge）
 *
 * 修复清单（逐条对测）：
 *   Bug#1 cloud-chat.cjs toAnthropicMessages 合并连续同角色（Anthropic Messages 严格交替，
 *         云端压缩请求全连续 user + 压缩后 summaryEntry(user)+keep[0](user) 两触发面）→ A1/A2/A3/A4
 *   Bug#2 main.cjs cloudCallbacks.onUsage 喂 lastKnownContext（云端自动压缩 150k 死分支）→ B1/B2
 *   Bug#3 renderer.js 单聊合帧 flush 定时器对已 finalized 气泡弃置迟到 delta → B3
 *   Bug#4 cloud-attachments.cjs Anthropic 纯图片负载丢用户正文 → A5
 *   Bug#5 paste 含文件即接管吞掉混合内容里的文本 → B4
 *   Bug#6 IMAGE_EXTENSIONS/classify mime 收窄（bmp/svg/heic 等非常规 image/* 不再当可注入图）→ A6
 *
 * 沿用版本级测试架子（test-v3-56-0 / test-v3-45-2 同款 passed/failed/failures helper）。
 */

const path = require("path");
const fs = require("fs");
const assert = require("assert");

const ROOT = __dirname;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const mainSrc = read("src/main/main.cjs");
const rendererSrc = read("src/renderer/renderer.js");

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

/* ═══ A 组：cloud-chat / cloud-attachments 真跑（零网络） ═══ */

const { buildAnthropicBody, buildChatBody } = require(path.join(ROOT, "src/main/cloud-chat.cjs"));
const compact = require(path.join(ROOT, "src/main/cloud-compact.cjs"));
const attachments = require(path.join(ROOT, "src/main/cloud-attachments.cjs"));

/** 断言 Anthropic messages 严格交替（连续同角色即失败——Bug#1 的直接观测面） */
function assertAlternating(anthropicMessages, what) {
  for (let i = 1; i < anthropicMessages.length; i++) {
    assert.ok(anthropicMessages[i - 1].role !== anthropicMessages[i].role,
      `${what}：第 ${i - 1}/${i} 条连续同角色（${anthropicMessages[i - 1].role}/${anthropicMessages[i].role}）——Anthropic 必 400`);
  }
}

async function runCloudChatTests() {
  console.log("\n── A. cloud-chat / cloud-attachments 真跑（零网络） ──");

  await test("A1. Bug#1 真跑：云端压缩请求（system+连续 user）→ Anthropic 严格交替、system 独立", () => {
    const history = [];
    for (let i = 1; i <= 5; i++) {
      history.push({ role: "user", text: `问题${i}` });
      history.push({ role: "assistant", text: `回答${i}` });
    }
    const msgs = compact.buildCompactRequestMessages(history);
    assert.strictEqual(msgs.length, 12, "system + 10 条历史 + 收口指令");
    const body = buildAnthropicBody(msgs, { model: "claude-x", maxTokens: 512 });
    assert.strictEqual(body.system, msgs[0].content, "system 独立传出");
    assert.strictEqual(body.messages.length, 1, "连续 10 条 user + 收口应合并为 1 条");
    assert.strictEqual(body.messages[0].role, "user", "合并后仍为 user");
    const merged = body.messages[0].content;
    assert.ok(merged.includes("【用户】问题1"), "首条并入");
    assert.ok(merged.includes("【用户】问题5") && merged.includes("回答5"), "末条并入");
    assert.ok(merged.endsWith("（以上是完整对话历史。请按系统要求输出压缩摘要。）"), "收口指令并入末尾");
    assertAlternating(body.messages, "压缩请求");
  });

  await test("A2. Bug#1 真跑：压缩后聊天（summaryEntry(user)+keep[0](user) 连续）→ 交替正常、\\n\\n 连接", () => {
    const body = buildAnthropicBody([
      { role: "user", content: "（压缩摘要）用户此前在做磁盘排查" },
      { role: "user", content: "继续，df -h 结果如何" },
      { role: "assistant", content: "……" }
    ]);
    assert.strictEqual(body.messages.length, 2, "两条连续 user 合并");
    assert.strictEqual(body.messages[0].content, "（压缩摘要）用户此前在做磁盘排查\n\n继续，df -h 结果如何", "双 \\n\\n 连接");
    assertAlternating(body.messages, "压缩后轮");
  });

  await test("A3. Bug#1 零回归：正常交替序列逐条原样（不合并不同 role）", () => {
    const seq = [
      { role: "user", content: "u1" },
      { role: "assistant", content: "a1" },
      { role: "user", content: "u2" },
      { role: "assistant", content: "a2" }
    ];
    const body = buildAnthropicBody(seq);
    assert.strictEqual(body.messages.length, 4, "交替序列条数不变");
    assert.deepStrictEqual(body.messages, [
      { role: "user", content: "u1" },
      { role: "assistant", content: "a1" },
      { role: "user", content: "u2" },
      { role: "assistant", content: "a2" }
    ], "逐条原样透传（零回归面）");
  });

  await test("A4. Bug#1：raw 工具循环消息不合并不并入（保形态安全）", () => {
    const toolUse = { type: "tool_use", id: "t1", name: "read", input: {} };
    const toolResult = { type: "tool_result", tool_use_id: "t1", content: "ok" };
    // 现实工具轮形态：交替成立、raw 块数组逐条原样
    const body = buildAnthropicBody([
      { role: "user", content: "u1" },
      { role: "assistant", raw: true, content: [toolUse] },
      { role: "user", raw: true, content: [toolResult] },
      { role: "assistant", content: "a2" }
    ]);
    assert.strictEqual(body.messages.length, 4, "工具轮条数不变");
    assert.deepStrictEqual(body.messages[1].content, [toolUse], "raw assistant 原样");
    assert.deepStrictEqual(body.messages[2].content, [toolResult], "raw user 原样");
    assertAlternating(body.messages, "工具轮");
    // 防御行为：raw 之后紧跟同 role 纯文本不得并入 raw（该形态现实链路不存在——buildMessages
    // 正常交替 + 工具循环 raw 序列自身交替；此处只守「不并入」，不守交替）
    const body2 = buildAnthropicBody([
      { role: "user", raw: true, content: [toolResult] },
      { role: "user", content: "工具后追问" }
    ]);
    assert.strictEqual(body2.messages.length, 2, "raw 后同 role 纯文本独立成条");
    assert.deepStrictEqual(body2.messages[0].content, [toolResult], "raw 不被并入");
    assert.strictEqual(body2.messages[1].content, "工具后追问", "纯文本独立成条");
  });

  await test("A5. Bug#4 两模块联动真跑：Anthropic 通道纯图片附件 → lastUser content = image + 正文 text（交替不破）", () => {
    const list = [
      { role: "system", content: "sys" },
      { role: "user", content: "看图回答" },
      { role: "assistant", content: "……" }
    ];
    attachments.applyCloudAttachmentsToMessages(
      list,
      { textBlocks: [], images: [{ name: "shot.png", mimeType: "image/png", base64: "QUJD" }], notes: [] },
      { provider: "anthropic" }
    );
    const body = buildAnthropicBody(list);
    const lastUser = body.messages.filter((m) => m.role === "user").pop();
    assert.ok(lastUser, "应存在 user 消息");
    assert.strictEqual(lastUser.content.length, 2, "image + 正文 text 两块");
    assert.strictEqual(lastUser.content[0].type, "image", "图片在前");
    assert.strictEqual(lastUser.content[1].text, "看图回答", "正文保留（旧版丢 baseText）");
    assertAlternating(body.messages, "附件轮");
  });

  await test("A6. Bug#6 真跑：bmp/svg/heic/tiff 落 binary（不再当可注入图 base64）", () => {
    const p1 = attachments.prepareCloudAttachments([{ name: "x.bmp", mimeType: "image/bmp", data: [0] }]);
    assert.strictEqual(p1.images.length, 0, "bmp 不入 images");
    assert.ok(p1.notes.some((n) => n.includes("请改用 SSH 或本机模式")), "bmp 应给改模式指引");
    for (const [name, mime] of [["y.svg", "image/svg+xml"], ["z.heic", "image/heic"], ["w.tiff", "image/tiff"]]) {
      const p = attachments.prepareCloudAttachments([{ name, mimeType: mime, data: [0] }]);
      assert.strictEqual(p.images.length, 0, `${name} 不入 images`);
      assert.ok(p.notes.length > 0, `${name} 落 binary note`);
    }
    // 双通道支持集零回归：png/jpeg/gif/webp 照常入 images
    const png = [0x89, 0x50];
    const keep = attachments.prepareCloudAttachments([
      { name: "a.png", mimeType: "image/png", data: png }, { name: "b.jpg", mimeType: "image/jpeg", data: png },
      { name: "c.gif", mimeType: "image/gif", data: png }, { name: "d.webp", mimeType: "image/webp", data: png }
    ]);
    assert.strictEqual(keep.images.length, 4, "四常规格式照常注入");
    assert.strictEqual(keep.images[1].mimeType, "image/jpeg", "mime 原值保留");
    // 扩展名兜底：无 mimeType 的 .jpg 归一 image/jpeg（.bmp 无 mime 落 binary）
    const fb = attachments.prepareCloudAttachments([{ name: "m.jpg", data: png }, { name: "n.bmp", data: [0] }]);
    assert.strictEqual(fb.images[0].mimeType, "image/jpeg", "jpg 兜底归一 image/jpeg");
    assert.strictEqual(fb.images.length, 1, "无 mime 的 bmp 不再靠扩展名白名单漏入（v3.56.1 扩展白名单已移除 bmp）");
  });

  await test("A7. 零回归：OpenAI 通道附件形态与压缩链不受 toAnthropicMessages 影响（buildChatBody 顺序透传）", () => {
    const msgs = compact.buildCompactRequestMessages([{ role: "user", text: "历史1" }]);
    const body = buildChatBody(msgs, { apiKey: "sk", model: "m", baseURL: "https://x" });
    const roles = (body.messages || []).map((m) => m.role);
    assert.ok(roles[0] === "system", "OpenAI 通道 system 内联在册（不合并形态——历史连续 user 原样保留）");
    assert.ok(roles.includes("user"), "历史消息在册");
    // Anthropic 合并只影响 toAnthropicMessages 侧；OpenAI 侧不合并（buildChatBody 顺序透传同源）
  });
}

/* ═══ B 组：main.cjs / renderer.js 源码锚 ═══ */

async function runAnchorTests() {
  console.log("\n── B. main.cjs / renderer.js 源码锚 ──");

  await test("B1. Bug#2 喂链：云端 cloudCallbacks.onUsage → contextTokensFromUsage + lastKnownContext 喂入", () => {
    const zone = mainSrc.slice(mainSrc.indexOf("      const cloudCallbacks = {"), mainSrc.indexOf("        onToolEvent: emitToolCard,"));
    assert.ok(zone.includes("onUsage: (usage) => {"), "onUsage 已升为喂链函数体");
    assert.ok(zone.includes("const contextTokens = contextTokensFromUsage(usage);"), "contextTokens 合并口径与 SSH 路同源");
    assert.ok(zone.includes("lastKnownContext.set(input.conversationId, { ...state, tokens: contextTokens });"), "喂入会话表（沿 L2064 先例同容形态）");
    assert.ok(zone.includes('sendWorkStatusSignal(event.sender, "chat:event", { id, type: "usage", usage });'), "usage 事件透传保留（渲染层云端口径不变）");
    assert.ok(zone.length > 0 && zone.length < 2400, `喂链区间应精确（实长 ${zone.length}——防锚失效全文件兜进；v3.62.0 起 emitRoundSeparator 扫块声明使 cloudCallbacks 区加长，窗口 2000→2400）`);
  });

  await test("B2. Bug#2 对账：maybeAutoCompact cloud 分支消费 cloudState.tokens（喂链后非死分支）", () => {
    const zone = mainSrc.slice(mainSrc.indexOf("const maybeAutoCompact = (sender, sessionId, conversationId) => {"), mainSrc.indexOf("const executeCloudCompact = async"));
    assert.ok(zone.includes('if (String(autoSettings.connectionMode || "") === "cloud") {'), "cloud 分支在册");
    assert.ok(zone.includes("const cloudState = lastKnownContext.get(String(conversationId || \"\"));"), "cloud 分支读与 B1 喂入同表（v3.56.0 前为死分支）");
    assert.ok(zone.includes("cloudState.tokens < CLOUD_AUTO_COMPACT_ABS_TOKENS"), "150k 绝对阈值消费形态");
    assert.ok(zone.includes('writeLog("context_compact_auto_triggered"'), "触发日志");
    // 静态前置：喂链（chat:send handler 内闭包，事件时执行）声明位置先于消费函数（行序对账）
    const feed = mainSrc.indexOf("      const cloudCallbacks = {");
    const consumer = mainSrc.indexOf("const maybeAutoCompact = (sender, sessionId, conversationId) => {");
    assert.ok(feed > 0 && feed < consumer, `cloudCallbacks（≈${feed}）应先于 maybeAutoCompact（≈${consumer}）声明`);
  });

  await test("B3. Bug#3 守卫：flush 跳过已 finalized 气泡 + finalize 三路径弃置合帧残余", () => {
    const frameBlock = rendererSrc.split("function enqueueSingleDelta")[1].split("}, 24);")[0];
    assert.ok(frameBlock.includes('if (!answer.classList.contains("generating")) continue;'), "flush 循环跳过非 generating（已 settle）气泡");
    assert.ok(frameBlock.includes("const content = answer.querySelector(\".message-content\");"), "后续 DOM 写保留");
    // discard helper + 三路径调用
    assert.ok(rendererSrc.includes("function discardSingleDeltaResidue(id) {"), "discard helper 在册");
    assert.ok(rendererSrc.includes("if (buf?.text && streamingConversationId === conversationId) streamingTokens += estimateTokens(buf.text);"), "差量 token 补账同 flush 口径");
    assert.ok(rendererSrc.includes("singleDeltaBuffer.delete(id);"), "残余缓冲删除");
    assert.ok(rendererSrc.includes("discardSingleDeltaResidue(activeId); // v3.56.1 Bug#3：错误终稿覆写前断合帧缓冲"), "error 路径在册");
    assert.ok((rendererSrc.match(/discardSingleDeltaResidue\(activeId\)/g) || []).length === 3, `三路径调用应为 3（cancelled/正常/error），实为 ${(rendererSrc.match(/discardSingleDeltaResidue\(activeId\)/g) || []).length}`);
    assert.ok(rendererSrc.includes("discardSingleDeltaResidue(activeId);\n    await renderAssistant(answer, result.text || content.textContent);"), "正常路径覆写终稿（renderAssistant）前断缓冲");
    assert.ok(frameBlock.includes("if (!answer.classList.contains(\"generating\")) continue;") === true && frameBlock.indexOf("classList.contains(\"generating\")") >= 0, "flush 内 generate 类守卫在册（后半段窗口兜底）");
  });

  await test("B4. Bug#5 守卫：paste 仅在「有文件且无文本条目」时接管（混合内容贴字不吞）", () => {
    const block = rendererSrc.split('elements.prompt.addEventListener("paste", (event) => {')[1].split("});")[0];
    assert.ok(block.includes("let hasText = false;"), "文本条目标记在册");
    assert.ok(block.includes('if (item.kind === "string") { hasText = true; continue; }'), "kind==string 收集（含 text/plain 形态——编辑器都会为剪贴板补文本条目）");
    assert.ok(block.includes("if (pasted.length && !hasText) {"), "仅纯文件剪贴板时接管");
    assert.ok(block.includes("event.preventDefault();") && block.includes("addFiles(pasted);"), "接管时 preventDefault 并走 addFiles");
  });

  await test("B5. TDZ 静态前置：cloud-chat toAnthropicMessages 的 lastIsRaw 声明先于使用", () => {
    const src = read("src/main/cloud-chat.cjs");
    const fn = src.split("function toAnthropicMessages(")[1].split("\n}\n")[0];
    const decl = fn.indexOf("let lastIsRaw = false;");
    const use = fn.indexOf("lastIsRaw = true;");
    assert.ok(decl >= 0 && use > decl, `lastIsRaw 声明（${decl}）应先于使用（${use}）`);
    assert.ok(fn.indexOf("if (!lastIsRaw && prev") > use, "合并判定在声明后（test-v3-21-2 静态扫描器同口径）");
  });
}

/* ═══ D 组：版本自洽 ═══ */

async function runVersionTests() {
  console.log("\n── D. 版本自洽 ──");
  await test("D1. package.json ≥3.56.1 且 README badge 自洽", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
    // v3.57.0 起 ≥ 门（向后兼容）：后续轮 bump 不再破此锚（54-3 同款手法）
    const parts = String(pkg.version).split(".").map(Number);
    const semverGe = (v, b) => v[0] > b[0] || (v[0] === b[0] && (v[1] > b[1] || (v[1] === b[1] && v[2] >= b[2])));
    assert.ok(semverGe(parts, [3, 56, 1]), `package.json 应 ≥3.56.1（现 ${pkg.version}）`);
    const readme = read("README.md");
    assert.strictEqual((readme.match(/badge\/version-([\d.]+)-blue\.svg/) || [])[1], pkg.version, "README 版本 badge 自洽");
    const testFiles = fs.readdirSync(ROOT).filter((f) => /^test-.*\.cjs$/.test(f)).length;
    assert.ok(readme.includes(`tests-${testFiles}%20files%20green`), `README 测试数 badge = ${testFiles} 件（含本件）`);
  });
}

(async () => {
  console.log("\n════ test-v3-56-1 · v3.56.1 守门 ════");
  await runCloudChatTests();
  await runAnchorTests();
  await runVersionTests();
  console.log(`\n━━━ test-v3-56-1 共 ${passed + failed} 项 · 通过 ${passed} · 失败 ${failed} ━━━`);
  process.exit(failed ? 1 : 0);
})().catch((error) => {
  console.error("runner 崩溃:", error);
  process.exit(2);
});
