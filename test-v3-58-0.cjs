"use strict";

/**
 * v3.58.0 — 观感线（群友 UI 建议四条拍板「两条线并进」版本轮）守门：
 *  群友原文：Cuicuisha「你这ui,ai味有点重」；TiantianYZJ/Carry-Rao「这就是纯CSS」「and emojis」；
 *  Carry-Rao「拿svg矢量图会好很多喵」；Hecker（管理员）「svg确实干净 就是加载多了又得看性能」。
 * 拍板：观感线（版本轮）收口 A 类结构图标 emoji→内联线性 SVG；Harness 线（探索轮）只出设计案（已另档）。
 *
 * 方案要点（承 v3.56.0 lini 体系）：
 *  ①renderer 新增 UI_ICON_PATHS（14 图标）+ uiIcon() 内联 SVG helper + appendLabeledIcon() 双节点结构
 *  ②33 处 A 类点位收口（模式徽章/云端AI徽斑/思考区/重命名/技能确认卡/附件 chip/归档区/右键菜单/
 *    更新按钮/+号菜单/续接列表/快捷面板段标/向导详情）；index.html 静态 12 点位同步
 *  ③零网络请求：icon 作为 SVG 字符串打进页面——Hecker 性能顾虑只适用于外部 svg 文件请求，内联方案不适用
 *  ④边界：B 类状态符号（✅⚠ℹ❌⏱🚀⬇ 状态行）与 C 类文案/日志/注释 emoji 不动；
 *    守卫空转链（updateModeDisplay 的 #mode-icon/#chat-mode-badge，元素已删）不碰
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

// ── ① helper 与图标表 ──

console.log("── ① UI_ICON_PATHS + uiIcon + appendLabeledIcon ──");

const ICON_KEYS = [
  "mode-ssh", "mode-cloud", "mode-local", "robot", "think", "attach", "archive",
  "pin", "bolt", "skill", "resume", "install", "timer", "pencil"
];

check("renderer：UI_ICON_PATHS 表在册且 14 个图标 key 全量（表段提取，引号形态兼容）", () => {
  assert.ok(/const UI_ICON_PATHS = \{/.test(renderer), "图标表缺");
  const table = renderer.split("const UI_ICON_PATHS = {")[1].split("\n};")[0];
  for (const key of ICON_KEYS) {
    assert.ok(new RegExp(`(^|[\\s{,])("?${key}"?):\\s*'<`).test(table), `图标 ${key} 缺`);
  }
});

check("renderer：uiIcon helper 在册（lini 同款模板：16 视窗/stroke 1.5/圆角/currentColor/aria-hidden）", () => {
  assert.ok(/function uiIcon\(name, size = 14\) \{/.test(renderer), "uiIcon 函数缺");
  assert.ok(renderer.includes('class="lini"'), "lini class 缺");
  assert.ok(renderer.includes('viewBox="0 0 16 16"'), "16 视窗缺");
  assert.ok(renderer.includes('stroke-width="1.5"'), "stroke-width 缺");
  assert.ok(renderer.includes('stroke-linecap="round" stroke-linejoin="round"'), "圆角笔端缺");
  assert.ok(renderer.includes("stroke=\"currentColor\""), "currentColor 缺");
  assert.ok(renderer.includes('aria-hidden="true"'), "aria-hidden 缺");
  assert.ok(/fill="none"/.test(renderer), "fill none 缺");
});

check("renderer：appendLabeledIcon 双节点结构（svg=innerHTML、文字=textNode——用户数据不进 innerHTML）", () => {
  assert.ok(/function appendLabeledIcon\(element, iconName, text, size = 14\) \{/.test(renderer), "函数缺");
  assert.ok(/icon\.innerHTML = uiIcon\(iconName, size\);/.test(renderer), "icon innerHTML 赋值缺");
  assert.ok(/element\.append\(icon, document\.createTextNode\(text\)\);/.test(renderer), "textNode append 缺");
});

check("真跑①：uiIcon 14 名全产出合规 SVG + 未知名出空 svg（new Function 提取段真跑）", () => {
  const m = renderer.match(/const UI_ICON_PATHS = \{[\s\S]*?\};\n\n[\s\S]*?function uiIcon\(name, size = 14\) \{[\s\S]*?\n\}/);
  assert.ok(m, "提取段失败");
  const uiIcon = new Function(`${m[0]}; return uiIcon;`)();
  for (const key of ICON_KEYS) {
    const svg = uiIcon(key, 14);
    assert.ok(svg.startsWith('<svg class="lini"') && svg.endsWith("</svg>"), `${key} 输出形态异常`);
    assert.ok(svg.includes('viewBox="0 0 16 16"') && svg.includes('stroke="currentColor"') && svg.includes('aria-hidden="true"'), `${key} 模板要素缺`);
    assert.ok(svg.includes(`width="14" height="14"`), `${key} 尺寸参数缺`);
    assert.ok(svg.includes("<path") || svg.includes("<rect") || svg.includes("<circle") || svg.includes("<ellipse"), `${key} 有形`);
  }
  assert.strictEqual(uiIcon("__nope__", 14).match(/<path|<rect|<circle/), null, "未知名应为空 svg");
  assert.ok(uiIcon("pin", 12).includes('width="12" height="12"'), "尺寸参数应生效");
});

check("真跑②：appendLabeledIcon 出 icon span（lini-hold）+ 纯 textNode（mock DOM 真跑）", () => {
  const m = renderer.match(/function appendLabeledIcon\(element, iconName, text, size = 14\) \{[\s\S]*?\n\}/);
  assert.ok(m);
  const fakeDocument = {
    createElement: (tag) => ({ tagName: String(tag || "span").toUpperCase(), className: "", innerHTML: "", children: [], append(...kids) { this.children.push(...kids); } }),
    createTextNode: (text) => ({ nodeType: "text", textContent: String(text), children: [] })
  };
  const appendLabeledIcon = new Function("document", `const { uiIcon } = arguments[1]; ${m[0]}; return appendLabeledIcon;`)(fakeDocument, { uiIcon: (name, size) => `<svg data-key="${name}" width="${size}"></svg>` });
  const holder = fakeDocument.createElement("button");
  const returned = appendLabeledIcon(holder, "pin", "置顶");
  assert.strictEqual(returned, holder, "应返回宿主元素便于链式");
  const icon = holder.children[0];
  const text = holder.children[1];
  assert.strictEqual(icon.className, "lini-hold", "包裹层 class 缺");
  assert.ok(icon.innerHTML.includes('data-key="pin"'), "icon innerHTML=uiIcon 输出缺");
  assert.strictEqual(text.textContent, "置顶", "文字应为纯 textNode");
});

// ── ② 渲染链点位（renderer 33 处收口逐点在档）──

console.log("── ② 渲染链点位收口逐点在档 ──");

check("renderer：模式图标常量改 iconKey 三值 + 三处徽章 innerHTML=uiIcon(modeIcon,13)", () => {
  assert.ok(renderer.includes('const CONVERSATION_MODE_ICONS = { ssh: "mode-ssh", cloud: "mode-cloud", local: "mode-local" };'), "iconKey 表形态缺");
  const n = (renderer.match(/badge\.innerHTML = uiIcon\(modeIcon, 13\);/g) || []).length;
  assert.strictEqual(n, 3, `徽章 innerHTML 应 3 处（主列表/归档抽屉/续接列表），实 ${n}`);
});

check("renderer：云端AI发送徽章+桥队列 tag → robot SVG（全常量文案 innerHTML 拼接）", () => {
  assert.ok(renderer.includes('badge.innerHTML = uiIcon("robot", 13) + " 云端AI发送 · 非用户本人";'), "云端AI发送徽章缺");
  assert.ok(renderer.includes('tag.innerHTML = uiIcon("robot", 13) + " 云端AI请求 · 等待放行";'), "桥队列 tag 缺");
});

check("renderer：思考区四链 SVG 化（ensureThinkingBlock/流式进行中/静态重放/流式定稿）", () => {
  const n = (renderer.match(/appendLabeledIcon\((staticSummary|finalSummary|deltaSummary|summary), "think"/g) || []).length;
  assert.strictEqual(n, 4, `思考 summary SVG 化应 4 处，实 ${n}`);
  assert.ok(!/textContent\s*=\s*(`|")[^`"]*💭/.test(renderer), "活代码 💭 赋值面残留");
});

check("renderer：文件树重命名按钮 → pencil SVG", () => {
  assert.ok(renderer.includes('renameBtn.innerHTML = uiIcon("pencil", 13);'), "pencil 锚缺");
  assert.ok(!renderer.includes('renameBtn.textContent = "✏️"'), "✏️ 残留");
});

check("renderer：SKILL_KIND_META 改 iconKey 三值 + 确认卡 appendLabeledIcon", () => {
  assert.ok(renderer.includes('{ label: "技能", iconKey: "skill" }'), "skill iconKey 缺");
  assert.ok(renderer.includes('{ label: "口令", iconKey: "bolt" }'), "bolt iconKey 缺");
  assert.ok(renderer.includes('{ label: "判断词汇", iconKey: "pin" }'), "pin iconKey 缺");
  assert.ok(renderer.includes("appendLabeledIcon(label, meta.iconKey, `AI 建议沉淀为"), "确认卡渲染缺");
  assert.ok(!/"icon":|icon: "🧩"|icon: "⚡"|icon: "📌"/.test(renderer.split("SKILL_KIND_META = {")[1]?.split("};")[0] || ""), "旧 icon 属性残留");
});

check("renderer：附件 chip 四点 SVG 化且文件名走 textNode", () => {
  const chipN = (renderer.match(/appendLabeledIcon\(chip, "attach", (file\.name|name)\);/g) || []).length;
  assert.strictEqual(chipN, 2, "历史 chip 两处缺");
  assert.ok(renderer.includes('appendLabeledIcon(name, "attach", file.name);'), "composer chip 锚缺");
  assert.ok(!/textContent\s*=\s*(`|")[^`"]*📎/.test(renderer), "附件 chip emoji 赋值面残留（工作区 @chip 等无图标面不在本轮边界）");
});

check("renderer：归档面三点（行内前置徽标 prepend / 折叠区标题 / 右键菜单）", () => {
  assert.ok(renderer.includes('archMark.innerHTML = uiIcon("archive", 13);'), "归档行徽标缺");
  assert.ok(/archMark\.title = "已归档对话";/.test(renderer), "归档行 title 缺");
  assert.ok(renderer.includes("appendLabeledIcon(summary, \"archive\", `已归档（"), "折叠区标题缺");
  assert.ok(renderer.includes('appendLabeledIcon(archiveToggle, "archive", conversation.archived ? "取消归档" : "归档")'), "右键归档缺");
  assert.ok(!/textContent\s*=\s*(`|")[^`"]*🗂/.test(renderer), "活代码 🗂 赋值面残留");
});

check("renderer：右键置顶+续接列表 pinMark → pin SVG（标题保持纯 textContent）", () => {
  assert.ok(renderer.includes('appendLabeledIcon(pin, "pin", conversation.pinned ? "取消置顶" : "置顶")'), "右键置顶缺");
  assert.ok(renderer.includes('pinMark.innerHTML = uiIcon("pin", 12);'), "续接 pinMark 缺");
  assert.ok(renderer.includes("nameSpan.textContent = conv.title;"), "续接标题应纯文本");
  assert.ok(!renderer.includes('nameSpan.textContent = (conv.pinned'), "旧拼串残留");
});

check("renderer：更新安装两按钮 + +号菜单两项 SVG 化", () => {
  assert.ok(renderer.includes('appendLabeledIcon(installNowButton, "install", "立即安装")'), "立即安装缺");
  assert.ok(renderer.includes('appendLabeledIcon(downloadButton, "install", "下载并安装")'), "下载并安装缺");
  assert.ok(renderer.includes('appendLabeledIcon(upload, "attach", "上传文件")'), "上传菜单缺");
  assert.ok(renderer.includes('appendLabeledIcon(resume, "resume", "续接对话")'), "续接菜单缺");
  assert.ok(!renderer.includes("🚀 立即安装") && !renderer.includes("⬇️ 下载并安装"), "按钮 emoji 赋值面残留");
  assert.ok(!/\.textContent\s*=\s*(f?`|")\s*(📎|↩)/.test(renderer), "菜单 emoji 赋值面残留（注释属 C 类）");
});

check("renderer：快捷面板 section 挂 iconKey 参数（四段标）", () => {
  assert.ok(/const section = \(title, iconKey = ""\) => \{/.test(renderer), "section 签名缺");
  assert.ok(renderer.includes('section("口令（点选填入输入框）", "bolt");'), "口令段缺");
  assert.ok(renderer.includes('section("技能（新对话自动注入索引）", "skill");'), "技能段缺");
  assert.ok(renderer.includes('section("判断词汇（长期约定自动注入）", "pin");'), "判断段缺");
  assert.ok(renderer.includes('section("定时任务（AI 建的到点自动跑）", "timer");'), "定时段缺");
  for (const frag of ["⚡ 口令", "🧩 技能", "📌 判断词汇", "⏰ 定时任务"]) {
    assert.ok(!renderer.includes(frag), `段标 ${frag} 残留`);
  }
});

check("renderer：向导详情三行去 emoji 前缀（语义由配对按钮 SVG 承担）", () => {
  assert.ok(renderer.includes('cloud: "云端 AI：只需一个服务商 API 密钥'), "cloud 行缺");
  assert.ok(renderer.includes('local: "本机 AI：需要本机装有'), "local 行缺");
  assert.ok(renderer.includes('ssh: "SSH 远程：需要一台开了 SSH 的机器'), "ssh 行缺");
  const onb = renderer.split("const ONBOARDING_MODE_DETAILS = {")[1]?.split("};")[0] || "";
  for (const e of ["☁️", "💻", "🖥"]) {
    assert.ok(!onb.includes(e), `向导详情残留 ${e}`);
  }
});

// ── ③ 边界锚（B 类与守卫空转不动）──

console.log("── ③ B 类状态符号与守卫空转边界 ──");

check("renderer：B 类状态行保留（🚀/ℹ️/⬇️/⚠️/⏱ 耗时符号）", () => {
  assert.ok(renderer.includes("🚀 正在退出并静默安装"), "安装进行状态行应保留");
  assert.ok(renderer.includes("ℹ️ Bridge Edition 无应用内更新"), "Bridge 提示应保留");
  assert.ok(renderer.includes("⬇️ 正在下载安装包…"), "下载状态行应保留");
  assert.ok(renderer.includes("⚠️ 部署未完全成功"), "部署警告应保留");
  assert.ok(renderer.includes("⏱ ${secs}s"), "耗时符号应保留");
});

check("renderer：守卫空转链不碰（updateModeDisplay 的 iconEl/badge 死元素链原样）", () => {
  assert.ok(renderer.includes("if (iconEl) iconEl.textContent = mode.icon;"), "守卫空转链应原样保留");
  assert.ok(renderer.includes("badge.textContent = `${mode.icon} ${mode.name}`;"), "死 badge 链应原样保留");
});

check("renderer：brand appIcon 字段不在本轮边界（配置默认值非结构图标渲染）", () => {
  assert.ok(renderer.includes('appIcon: "🤖"'), "默认配置应原样保留");
});

// ── ④ index.html 静态点位 ──

console.log("── ④ index.html 12 点位静态 SVG ──");

check("html：12 点位全部 lini SVG 化（开发面板/模型/设备联动/工具执行/代理设置/HTTP 桥/内存优化/云端模型/专业用户/向导三按钮）", () => {
  const lines = html.split("\n");
  const anchors = [
    ['dev-title', /<span class="dev-title"><svg class="lini"/],
    ['data-settings-tab="models"', /data-settings-tab="models"><svg class="lini"/],
    ['data-settings-tab="device"', /data-settings-tab="device"><svg class="lini"/],
    ['工具执行（云办公）', /<summary><svg class="lini"[\s\S]*?<\/svg> 工具执行（云办公）<\/summary>/],
    ['代理设置（可选）', /<summary><svg class="lini"[\s\S]*?<\/svg> 代理设置（可选）<\/summary>/],
    ['Agent HTTP 桥（云端AI 接入）', /<summary><svg class="lini"[\s\S]*?<\/svg> Agent HTTP 桥（云端AI 接入）<\/summary>/],
    ['内存优化', /<summary><svg class="lini"[\s\S]*?<\/svg> 内存优化<\/summary>/],
    ['云端模型设置', /<span class="adv-summary-title"><svg class="lini"/],
    ['data-onboarding-choice="pro"', /data-onboarding-choice="pro"><svg class="lini"/],
    ['data-onboarding-mode="cloud"', /data-onboarding-mode="cloud"><svg class="lini"/],
    ['data-onboarding-mode="local"', /data-onboarding-mode="local"><svg class="lini"/],
    ['data-onboarding-mode="ssh"', /data-onboarding-mode="ssh"><svg class="lini"/]
  ];
  anchors.forEach(([label, re]) => {
    assert.ok(re.test(html), `${label} 点位 SVG 化缺`);
  });
  assert.ok(anchors.length === 12, "点位总数应 12");
});

check("html：A 类点位零 emoji 残留 + 内联 svg 总数较 v3.56.0 显增", () => {
  for (const frag of [">🧠 模型</button>", ">🖥️ 设备联动</button>", "🔧 开发面板", "🛠️ 工具执行", "🔧 代理设置", "🤖 Agent HTTP 桥", "🧠 内存优化", "☁️ 云端模型设置", "🛠 专业用户", "☁️ 云端 AI（内置密钥版", "💻 本机 AI（本机装过", "🖥 SSH 远程（连 NAS"]) {
    assert.ok(!html.includes(frag), `emoji 残留: ${frag}`);
  }
  const svgCount = (html.match(/<svg class="lini"/g) || []).length;
  assert.ok(svgCount >= 30, `lini 内联 svg 总数应 ≥30（v3.56.0 基线 18+本轮 12），实 ${svgCount}`);
});

// ── ⑤ styles ──

console.log("── ⑤ styles.css 对齐 ──");

check("styles：.lini 原对齐样式保留 + 新 .lini-hold 包裹层在册", () => {
  assert.ok(/\.lini \{ display: inline-block; vertical-align: -2px; margin-right: 6px; flex-shrink: 0; \}/.test(styles), ".lini 原样式缺");
  assert.ok(/\.lini:only-child \{ margin-right: 0; \}/.test(styles), "only-child 形态缺");
  assert.ok(/\.lini-hold \{ display: inline-flex; align-items: center; vertical-align: -2px; flex-shrink: 0; \}/.test(styles), ".lini-hold 缺");
});

// ── ⑥ 版本烙点 ──

console.log("── ⑥ 版本烙点 ──");

check("package.json：版本 ≥3.58.0（后续轮向后兼容）", () => {
  const semverGe = (v, base) => v[0] > base[0] || (v[0] === base[0] && (v[1] > base[1] || (v[1] === base[1] && v[2] >= base[2])));
  const parts = String(pkg.version).split(".").map(Number);
  assert.ok(semverGe(parts, [3, 58, 0]), `package.json 版本应 ≥ 3.58.0（现 ${pkg.version}）`);
});

check("README：徽章随当前版本动态同步", () => {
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
