"use strict";

/**
 * v3.54.3 — 常显跟随+快捷入口显化+「完全权限」拆除+气泡右键全域 轮（用户令 2026-12-20）：
 *
 * 背景实锤（p330tiny 装机 v3.54.2 + 五项用户令）：
 *  ①常显按钮「强绑 GLM 5.3」：设置中心改模型保存后按钮死在旧模型名——根因=updateModeDisplay 才挂
 *    requestThinkButtonSync，设置保存链（submit→populateSettings）走不到它；拖挡位是 oninput 直写
 *    所以「只有思考挡变化」。用户令「思考常显要跟随模型名称变化而变化」。
 *  ②快捷选择模型「被砍掉了」：链路从未删（v3.49.0 起点弹层顶行→弹官方模型列表全在），长串顶行
 *    文案不像按钮=认不出入口。用户拍板方案 A=顶行加显眼「切换模型 ▾」胶囊+恢复 ∨ 箭头显化。
 *  ③「完全权限」按钮应不存在：那是工作模式快捷按钮（#composer-mode-trigger，automatic 模式态），
 *    与「🛡 权限」菜单是功能重复双胞胎——整块拆除，模式切换唯一入口收敛为权限菜单。
 *  ④「技能」与「完全权限」重叠：胶囊行七件总宽溢出挤压；删按钮+列重排根治。
 *  ⑤思考程度按钮真贴发送键左侧：八列→七列重排（c5 弹性缓冲、思考钮 c6、send c7）。
 *  ⑥聊天气泡右键「必须在左侧才可触发」：右键改容器事件委托+条带吸附+摆位双向钳制。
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
const styles = read("src/renderer/styles.css");
const html = read("src/renderer/index.html");
const renderer = read("src/renderer/renderer.js");
const pkg = JSON.parse(read("package.json"));

// ── ① 常显按钮跟随模型（触发面补全）──

console.log("── ① 思考常显跟随模型（requestThinkButtonSync 触发面补全）──");

check("renderer：populateSettings 尾部补 requestThinkButtonSync 触发", () => {
  assert.ok(
    /renderAdvancedPanels\(settings\);\s*\n\s*\/\/ v3\.54\.3.*\n[\s\S]*?requestThinkButtonSync\(\);\s*\n\}/.test(renderer),
    "populateSettings 尾部（renderAdvancedPanels 之后）应有 v3.54.3 触发面注释+requestThinkButtonSync()"
  );
});

check("renderer：设置表单 submit 保存尾部显性补触发", () => {
  const m = /const settings = await window\.agentChatPro\.saveSettings\(formData\);\s*\n\s*populateSettings\(settings\);[\s\S]{0,400}?requestThinkButtonSync\(\);/.exec(renderer);
  assert.ok(m, "submit 保存尾（saveSettings+populateSettings 之后）应补 requestThinkButtonSync()");
});

check("renderer：requestThinkButtonSync 本体仍在（seq 竞态守卫+按钮 textContent 写面）", () => {
  assert.ok(/if \(seq !== thinkButtonSeq\) return;/.test(renderer), "seq 守卫缺");
  assert.ok(/const thinkButtonEl = document\.querySelector\("#think-level-trigger"\);/.test(renderer) || /buttonEl\.textContent = button;/.test(renderer), "按钮写面缺");
});

// ── ② 快捷选择模型入口显化（方案 A）──

console.log("── ② 「切换模型 ▾」显眼入口（方案 A）──");

check("html：顶行新增 #think-model-switch 胶囊（文案「切换模型 ▾」，hidden 初始）", () => {
  const m = /<button type="button" class="think-model-switch" id="think-model-switch"[^>]*hidden>切换模型 ▾<\/button>/.exec(html);
  assert.ok(m, "胶囊按钮缺（应 hidden 初始、cloud 分支复显）");
});

check("renderer：bindThinkModelSwitcher 内挂 switch 绑定（与箭头同链 toggle）", () => {
  assert.ok(/document\.querySelector\("#think-model-switch"\)\?\.addEventListener\("click"/.test(renderer), "switch 绑定缺");
  assert.ok(renderer.indexOf("#think-model-switch") < renderer.indexOf("async function renderThinkModelPopover"), "绑定应早于 renderThinkModelPopover（bindThinkModelSwitcher 体内）");
});

check("renderer：三分支让位/复显齐（cloud unhide + 群聊隐藏 + SSH 隐藏 + closeComposerModePopup 收起）", () => {
  assert.ok(/switchCloudEl\) switchCloudEl\.hidden = false;/.test(renderer), "cloud 分支应复显胶囊");
  assert.ok(/switchGroupEl\) switchGroupEl\.hidden = true;/.test(renderer), "群聊让位应隐藏胶囊");
  assert.ok(/switchSshEl\) switchSshEl\.hidden = true;/.test(renderer), "SSH 分支应隐藏胶囊");
  assert.ok(/switchCloseEl\) switchCloseEl\.hidden = true;/.test(renderer), "closeComposerModePopup 应收胶囊");
});

check("styles：.think-model-switch 描边胶囊样式在册（hover 态）", () => {
  assert.ok(/\.think-model-switch \{/.test(styles), "胶囊样式缺");
  assert.ok(/\.think-model-switch:hover \{/.test(styles), "hover 态缺");
});

check("styles：∨ 箭头样式仍在（user 令「恢复 ∨ 箭头显化」=箭头不删）", () => {
  assert.ok(/\.think-model-arrow \{/.test(styles), "箭头样式缺");
});

// ── ③ 「⚡ 完全权限」按钮整块拆除 ──

console.log("── ③ 「⚡ 完全权限」工作模式按钮拆除 ──");

check("html：#composer-mode-selector 块与 #composer-mode-trigger 全下线", () => {
  assert.ok(!renderer || true); // 占位防空组
  assert.ok(!html.includes('id="composer-mode-selector"'), "HTML 残留 composer-mode-selector");
  if (html.includes("composer-mode-trigger")) throw new Error("HTML 残留 composer-mode-trigger");
});

check("renderer：elements 表/绑定块/覆写段全下线（注释的历史词汇不算残留）", () => {
  if (/elements\.composerModeTrigger/.test(renderer)) throw new Error("elements.composerModeTrigger 活代码残留");
  if (/elements\.composerModePopup = document/.test(renderer)) throw new Error("elements 表残留 composerModePopup 赋值");
  if (/elements\.composerModeTrigger\.addEventListener/.test(renderer)) throw new Error("click 绑定残留");
  if (renderer.includes('elements.composerModeTrigger.textContent = mode.icon')) throw new Error("updateModeDisplay 覆写段残留");
});

check("styles：.composer-mode-trigger 系列样式全下线", () => {
  if (/\.composer-mode-trigger \{/.test(styles)) throw new Error("样式残留 .composer-mode-trigger {");
  if (/\.composer-mode-trigger\.automatic/.test(styles)) throw new Error("样式残留 automatic 配色");
  if (/\.composer-mode-trigger\.safe/.test(styles)) throw new Error("样式残留 safe 配色");
  if (/\.composer-mode-trigger::after/.test(styles)) throw new Error("样式残留 ::after attr(data-label)");
});

check("renderer：composerModePopupOpen 状态+点外关闭保留（elements 空转安全=桥版兼容面）", () => {
  assert.ok(/composerModePopupOpen = false;/.test(renderer), "状态声明缺");
  assert.ok(/function closeComposerModePopup\(\)/.test(renderer), "收口函数缺");
});

// ── ④ 五列位重排（真贴发送键左侧）──

console.log("── ④ 七列格位重排（思考钮 c6 真贴发送键左侧）──");

check("styles：composer 七列模板+思考钮 c6+send c7+prompt 1/8", () => {
  const composerLine = styles.split("\n").find((line) => line.startsWith(".composer {"));
  assert.ok(composerLine && composerLine.includes("grid-template-columns: auto auto auto auto minmax(0, 1fr) auto auto"), "七列模板缺（八列应已删）");
  const thinkLine = styles.split("\n").find((line) => line.startsWith(".composer #think-level-selector"));
  assert.ok(thinkLine && thinkLine.includes("grid-row: 3; grid-column: 6;"), "思考钮应落 c6（紧贴发送键左侧）");
  const sendLine = styles.split("\n").find((line) => line.startsWith(".composer #send"));
  assert.ok(sendLine && sendLine.includes("grid-column: 7;"), "send 应落 c7 最右端");
  assert.ok(/\.composer \.prompt-wrap \{ grid-row: 2; grid-column: 1 \/ 8; \}/.test(styles), "prompt-wrap 全宽应随七列 1/8");
  assert.ok(/\.composer #composer-mode-selector \{/.test(styles) === false && /composer #attach \{ grid-row: 3; grid-column: 1; \}/.test(styles), "attach c1 应保留、模式按钮列位声明应删");
});

check("styles：权限 c2/听说 c3/技能 c4 列位保持（v3.54.1 铁律面）", () => {
  assert.ok(/\.composer #permission-selector \{ grid-row: 3; grid-column: 2; \}/.test(styles), "权限 c2 缺");
  assert.ok(/\.composer #voice \{ grid-row: 3; grid-column: 3; \}/.test(styles), "听说 c3 缺");
  assert.ok(/\.composer #skill-selector \{ grid-row: 3; grid-column: 4; \}/.test(styles), "技能 c4 缺");
});

// ── ⑤ 气泡右键全域触发 ──

console.log("── ⑤ 聊天气泡右键全域触发（委托+吸附+钳制）──");

check("renderer：per-item contextmenu 绑定拆除（改 kind 标记 dataset.msgKind）", () => {
  assert.ok(!renderer.includes('item.addEventListener("contextmenu"'), "per-item 右键绑定应删除");
  assert.ok(/item\.dataset\.msgKind = kind;/.test(renderer), "kind 标记缺");
});

check("renderer：#messages 容器事件委托挂点（closest 命中条带吸附）", () => {
  assert.ok(/elements\.messages\.addEventListener\("contextmenu"/.test(renderer), "容器委托缺");
  assert.ok(/event\.target\.closest\?\.?\("\.message"\)/.test(renderer), "closest 命中缺");
  assert.ok(/event\.clientY >= rect\.top && event\.clientY <= rect\.bottom/.test(renderer), "条带吸附缺");
  assert.ok(/const kind = item\.dataset\.msgKind \|\| \(item\.classList\.contains\("user"\) \? "user" : "assistant"\);/.test(renderer), "kind 还原缺");
});

check("renderer：摆位双向钳制（Math.max(8, ...) 上下限都在）", () => {
  assert.ok(/const x = Math\.max\(8, Math\.min\(event\.clientX, window\.innerWidth - menuRect\.width - 8\)\);/.test(renderer), "x 钳制缺");
  assert.ok(/const y = Math\.max\(8, Math\.min\(event\.clientY, window\.innerHeight - menuRect\.height - 8\)\);/.test(renderer), "y 钳制缺");
});

check("renderer：showMessageContextMenu 主链保留（复制/编辑/引用/删除与菜单落位）", () => {
  assert.ok(/function showMessageContextMenu\(event, item, kind\)/.test(renderer), "函数签名缺");
  assert.ok(/closeContextMenu\(\);/.test(renderer), "closeContextMenu 缺");
});

// ── ⑥ 版本烙点 ──

console.log("── ⑥ 版本烙点 ──");

check("package.json：version ≥3.54.3（v3.54.4 起向后兼容）", () => {
  const semverGe = (v, base) => v[0] > base[0] || (v[0] === base[0] && (v[1] > base[1] || (v[1] === base[1] && v[2] >= base[2])));
  const parts = String(pkg.version).split(".").map(Number);
  assert.ok(semverGe(parts, [3, 54, 3]), `package.json 版本应 ≥ 3.54.3（现 ${pkg.version}）`);
});

check("README：徽章随当前版本动态同步（v3.54.4 起 badge 动态锚）", () => {
  const readme = read("README.md");
  assert.ok(readme.includes(`version-${pkg.version}-blue`), `README 版本徽章应=${pkg.version}`);
  // v3.57.0 起动态数锚：测试文件数以仓库实况为准（^test-*.cjs 全量含 EXTRA 专项），新加测试不再漂移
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
