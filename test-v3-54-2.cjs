"use strict";

/**
 * v3.54.2 — 思考程度常显按钮返工轮（用户令 2026-12-19「你理解错了……」三项）：
 *
 * 背景实锤（群聊模式弹层顶行截图+用户令返工）：
 *  v3.54.1 把「模型名-思考程度」（用户例 GLM 5.3-low）误写进弹层顶行+群成员行——用户令明说
 *  「是按钮常显，而不是弹窗里面」「万物皆可强绑 GLM 5.3-low 修了」。
 *
 * 三修面（全部源码/样式/HTML 静态断言 + sandbox 真跑已随 test-v3-25-1 B9 组覆盖）：
 *  ①思考程度常显按钮本体：#think-level-selector 落 c6（发送按钮左侧）、#think-level-trigger
 *    文案=composeThinkButton（模型名转写-思考挡英文标）、去胶囊边=无边框纯文字
 *  ②弹窗强绑清除：顶行 composeThinkTop 恢复 v3.25.1「连接•模型 英标」形态；群成员行回归原串
 *  ③think-panel 面板迁移：自工作模式弹层迁入思考弹层（模式列表与思考滑条分家），
 *    渲染链 id 查询与面板所在弹层解耦（refreshComposerModePopup 零重排）
 *  ④技能按钮爆行（真机截图实锤「技/能」竖排）：white-space: nowrap 根治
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

function semverGe(a, b) {
  const pa = String(a).split(".").map(Number);
  const pb = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] || 0) > (pb[i] || 0)) return true;
    if ((pa[i] || 0) < (pb[i] || 0)) return false;
  }
  return true;
}

console.log("── ① 版本自洽 ──");

check("版本滚动锚：package ≥3.54.2 + README 版本徽章 ≥3.54.2", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8"));
  assert.ok(semverGe(pkg.version, "3.54.2"), `package.json version=${pkg.version} 应 ≥3.54.2`);
  const readme = fs.readFileSync(path.join(__dirname, "README.md"), "utf8");
  const versionBadge = (readme.match(/version-(\d+\.\d+\.\d+)/) || [])[1];
  assert.ok(versionBadge && semverGe(versionBadge, "3.54.2"), `README 版本徽章=${versionBadge || "缺"} 应 ≥3.54.2`);
});

console.log("── ② 思考程度常显按钮（用户令：GLM 5.3-low 常显、发送按钮左侧、去胶囊边）──");

check("index：#think-level-selector（含 #think-level-trigger 与 #think-level-popup）在案且位于 send 之前", () => {
  for (const id of ['id="think-level-selector"', 'id="think-level-trigger"', 'id="think-level-popup"']) {
    if (!html.includes(id)) throw new Error(`缺 ${id}`);
  }
  const idxTrigger = html.indexOf('id="think-level-trigger"');
  const idxSend = html.indexOf('id="send"');
  if (!(idxTrigger < idxSend)) throw new Error("思考按钮应位于发送按钮之前（DOM 序=发送左侧）");
});

check("index：think-panel 迁移面——面板只存在于思考弹层；工作模式弹层已随 v3.54.3 整机拆除（模式切换唯一入口=「🛡 权限」菜单）", () => {
  const idxModePopup = html.indexOf('id="composer-mode-popup"');
  const idxSkillPopup = html.indexOf('id="skill-popup"');
  const idxThinkPopup = html.indexOf('id="think-level-popup"');
  const idxThinkPanel = html.indexOf('id="think-panel"');
  const idxModeList = html.indexOf('id="composer-mode-list"');
  if (!(idxThinkPopup > 0 && idxThinkPanel > idxThinkPopup)) throw new Error("think-panel 应在思考弹层内");
  // v3.54.3 滚更：工作模式弹层整机拆除（模式快捷按钮+弹层+模式列表同批下线）——
  // think-panel 只许在思考弹层；「模式切换唯一入口=「🛡 权限」菜单」由 test-v3-54-3 ③组把守
  if (idxThinkPanel < 0 || html.slice(0, idxThinkPanel).includes('id="think-panel"')) throw new Error("think-panel 应只存在一份（思考弹层内）");
  if (idxModePopup >= 0 || idxModeList >= 0) throw new Error("v3.54.3：工作模式弹层/模式列表应已整机拆除");
  assert.ok(idxSkillPopup > 0, "skill 弹层在册");
});

check("renderer：composeThinkButton 定义+formatThinkModelName 消费+「-挡」连接+空模型域占位", () => {
  const anchor = renderer.indexOf("const composeThinkButton = (conn, model, modeId, levelId) => {");
  if (anchor < 0) throw new Error("composeThinkButton 缺");
  const block = renderer.slice(anchor).match(/[\s\S]*?\n};/);
  if (!block) throw new Error("composeThinkButton 函数体截取失败");
  const body = block[0];
  // v3.55.0 自查修复④滚更：sentinel 短路取标签（中文标签不再被全大写转写），其余厂商模型保持原转写
  assert.ok(body.includes('String(model || "") === OFFICIAL_AUTO_SENTINEL ? OFFICIAL_AUTO_LABEL : formatThinkModelName(model)'), "按钮文案应按 formatThinkModelName 转写模型名（GLM 5.3 形态）；v3.55.0 自查修复④ sentinel 短路取中文标签");
  assert.ok(body.includes("`${name}-${levelEn}`"), "挡位英文标应以 - 连接（用户例 GLM 5.3-low）");
  assert.ok(body.includes('"未设置模型"'), "空模型域应回落「未设置模型」占位");
  assert.ok(!body.includes("WORK_MODE_EN") && !body.includes("connLabel"), "按钮文案不携带连接前缀与工作模式英标");
});

check("renderer：常显同步链在册（updateModeDisplay 触发面 + buildSlider cloud/SSH 两分支渲染点）", () => {
  assert.ok(renderer.includes("const requestThinkButtonSync = async () => {"), "requestThinkButtonSync 常显同步器缺");
  const updateAnchor = renderer.indexOf("function updateModeDisplay(mode) {");
  if (updateAnchor < 0) throw new Error("updateModeDisplay 缺");
  assert.ok(renderer.includes("requestThinkButtonSync();", updateAnchor), "updateModeDisplay 尾应触发常显同步（启动/切模式/切连接面）");
  const cloudSyncHits = (renderer.match(/#think-level-trigger"/g) || []).length;
  assert.ok(cloudSyncHits >= 4, `#think-level-trigger 渲染/开关/同步引用应 ≥4 处（实测 ${cloudSyncHits}）`);
});

console.log("── ③ 弹窗强绑清除（用户令「万物皆可强绑 GLM 5.3-low 修了」）──");

check("renderer：顶行 composeThinkTop 恢复连接•模型 英标形态（v3.25.1 信息量）", () => {
  const anchor = renderer.indexOf("const composeThinkTop = (conn, model, modeId, levelId) => {");
  if (anchor < 0) throw new Error("composeThinkTop 缺");
  const block = renderer.slice(anchor).match(/[\s\S]*?\n};/);
  if (!block) throw new Error("composeThinkTop 函数体截取失败");
  const body = block[0];
  assert.ok(body.includes("connLabel"), "顶行应回接连接前缀（cloud•/ssh•/local•）");
  assert.ok(body.includes("WORK_MODE_EN[modeId]"), "顶行应回接工作模式英文标");
  assert.ok(body.includes("[officialAutoDisplayName(model), modeEn, levelEn].filter(Boolean).join(\" \")"), "顶行三段信息量恢复（模型 工作模式英标 思考挡英标；v3.55.0 sentinel 转显示名后同构）");
});

check("renderer：群成员行回归原串（不转写）", () => {
  if (!renderer.includes('modelTag.textContent = model || "（未设置模型）";')) throw new Error("群成员行应回归原串显示");
  if (renderer.includes('formatThinkModelName(model) || "（未设置模型）"')) throw new Error("群成员行不应再走模型名转写（v3.54.1 强绑已清除）");
});

console.log("── ④ 弹层互斥与开关链（think-panel 迁移配套）──");

check("renderer：思考弹层三态开关+互斥+点外关闭+closeComposerModePopup 双收口", () => {
  assert.ok(renderer.includes("let thinkLevelPopupOpen = false;"), "思考弹层开关状态缺");
  assert.ok(renderer.includes("const thinkLevelPopupPress = { inside: false };"), "点外关闭按压起点状态缺");
  assert.ok(renderer.includes('closest?.("#think-level-selector")'), "点外关闭应以 #think-level-selector 为界");
  assert.ok(renderer.includes("thinkLevelPopupOpen = !thinkLevelPopupOpen;"), "click toggle 交互缺");
  assert.ok(renderer.includes("thinkPopupCloseEl.hidden = true;"), "closeComposerModePopup 应同收思考弹层");
  const skillMutex = renderer.indexOf("v3.54.2：思考弹层同入互斥体系");
  if (skillMutex < 0) throw new Error("技能弹层互斥行未扩展（三弹层互斥体系）");
  // v3.54.3 滚更：模式弹层整机拆除，原「开模式弹层时思考弹层同关」互斥行随绑定块下线——
  // 互斥体系剩「技能/权限/思考」三件（工作模式按钮拆除由 test-v3-54-3 ③组把守）
  assert.ok(!renderer.includes("v3.54.2 三弹层互斥：开模式弹层时思考弹层同关"), "v3.54.3：模式弹层互斥绑定应已随拆除下线");
});

check("renderer：滑条渲染链零重排（refreshComposerModePopup 的 id 查询与面板所在弹层解耦）", () => {
  for (const id of ['document.querySelector("#think-model")', 'document.querySelector("#think-slider")', 'document.querySelector("#think-levels")', 'document.querySelector("#think-ticks")', 'document.querySelector("#think-meta")']) {
    assert.ok(renderer.includes(id), `渲染链 ${id} 应保持（迁移零触碰）`);
  }
});

console.log("── ⑤ 技能按钮爆行（真机截图实锤：技/能 竖排）──");

check("styles：#skill-trigger white-space: nowrap + 去胶囊边思考钮形态在册", () => {
  const skillLine = styles.split("\n").find((line) => line.startsWith(".composer #skill-trigger {"));
  assert.ok(skillLine && skillLine.includes("white-space: nowrap"), "🧩 nowrap 缺（爆行根治面）");
  const triggerLine = styles.split("\n").find((line) => line.startsWith(".composer #think-level-trigger {"));
  if (!triggerLine) throw new Error("#think-level-trigger 样式组缺");
  assert.ok(triggerLine.includes("background: none") || triggerLine.includes("background:none"), "去胶囊边=无背景填充");
  assert.ok(/border: 0;/.test(triggerLine), "去胶囊边=无边框线");
  assert.ok(triggerLine.includes("white-space: nowrap"), "思考钮文字应禁换行");
});

console.log("── ⑥ 七列格位（v3.54.3 滚更：删「⚡ 完全权限」后八列→七列，c5 归弹性、send 顺移 c7）──");

check("styles：composer 七列 + 思考钮 c6（真贴发送键左侧）+ send c7 + prompt 全宽 1/8", () => {
  const composerLine = styles.split("\n").find((line) => line.startsWith(".composer {"));
  assert.ok(composerLine && composerLine.includes("grid-template-columns: auto auto auto auto minmax(0, 1fr) auto auto"), "七列模板缺（八列应已随按钮拆除滚更）");
  const thinkLine = styles.split("\n").find((line) => line.startsWith(".composer #think-level-selector"));
  assert.ok(thinkLine && thinkLine.includes("grid-row: 3; grid-column: 6;"), "思考钮应落 c6（紧贴发送键左侧）");
  const sendLine = styles.split("\n").find((line) => line.startsWith(".composer #send"));
  assert.ok(sendLine && sendLine.includes("grid-column: 7;"), "send 应落 c7 最右端");
  if (!/\.composer \.prompt-wrap \{ grid-row: 2; grid-column: 1 \/ 8; \}/.test(styles)) throw new Error("prompt-wrap 全宽应随七列 1/8");
});

(process.argv[1] === __filename ? (() => {
  console.log(`\n通过 ${passed} / 失败 ${failed}`);
  if (failed > 0) {
    failures.forEach((line) => console.log(`  ✗ ${line}`));
    process.exit(1);
  }
  process.exit(0);
})() : undefined);
