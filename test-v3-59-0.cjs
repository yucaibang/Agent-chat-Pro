"use strict";

/**
 * v3.59.0 — 三项出品轮守门：
 *  ①ask_user 块内小输入栏（用户需求①：出题后不必滚回主输入栏——卡内就近打字回车直发；
 *    主输入栏草稿第一次回车=转移到卡内小输入栏，第二次回车=发送）
 *  ②v3.57.0 误加的应用内免责协议弹窗撤除（用户纠错：原意=NSIS 安装向导协议页——
 *    启动弹窗/确认记录/DOM/样式全撤，启动链还原直连向导）
 *  ③NSIS 安装向导协议文本更新（build/license_zh.txt+license_en.txt：2027-01-01 版，
 *    AI 服务声明对齐真实形态[云端直连第三方+内置密钥共享资源条款]，旧「不内置 AI 模型」零残留）
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");

let passed = 0;
let failed = 0;
const failures = [];

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✅ ${name}`);
  } catch (error) {
    failed += 1;
    failures.push(`${name}: ${error.message}`);
    console.log(`  ❌ ${name}: ${error.message}`);
  }
}

const read = (file) => fs.readFileSync(path.resolve(__dirname, file), "utf8");
const renderer = read("src/renderer/renderer.js");
const html = read("src/renderer/index.html");
const styles = read("src/renderer/styles.css");
const pkg = JSON.parse(read("package.json"));

// ── ① ask 卡小输入栏 ──

console.log("── ① ask_user 块内小输入栏 ──");

check("renderer：buildAskUserCard 四参形态（onFreeText 回调+小输入行渲染在选项行后）", () => {
  assert.ok(/function buildAskUserCard\(payload, disabled, onPick, onFreeText\) \{/.test(renderer), "四参签名缺");
  assert.ok(renderer.includes("if (typeof onFreeText === \"function\") {"), "onFreeText 判定缺");
  assert.ok(/typedRow\.className = "ask-typed-row";/.test(renderer), "小输入行容器缺");
  assert.ok(/typed\.className = "ask-typed";/.test(renderer), "输入框 class 缺");
  assert.ok(renderer.includes('typed.placeholder = "或直接输入你的回答，回车发送…";'), "placeholder 缺");
  assert.ok(/event\.key !== "Enter" \|\| event\.isComposing \|\| event\.shiftKey/.test(renderer), "Enter 分支（isComposing 防输入法+shift 换行不触发）缺");
  assert.ok(renderer.includes("if (!text || card.classList.contains(\"answered\")) return;"), "空文本与已作答守卫缺");
  assert.ok(/if \(!disabled\) activeAskCards\.add\(card\);/.test(renderer), "未禁用卡入活跃集缺");
});

check("renderer：markAskCardTyped（退出活跃集+全按钮禁用+输入栏禁用+「已回答：」注记）", () => {
  assert.ok(/function markAskCardTyped\(card, text, note\) \{/.test(renderer), "函数缺");
  assert.ok(renderer.includes("activeAskCards.delete(card);"), "退出活跃集缺");
  assert.ok(renderer.includes("const typed = card.querySelector(\".ask-typed\");"), "输入栏禁用链缺");
  assert.ok(renderer.includes("return note;"), "注记返回（云端 stale 后续改写）缺");
  assert.ok(renderer.includes("note.textContent = `已回答：${text}`;"), "已回答注记缺");
});

check("renderer：活跃卡跟踪（Set+死引用清理+最新卡优先）", () => {
  assert.ok(/const activeAskCards = new Set\(\);/.test(renderer), "活跃集缺");
  assert.ok(/function firstActiveAskCard\(\) \{/.test(renderer), "判定函数缺");
  assert.ok(renderer.includes("if (!document.contains(card)) { activeAskCards.delete(card); continue; }"), "切对话死引用清理缺");
  assert.ok(/function routeDraftToAskCard\(card, draft\) \{/.test(renderer), "路由函数缺");
  const routeSeg = renderer.split("function routeDraftToAskCard(card, draft) {")[1]?.split("\n}")?.[0] || "";
  for (const frag of ["typed.value = draft;", 'elements.prompt.value = "";', "typed.focus();", "return true;"]) {
    assert.ok(routeSeg.includes(frag), `路由段缺: ${frag}`);
  }
});

check("renderer：主输入栏回车路由（活跃卡且草稿非空=先转移后 return，不直接发送）", () => {
  const seg = renderer.slice(renderer.indexOf("elements.prompt.addEventListener(\"keydown\""));
  const enterSeg = seg.slice(seg.indexOf("if (event.key === \"Enter\" && !event.shiftKey) {"), seg.indexOf("v3.15.6"));
  assert.ok(enterSeg.includes("const askCard = firstActiveAskCard();"), "活跃卡判定缺");
  assert.ok(enterSeg.includes('String(elements.prompt.value || "").trim()'), "草稿非空判定缺");
  assert.ok(enterSeg.includes("routeDraftToAskCard(askCard, String(elements.prompt.value || \"\").trim());"), "转移调用缺");
  assert.ok(enterSeg.includes("return;"), "转移后必须 return（第二下回车由小输入栏自行发送）");
});

check("renderer：三卡 onFreeText 接线（约定块/SSH=sendMessage 原文；云端=悬等 IPC label:text）", () => {
  assert.ok(/sendMessage\(text\); \/\/ v3\.59\.0：自由回答不包装，原文进话/.test(renderer), "约定块卡自由回答缺");
  assert.ok(/sendMessage\(text\); \/\/ v3\.59\.0：SSH 自由回答同款原文回发/.test(renderer), "SSH 卡自由回答缺");
  assert.ok(renderer.includes('await window.agentChatPro.answerAskUser({ callId: event.callId, label: text });'), "云端卡自由回答悬等 IPC 缺");
  assert.ok(renderer.includes("任务仍在处理中；请等待结束后再输入回答。"), "activeId 任务处理中守卫（约定块/SSH 卡）缺");
});

check("真跑①：routeDraftToAskCard + firstActiveAskCard（mock DOM 行为级：死引用清理/转移/清空主栏/聚焦）", () => {
  const seg = renderer.match(/const activeAskCards = new Set\(\);[\s\S]*?function routeDraftToAskCard\(card, draft\) \{[\s\S]*?\n\}/);
  assert.ok(seg, "提取段失败");
  const visited = new Map(); // 对象键必须 Map（普通对象把 mock 卡 toString 成 [object Object] 会键碰撞）
  const fakeDocument = { contains: (el) => visited.get(el) !== false };
  const fakeElements = { prompt: { value: "我想选方案二但想改改措辞" } };
  const fn = new Function("document", "elements", `${seg[0]}; return { firstActiveAskCard, routeDraftToAskCard, set: activeAskCards };`);
  const api = fn(fakeDocument, fakeElements);
  // 无卡 → null
  assert.strictEqual(api.firstActiveAskCard(), null, "无卡应 null");
  // 死卡清理：contains=false 的卡被剔出集
  const dead = { className: "ask-card" };
  api.set.add(dead);
  visited.set(dead, false);
  assert.strictEqual(api.firstActiveAskCard(), null, "死引用应清理后为 null");
  assert.strictEqual(api.set.has(dead), false, "死引用应已移除");
  // 真卡：route 转移草稿
  const card = { className: "ask-card", querySelector: () => ({ value: "", disabled: false, focus: () => { card._focused = true; } }) };
  api.set.add(card);
  assert.strictEqual(api.firstActiveAskCard(), card, "真卡应被取出");
  assert.strictEqual(api.routeDraftToAskCard(card, "我的自定义回答"), true, "路由应成功");
  assert.strictEqual(card._focused, true, "小输入栏应聚焦");
  assert.strictEqual(fakeElements.prompt.value, "", "主输入栏草稿应清空");
  // 输入栏已禁用（已作答卡）→ 拒绝路由
  const answered = { querySelector: () => ({ value: "", disabled: true, focus: () => {} }) };
  assert.strictEqual(api.routeDraftToAskCard(answered, "x"), false, "已作答卡应拒路由");
});

check("真跑②：markAskCardTyped 视觉定格（mock DOM：按钮/输入栏禁用+注记文本）", () => {
  const seg = renderer.match(/function markAskCardTyped\(card, text, note\) \{[\s\S]*?\n\}/);
  assert.ok(seg, "提取段失败");
  const buttons = [
    { disabled: false, classList: { add() {}, contains: () => false } },
    { disabled: false, classList: { add() {}, contains: () => false } }
  ];
  const typed = { disabled: false };
  const noteEl = { className: "", textContent: "" };
  const card = {
    classList: { add() {}, contains: () => false },
    querySelectorAll: () => buttons,
    querySelector: (sel) => (sel === ".ask-typed" ? typed : null),
    append: () => {}
  };
  const fakeDocument = { createElement: () => noteEl };
  const fn = new Function("document", "activeAskCards", `${seg[0]}; return markAskCardTyped;`);
  const set = new Set([card]);
  const note = fn(fakeDocument, set)(card, "选项 A 改主意了") || noteEl;
  assert.ok(buttons.every((b) => b.disabled === true), "全部选项按钮应禁用");
  assert.strictEqual(typed.disabled, true, "小输入栏应禁用");
  assert.ok(String(note.textContent || "").includes("已回答"), "注记应为已回答形态");
  assert.strictEqual(set.has(card), false, "卡应退出活跃集");
});

// ── ② 应用内协议弹窗撤除 ──

console.log("── ② v3.57.0 应用内协议弹窗撤除（协议回归 NSIS 安装向导）──");

check("renderer + html：协议面零残留（dialog/记录键/触发函数/拒绝文案/样式）", () => {
  assert.ok(!renderer.includes("ai-agreement"), "renderer 应零 ai-agreement 残留");
  assert.ok(!renderer.includes("AI_AGREEMENT"), "AI_AGREEMENT 键零残留");
  assert.ok(!renderer.includes("acp-ai-agreement-v1"), "确认记录键零残留");
  assert.ok(!html.includes("ai-agreement"), "index.html 协议 dialog 应已撤");
  assert.ok(!styles.includes("ai-agreement-list"), "协议样式段应已撤");
});

check("renderer：启动链还原（短路→直接向导，1400ms 链在档）", () => {
  assert.ok(renderer.includes("// v3.59.0：v3.57.0 误加的应用内免责协议弹窗撤除——协议告知回归本源=NSIS 安装向导协议页"), "撤除注记缺");
  assert.ok(/if \(document\.querySelector\("#settings-dialog"\)\?\.open\) return;[^\n]*\n\s*openOnboarding\(\);/.test(renderer), "启动 1400ms 链=短路→直接向导");
  assert.ok(renderer.includes("setTimeout(() => {") && renderer.includes("}, 1400);"), "1400ms 延迟链在档");
  assert.ok(/function openOnboarding\(force = false\) \{/.test(renderer), "向导入口原样");
});

// ── ③ NSIS 安装向导协议文本 ──

console.log("── ③ NSIS 协议文本更新（build/license 双语）──");

check("package.json：nsis.license 指向协议文本（向导式安装 oneClick=false+语言集在档）", () => {
  const nsis = pkg.build?.nsis || {};
  assert.strictEqual(nsis.license, "build/license_zh.txt", "nsis.license 应指向协议文本");
  assert.strictEqual(nsis.oneClick, false, "向导式安装（license 页要求非 oneClick）");
  assert.ok(Array.isArray(nsis.installerLanguages) && nsis.installerLanguages.includes("zh_CN"), "安装语言集应含 zh_CN");
  for (const f of ["build/license_zh.txt", "build/license_en.txt"]) {
    assert.ok(fs.existsSync(path.resolve(__dirname, f)), `${f} 在档`);
  }
});

check("license_zh.txt：2027-01-01 版条款（内置密钥共享资源/AI 服务第三方声明/勿滥用/本地存储），旧表述零残留", () => {
  const zh = read("build/license_zh.txt");
  for (const frag of ["版本日期：2027-01-01", "内置密钥为共享资源", "请勿刷量滥用", "第三方大模型服务商", "推理处理", "SSH / 本机", "条款以对应引擎为准", "自行核实后使用", "不会自动上传聊天记录"]) {
    assert.ok(zh.includes(frag), `中文协议缺: ${frag}`);
  }
  assert.ok(zh.includes("加密存储"), "密钥加密存储说明");
  assert.ok(!zh.includes("不内置 AI 模型"), "已不实旧表述（不内置 AI 模型）应零残留");
  assert.ok(!zh.includes("2026-08-19"), "旧版本日期应零残留");
});

check("license_en.txt：同版条款（shared resource/bulk traffic/third-party providers），旧表述零残留", () => {
  const en = read("build/license_en.txt");
  for (const frag of ["Version Date: 2027-01-01", "built-in key is a shared resource", "do not abuse it with bulk traffic", "third-party large-model providers", "encrypted and stored separately", "never uploads chat records", "for reference only"]) {
    assert.ok(en.includes(frag), `英文协议缺: ${frag}`);
  }
  assert.ok(!en.includes("does not include a built-in AI model"), "已不实旧表述应零残留");
  assert.ok(!en.includes("2026-08-19"), "旧版本日期应零残留");
});

// ── ④ styles ──

console.log("── ④ styles 对齐 ──");

check("styles：小输入栏样式段（行容器/输入框/虚线边框/聚焦实线/禁用态）", () => {
  assert.ok(styles.includes(".ask-typed-row { display: flex; }"), "行容器样式缺");
  assert.ok(styles.includes(".ask-typed { flex: 1 1 auto; min-width: 0;"), "输入框样式缺");
  assert.ok(styles.includes(".ask-typed::placeholder {"), "placeholder 样式缺");
  assert.ok(styles.includes(".ask-typed:focus { outline: none; border-color:"), "聚焦样式缺");
  assert.ok(styles.includes(".ask-typed:disabled { cursor: not-allowed; opacity: .5; }"), "禁用态样式缺");
});

// ── ⑤ 版本烙点 ──

console.log("── ⑤ 版本烙点 ──");

check("package.json：版本 ≥3.59.0（后续轮向后兼容）+ README 徽章动态同步", () => {
  const semverGe = (v, base) => v[0] > base[0] || (v[0] === base[0] && (v[1] > base[1] || (v[1] === base[1] && v[2] >= base[2])));
  const parts = String(pkg.version).split(".").map(Number);
  assert.ok(semverGe(parts, [3, 59, 0]), `package.json 版本应 ≥ 3.59.0（现 ${pkg.version}）`);
  const readme = read("README.md");
  assert.ok(readme.includes(`version-${pkg.version}-blue`), `README 版本徽章应=${pkg.version}`);
  const testFileCount = fs.readdirSync(__dirname).filter((f) => /^test-.*\.cjs$/.test(f)).length;
  assert.ok(readme.includes(`tests-${testFileCount}%20files%20green`), `README 测试徽章=${testFileCount} 件应更新`);
});

// 收尾
(process.argv[1] === __filename ? (() => {
  console.log(`\n通过 ${passed} / 失败 ${failed}`);
  if (failed > 0) {
    failures.forEach((line) => console.log(`  ✗ ${line}`));
    process.exit(1);
  }
  process.exit(0);
})() : undefined);
