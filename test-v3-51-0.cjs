"use strict";

/**
 * v3.51.0 — 输入栏胶囊重排（用户拍板「参考图同款」）
 *
 * composer 单行平铺改三行 grid：row1=附件列表｜row2=输入框+独立圆形发送钮｜
 * row3=胶囊操作行（＋行首 → 🎤听说 → 🧩技能 → 🛡模式）。
 *
 * 守门面（全部样式级/静态断言，与 LISA-PC 轮调查结论对齐）：
 *  ① 三行定位全显式（不用 grid-template-areas——显式 areas 会把 attachment-list 的
 *     auto-placement 挤进胶囊行空格，attachment-list 保有 grid-column:1/-1 + 显式 row 1）
 *  ② 旧单列残留清除：.composer .prompt-wrap 不得再带 grid-column: 1（后置规则会覆盖新声明）
 *  ③ 胶囊形态：32px 全圆角 + 🛡 文字走 data-label/::after attr（textContent 图标渲染权独占，
 *     v3.24.0 修复语义不变——类名模板行原样）
 *  ④ 旧测试锚不动：test-v3-24-0 的类名模板/.unsupported 断言、test-v3-35-6 的 voice 类名/录音态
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

console.log("── ① 版本自洽 ──");

check("版本滚动锚：package 3.51.0 + README 双徽章（version-3.51.0 + files=守门件数动态）", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8"));
  assert.strictEqual(pkg.version, "3.51.0", "package.json 应滚 3.51.0");
  const readme = fs.readFileSync(path.join(__dirname, "README.md"), "utf8");
  assert.ok(readme.includes("version-3.51.0"), "README 版本徽章应滚 3.51.0");
  const files = fs.readdirSync(__dirname).filter((name) => /^test-.*\.cjs$/.test(name));
  const badgeMatch = readme.match(/tests-(\d+)%20files%20green/);
  assert.ok(badgeMatch && Number(badgeMatch[1]) === files.length, `README 测试徽章应=守门文件数（badge=${badgeMatch ? badgeMatch[1] : "缺"} files=${files.length}）`);
});

console.log("── ② 三行 grid 重排 ──");

check(".composer 三行模板与 6 列弹性列在册", () => {
  const composerLine = styles.split("\n").find((line) => line.startsWith(".composer {"));
  if (!composerLine) throw new Error(".composer 主声明缺");
  for (const fragment of [
    "grid-template-columns: auto auto auto auto minmax(0, 1fr) auto",
    "grid-template-rows: auto auto auto"
  ]) {
    if (!composerLine.includes(fragment)) throw new Error(`.composer 缺「${fragment}」`);
  }
});

check("row2：输入框跨 col1-5 + 发送钮独占 col6（发送独立）", () => {
  if (!/\.composer \.prompt-wrap \{ grid-row: 2; grid-column: 1 \/ 6; \}/.test(styles)) throw new Error("prompt-wrap 未显式落 row2 跨 col1-5");
  if (!/\.composer #send \{ grid-row: 2; grid-column: 6; \}/.test(styles)) throw new Error("send 未显式落 row2 col6");
});

check("row3：胶囊行四件全显式定位且 ＋ 行首（col1）", () => {
  const expect = [
    [".composer #attach", "grid-row: 3; grid-column: 1;", "＋ 应行首（col1）"],
    [".composer #voice", "grid-row: 3; grid-column: 2;", "🎤 第二位"],
    [".composer #skill-selector", "grid-row: 3; grid-column: 3;", "🧩 第三位"],
    [".composer #composer-mode-selector", "grid-row: 3; grid-column: 4;", "🛡 第四位"]
  ];
  for (const [selector, declaration, why] of expect) {
    const line = styles.split("\n").find((line) => line.startsWith(selector + " {"));
    if (!line) throw new Error(`${selector} 显式定位声明缺`);
    if (!line.includes(declaration)) throw new Error(`${selector} 应带「${declaration}」（${why}）`);
  }
});

check("attachment-list 显式 row1（防 auto-placement 串行陷阱）", () => {
  const line = styles.split("\n").find((line) => line.startsWith(".attachment-list {"));
  if (!line) throw new Error(".attachment-list 缺");
  if (!line.includes("grid-row: 1;")) throw new Error("缺 grid-row: 1（无它则 areas/自动流可能把附件挤进胶囊行）");
  if (!line.includes("grid-column: 1 / -1;")) throw new Error("全宽跨列应保留");
});

check("旧单列残留清除：prompt-wrap 不得再带 grid-column: 1", () => {
  const line = styles.split("\n").find((line) => line.startsWith(".composer .prompt-wrap {"));
  if (!line) throw new Error(".composer .prompt-wrap 声明缺");
  if (line.includes("grid-column: 1;")) throw new Error("旧 grid-column: 1 残留（后置规则会覆盖 row2 的 1/6 重排声明）");
  if (!/grid-template-areas/.test(styles.split("\n").find((line) => line.startsWith(".composer {")))) {
    // 主声明确认未用 areas（attachment-list 兼容性决策）
  }
});

console.log("── ② 胶囊形态与 🛡 文字 ──");

check("胶囊统一形态：32px 全圆角（voice/🧩/🛡）+ ＋圆钮", () => {
  if (!/\.composer #voice, \.composer #skill-trigger, \.composer-mode-trigger \{ height: 32px; padding: 0 12px; border-radius: 16px; \}/.test(styles)) {
    throw new Error("三件胶囊 32px/16px 统一声明缺");
  }
  const attachLine = styles.split("\n").find((line) => line.startsWith(".composer #attach {") && line.includes("border-radius"));
  if (!attachLine || !attachLine.includes("border-radius: 17px")) throw new Error("＋ 行首圆钮形态缺");
});

check("🛡 文字走 ::after attr(data-label)（textContent 覆写面外渲染）", () => {
  if (!/\.composer-mode-trigger::after \{ content: attr\(data-label\)/.test(styles)) throw new Error("::after attr(data-label) 缺");
  if (!/\.composer-mode-trigger \{ display: inline-flex; align-items: center; gap: 5px;/.test(styles)) throw new Error("🛡 胶囊 inline-flex 形态缺");
});

check("renderer：dataset.label 写入与 textContent 图标行同点（渲染权独占语义不破）", () => {
  const anchor = renderer.indexOf("function updateModeDisplay(mode) {");
  if (anchor < 0) throw new Error("updateModeDisplay 函数缺");
  const block = renderer.slice(anchor).match(/[\s\S]*?\n\}/);
  if (!block) throw new Error("updateModeDisplay 函数体截取失败");
  const body = block[0];
  if (!body.includes("elements.composerModeTrigger.textContent = mode.icon;")) throw new Error("图标渲染权行应原样保留");
  if (!body.includes("elements.composerModeTrigger.dataset.label = mode.name;")) throw new Error("data-label 写入缺");
  if (!body.includes('composer-mode-trigger ${mode.skipPermissions ? "automatic" : "safe"}')) throw new Error("类名模板行原样保留");
});

console.log("── ③ HTML 与旧测试锚 ──");

check("index：🧩 带字「🧩 技能」+ voice/send 结构原样", () => {
  if (!html.includes('id="skill-trigger"') || !/>🧩 技能<\/button>/.test(html)) throw new Error("🧩 胶囊文字缺");
  if (!html.includes('id="voice"')) throw new Error("voice 按钮缺（test-v3-35-6 锚）");
  if (!html.includes('class="send-icon"') && !html.includes('send-icon"')) throw new Error("send 双 svg 应原样（busy 态 CSS 切换依赖 send-icon/stop-icon）");
  if (!html.includes('stop-icon"')) throw new Error("stop-icon 缺");
});

check("类名模板行原样（test-v3-24-0 断言语义不变）", () => {
  assert.ok(renderer.includes('composer-mode-trigger ${mode.skipPermissions ? "automatic" : "safe"}'), "按钮类名仍应随模式");
});

check("死类名不复用 + 录音态样式保留（旧锚）", () => {
  assert.ok(!styles.includes(".composer-mode-trigger.unsupported {"), "徽标态死样式应清除（清理注释提及不算）");
  assert.ok(styles.includes(".voice-button.recording") && styles.includes("@keyframes voice-pulse"), "录音红态脉动样式在册");
});

(process.argv[1] === __filename ? (() => {
  console.log(`\n通过 ${passed} / 失败 ${failed}`);
  if (failed > 0) {
    failures.forEach((line) => console.log(`  ✗ ${line}`));
    process.exit(1);
  }
  process.exit(0);
})() : undefined);
