"use strict";
/**
 * test-v3-52-1.cjs — v3.52.1 守门（报障修复轮：ask_user 选择卡三按钮全渲染 [object Object]）
 *
 * 装机实锤（DESKTOP-6I4M47K 2026-12-12 批注截图，decode_image 解码）：
 *   云端 AI 调 ask_user 问「这台机器没有独显，只能 CPU 推理。选哪种部署方式？」，
 *   三个选项按钮全渲染 [object Object]，用户无法识别/点选也无意义。
 * 根因：部分服务商（工具调用 JSON）把 options 填成对象数组 [{label:"…"},…]，
 *   主进程单聊 main.cjs / 群聊 workgroup-chat.cjs 两处旧清洗式
 *   `.map((option) => String(option || "").trim())` 对对象直接产出 "[object Object]"，
 *   且该串非空照样通过 filter/length>=2 校验 → 事件带出 → 渲染层 button.textContent 原样显示；
 *   点选后回填「用户选择：[object Object]」AI 同样看不懂（灾难双端）。
 * 修复：①cloud-tools 导出 normalizeAskOption 纯函数（取 label/text/option/name/title/value/
 *        answer/content/desc/description 常见名称字段；不可读→""）
 *       ②main.cjs ③workgroup-chat.cjs ask_user 分支清洗式换 map(normalizeAskOption)，
 *        清完 <2 条走「参数不完整」回填（AI 收到格式纠正提示可重试或改正文，界面永不卡死）
 *       ④渲染层 buildAskUserCard 加 normalizeRendererAskOption 防御纵深（历史消息重放/桥旧数据/
 *        未来协议面带对象也不出 [object Object]；完全不可读选项跳过按钮）。
 * 装置承 test-v3-45-1 mkRuntime 架子（vm 假 DOM 运行时冒烟，I 段铁律：renderer 接线改动必过运行时求值；
 * vm 跨 realm 数组一律 JSON 比较）。
 */

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = __dirname;
const rendererSrc = fs.readFileSync(path.join(ROOT, "src/renderer/renderer.js"), "utf8");
const mainSrc = fs.readFileSync(path.join(ROOT, "src/main/main.cjs"), "utf8");
const workgroupSrc = fs.readFileSync(path.join(ROOT, "src/main/workgroup-chat.cjs"), "utf8");
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
const cloudTools = require(path.join(ROOT, "src/main/cloud-tools.cjs"));

let failed = 0;
const test = async (label, fn) => {
  try { await fn(); console.log(`  ✅ ${label}`); }
  catch (error) { failed += 1; console.error(`  ❌ ${label}\n${String(error && error.stack || error)}`); }
};
const vmEq = (actual, expected, label) => assert.strictEqual(JSON.stringify(actual), JSON.stringify(expected), label);

