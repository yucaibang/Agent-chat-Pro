"use strict";

/**
 * v3.57.0 守门（用户 11 项 bug/调整 新增出品轮）
 *
 * A 组：真跑（纯 Node）
 *   A1 formatThinkModelName 尾档词白名单补词+品牌形态（bug①）
 *   A2 resolveThinkingProfile 按图精确挡位表全场景（调整①）
 *   A3 applyOpenAiThinking 新 family 注入（doubao_exact/deepseek_v4/qwen4/ECO 回归）
 *   A4 stripThinkingFrom（400 自动降级兜底，调整①）
 *   A5 TextDecoder 劈半流（bug② 乱码根治的解码等价面）
 *   A6 resolveOfficialAuto 内置密钥优先级（bug③）
 *   A7 conversations 归档管线真单测（新增⑤）
 * B 组：源码/接线锚
 *   B1 乱码 TextDecoder + 400 降级 fire（cloud-chat.cjs）
 *   B2 删消息确认 + 删对话三分支文案（bug⑤/bug④）
 *   B3 置顶/归档/续接/+号菜单（新增⑤⑥）
 *   B4 FLIP 输入栏动画面（调整③）
 *   B5 「配置设置」全站改名零残留（调整②）
 *   B6 AI 服务免责协议（bug③ 合规面）
 *   B7 rename_conversation 工具（新增④）
 *   B8 内嵌密钥红线守门（git 层自动化——密钥字面量绝不入版本历史）
 * D 组：版本自洽（package.json ⇄ README badge ⇄ 本件在 run-all-tests 集合）
 *
 * 沿用版本级测试架子（test-v3-56-1 / test-v3-15-5 同款 passed/failed/failures helper）。
 */

const path = require("path");
const fs = require("fs");
const os = require("os");
const assert = require("assert");
const Module = require("module");
const { execFileSync } = require("child_process");

const ROOT = __dirname;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const rendererSrc = read("src/renderer/renderer.js");
const mainSrc = read("src/main/main.cjs");
const cloudChatSrc = read("src/main/cloud-chat.cjs");
const thinkingLevelsSrc = read("src/main/thinking-levels.cjs");
const indexHtml = read("src/renderer/index.html");
const stylesSrc = read("src/renderer/styles.css");
const packageJson = JSON.parse(read("package.json"));

let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { passed++; console.log(`  ✓ ${name}`); })
    .catch((error) => {
      failed++;
      failures.push(`${name}：${error.message}`);
      console.log(`  ✗ ${name}`);
      console.log(`    ${error.message}`);
    });
}

// ══════════════════════ A 组真跑 ══════════════════════

async function runFormatTests() {
  // A1：抠出 THINK_NAME_TAIL_KEEP / THINK_TAIL_BRAND / formatThinkModelName 三段源码真跑
  const i1 = rendererSrc.indexOf("const THINK_NAME_TAIL_KEEP");
  const i2 = rendererSrc.indexOf("const THINK_TAIL_BRAND");
  const i3 = rendererSrc.indexOf("const formatThinkModelName");
  assert.ok(i1 >= 0 && i2 >= 0 && i3 >= 0, "renderer.js 应定义白名单三常量");
  const closeIdx = rendererSrc.indexOf('return kept.map(renderSeg).join(" ");', i3);
  const endIdx = rendererSrc.indexOf("};", closeIdx);
  const snippet = rendererSrc.slice(i1, i2) + rendererSrc.slice(i2, i3) + rendererSrc.slice(i3, endIdx + 2) + "\nreturn formatThinkModelName;";
  const formatThinkModelName = new Function(snippet)();

  console.log("── A1 formatThinkModelName 尾档词白名单（bug①）──");

  await test("A1.1 用户点名后缀词正常显示：luna/sol/life 续接、flashx/airx 品牌形态", () => {
    assert.strictEqual(formatThinkModelName("m4-luna"), "M4 Luna");
    assert.strictEqual(formatThinkModelName("m4-sol"), "M4 Sol");
    assert.strictEqual(formatThinkModelName("k3-life"), "K3 Life");
    assert.strictEqual(formatThinkModelName("minimax-m4-airx"), "MINIMAX M4 AirX"); // 品牌形态大写 X
    assert.strictEqual(formatThinkModelName("minimax-m4-flashx"), "MINIMAX M4 FlashX");
    assert.strictEqual(formatThinkModelName("minimax-m4-flashX"), "MINIMAX M4 FlashX"); // 输入大小写幂等
  });

  await test("A1.2 用户名单旧词回归：flash/turbo/pro/mini 仍在（v3.56.0/v3.54.4 行为不变）", () => {
    assert.strictEqual(formatThinkModelName("glm-5.3-flash:cloud"), "GLM 5.3 Flash");
    assert.strictEqual(formatThinkModelName("kimi-k3.1-pro"), "KIMI K3.1 Pro", "k3.1 段数字保留 K 前缀（既有语义）");
    assert.strictEqual(formatThinkModelName("gpt-5.4-mini"), "GPT 5.4 Mini");
    assert.strictEqual(formatThinkModelName("glm-5.3-flash-turbo"), "GLM 5.3 Flash Turbo");
  });

  await test("A1.3 截断语义保留：非白名单载体尾巴仍首遇即断", () => {
    assert.strictEqual(formatThinkModelName("kimi-k3.1-pro-hispeed"), "KIMI K3.1 Pro");
    assert.strictEqual(formatThinkModelName("qwen3.5-72b-instruct"), "QWEN3.5 72b", "数字段后 instruct 首遇即断（既有语义）");
  });
}

