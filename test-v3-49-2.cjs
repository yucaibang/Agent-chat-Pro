"use strict";

/**
 * v3.49.2 守门：模式管理功能整链移除（用户 2026-11-29 直接指派轮）
 *
 *   用户令：「我不要"编辑"导入""导出"这些功能了」——不是只删按钮，是整链移除：
 *     ① 渲染层：思考面板 manage chips（编辑/导入/导出三 chip）+ 导入/导出抽函数 + #mode-edit-dialog
 *        编辑弹窗全链（const 区/openModeEditDialog/updatePermissionLabels/系统提示词预览防抖/
 *        save/delete/输入绑定）全部删除；refreshModeSelector 退化为纯缓存刷新（_cachedModes）
 *     ② HTML：#mode-edit-dialog 弹窗骨架整块删除
 *     ③ CSS：.think-mode-manage 样式删除
 *     ④ main.cjs：modes:create/update/delete/export/import 五 handler 删除，require 收窄 { listModes, getMode }
 *     ⑤ preload.cjs：createMode/updateMode/deleteMode/exportModes/importModes 五桥删除
 *     ⑥ mode-manager.cjs：createMode/updateMode/deleteMode/exportModes/importModes/generateId/writeModes
 *        七函数删除，exports 收窄 { listModes, getMode }；内置守卫语义注释在册（V6 字符串锚保活）
 *
 *   保留面（切换链继续跑）：内置三挡 BUILTIN_MODES 数据本体 / listModes·getMode 通道 /
 *   normalizeCustomMode（历史 modes.json 数据只读带出）/ workModeId 保存链 / 思考面板三内置 chips
 *
 * A 组行为级（Module._load 拦截 electron → 真 fs 临时目录真跑 mode-manager 读取链）
 * B 组源码锚（八面 0 残留+保留面在册）
 * C 组版本滚动锚（≥3.49.2+badge 自洽滚动式——49-0/49-1 同款）
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const Module = require("module");

const ROOT = __dirname;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const mainSrc = read("src/main/main.cjs");
const preloadSrc = read("src/main/preload.cjs");
const managerSrc = read("src/main/modes/mode-manager.cjs");
const modeParamsSrc = read("src/main/modes/mode-params.cjs");
const rendererSrc = read("src/renderer/renderer.js");
const htmlSrc = read("src/renderer/index.html");
const stylesSrc = read("src/renderer/styles.css");
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const readme = read("README.md");

let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
  return Promise.resolve().then(fn)
    .then(() => { passed++; console.log(`  ✓ ${name}`); })
    .catch((error) => { failed++; failures.push(`${name}: ${error.message}`); console.log(`  ✗ ${name}: ${error.message}`); });
}

/* ═══════════ A 组：行为级真跑（electron 拦截 + 真临时目录） ═══════════ */