/* ── 装置（承 test-v3-45-1 mkRuntime 架子） ── */
function makeStyle() {
  const store = {};
  return {
    setProperty(k, v) { store[String(k)] = String(v); },
    removeProperty(k) { delete store[String(k)]; },
    getPropertyValue: (k) => (k in store ? store[k] : ""),
    get cssText() { return Object.entries(store).map(([k, v]) => `${k}: ${v}`).join("; "); }
  };
}
const mkRuntime = () => {
  function querySubtree(root, sel, all) {
    const out = [];
    const walk = (node) => {
      for (const child of node.children || []) {
        if (matchesSel(child, sel)) { out.push(child); if (!all) return out; }
        walk(child);
      }
      return out;
    };
    return walk(root);
  }
  function matchesSel(el, sel) {
    const s = String(sel || "").trim();
    if (s.startsWith("#")) return el.id === s.slice(1);
    if (s.startsWith(".")) return el.classList.contains(s.slice(1));
    return el.tagName === s.toUpperCase();
  }
  function makeFakeEl() {
    const classes = new Set();
    const children = [];
    let innerHTMLValue = "";
    return {
      value: "", checked: false, type: "", placeholder: "", textContent: "",
      get innerHTML() { return innerHTMLValue; },
      set innerHTML(v) { innerHTMLValue = String(v); if (innerHTMLValue === "" && children.length) children.length = 0; },
      hidden: false, disabled: false, tagName: "DIV", draggable: false, id: "",
      get className() { return [...classes].join(" "); },
      set className(v) { classes.clear(); for (const part of String(v || "").split(/\s+/)) if (part) classes.add(part); },
      title: "", role: "", tabIndex: 0,
      scrollTop: 0, scrollHeight: 0, scrollLeft: 0, clientHeight: 0, clientWidth: 0,
      files: [], children, style: makeStyle(), dataset: {},
      elements: { namedItem: () => getFake("#form-named-item") },
      form: { elements: { namedItem: () => getFake("#named-form-item") } },
      classList: {
        toggle(name, force) { const on = force === undefined ? !classes.has(name) : Boolean(force); if (on) classes.add(name); else classes.delete(name); return on; },
        add(...names) { for (const n of names) classes.add(n); },
        remove(...names) { for (const n of names) classes.delete(n); },
        contains(name) { return classes.has(name); }
      },
      addEventListener(type, fn) { (this._listeners = this._listeners || {})[String(type || "click")] = fn; },
      removeEventListener() {}, dispatchEvent() { return true; },
      setAttribute() {}, getAttribute: () => "", removeAttribute() {}, hasAttribute: () => false, toggleAttribute: () => false,
      insertAdjacentHTML() {}, insertAdjacentElement: () => null, hasChildNodes() { return children.length > 0; },
      append(...nodes) { for (const node of nodes) children.push(node); },
      prepend(...nodes) { for (const node of nodes) children.unshift(node); },
      appendChild(node) { children.push(node); return node; },
      replaceChildren(...nodes) { children.length = 0; children.push(...nodes); },
      before(...nodes) { for (const node of nodes) children.push(node); },
      closest() { return null; }, contains() { return false; },
      querySelector(sel) { return querySubtree({ children }, sel, false)[0] || null; },
      querySelectorAll(sel) { return querySubtree({ children }, sel, true); },
      focus() {}, blur() {}, select() {}, remove() {}, click() {}, scrollIntoView() {}, scrollBy() {}, scrollTo() {}, setSelectionRange() {},
      showModal() {}, close() {}, show() {}, showPicker() {},
      getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
    };
  }
  const cache = new Map();
  const getFake = (sel) => {
    const key = String(sel);
    if (!cache.has(key)) cache.set(key, makeFakeEl());
    return cache.get(key);
  };
  return { makeFakeEl, getFake, querySubtree, matchesSel, cache };
};

const rt = mkRuntime();
const gatesStub = { deviceLink: true, printLink: true, localEngines: true, easterEgg: true, agentBridge: false, cloudChat: true, cacheClean: true, signalLights: true };
const capturedProgressDispatch = [];
const methodMocks = {
  listConversations: async () => [],
  listModes: async () => [],
  getEdition: async () => ({ edition: "main", productName: "Agent Chat Pro", gates: gatesStub }),
  getThinkingProfile: async () => ({ profile: null }),
  onUpdateEvent: (handler) => { capturedProgressDispatch.push(handler); }
};
const defaultResult = () => ({
  edition: "main", productName: "Agent Chat Pro", conversations: [], items: [], messages: [], tools: [],
  files: [], entries: [], results: [], valid: true, invalidKeys: [], ok: true, path: "",
  lastConnectionMode: "", version: "3.52.1",
  host: "", port: 22, username: "", wakeName: "", clientLabel: "",
  workingDirectory: "", dataDirectory: "", skipPermissions: false,
  showSignalLights: true, connectionMode: "cloud", localEngine: "claude",
  hasPassword: true, hasCloudAiConfig: true,
  cloudAiProvider: "zhipu", cloudAiBaseUrl: "", cloudAiModel: "glm-5",
  thinkingChoices: {}, theme: "dark"
});
const windowStub = {
  window: null, self: null,
  agentChatPro: new Proxy({}, {
    get(_t, prop) {
      if (prop === "then") return undefined;
      if (prop in _t) return _t[prop];
      if (prop in methodMocks) return methodMocks[prop];
      return async () => defaultResult();
    },
    set(_t, prop, v) { _t[prop] = v; return true; }
  }),
  addEventListener() {}, removeEventListener() {},
  location: { href: "file:///app/index.html", protocol: "file:", search: "", host: "", origin: "file://" },
  matchMedia: () => ({ matches: false, media: "", addEventListener() {}, addListener() {}, removeListener() {} }),
  open: () => null, close() {},
  navigator: { clipboard: { writeText: async () => {} }, userAgent: "smoke" },
  localStorage: {
    store: new Map(),
    getItem(k) { return this.store.has(String(k)) ? this.store.get(String(k)) : null; },
    setItem(k, v) { this.store.set(String(k), String(v)); },
    removeItem(k) { this.store.delete(String(k)); }
  },
  getComputedStyle: () => ({ getPropertyValue: () => "" }),
  innerWidth: 1200, innerHeight: 800
};
windowStub.window = windowStub;
windowStub.self = windowStub;