async function runThinkingProfileTests() {
  const levels = require("./src/main/thinking-levels.cjs");
  const pr = (provider, model) => levels.resolveThinkingProfile(provider, model);
  const ids = (r) => (r ? r.levels.map((l) => l.id) : null);

  console.log("── A2 按图精确挡位表（调整①，10 张豆包客户端截图实锤）──");

  await test("A2.1 豆包 Seed 系：2.2 Turbo 三挡 / 2.1 Lite 四挡含自动 / 2.1 Pro 三挡 / 其余兜底", () => {
    assert.deepStrictEqual(ids(pr("doubao", "doubao-seed-2-2-turbo-260915")), ["low", "medium", "high"]);
    assert.deepStrictEqual(ids(pr("doubao", "doubao-seed-2.1-lite-260915")), ["auto", "low", "medium", "high"]);
    assert.deepStrictEqual(ids(pr("doubao", "doubao-seed-2-1-pro-260915")), ["low", "medium", "high"]);
    assert.deepStrictEqual(ids(pr("doubao", "doubao-seed-1-6")), ["auto", "off"], "seed-1-6 走家族兜底（自动/关）");
    assert.strictEqual(pr("doubao", "doubao-seed-2-2-turbo-260915").family, "doubao_exact");
  });

  await test("A2.2 DeepSeek V4 系五挡（图2/图9）；deepseek-chat 老模型家族兜底不变", () => {
    const v41 = pr("doubao", "deepseek-v4.1-flash");
    const v4pro = pr("deepseek", "deepseek-v4-pro");
    assert.strictEqual(v41.family, "deepseek_v4");
    assert.deepStrictEqual(ids(v41), ["low", "medium", "high", "xhigh", "max"]);
    assert.deepStrictEqual(ids(v4pro), ["low", "medium", "high", "xhigh", "max"]);
    assert.deepStrictEqual(ids(pr("deepseek", "deepseek-chat")), ["off", "low", "high", "max"]);
    assert.strictEqual(pr("deepseek", "deepseek-v3.2").family, "deepseek", "v3 系不进 v4 精确表");
  });

  await test("A2.3 Kimi：K3.2 Flash 三挡（图5）/ K3.1 系五挡（图6）/ K2 老系家族兜底", () => {
    assert.deepStrictEqual(ids(pr("doubao", "kimi-k3.2-flash")), ["low", "high", "max"]);
    assert.deepStrictEqual(ids(pr("moonshot", "kimi-k3.1-pro-hispeed")), ["low", "medium", "high", "xhigh", "max"]);
    assert.deepStrictEqual(ids(pr("moonshot", "kimi-k3.1-pro")), ["low", "medium", "high", "xhigh", "max"]);
    assert.deepStrictEqual(ids(pr("moonshot", "kimi-latest")), ["off", "on"]);
  });

  await test("A2.4 GLM 5 系三挡（图8/图10，取代旧七挡一锅端）/ 4.x 老系家族兜底", () => {
    const glm53 = pr("zhipu", "glm-5.3-flash");
    assert.deepStrictEqual(ids(glm53), ["low", "high", "max"]);
    assert.deepStrictEqual(ids(pr("zhipu", "glm-5.4")), ["low", "high", "max"]);
    assert.deepStrictEqual(ids(pr("zhipu", "glm-5")), ["low", "high", "max"]);
    assert.deepStrictEqual(ids(pr("zhipu", "glm-4.6-flashx")), ["off", "on"], "glm-4.x 仍走开关档");
  });

  await test("A2.5 Qwen 4 Max / 3.8 Max 三挡（图7）/ 其余 Qwen 家族兜底", () => {
    assert.deepStrictEqual(ids(pr("doubao", "qwen4-max")), ["low", "high", "xhigh"]);
    assert.deepStrictEqual(ids(pr("qwen", "qwen3.8-max")), ["low", "high", "xhigh"]);
    assert.deepStrictEqual(ids(pr("qwen", "qwen3.5-plus")), ["off", "low", "medium", "high"], "qwen3.5 走家族 effort 档");
  });

  await test("A2.6 MiniMax 系保守 null（无挡位图不臆造）/ 其他家族回归不变", () => {
    assert.strictEqual(pr("doubao", "MiniMax-M4"), null);
    assert.strictEqual(pr("doubao", "MiniMax-M4-hispeed"), null);
    assert.strictEqual(pr("openai", "gpt-5.4-mini").family, "openai");
    assert.strictEqual(pr("xai", "grok-4-fast").family, "xai");
    assert.strictEqual(pr("google", "gemini-3-pro").family, "google");
    assert.strictEqual(pr("anthropic", "claude-sonnet-4-5").family, "anthropic_budget");
  });

  await test("A2.7 每挡位盖 cost 章（群聊消耗倍数表跟随）", () => {
    const r = pr("zhipu", "glm-5.3");
    assert.ok(r.levels.every((l) => Number.isFinite(l.cost)), "glm3 挡位应全带 cost");
    assert.strictEqual(r.levels.find((l) => l.id === "max").cost, 10);
    const q = pr("qwen", "qwen4-max");
    assert.strictEqual(q.levels.find((l) => l.id === "xhigh").cost, 6);
  });
}

