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

const asyncChecks = [];
async function awaitCheck(name, fn) {
  const p = (async () => {
    try {
      await fn();
      passed += 1;
      console.log(`  ✅ ${name}`);
    } catch (error) {
      failed += 1;
      failures.push(`${name}: ${error.message}`);
      console.log(`  ❌ ${name}: ${error.message}`);
    }
  })();
  asyncChecks.push(p);
}

const read = (file) => fs.readFileSync(path.resolve(__dirname, file), "utf8");
const styles = read("src/renderer/styles.css");
const html = read("src/renderer/index.html");
const renderer = read("src/renderer/renderer.js");

console.log("── ① 版本自洽 ──");

function semverGe(a, b) {
  const pa = String(a).split(".").map(Number);
  const pb = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) > (pb[i] || 0)) return true;
    if ((pa[i] || 0) < (pb[i] || 0)) return false;
  }
  return true;
}

check("版本滚动锚：package ≥3.51.0 + README 双徽章（version ≥3.51.0 + files=守门件数动态）", () => {
  // v3.51.1 起 semverGe 向后兼容锚（v3-50-3 D-7 写死版本 stale 教训同型——版本写死锚必 stale）
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8"));
  assert.ok(semverGe(pkg.version, "3.51.0"), `package.json version=${pkg.version} 应 ≥3.51.0`);
  const readme = fs.readFileSync(path.join(__dirname, "README.md"), "utf8");
  const versionBadge = (readme.match(/version-(\d+\.\d+\.\d+)/) || [])[1];
  assert.ok(versionBadge && semverGe(versionBadge, "3.51.0"), `README 版本徽章=${versionBadge || "缺"} 应 ≥3.51.0`);
  const files = fs.readdirSync(__dirname).filter((name) => /^test-.*\.cjs$/.test(name));
  const badgeMatch = readme.match(/tests-(\d+)%20files%20green/);
  assert.ok(badgeMatch && Number(badgeMatch[1]) === files.length, `README 测试徽章应=守门文件数（badge=${badgeMatch ? badgeMatch[1] : "缺"} files=${files.length}）`);
});

console.log("── ①.5 markdown.cjs 字节码豁免（v3.51.1 渲染炸修复守门）──");

check("markdown.cjs 进 BYTECODE_EXCLUDED + 机理注记在案", () => {
  const pipeline = fs.readFileSync(path.resolve(__dirname, "scripts/build-pipeline.cjs"), "utf8");
  if (!pipeline.includes('"src/main/markdown.cjs"')) throw new Error("豁免集缺 markdown.cjs（动态 import 在 .jsc vm 环境必炸）");
  if (!pipeline.includes("ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING")) throw new Error("豁免机理注记缺（装机实锤报错应注记在案）");
});

check("markdown.cjs 保留 medium 混淆（退字节码≠退混淆）", () => {
  const obf = fs.readFileSync(path.resolve(__dirname, "scripts/obfuscate.cjs"), "utf8");
  if (!obf.includes('"main/markdown.cjs"')) throw new Error("混淆清单应保留 main/markdown.cjs");
  const { OBFUSCATE_FILES } = require("./scripts/obfuscate.cjs");
  if (!(OBFUSCATE_FILES.medium || []).includes("main/markdown.cjs")) throw new Error("medium 数组缺 main/markdown.cjs（混淆覆盖守门会红）");
});

awaitCheck("renderMarkdown 明文真跑冒烟（动态 import 在 CommonJS 环境原生可达）", async () => {
  const markdownModule = require("./src/main/markdown.cjs");
  const html = await markdownModule.renderMarkdown("**加粗** _斜体_\n\n- 甲\n- 乙");
  if (html.includes("加粗") === false && !html.includes("<strong>")) throw new Error("strong 渲染缺：" + html.slice(0, 80));
  if (!html.includes("甲") || !html.includes("乙")) throw new Error("列表渲染缺：" + html.slice(0, 120));
  if (/[<>](?!\/?(p|strong|em|ul|ol|li|br)\b)/.test(html.replace(/<\/?(p|strong|em|ul|ol|li|br)[^>]*>/g, ""))) throw new Error("未白名单标签出现=" + html.slice(0, 160));
});

console.log("── ② 三行 grid 重排 ──");

check(".composer 三行模板与 6 列弹性列在册", () => {
  const composerLine = styles.split("\n").find((line) => line.startsWith(".composer {"));
  if (!composerLine) throw new Error(".composer 主声明缺");
  for (const fragment of [
    "grid-template-columns: auto auto auto auto auto auto minmax(0, 1fr) auto", // v3.54.2：八列（思考钮 c6，弹性缓冲 c7 后 send c8）
    "grid-template-rows: auto auto auto"
  ]) {
    if (!composerLine.includes(fragment)) throw new Error(`.composer 缺「${fragment}」`);
  }
});