const sandbox = {
  console: { log() {}, info() {}, warn() {}, error() {}, debug() {} },
  Math, Date, JSON, Object, Array, String, Number, Boolean, BigInt,
  Map, Set, WeakMap, WeakSet, Promise, Symbol, Error, TypeError, RangeError,
  SyntaxError, ReferenceError, RegExp, parseInt, parseFloat, isNaN, isFinite,
  encodeURIComponent, decodeURIComponent, structuredClone,
  URL, URLSearchParams, TextEncoder, TextDecoder, AbortController,
  queueMicrotask, performance, Buffer,
  process: { env: {}, platform: "win32", versions: process.versions },
  window: windowStub, document: {
    body: rt.getFake("body"), head: rt.getFake("head"), documentElement: rt.getFake("documentElement"),
    activeElement: null,
    querySelector: (sel) => rt.getFake(sel), querySelectorAll: (sel) => rt.getFake(sel).querySelectorAll(sel),
    getElementById: (id) => rt.getFake(`#${id}`),
    createElement: (tag) => { const el = rt.makeFakeEl(); el.tagName = String(tag || "div").toUpperCase(); return el; },
    createTextNode: (text) => ({ textContent: String(text), children: [] }),
    addEventListener() {}, removeEventListener() {}
  },
  navigator: windowStub.navigator, localStorage: windowStub.localStorage,
  location: windowStub.location, matchMedia: windowStub.matchMedia,
  getComputedStyle: windowStub.getComputedStyle,
  alert() {}, confirm: () => false, prompt: () => null,
  setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
  addEventListener() {}, removeEventListener() {}
};
sandbox.globalThis = sandbox;

/* ── A. normalizeAskOption 语义单测（cloud-tools 真跑） ── */
async function runNormalizeTests() {
  console.log("── A. normalizeAskOption 语义（cloud-tools.cjs 真跑） ──");

  await test("A1. 字符串原样（含 trim）+ 数字/布尔转 String", () => {
    assert.strictEqual(cloudTools.normalizeAskOption(" Ollama CPU版 "), "Ollama CPU版");
    assert.strictEqual(cloudTools.normalizeAskOption(3), "3");
    assert.strictEqual(cloudTools.normalizeAskOption(true), "true");
  });

  await test("A2. 装机实锤场景：对象数组带 label 字段 → 取值（旧形态产出 [object Object]）", () => {
    // 事实性复刻：旧 String(option) 清洗式对对象的确产出 [object Object]（修复必要性在案）
    assert.strictEqual(String({ label: "Ollama" }).trim(), "[object Object]");
    const fixed = [{ label: "Ollama CPU 版（模型本体约 1GB）" }, { label: "llama.cpp 直装" }, { label: "Docker 容器部署" }]
      .map(cloudTools.normalizeAskOption).filter(Boolean).slice(0, 4);
    assert.deepStrictEqual(fixed, ["Ollama CPU 版（模型本体约 1GB）", "llama.cpp 直装", "Docker 容器部署"]);
  });

  await test("A3. 常见名称字段按序兜底：label→text→option→name→title→value→answer→content→desc→description", () => {
    assert.strictEqual(cloudTools.normalizeAskOption({ text: "B 方案" }), "B 方案");
    assert.strictEqual(cloudTools.normalizeAskOption({ option: "C 方案" }), "C 方案");
    assert.strictEqual(cloudTools.normalizeAskOption({ name: "D" }), "D");
    assert.strictEqual(cloudTools.normalizeAskOption({ title: "E" }), "E");
    assert.strictEqual(cloudTools.normalizeAskOption({ value: "F" }), "F");
    assert.strictEqual(cloudTools.normalizeAskOption({ desc: "G 说明" }), "G 说明");
    assert.strictEqual(cloudTools.normalizeAskOption({ description: "H 说明" }), "H 说明");
    // label 优先于更靠后的字段（按序取第一个命中）
    assert.strictEqual(cloudTools.normalizeAskOption({ label: "主", text: "次", desc: "三" }), "主");
  });

  await test("A4. 完全不可读对象/null/undefined/数组直传 → 空串（调用方 filter 后 <2 走参数不完整）", () => {
    assert.strictEqual(cloudTools.normalizeAskOption({}), "");
    assert.strictEqual(cloudTools.normalizeAskOption({ unrelated: 1 }), "");
    assert.strictEqual(cloudTools.normalizeAskOption(null), "");
    assert.strictEqual(cloudTools.normalizeAskOption(undefined), "");
    // 字段值本身是对象（非 string/number/boolean）不取，继续往后找
    assert.strictEqual(cloudTools.normalizeAskOption({ label: { nested: 1 }, desc: "兜底命中" }), "兜底命中");
    assert.strictEqual(cloudTools.normalizeAskOption({ label: { nested: 1 } }), "");
    assert.strictEqual(cloudTools.normalizeAskOption(""), "");
    assert.strictEqual(cloudTools.normalizeAskOption("   "), "");
  });
}