async function runInjectTests() {
  const levels = require("./src/main/thinking-levels.cjs");

  console.log("── A3 新 family 注入（doubao_exact / deepseek_v4 / qwen4）──");

  await test("A3.1 豆包 exact：自动=auto、低=enabled、关不在档集", () => {
    const body1 = {};
    assert.strictEqual(levels.applyOpenAiThinking(body1, { provider: "doubao", model: "doubao-seed-2-1-lite", choice: "auto" }), true);
    assert.deepStrictEqual(body1.thinking, { type: "auto" });
    const body2 = {};
    assert.strictEqual(levels.applyOpenAiThinking(body2, { provider: "doubao", model: "doubao-seed-2-2-turbo", choice: "low" }), true);
    assert.deepStrictEqual(body2.thinking, { type: "enabled" });
  });

  await test("A3.2 deepseek_v4 五挡映射：低/高/最高落 effort，中=默认，极高收敛 high", () => {
    const b1 = {}, b2 = {}, b3 = {}, b4 = {}, b5 = {};
    levels.applyOpenAiThinking(b1, { provider: "deepseek", model: "deepseek-v4-pro", choice: "low" });
    levels.applyOpenAiThinking(b2, { provider: "deepseek", model: "deepseek-v4-pro", choice: "medium" });
    levels.applyOpenAiThinking(b3, { provider: "deepseek", model: "deepseek-v4-pro", choice: "high" });
    levels.applyOpenAiThinking(b4, { provider: "deepseek", model: "deepseek-v4-pro", choice: "xhigh" });
    levels.applyOpenAiThinking(b5, { provider: "deepseek", model: "deepseek-v4-pro", choice: "max" });
    assert.strictEqual(b1.reasoning_effort, "low");
    assert.ok(!b1.reasoning_done);
    assert.strictEqual(b2.reasoning_effort, undefined, "中=无 effort 注入（模型默认深度）");
    assert.strictEqual(b3.reasoning_effort, "high");
    assert.strictEqual(b4.reasoning_effort, "high", "极高=API 无独立枚举收敛 high");
    assert.strictEqual(b5.reasoning_effort, "max");
    assert.deepStrictEqual(b2.thinking, { type: "enabled" });
  });

  await test("A3.3 qwen4 三挡预算：低 1024 / 高 32768 / 极高不限（不带 budget）", () => {
    const b1 = {}, b2 = {}, b3 = {};
    levels.applyOpenAiThinking(b1, { provider: "qwen", model: "qwen4-max", choice: "low" });
    levels.applyOpenAiThinking(b2, { provider: "qwen", model: "qwen4-max", choice: "high" });
    levels.applyOpenAiThinking(b3, { provider: "qwen", model: "qwen4-max", choice: "xhigh" });
    assert.strictEqual(b1.enable_thinking, true);
    assert.strictEqual(b1.thinking_budget, 1024);
    assert.strictEqual(b2.thinking_budget, 32768);
    assert.strictEqual(b3.thinking_budget, undefined, "极高=不设预算上限");
    assert.strictEqual(b3.enable_thinking, true);
  });

  await test("A3.4 ECO 归一回归：glm3 无 off 挡收敛 low（真实省语义不变）", () => {
    const body = {};
    assert.strictEqual(levels.applyOpenAiThinking(body, { provider: "zhipu", model: "glm-5.3", choice: "eco" }), true);
    assert.strictEqual(body.reasoning_effort, "low");
    assert.deepStrictEqual(body.thinking, { type: "enabled" });
  });

  await test("A3.5 拉错挡零注入不炸：deepseek_v4 面板上不存在 off → 有效选择校验拦返 false", () => {
    const body = {};
    assert.strictEqual(levels.applyOpenAiThinking(body, { provider: "deepseek", model: "deepseek-v4-pro", choice: "off" }), false);
    assert.ok(!body.thinking, "无效 choice=零注入");
  });
}