check("row2：输入框升全宽跨 col1-8（v3.51.3 发送钮进胶囊行；v3.54.2 八列扩展）", () => {
  if (!/\.composer \.prompt-wrap \{ grid-row: 2; grid-column: 1 \/ 9; \}/.test(styles)) throw new Error("prompt-wrap 未升全宽跨 col1-8（v3.54.2 八列）");
  if (!/\.composer #send \{ grid-row: 3; grid-column: 8; \}/.test(styles)) throw new Error("send 应落 row3 col8（v3.54.2 胶囊行最右端，思考钮落其左侧）");
});

check("row3：胶囊行七件全显式定位且 ＋ 行首（col1）、思考钮第六位（c6，v3.54.2 用户令思考程度落发送按钮左侧）、发送独占最右（col8）", () => {
  const expect = [
    [".composer #attach", "grid-row: 3; grid-column: 1;", "＋ 应行首（col1）"],
    [".composer #permission-selector", "grid-row: 3; grid-column: 2;", "🛡权限 第二位（v3.54.1 上传键右边）"],
    [".composer #voice", "grid-row: 3; grid-column: 3;", "🎤 第三位（v3.54.1 顺移）"],
    [".composer #skill-selector", "grid-row: 3; grid-column: 4;", "🧩 第四位（v3.54.1 顺移）"],
    [".composer #composer-mode-selector", "grid-row: 3; grid-column: 5;", "🛡工作模式 第五位（v3.54.1 顺移）"],
    [".composer #think-level-selector", "grid-row: 3; grid-column: 6;", "🧠思考程度 第六位（v3.54.2 用户令：发送按钮左侧）"],
    [".composer #send", "grid-row: 3; grid-column: 8;", "○发送 最右端（col8，c7=弹性缓冲隔开思考钮）"]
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

check("胶囊统一形态：32px 全圆角（voice/🧩/🛡）+ ＋圆钮 + 🧩 禁换行（v3.54.2 爆行根治）", () => {
  if (!/\.composer #voice, \.composer #skill-trigger, \.composer-mode-trigger \{ height: 32px; padding: 0 12px; border-radius: 16px; \}/.test(styles)) {
    throw new Error("三件胶囊 32px/16px 统一声明缺");
  }
  const attachLine = styles.split("\n").find((line) => line.startsWith(".composer #attach {") && line.includes("border-radius"));
  if (!attachLine || !attachLine.includes("border-radius: 17px")) throw new Error("＋ 行首圆钮形态缺");
  const skillLine = styles.split("\n").find((line) => line.startsWith(".composer #skill-trigger {"));
  if (!skillLine || !skillLine.includes("white-space: nowrap")) throw new Error("🧩 缺 white-space: nowrap（v3.54.2 文字竖排爆行根治）；");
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

console.log("── ④ 窄窗适配（v3.51.2 弹层裁断修复守门）──");

check("弹层重锚 .composer：selector static + composer relative + popup 贴右恒在窗内", () => {
  if (!/\.composer-mode-selector \{ position: static; \}/.test(styles)) throw new Error("selector 容器应改 static（定位上下文上移）");
  const composerLine = styles.split("\n").find((line) => line.startsWith(".composer {"));
  if (!composerLine || !composerLine.includes("position: relative")) throw new Error(".composer 应接 position: relative（弹层新锚）");
  const popup = styles.split("\n").find((line) => line.startsWith(".composer-mode-popup {"));
  if (!popup) throw new Error("popup 声明缺");
  if (popup.includes("bottom: 100%") || (popup.includes("right: 0;") && !popup.includes("right: 9px"))) throw new Error("弹层仍锚 selector 旧形态（重排后左挤出窗缘）");
  for (const fragment of ["bottom: 42px", "right: 9px", "width: min(460px, calc(100% - 28px))"]) {
    if (!popup.includes(fragment)) throw new Error(`弹层缺「${fragment}」`);
  }
});

check("极窄窗 media 兜底在册（≤480px 藏 🛡 文字）", () => {
  if (!/\.composer-mode-trigger::after \{ display: none; \}/.test(styles.split("\n").find((line) => line.includes("max-width: 480px")) || "")) {
    throw new Error("480px media 缺 ::after 隐藏");
  }
});

(process.argv[1] === __filename ? (async () => {
  await Promise.all(asyncChecks);
  console.log(`\n通过 ${passed} / 失败 ${failed}`);
  if (failed > 0) {
    failures.forEach((line) => console.log(`  ✗ ${line}`));
    process.exit(1);
  }
  process.exit(0);
})() : undefined);
