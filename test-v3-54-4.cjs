"use strict";

/**
 * v3.54.4 — 模型名尾档词白名单+技能钮挤压换防+SSH 挡位统一键+右键菜单点外关闭双保险 轮
 * （用户令 2026-12-20 v3.54.3 装机复验四 bug）：
 *
 * 背景实锤（p330tiny 装机 v3.54.3 + 四项用户令）：
 *  ①「kimi 3.1 Pro→kimi 3.1 不显示尾端字母」：formatThinkModelName「只保留到最后一个含数字的段」
 *    把 Pro/Plus/Ultra 等无数字档位词全杀。修=白名单 THINK_NAME_TAIL_KEEP（pro/plus/ultra/max/mini/
 *    air/lite/nano/turbo/chat/thinking）+未列词维持截断语义（flash/fast 等载体词不显如旧）。
 *  ②「技能按钮爆文字」：.composer #skill-trigger 的 min-width:0（v3.54.2）是按钮行唯一可压缩件，
 *    长模型名态挤压全落技能钮 →「技...」。修=挤压换防（技能钮恢复 min-content 保护、思考钮接手
 *    ellipsis+min-width:0+max-width:240px、c5 弹性列吸收）。
 *  ③「换权限思考被篡改（爱因斯坦→流口水的傻子）」：SSH 挡位偏好按工作模式分档存（v3.24.1，
 *    ssh.regular/eco/automatic 各一档+模式默认挡回退 none/medium），切权限=换键=跳挡，且主进程
 *    执行链 mode-params.applyThinkingChoice 同构（按钮链与执行链一起变）。修=统一键 ssh.default
 *    （会话级常量与权限解耦）+读侧兼容链 default→[modeKey]→regular+启动一次性迁移清旧键——
 *    renderer 与主进程双端同改防「显示不变执行暗变」。
 *  ④「右键聊天气泡弹窗点其他任意区域关不掉，必须点选项才关」：老链只挂 click capture——滚动条
 *    拖动/文本拖选/mousedown 起手等场景 click 根本不发生。修=pointerdown capture 主链+click
 *    capture 兜底双保险（菜单内 closest 守卫不关，选项 handler 显式关，行为一致）。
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
const styles = read("src/renderer/styles.css");
const modeParams = read("src/main/modes/mode-params.cjs");
const pkg = JSON.parse(read("package.json"));
const readme = read("README.md");

// ── ① 模型名尾档词白名单 ──

console.log("── ① formatThinkModelName 尾档词白名单（kimi 3.1 Pro 全名回显）──");

check("renderer：白名单常量 THINK_NAME_TAIL_KEEP 存在且含 pro", () => {
  const decl = /const THINK_NAME_TAIL_KEEP = new Set\(\[([^\]]+)\]\);/.exec(renderer);
  assert.ok(decl, "renderer.js 应定义 THINK_NAME_TAIL_KEEP 白名单常量");
  const members = decl[1].split(",").map((s) => s.trim().replace(/"/g, ""));
  assert.ok(members.includes("pro"), "白名单应含 pro（用户例 kimi-3.1-pro）");
  assert.ok(members.includes("plus") && members.includes("ultra") && members.includes("max"),
    "白名单应含 plus/ultra/max（常见档位阶梯词）");
  assert.ok(members.includes("flash") && members.includes("fast"),
    "flash/fast 应在白名单（v3.56.0 bug⑥：收回为 title case 品牌形态，「对 flash 有仇」用户拍板修复）");
});

check("renderer：formatThinkModelName 数字段后白名单续接逻辑", () => {
  const block = /v3\.54\.4[\s\S]{0,800}?const formatThinkModelName[\s\S]{0,1600}?return kept[\s\S]{0,40}?;/.exec(renderer);
  assert.ok(block, "formatThinkModelName 应带 v3.54.4 注释与转写主体");
  const body = block[0];
  assert.ok(/THINK_NAME_TAIL_KEEP\.has\(segments\[i\]\.toLowerCase\(\)\)/.test(body),
    "数字段后的无数字尾段应按白名单（小写比对）保留");
  assert.ok(/else break/.test(body), "未列词尾段应首遇即断（维持截断语义）");
});

// ── ② 挤压换防 ──

console.log("── ② 按钮行挤压换防（技能钮保护/思考钮省略）──");

check("styles：技能钮撤 min-width:0（恢复 min-content 保护）", () => {
  const rules = styles.match(/\.composer #skill-trigger \{[^}]*\}/g) || [];
  assert.ok(rules.length >= 2, "技能钮多段规则应在（复合行+主行）");
  const main = rules.find((r) => r.includes("font-size"));
  assert.ok(main, "应锚 576 行主规则（font-size 段）");
  assert.ok(!main.includes("min-width: 0"), "技能钮不应再带 min-width:0（v3.54.4 挤压换防）");
  assert.ok(main.includes("white-space: nowrap"), "禁换行保留（v3.54.2 竖排爆行语义）");
});

check("styles：思考钮接手省略链（ellipsis+max-width/min-width）", () => {
  assert.ok(/\.composer #think-level-selector \{ min-width: 0; \}/.test(styles),
    "思考容器（仅 #think-level-selector）应设 min-width:0 允许列收缩");
  const rules = styles.match(/\.composer #think-level-trigger \{[^}]*\}/g) || [];
  const ellipsisRule = rules.find((r) => r.includes("text-overflow: ellipsis"));
  assert.ok(ellipsisRule && ellipsisRule.includes("overflow: hidden") && ellipsisRule.includes("max-width: 240px") && ellipsisRule.includes("min-width: 0"),
    "思考钮应有独立省略链规则（超长模型名截尾部+弹层顶行看全名）");
});

// ── ③ SSH 挡位统一键 ──

console.log("── ③ SSH 挡位统一键（与权限彻底解耦）──");

check("renderer：读侧兼容链 readSshThinkingLevel（default→[modeKey]→regular）", () => {
  assert.ok(/const readSshThinkingLevel = \(thinkingChoices, modeKey, modeDefault\) => \{[\s\S]{0,300}?\};/.test(renderer),
    "应定义 readSshThinkingLevel 共享解挡 helper");
  const fn = /const readSshThinkingLevel = \([\s\S]{0,400}\};/.exec(renderer)[0];
  assert.ok(/ssh\.default \?\? ssh\[modeKey\] \?\? ssh\.regular/.test(fn),
    "读链应 default → [modeKey] → regular 兼容（旧偏好不丢）");
});

check("renderer：requestThinkButtonSync 与 buildSlider 双读侧改用统一解挡", () => {
  const uses = renderer.match(/readSshThinkingLevel\(snapshot\.thinkingChoices/g) || [];
  assert.ok(uses.length >= 2, `ssh 解挡 helper 应被按钮链+弹层链双读侧调用（现 ${uses.length} 处）`);
  assert.ok(!/sshChoice = String\(\(\(\(\(snapshot\.thinkingChoices \|\| \{\}\)\.ssh/.test(renderer),
    "旧式 ssh[modeKey] 直读串应在两读侧全撤");
});

check("renderer：写侧 applyChoice 存统一键 ssh.default", () => {
  const m = /const sshChoices = \{ \.\.\.\(\(snapshot\.thinkingChoices \|\| \{\}\)\.ssh \|\| \{\}\), default: THINK_CLAUDE_LEVEL_IDS\[choiceId\] \|\| "none" \};/.exec(renderer);
  assert.ok(m, "挡位保存应写 ssh.default（会话级常量）而非 [modeKey] 分档");
  assert.ok(!/\.ssh \|\| \{\}\), \[modeKey\]: THINK_CLAUDE_LEVEL_IDS/.test(renderer),
    "旧 [modeKey] 写法应全撤");
});

check("renderer：resetChoice 双清（default+旧三键）", () => {
  const m = /delete ssh\.default;[\s\S]{0,200}?for \(const key of Object\.keys\(ssh\)\) if \(\["regular", "eco", "automatic"\]\.includes\(key\)\) delete ssh\[key\];/.exec(renderer);
  assert.ok(m, "重置链应同时清 ssh.default 与旧分档三键（回模式默认挡）");
});

check("renderer：启动链挂一次性迁移 normalizeSshThinkingChoices", () => {
  assert.ok(/const normalizeSshThinkingChoices = async \(\) => \{[\s\S]{0,900}?\};/.test(renderer),
    "应定义 SSH 挡位迁移函数");
  assert.ok(/await normalizeSshThinkingChoices\(\);\s*\n\s*populateSettings\(settings\);/.test(renderer),
    "启动链应在 populateSettings 之前跑迁移（幂等静默）");
});

check("main：执行链 applyThinkingChoice 同步统一键（防显示不变执行暗变）", () => {
  const fn = /function applyThinkingChoice\(mode, modeId, thinkingChoices\) \{[\s\S]{0,500}?\n\}/.exec(modeParams);
  assert.ok(fn, "mode-params.applyThinkingChoice 函数应在");
  assert.ok(/sshChoices\.default \?\? sshChoices\[modeId\] \?\? sshChoices\.regular/.test(fn[0]),
    "执行链读侧应与 renderer 兼容链同语义（default → [modeId] → regular）");
});

// ── ④ 右键菜单点外关闭双保险 ──

console.log("── ④ 右键菜单点外关闭（pointerdown 主链+click 兜底）──");

check("renderer：顶层双保险 outer 函数（closest 守卫菜单内不关）", () => {
  for (const name of ["closeMessageContextMenuOnOuterPointer", "closeMessageContextMenuOnOuterClick"]) {
    const fn = new RegExp(`const ${name} = \\(event\\) => \\{[\\s\\S]{0,400}?\\};`).exec(renderer);
    assert.ok(fn, `应定义 ${name}`);
    assert.ok(/#context-menu/.test(fn[0]) && /closest\?\.\("#context-menu"\)/.test(fn[0]),
      `${name} 应有菜单 hidden 守卫+closest 菜单内不关`);
  }
});

check("renderer：showMessageContextMenu 尾双挂载（pointerdown+click capture）", () => {
  const m = /setTimeout\(\(\) => \{\s*\n\s*document\.addEventListener\("pointerdown", closeMessageContextMenuOnOuterPointer, true\);\s*\n\s*document\.addEventListener\("click", closeMessageContextMenuOnOuterClick, true\);\s*\n\s*\}\);/.exec(renderer);
  assert.ok(m, "弹菜单尾应双挂 pointerdown capture 主链+click capture 兜底");
  assert.ok(!/setTimeout\(\(\) => document\.addEventListener\("click", closeContextMenu, true\)\)/.test(renderer),
    "老式单 click 自挂链应撤（closeContextMenu 不再直接作 click 监听）");
});

check("renderer：closeContextMenu 双除（防菜单关监听常驻）", () => {
  const fn = /function closeContextMenu\(\) \{[\s\S]{0,500}?\n\}/.exec(renderer)[0];
  assert.ok(/removeEventListener\("pointerdown", closeMessageContextMenuOnOuterPointer, true\)/.test(fn) &&
    /removeEventListener\("click", closeMessageContextMenuOnOuterClick, true\)/.test(fn),
    "closeContextMenu 应随菜单关闭双除双保险监听");
});

// ── ⑤ 版本与交付链 ──

console.log("── ⑤ 版本与 badge ──");

check("package.json：版本 3.54.4（semver 兼容后续）", () => {
  const parts = String(pkg.version).split(".").map(Number);
  const semverGe = (v, base) => v[0] > base[0] || (v[0] === base[0] && (v[1] > base[1] || (v[1] === base[1] && v[2] >= base[2])));
  assert.ok(semverGe(parts, [3, 54, 4]), `版本应 ≥ 3.54.4（现 ${pkg.version}）`);
});

check("README：badge 跟随版本 3.54.4", () => {
  assert.ok(readme.includes("version-3.54.4-blue") || pkg.version !== "3.54.4",
    "README version badge 应与 package.json 同步");
});

// ── ⑥ v3.54.3 语义回归（上一轮六修不倒退）──

console.log("── ⑥ 上一轮回归守卫 ──");

check("renderer：v3.54.3 双触发面（populateSettings 尾+submit 尾）仍在", () => {
  assert.ok(/renderAdvancedPanels\(settings\);\s*\n\s*\/\/ v3\.54\.3[\s\S]*?requestThinkButtonSync\(\);\s*\n\}/.test(renderer),
    "populateSettings 尾触发不倒退");
  const m = /saveSettings\(formData\);\s*\n\s*populateSettings\(settings\);[\s\S]{0,400}?requestThinkButtonSync\(\);/.exec(renderer);
  assert.ok(m, "submit 尾触发不倒退");
});

check("html：「⚡ 完全权限」件仍拆除+「切换模型 ▾」仍在", () => {
  const html = read("src/renderer/index.html");
  assert.ok(!html.includes('id="composer-mode-trigger"'), "工作模式快捷按钮不复活");
  assert.ok(html.includes('id="think-model-switch"'), "「切换模型 ▾」胶囊仍在");
});

check("styles：七列布局不倒退（send c7/think c6）", () => {
  assert.ok(/\.composer #send \{ grid-row: 3; grid-column: 7; \}/.test(styles), "发送键 c7 不倒退");
  assert.ok(/\.composer #think-level-selector \{ grid-row: 3; grid-column: 6; \}/.test(styles), "思考钮 c6 不倒退");
});

console.log("");
if (failed) {
  console.log(`❌ ${failed}/${passed + failed} 项断言失败：`);
  failures.forEach((f) => console.log(`   - ${f}`));
  process.exit(1);
} else {
  console.log(`✅ ${passed}/${passed} 项断言全绿`);
}