async function runStripTests() {
  const cloudTools = require("./src/main/cloud-tools.cjs");
  const chat = require("./src/main/cloud-chat.cjs");

  console.log("── A4 stripThinkingFrom（400 自动降级兜底）──");

  await test("A4.1 四参数族全剥（reasoning_effort/thinking/enable_thinking/thinking_budget）", () => {
    const body = { model: "x", reasoning_effort: "high", thinking: { type: "enabled" }, enable_thinking: true, thinking_budget: 1024, messages: [1] };
    assert.strictEqual(chat.stripThinkingFrom(body), true, "剥到思考参数应返回 true");
    assert.ok(!("reasoning_effort" in body) && !("thinking" in body) && !("enable_thinking" in body) && !("thinking_budget" in body));
    assert.strictEqual(body.model, "x", "非思考字段不动");
  });

  await test("A4.2 无思考参数的 400 不触发重发（返回 false）", () => {
    assert.strictEqual(chat.stripThinkingFrom({ model: "x", messages: [] }), false);
  });

  await test("A4.3 executeToolCall 抽出了 stripThinkingFrom 导出面（测试直吃）", () => {
    assert.strictEqual(typeof cloudTools.executeToolCall, "function");
    assert.ok(cloudChatSrc.includes("function stripThinkingFrom"), "cloud-chat.cjs 应定义 stripThinkingFrom");
  });
}

async function runDecoderTests() {
  console.log("── A5 TextDecoder 劈半流等价面（bug②）──");

  await test("A5.1 中文多字节字符被网络分包劈半，stream 模式拼接无 U+FFFD", () => {
    const text = "你好，思考！测试 emoji 🎉 与特定词语正常。";
    const bytes = Buffer.from(text, "utf-8");
    // 模拟网络分包：从字节中间劈开（旧 chunk.toString() 会把劈半处转成 U+FFFD）
    const half = Math.floor(bytes.length / 2);
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    buffer += decoder.decode(bytes.subarray(0, half), { stream: true });
    buffer += decoder.decode(bytes.subarray(half), { stream: true });
    buffer += decoder.decode();
    assert.ok(!buffer.includes("�"), "stream 拼接不应产生替换符");
    assert.strictEqual(buffer, text, "劈半拼接应还原原文");
  });

  await test("A5.2 旧 chunk.toString() 路径实锤产生乱码（对照证明 bug 真实）", () => {
    const bytes = Buffer.from("好", "utf-8");
    const broken = bytes.subarray(0, 1).toString() + bytes.subarray(1).toString();
    assert.ok(broken.includes("�"), "toString 逐半解码必然产生替换符（修复有据）");
  });

  await test("A5.3 cloud-chat.cjs 接线锚：stream 模式 + end 冲刷 + let 化（400 重发换新）", () => {
    assert.ok(cloudChatSrc.includes('decoder.decode(chunk, { stream: true })'), "data 路径应走 stream 模式");
    assert.ok(/let decoder = new TextDecoder\("utf-8"\)/.test(cloudChatSrc), "decoder 应 let 化（400 重发换新）");
    assert.ok(/buffer \+= decoder\.decode\(\);\s*\n\s*\/\/ 处理剩余 buffer/.test(cloudChatSrc), "end 应 flush 残尾");
  });
}