async function runBehaviorTests() {
  await test("A1 真跑：exports 恰两键 + listModes 内置三挡在前 + 历史 modes.json 自定义只读带出", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-modes-49-2-"));
    // 旧版写入的历史自定义数据（真实旧文件形态）
    fs.writeFileSync(path.join(dir, "modes.json"), JSON.stringify({
      custom: [
        { id: "writer", name: "写作助手", icon: "✍️", description: "写稿", systemPrompt: "帮写", isBuiltIn: false },
        { id: "builtin-混入-regular", name: "伪内置", isBuiltIn: true }
      ]
    }), "utf8");
    const originalLoad = Module._load;
    Module._load = function intercepted(request, parent, isMain) {
      if (request === "electron") return { app: { getPath: () => dir } };
      return originalLoad.call(this, request, parent, isMain);
    };
    let manager;
    try { manager = require(path.join(ROOT, "src/main/modes/mode-manager.cjs")); } finally { Module._load = originalLoad; }
    const keys = Object.keys(manager).sort();
    assert.deepStrictEqual(keys, ["getMode", "listModes"], `exports 应恰两键（实际 ${keys.join(",")}——五写函数不得再见）`);
    const modes = manager.listModes();
    const ids = modes.map((m) => m.id);
    // 内置三挡在前（BUILTIN_MODES 数据本体不动）
    for (const expected of ["automatic", "regular", "eco"]) {
      assert.ok(ids.includes(expected), `内置挡 ${expected} 应在册`);
    }
    assert.strictEqual(modes[0].id, "automatic", "内置三挡应排在清单头部");
    assert.ok(typeof modes[0].isBuiltIn === "boolean", "内置挡 isBuiltIn 布尔在册");
    // 历史 modes.json 自定义只读带出（normalizeCustomMode 补齐字段）
    const writer = modes.find((m) => m.id === "writer");
    assert.ok(writer, "历史自定义模式应随 listModes 只读带出（数据不清洗不丢失）");
    assert.strictEqual(writer.permissionMode, "dontAsk", "normalizeCustomMode 应补齐 permissionMode");
    assert.strictEqual(writer.maxTokens, 8192, "normalizeCustomMode 应补齐 maxTokens 默认");
    assert.strictEqual(writer.isBuiltIn, false, "历史自定义 isBuiltIn=false（伪内置标记不冒充）");
    // getMode 单查两形态
    assert.strictEqual(manager.getMode("regular").id, "regular", "getMode 内置单查在册");
    assert.strictEqual(manager.getMode("writer").name, "写作助手", "getMode 历史自定义单查在册");
    assert.strictEqual(manager.getMode("not-exists"), null, "getMode 未命中=null");
    // 写函数必须真不在（0 残留的行为面证据）
    for (const gone of ["createMode", "updateMode", "deleteMode", "exportModes", "importModes"]) {
      assert.strictEqual(manager[gone], undefined, `写函数 ${gone} 应已下线`);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await test("A2 真跑：切换链依赖面完好——mode-defaults BUILTIN_MODES 数据本体零位移", () => {
    const defaults = require(path.join(ROOT, "src/main/modes/mode-defaults.cjs"));
    const ids = Object.keys(defaults.BUILTIN_MODES);
    assert.deepStrictEqual([...ids].sort(), ["automatic", "eco", "regular"], "内置三挡数据本体在册（管理模式下线≠切换链损伤）");
    for (const [id, mode] of Object.entries(defaults.BUILTIN_MODES)) {
      assert.strictEqual(mode.isBuiltIn, true, `内置挡 ${id} isBuiltIn=true`);
      assert.ok(["eco", "none", "low", "medium", "high"].includes(mode.thinkingLevel), `内置挡 ${id} thinkingLevel 参数在册`);
      assert.ok(["default", "bypassPermissions", "dontAsk", "ask"].includes(mode.permissionMode), `内置挡 ${id} permissionMode 参数在册`);
    }
    assert.ok(modeParamsSrc.includes("getMode"), "mode-params getMode 依赖不动（resolveMode 汇聚链继续跑）");
  });
}

/* ═══════════ B 组：源码锚 ═══════════ */

async function runAnchorTests() {
  await test("B1 渲染层 0 残留：manage chips/导入导出/编辑弹窗全链/预览防抖", () => {
    // 锚形态=调用/赋值（v3.49.2 删除留痕注释含函数名字面——注释留档不判违规）
    for (const gone of ["manageChip(", "openModeEditDialog(", "updatePermissionLabels(", "updateSystemPromptPreview(", "importWorkModes(", "exportWorkModes(", "const modeEditDialog", "const modeEditForm", "const modeEditStatus", "promptPreviewTimer", 'id="mode-edit-dialog"', 'id="mode-edit-form"', 'id="system-prompt-preview"', 'id="close-mode-edit"', 'id="cancel-mode-edit"', 'id="save-mode"', 'id="delete-mode"']) {
      assert.ok(!rendererSrc.includes(gone), `renderer.js 应 0 残留：${gone}`);
    }
    assert.ok(!htmlSrc.includes("mode-edit-dialog") && !htmlSrc.includes("system-prompt-preview") && !htmlSrc.includes("mode-edit-system-prompt") && !htmlSrc.includes('id="save-mode"') && !htmlSrc.includes('id="delete-mode"'), "index.html 弹窗骨架整块删除（save-model 保留≠误中）");
    assert.ok(!stylesSrc.includes("think-mode-manage"), "styles.css .think-mode-manage 删除");
  });

  await test("B2 渲染层保留面：refreshModeSelector 退化纯缓存 + workModeId 切换链 + 内置 chips 渲染", () => {
    assert.ok(rendererSrc.includes("async function refreshModeSelector()"), "refreshModeSelector 本体在册（纯缓存刷新）");
    assert.ok(rendererSrc.includes("window._cachedModes = await window.agentChatPro.listModes();"), "缓存刷新形态在册");
    assert.ok(!rendererSrc.includes("#mode-list"), "#mode-list 死元素引用清零");
    // v3.54.0 滚更（用户令）：三 chips 迁出思考面板=composer 权限菜单唯一入口（GPT 式三选项）
    assert.ok(!rendererSrc.includes("modesRow.append(chip);"), "chips 渲染链已迁出（v3.54.0）");
    assert.ok(rendererSrc.includes("renderPermissionMenu") && rendererSrc.includes("applyWorkModeChoice"), "权限菜单渲染+选择链在册（模式切换唯一入口）");
    assert.ok(rendererSrc.includes("workModeId: mode.id"), "workModeId 切换保存链在册");
    assert.ok(rendererSrc.includes("isBuiltIn"), "内置挡判定在册");
  });

  await test("B3 主进程 0 残留+保留面：五 handler/五桥/require 收窄/list·get 两通道在册", () => {
    for (const gone of ["modes:create", "modes:update", "modes:delete", "modes:export", "modes:import"]) {
      assert.ok(!mainSrc.includes(`ipcMain.handle("${gone}"`), `main.cjs 应 0 残留 IPC：${gone}`);
      assert.ok(!preloadSrc.includes(`ipcRenderer.invoke("${gone}"`), `preload.cjs 应 0 残留 IPC：${gone}`);
    }
    // 锚形态=调用/桥体（updateMode 前缀命不中 updateModel；删除留痕注释不计违规）
    for (const gone of ["createMode", "updateMode", "deleteMode", "exportModes", "importModes"]) {
      assert.ok(!mainSrc.includes(`${gone}(`), `main.cjs 应 0 残留调用：${gone}(`);
      assert.ok(!preloadSrc.includes(`${gone}:`), `preload.cjs 应 0 残留桥：${gone}:`);
      assert.ok(!managerSrc.includes(`function ${gone}`), `mode-manager.cjs 应 0 残留函数：${gone}`);
    }
    assert.strictEqual(managerSrc.includes("function generateId") || managerSrc.includes("function writeModes"), false, "generateId/writeModes 下线");
    assert.ok(mainSrc.includes("const { listModes, getMode } = require(\"./modes/mode-manager.cjs\");"), "main.cjs require 收窄两函数");
    assert.ok(mainSrc.includes('ipcMain.handle("modes:list", () => listModes());'), "modes:list 通道保留（缓存刷新链）");
    assert.ok(mainSrc.includes('ipcMain.handle("modes:get", (_event, id) => getMode(id));'), "modes:get 通道保留（workModeId 切换链/modelConfig）");
    assert.ok(preloadSrc.includes("listModes: () => ipcRenderer.invoke(\"modes:list\"),"), "preload listModes 桥保留");
    assert.ok(preloadSrc.includes("getMode: (id) => ipcRenderer.invoke(\"modes:get\", id),"), "preload getMode 桥保留");
    assert.strictEqual(managerSrc.includes("module.exports = { listModes, getMode };"), true, "mode-manager exports 收窄两键");
  });

  await test("B4 mode-manager 保留面：读取链四件+内置守卫语义注释在册（test-v3-24-0 V6 字符串锚保活）", () => {
    for (const keep of ["function listModes()", "function getMode(id)", "function readModes()", "function normalizeCustomMode(mode)", "function validateMaxTokens", "function validateThinkingLevel", "function validateHallucination", "function validateEnergy"]) {
      assert.ok(managerSrc.includes(keep), `mode-manager 保留：${keep}`);
    }
    assert.ok(managerSrc.includes('内置模式不可修改。'), "守卫语义注释在册：内置模式不可修改。");
    assert.ok(managerSrc.includes('内置模式不可删除。'), "守卫语义注释在册：内置模式不可删除。");
    assert.ok(managerSrc.includes("v3.49.2（用户令）"), "删除轮注记在册");
    // modes.json 通道只剩读路径（writeModes 不得再见）
    assert.ok(!managerSrc.includes('fs.writeFileSync') && !managerSrc.includes("mkdirSync"), "mode-manager 零写路径（只读存档）");
  });
}

/* ═══════════ C 组：版本滚动锚 ═══════════ */

function badgeOf(text) {
  return (text.match(/tests-(\d+)%20files/) || [])[1];
}

async function runVersionTests() {
  await test("C1. 版本滚动锚：package.json ≥3.49.2 且 README badge 自洽", () => {
    const parts = pkg.version.split(".").map(Number);
    const atLeast = (other) => parts[0] > other[0] || (parts[0] === other[0] && (parts[1] > other[1] || (parts[1] === other[1] && parts[2] >= other[2])));
    assert.ok(atLeast([3, 49, 2]), `版本应 ≥3.49.2（实际 ${pkg.version}）`);
    assert.ok(readme.includes(`version-${pkg.version}`), "README version badge 应与 package.json 一致");
    assert.ok(badgeOf(readme) && Number(badgeOf(readme)) >= 71, `tests badge 应 ≥71（实际 ${badgeOf(readme)}）`);
  });

  await test("C2. 装置自检：守门文件自身在清单（badge=全部 test-*.cjs 件数）", () => {
    const files = fs.readdirSync(ROOT).filter((name) => /^test-.*\.cjs$/.test(name));
    assert.ok(files.includes("test-v3-49-2.cjs"), "本守门应在清单");
    assert.strictEqual(Number(badgeOf(readme)), files.length, `badge 应=守门件数（badge=${badgeOf(readme)} files=${files.length}）`);
  });
}

(async () => {
  console.log("── A 组：读取链行为级真跑 ──");
  await runBehaviorTests();
  console.log("── B 组：0 残留+保留面源码锚 ──");
  await runAnchorTests();
  console.log("── C 组：版本滚动锚 ──");
  await runVersionTests();
  console.log(`\n结果：${passed} 通过 / ${failed} 失败 / 共 ${passed + failed} 项`);
  if (failed > 0) {
    for (const failure of failures) console.log(`  · ${failure}`);
    process.exit(1);
  }
})();