/* ── B. 主进程两处分支源码锚（旧形态 0 残留 + 归一化接线） ── */
async function runMainSourceTests() {
  console.log("── B. 主进程源码锚（main.cjs + workgroup-chat.cjs） ──");

  await test("B1. main.cjs ask_user 分支：清洗式换 normalizeAskOption，旧 String(option) 形态 0 残留", () => {
    const cut = mainSrc.slice(
      mainSrc.indexOf('if (call.name === "ask_user")'),
      mainSrc.indexOf("sendWorkStatusSignal(event.sender, \"chat:event\", { id, type: \"ask-user\"")
    );
    assert.ok(cut.includes(".map(normalizeAskOption)"), "ask_user 分支应接线 normalizeAskOption");
    // 锚旧清洗式完整调用形态（不含裸 "String(option" 字面——修复注释引用了旧名会误伤，v3.49-3 教训同款）
    assert.ok(!cut.includes(".map((option) => String("), "ask_user 分支不得残留旧清洗式 .map((option) => String(...)（[object Object] 根因）");
    assert.ok(cut.includes("参数不完整"), "清洗后 <2 仍走参数不完整回填（AI 可重试/改正文）");
    assert.ok(cut.includes("必须是字符串数组"), "不完整提示应含格式纠正语（引导 AI 改字符串数组）");
  });

  await test("B2. workgroup-chat.cjs 群成员 ask_user 分支同款（旧形态 0 残留）", () => {
    const cut = workgroupSrc.slice(
      workgroupSrc.indexOf('if (call.name === "ask_user")'),
      workgroupSrc.indexOf("ctx.emit(requestId, { type: \"ask-user\", callId: call.id, question: q, options });")
    );
    assert.ok(cut.includes(".map(normalizeAskOption)"), "群聊分支应接线 normalizeAskOption");
    assert.ok(!cut.includes(".map((option) => String("), "群聊分支不得残留旧清洗式 .map((option) => String(...)");
    assert.ok(cut.includes("必须是字符串数组"), "群聊不完整提示应含格式纠正语");
  });

  await test("B3. require 接线 + cloud-tools 导出表", () => {
    const mainRequire = mainSrc.split(/\r?\n/).find((l) => l.includes("require(\"./cloud-tools.cjs\")") && l.includes("ASK_USER_HINT"));
    assert.ok(mainRequire && mainRequire.includes("normalizeAskOption"), "main.cjs require 应含 normalizeAskOption");
    const wgRequire = workgroupSrc.split(/\r?\n/).find((l) => l.includes("require(\"./cloud-tools.cjs\")"));
    assert.ok(wgRequire && wgRequire.includes("normalizeAskOption"), "workgroup-chat.cjs require 应含 normalizeAskOption");
    assert.strictEqual(typeof cloudTools.normalizeAskOption, "function", "cloudTools.normalizeAskOption 应为导出函数（单聊/群聊共用）");
  });

  await test("B4. 全仓残留扫描：String(option) 旧清洗式不得再出现在 main/workgroup（含注释内引用除外=无）", () => {
    for (const [name, src] of [["main.cjs", mainSrc], ["workgroup-chat.cjs", workgroupSrc]]) {
      assert.ok(!src.includes('String(option || "")'), `${name} 不得残留 String(option || "") 旧清洗式`);
    }
  });
}