async function runOfficialAutoTests() {
  const oa = require("./src/main/official-auto.cjs");
  const embeddedPath = path.join(ROOT, "src", "main", "official-auto-embedded.cjs");

  console.log("── A6 resolveOfficialAuto 内置密钥优先级（bug③）──");

  await test("A6.1 官方自动优先级：用户自填 > 内置密钥（自填命中时不吃内置）", () => {
    const r = oa.resolveOfficialAuto({ model: oa.OFFICIAL_AUTO_SENTINEL }, { apiKey: " sk-user-key ", model: "" });
    assert.strictEqual(r.apiKey, "sk-user-key");
    assert.strictEqual(r.provider, "openai");
    assert.strictEqual(r.baseURL, oa.OFFICIAL_AUTO_BASE_URL);
    assert.strictEqual(r.model, oa.OFFICIAL_AUTO_DEFAULT_MODEL);
  });

  await test("A6.2 内置密钥场景自检（构建机=实测可命中内置 key；其他环境=中文报错，两环境都通过）", () => {
    // v3.58.0：壳文件在场≠key 可用（embedded loader 桥依赖 asar 派生件 jsc/.enc，工作树壳 require 失败
    // 是管线收尾清派生件的正常态）——「在场」以 embeddedOfficialApiKey() 实测为准，契约=能 require 出 key 的环境命中内置
    const embedded = oa.embeddedOfficialApiKey();
    const hasEmbedded = embedded.startsWith("sk-");
    if (hasEmbedded) {
      const r = oa.resolveOfficialAuto({ model: oa.OFFICIAL_AUTO_SENTINEL }, {});
      assert.strictEqual(r.apiKey, embedded, "未自填时命中内置密钥");
    } else {
      assert.throws(() => oa.resolveOfficialAuto({ model: oa.OFFICIAL_AUTO_SENTINEL }, {}), /尚未配置 API 密钥/);
    }
  });

  await test("A6.3 非 sentinel 模型=零干预（null）", () => {
    assert.strictEqual(oa.resolveOfficialAuto({ model: "glm-5.3" }, {}), null);
  });

  await test("A6.4 红线自动化：内置密钥文件被 git 层排除（check-ignore 命中 + 状态无 untracked）", () => {
    try {
      execFileSync("git", ["check-ignore", "-q", "src/main/official-auto-embedded.cjs"], { cwd: ROOT });
    } catch (error) {
      throw new Error("official-auto-embedded.cjs 必须被 .gitignore 排除（密钥绝不入版本历史）");
    }
    const status = execFileSync("git", ["status", "--porcelain", "--", "src/main/official-auto-embedded.cjs"], { cwd: ROOT, encoding: "utf8" });
    assert.strictEqual(status.trim(), "", "git status 不应显示内置密钥文件（untracked 也不行）");
  });

  await test("A6.5 package.json files 显式收录（防 gitignore 隐式过滤，构建后 asar 验证）", () => {
    const files = packageJson.build.files;
    assert.ok(files.includes("src/main/official-auto-embedded.cjs"), "显式正向收录");
    assert.ok(files.includes("!src/main/official-auto-embedded.cjs"), "负向置前对冲隐式过滤");
    assert.ok(files.indexOf("!src/main/official-auto-embedded.cjs") < files.indexOf("src/main/official-auto-embedded.cjs"), "顺序：负向在前正向在后（glob 正向覆盖负向）");
  });
}

async function runArchiveTests() {
  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-v3570-"));
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "electron") {
      return { app: { getPath: () => workdir, whenReady: async () => {} } };
    }
    if (request === "./settings.cjs") {
      return { getSettings: () => ({ dataDirectory: workdir }) };
    }
    if (request === "./archive.cjs") {
      return {
        archiveFileName: (title, createdAt, id) => `${title}.md`,
        archiveMarkdown: () => "# archive"
      };
    }
    return originalLoad.apply(this, arguments);
  };
  const conversations = require(path.join(ROOT, "src", "main", "conversations.cjs"));
  Module._load = originalLoad;

  console.log("── A7 对话级归档管线（新增⑤）──");

  await test("A7.1 新对话默认 archived=false；置顶/归档相互独立", () => {
    const conv = conversations.createConversation();
    assert.strictEqual(conv.archived, false, "新对话默认不归档");
    conversations.setConversationPinned(conv.id, true);
    conversations.setConversationArchived(conv.id, true);
    const stored = conversations.getConversation(conv.id);
    assert.strictEqual(stored.pinned, true);
    assert.strictEqual(stored.archived, true);
  });

  await test("A7.2 listConversations 面带 archived 字段；归档不干扰置顶优先排序", () => {
    const a = conversations.createConversation();
    const b = conversations.createConversation();
    conversations.setConversationArchived(a.id, true);
    conversations.setConversationArchived(b.id, false);
    const list = conversations.listConversations("");
    const found = list.find((item) => item.id === a.id);
    assert.strictEqual(found.archived, true, "列表面应透出 archived 字段");
    assert.strictEqual(list.find((item) => item.id === b.id).archived, false);
  });

  await test("A7.3 取消归档 roundtrip + 找不到对话报错", () => {
    const conv = conversations.createConversation();
    conversations.setConversationArchived(conv.id, true);
    const off = conversations.setConversationArchived(conv.id, false);
    assert.strictEqual(off.archived, false);
    assert.throws(() => conversations.setConversationArchived("ghost-id", true), /找不到此本地对话/);
  });
}

// ══════════════════════ B 组源码/接线锚 ══════════════════════