/* ── C. 渲染层 vm 假 DOM 冒烟（防御纵深行为断言） ── */
async function runRendererSmoke() {
  console.log("── C. 渲染层 buildAskUserCard vm 假 DOM 冒烟 ──");

  const source = rendererSrc + "\n;globalThis.__acpSmoke = { buildAskUserCard, normalizeRendererAskOption };";

  await test("C1. renderer.js vm 假 DOM 全量求值零异常（v3.52.1 导出对位）", () => {
    let error = null;
    try { vm.createContext(sandbox); vm.runInContext(source, sandbox, { filename: "renderer.js" }); }
    catch (err) { error = err; }
    assert.ifError(error);
    const smoke = sandbox.__acpSmoke;
    assert.ok(smoke, "求值后应挂 __acpSmoke");
    assert.ok(typeof smoke.buildAskUserCard === "function", "buildAskUserCard 应为顶层函数");
    assert.ok(typeof smoke.normalizeRendererAskOption === "function", "normalizeRendererAskOption 应为顶层函数");
  });

  await test("C2. 装机实锤修复态核心断言：对象数组 options → 按钮文字=label，全程无 [object Object]", () => {
    const card = sandbox.__acpSmoke.buildAskUserCard(
      { question: "这台机器没有独显，只能 CPU 推理。选哪种部署方式？", options: [{ label: "Ollama CPU 版" }, { label: "llama.cpp 直装" }, { label: "Docker 容器部署" }] },
      false, () => {}
    );
    const buttons = card.children[2].children;
    vmEq(buttons.map((b) => b.textContent), ["Ollama CPU 版", "llama.cpp 直装", "Docker 容器部署"]);
    const allText = JSON.stringify(card.children.map((c) => c.textContent));
    assert.ok(!allText.includes("[object Object]"), "卡面任何位置不得出现 [object Object]");
  });

  await test("C3. 兜底字段面：name/title/value/desc 对象形态也正确取值", () => {
    const card = sandbox.__acpSmoke.buildAskUserCard(
      { question: "q", options: [{ name: "方案A" }, { title: "方案B" }, { value: "方案C" }, { desc: "方案D" }] },
      false, () => {}
    );
    vmEq(card.children[2].children.map((b) => b.textContent), ["方案A", "方案B", "方案C", "方案D"]);
  });

  await test("C4. 完全不可读选项（{}）→ 跳过按钮，宁少一个按钮不出 [object Object]", () => {
    const card = sandbox.__acpSmoke.buildAskUserCard(
      { question: "q", options: [{}, { label: "可读项" }, {}] },
      false, () => {}
    );
    vmEq(card.children[2].children.map((b) => b.textContent), ["可读项"]);
  });

  await test("C5. 回归：字符串数组原形态不变（含 disabled=历史定格 dim）", () => {
    const card = sandbox.__acpSmoke.buildAskUserCard(
      { question: "q", options: ["选项一", "选项二"] },
      true, () => {}
    );
    const buttons = card.children[2].children;
    vmEq(buttons.map((b) => b.textContent), ["选项一", "选项二"]);
    assert.ok(buttons.every((b) => b.disabled === true), "disabled=历史定格应禁用按钮");
    assert.ok(buttons.every((b) => b.classList.contains("dim")), "disabled 应带 dim 压暗类");
  });

  await test("C6. 点选回传归一化字符串：onPick 第三参=label 字符串（不是原对象）", async () => {
    let picked = null;
    const card = sandbox.__acpSmoke.buildAskUserCard(
      { question: "q", options: [{ label: "Ollama CPU 版" }] },
      false, (_card, _button, optionText) => { picked = optionText; }
    );
    const button = card.children[2].children[0];
    await button._listeners.click();
    assert.strictEqual(picked, "Ollama CPU 版", "onPick 应收到归一化后的 label 字符串（回传 IPC/发送消息用干净文案）");
  });
}

/* ── D. 版本自洽 ── */
async function runVersionTests() {
  console.log("── D. 版本自洽 ──");
  await test("D1. package.json 版本 ≥ 3.52.1", () => {
    const rank = pkg.version.split(".").reduce((sum, part) => sum * 1000 + Number(part), 0);
    assert.ok(rank >= 3052001, `版本 ${pkg.version} 应 ≥ 3.52.1`);
  });
  await test("D2. README tests badge ≥ 83 files（语义化向后兼容锚：badge 随守门件数滚更——v3.54.2 起 84）", () => {
    const badge = Number((readme.match(/tests-(\d+)%20files/) || [])[1]);
    assert.ok(badge >= 83, `README badge ${badge} 应 ≥ 83 files（v3.54.0 起写死会 stale，改向后兼容）`);
  });
}

(async () => {
  await runNormalizeTests();
  await runMainSourceTests();
  await runRendererSmoke();
  await runVersionTests();
  console.log(failed ? `\n❌ ${failed} 项失败` : "\n✅ 全绿");
  process.exit(failed ? 1 : 0);
})();