async function runBenchTests() {
  const preloadSrc = read("src/main/preload.cjs");
  const sshSrc = read("src/main/ssh.cjs");
  const cloudToolsSrc = read("src/main/cloud-tools.cjs");

  console.log("── B1 乱码修复与 400 降级接线（cloud-chat.cjs）──");

  await test("B1.1 400 拉错挡自动降级：剥参重发一次 + fire 复用 + 状态重置", () => {
    assert.ok(cloudChatSrc.includes("noThinkingRetried"), "重发封顶变量存在");
    assert.ok(cloudChatSrc.includes("stripThinkingFrom(body)"), "400 分支剥参判定");
    assert.ok(cloudChatSrc.includes("const fire = () =>"), "请求发起收敛 fire()");
    assert.ok(cloudChatSrc.includes("const handleResponse = (res) =>"), "响应 handler 具名复用");
    assert.ok(cloudChatSrc.includes("toolCallAccumulator.clear()"), "重发前工具累加器重置");
    assert.ok(cloudChatSrc.includes("clearTimeout(responseTimer)"), "旧响应空闲计时器归零");
    assert.ok(/cloud_chat_400_thinking_retried/.test(cloudChatSrc), "重发埋日志锚");
  });

  console.log("── B2 删除警告（bug④/bug⑤）──");

  await test("B2.1 删除消息前补确认（连同下方全部一并删除且不可恢复）", () => {
    assert.ok(rendererSrc.includes("删除会连同它下方的所有消息一并移除，且无法恢复。"), "truncate 前 confirm 锚");
  });

  await test("B2.2 删除对话警告按模式三分支（不再写死 NAS 语义）", () => {
    assert.ok(rendererSrc.includes('mode === "ssh"') && rendererSrc.includes("NAS 上的会话文件不会删除。"), "ssh 分支");
    assert.ok(rendererSrc.includes("云端服务商侧不受影响。"), "cloud 分支");
    assert.ok(rendererSrc.includes("conversation.lastConnectionMode || currentConnectionMode"), "模式解析（对话真值优先）");
    assert.ok(!rendererSrc.includes("NAS 文件不会删除"), "旧写死文案应移除");
  });

  console.log("── B3 置顶/归档/续接/+ 号菜单（新增⑤⑥）──");

  await test("B3.1 菜单按钮与归档折叠区（置顶主进程管线已在通，补出口）", () => {
    // v3.58.0 观感线：菜单 emoji→appendLabeledIcon SVG，断 iconKey+文案组合
    assert.ok(rendererSrc.includes('appendLabeledIcon(pin, "pin", conversation.pinned ? "取消置顶" : "置顶")'), "置顶切换按钮（SVG 化）");
    assert.ok(rendererSrc.includes('appendLabeledIcon(archiveToggle, "archive", conversation.archived ? "取消归档" : "归档")'), "归档切换按钮（SVG 化）");
    assert.ok(rendererSrc.includes("conversation-archive-block"), "归档折叠区渲染");
    assert.ok(rendererSrc.includes("setConversationArchived"), "归档 IPC 调用");
    assert.ok(preloadSrc.includes('setConversationArchived: (id, archived) => ipcRenderer.invoke("conversations:set-archived"'), "preload 桥");
    assert.ok(mainSrc.includes('ipcMain.handle("conversations:set-archived"'), "main IPC handler");
    assert.ok(read("src/main/conversations.cjs").includes("function setConversationArchived"), "conversations 管线");
    assert.ok(read("src/renderer/styles.css").includes(".conversation-archive-block"), "折叠区样式");
  });

  await test("B3.2 + 号菜单双项（上传文件 / 续接对话）与选择列表", () => {
    assert.ok(rendererSrc.includes('appendLabeledIcon(upload, "attach", "上传文件")'), "上传文件项（SVG 化）");
    assert.ok(rendererSrc.includes('appendLabeledIcon(resume, "resume", "续接对话")'), "续接对话项（SVG 化）");
    assert.ok(rendererSrc.includes("openResumeConversationMenu"), "选择列表函数");
    assert.ok(rendererSrc.includes(".resume-conversation-menu"), "列表样式类");
    assert.ok(rendererSrc.includes("void loadConversation(conv.id)"), "用户拍板语义=直接打开所选对话");
    assert.ok(rendererSrc.includes('filter((item) => !item.archived).slice(0, 12)'), "最近 12 条未归档池");
  });

  console.log("── B4 FLIP 输入栏动画（调整③）──");

  await test("B4.1 FLIP 反向起步 + transition 回零 + 减动效偏好短路", () => {
    assert.ok(rendererSrc.includes("translateY("), "FLIP 反向起步锚");
    assert.ok(rendererSrc.includes("cubic-bezier(.22, .8, .26, 1)"), "过渡曲线");
    assert.ok(rendererSrc.includes('window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches'), "减动效偏好");
    assert.ok(rendererSrc.indexOf("updateEmptyLanding") > -1 && rendererSrc.includes("const animatable"), "翻转沿判定");
    assert.ok(rendererSrc.includes("transitionend"), "清理锚");
  });

  console.log("── B5 「配置设置」全站改名（调整②）──");

  await test("B5.1 面板与提示语全站换名零残留", () => {
    const files = ["src/renderer/index.html", "src/renderer/renderer.js", "src/main/main.cjs", "src/main/ssh.cjs", "src/main/dev-ide.cjs", "src/main/settings.cjs", "src/main/voice-transcribe.cjs", "src/main/network/ssh-direct.cjs", "src/main/network/frp-tunnel.cjs", "src/main/modules/foundation/credential-vault/public.cjs", "src/renderer/styles.css"];
    for (const rel of files) {
      const src = read(rel);
      assert.ok(!src.includes("连接设置"), `${rel} 应零残留「连接设置」`);
    }
    const count = (indexHtml.match(/配置设置/g) || []).length;
    assert.ok(count >= 4, `index.html 应含 ≥4 处「配置设置」（实际 ${count}）`);
  });

  console.log("── B6 AI 服务免责协议（bug③；v3.59.0 撤应用内弹窗→回归 NSIS 安装向导协议页）──");

  await test("B6.1 应用内协议面已撤 + 协议文本回归 NSIS 安装向导（build/license 双语在档含新条款）", () => {
    // v3.59.0 用户纠错：v3.57.0 误把「修改免责协议」做成启动弹窗——协议告知本源=装机必经的 NSIS 协议页
    assert.ok(!indexHtml.includes("ai-agreement"), "index.html 协议 dialog 应已撤");
    assert.ok(!rendererSrc.includes("AI_AGREEMENT"), "renderer 协议记录键应已撤");
    assert.ok(!rendererSrc.includes("showAiServiceAgreement"), "协议触发函数应已撤");
    assert.ok(!stylesSrc.includes("ai-agreement-list"), "协议样式应已撤");
    // 启动链还原：向导直达（必填检查短路保留）
    assert.ok(/document\.querySelector\("#settings-dialog"\)\?\.open\) return;[^\n]*\n\s*openOnboarding\(\);/.test(rendererSrc), "启动 1400ms 链=短路→直接向导");
    // NSIS 协议页（package.json nsis.license 已在）文本更新：2027-01-01 版含内置密钥条款、
    // 旧「不内置 AI 模型」表述已零残留
    const pkg = JSON.parse(read("package.json"));
    assert.ok(pkg.build?.nsis?.license === "build/license_zh.txt", "nsis.license 指向协议文本");
    const zh = read("build/license_zh.txt");
    const en = read("build/license_en.txt");
    assert.ok(zh.includes("2027-01-01") && en.includes("2027-01-01"), "双语协议版本日期");
    assert.ok(zh.includes("内置密钥为共享资源") && en.includes("built-in key is a shared resource"), "内置密钥共享资源条款（风险告知面）");
    assert.ok(zh.includes("请勿刷量滥用") && en.includes("do not abuse it with bulk traffic"), "勿滥用条款");
    assert.ok(zh.includes("第三方大模型服务商") && en.includes("third-party large-model providers"), "AI 服务第三方声明");
    assert.ok(zh.includes("不会自动上传聊天记录") && en.includes("never uploads chat records"), "本地存储说明条款");
    for (const src of [zh, en]) {
      assert.ok(!src.includes("不内置 AI 模型") && !src.includes("does not include a built-in AI model"), "已不实旧表述应零残留");
    }
  });

  console.log("── B7 rename_conversation 工具（新增④）──");

  await test("B7.1 工具定义 + 公共分派 + 单聊/群聊 context 注入", () => {
    assert.ok(cloudToolsSrc.includes('name: "rename_conversation"'), "工具定义");
    assert.ok(cloudToolsSrc.includes('if (name === "rename_conversation")'), "公共分派（对话元数据，不进 workdir 校验）");
    assert.ok(cloudToolsSrc.includes("该环境未注入改名能力"), "未注入环境人话报错（SSH/本机物理边界）");
    assert.ok(mainSrc.includes("conversationId: input.conversationId"), "单聊 context 注入对话 id");
    assert.ok(mainSrc.includes("renameConversation: (id, title) => renameConversation(id, title)"), "执行器注入（单聊+groupDeps 两处）");
    assert.ok(read("src/main/workgroup-chat.cjs").includes("renameConversation: ctx.deps.renameConversation"), "群聊 context 注入");
  });

  console.log("── B8 版本自洽 ──");

  await test("B8.1 package.json ≥3.57.0 且 README badge 自洽（v3.58.0 起向后兼容门）", () => {
    const semverGe = (v, base) => v[0] > base[0] || (v[0] === base[0] && (v[1] > base[1] || (v[1] === base[1] && v[2] >= base[2])));
    const vp = String(packageJson.version).split(".").map(Number);
    assert.ok(semverGe(vp, [3, 57, 0]), `package.json 应 ≥3.57.0（现 ${packageJson.version}）`);
    const readme = read("README.md");
    assert.strictEqual((readme.match(/badge\/version-([\d.]+)-blue\.svg/) || [])[1], packageJson.version, "README 版本 badge 自洽");
    const testFiles = fs.readdirSync(ROOT).filter((f) => /^test-.*\.cjs$/.test(f)).length;
    // v3.58.0 起：件数动态下限锚（写死会在下一次加测试翻红，56-1 同款教训——README badge 本身就是对账锚）
    assert.ok(testFiles >= 90, `测试文件应 ≥90 件（v3.57.0 构成 79 版本级 + 10 专项 + 1 本件；实际 ${testFiles}）`);
    assert.ok(readme.includes(`tests-${testFiles}%20files%20green`), `README 测试数 badge = ${testFiles} 件`);
  });

  await test("B8.2 白名单词面用户清单全覆盖（flash/air/pro/life/mini/max/flashx/airx/turbo/luna/sol）", () => {
    const decl = /const THINK_NAME_TAIL_KEEP = new Set\(\[([^\]]+)\]\);/.exec(rendererSrc);
    assert.ok(decl, "白名单常量存在");
    const words = [...decl[1].matchAll(/"([a-z]+)"/g)].map((m) => m[1]);
    for (const word of ["flash", "air", "pro", "life", "mini", "max", "flashx", "airx", "turbo", "luna", "sol"]) {
      assert.ok(words.includes(word), `用户名单词「${word}」应在白名单`);
    }
    assert.ok(/const THINK_TAIL_BRAND = \{ flashx: "FlashX", airx: "AirX" \}/.test(rendererSrc), "品牌形态特殊映射");
  });
}

// ══════════════════════ 跑 ══════════════════════

(async () => {
  await runFormatTests();
  await runThinkingProfileTests();
  await runInjectTests();
  await runStripTests();
  await runDecoderTests();
  await runOfficialAutoTests();
  await runArchiveTests();
  await runBenchTests();

  console.log(`\nv3.57.0 守门结果：通过 ${passed} / 失败 ${failed}`);
  if (failed) {
    console.log("失败清单：");
    for (const item of failures) console.log(`  - ${item}`);
    process.exit(1);
  }
})();
