"use strict";

/**
 * v3.49.5 守门：群聊 Agent SDK 桥「有产出收口」断点续做收口轮
 * （2026-12-05 口令「软件开发继续」触发——收口 2026-12-04 遗留的桥端半截修复）
 *
 *   实证链（2026-12-04，99 现场会话 851d39fd + /tmp 对照，上游会话所记）：
 *   ① result 完整交付后（receivedTextLength>0、cancelled=false），CLI 进程收尾时仍可
 *      能以 exit 1 退场——干净环境（无 MCP）单轮/resume 均 exit 0；现场 CLI 挂 stdio
 *      MCP 子进程（~/.claude.json 全局 mcpServers），EOF 收尾多走 MCP 清理路径。
 *   ② SDK 0.3.x readMessages 流末尾 waitForExit() 对非零退出码抛 getProcessExitError，
 *      旧逻辑 rethrow → main().catch 写「Agent SDK bridge failed」→ ACP close(1)——
 *      已完成的回合被渲染成 fatal 报错（「先正常输出后报错」的远古 bug 同型）。
 *   ③ v3.49.4 F3 的 productive 分支在部分形态下接不住（exit 1 + 零 nextSessionId 等），
 *      且桥端 exit 1 本身就把「正常退场的退出码噪音」变成了「失败信号」——根治位在桥端。
 *
 *   修复三件（本轮收口）：
 *   ① catch 分支 turnDelivered（2026-12-04 断点遗留）：result 已交付 → 发
 *      bridge_turn_complete_confirmed（带 exitNote 摘要）+ exit 0，不再假 fatal。
 *   ② follow_up 复位（本轮补齐）：duplex 长会话多轮 followUp，旧 result 交付语义在
 *      新一轮开启时失效——不复位则下一轮流中 CLI 真 fatal 被误吞为「已完成」，
 *      客户端永远看不到失败原因。
 *   ③ main().catch 对称收口（本轮补齐）：finally 段迟到异常同语义按成功收口，
 *      「Agent SDK bridge failed:」stderr 前缀仅在「非打断、无 result 交付」真 fatal 出现
 *      （客户端 F3 classifyClaudeExitFailure 分类依赖该前缀，保留）。
 *
 *   配套（本轮）：
 *   ssh.cjs handleEvents 加 bridge_turn_complete_confirmed 接线（onLog 挂日志——
 *   对照 v3.49.4 修复④同教训：事件是否到达必须可回溯；收口语义=桥 exit 0 走 close(0)）。
 *
 * A 组行为级（node --check 真跑 + turnDelivered 生命周期结构 + 三分支顺序）
 * B 组源码锚（follow_up 复位注释锚 / ssh 接线锚 / 版本注释锚——按 49-2 教训锚引号形态）
 * C 组版本自洽（≥3.49.5 + badge 双向自洽 + tests 文件数动态对账——21-1 D1 教训）
 */

const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { spawnSync } = require("child_process");

const ROOT = __dirname;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const sshSrc = read("src/main/ssh.cjs");
const bridgeSrc = read("src/bridge/agent-sdk-bridge.mjs");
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

/* ═══════════ A 组：行为级 ═══════════ */

async function runBehaviorTests() {
  await test("A0 node --check 桥文件语法有效性（部署物基础质量，零 SDK 依赖）", () => {
    const result = spawnSync(process.execPath, ["--check", path.join(ROOT, "src/bridge/agent-sdk-bridge.mjs")], { encoding: "utf8" });
    assert.strictEqual(result.status, 0, `桥文件语法检查失败: ${result.stderr || result.stdout}`);
  });

  await test("A1 turnDelivered 生命周期三点锚：声明 / result 置位 / follow_up 复位", () => {
    assert.ok(bridgeSrc.includes("let turnDelivered = false;"), "turnDelivered 应以 false 起始声明");
    // 置位点：result 判断 → turnDelivered 置位 → bridge_turn_complete 三锚严格递增（相对顺序，不依赖 slice 终点）
    const resultIdx = bridgeSrc.indexOf('if (message?.type === "result")');
    const setIdx = bridgeSrc.indexOf("turnDelivered = true;");
    const completeIdx = bridgeSrc.indexOf("bridge_turn_complete");
    assert.ok(resultIdx !== -1 && setIdx !== -1 && completeIdx !== -1, "result 交付段三锚齐备");
    assert.ok(resultIdx < setIdx && setIdx < completeIdx, "result 交付段应置位 turnDelivered 并发 bridge_turn_complete（顺序锚）");
    // 复位点：follow_up 处理段——在 follow_up_received 之前
    const followUpBlock = bridgeSrc.slice(
      bridgeSrc.indexOf('value.type === "follow_up"'),
      bridgeSrc.indexOf('value.type === "close_input"')
    );
    assert.ok(followUpBlock.includes("turnDelivered = false;"), "follow_up 接受即开启新一轮：必须复位 turnDelivered（防下一轮真 fatal 被吞）");
    const receivedIdx = followUpBlock.indexOf("bridge_follow_up_received");
    const resetIdx = followUpBlock.indexOf("turnDelivered = false;");
    assert.ok(resetIdx !== -1 && receivedIdx !== -1 && resetIdx < receivedIdx, "复位必须先于 follow_up_received 事件（push 成功=新一轮事实开启）");
  });

  await test("A2 迭代 catch 三分支顺序：interruptPending → turnDelivered → rethrow", () => {
    const loopCatch = bridgeSrc.slice(
      bridgeSrc.indexOf("for await (const message of activeQuery)"),
      bridgeSrc.indexOf("} finally {")
    );
    assert.ok(loopCatch.includes("catch (error) {"), "for-await 必须有 catch（v3.49.4 修复②+⑤收口位）");
    const interruptIdx = loopCatch.indexOf("if (interruptPending)");
    const deliveredIdx = loopCatch.indexOf("else if (turnDelivered)");
    const rethrowIdx = loopCatch.indexOf("throw error");
    assert.ok(interruptIdx !== -1 && deliveredIdx !== -1 && rethrowIdx !== -1, "三分支必须齐备");
    assert.ok(
      interruptIdx < deliveredIdx && deliveredIdx < rethrowIdx,
      "顺序必须为 interruptPending(最高) → turnDelivered(成功收口) → rethrow(真 fatal)"
    );
    const confirmedBlock = loopCatch.slice(deliveredIdx);
    assert.ok(confirmedBlock.includes("bridge_turn_complete_confirmed"), "turnDelivered 分支应发完成确认事件");
    assert.ok(confirmedBlock.includes("exitNote"), "confirmed 应带退出异常摘要（排障回溯用）");
    // 复位后不再吞：confirmed 分支之后才是 throw
    assert.ok(bridgeSrc.includes("else {\n      throw error;"), "真 fatal 仍必须 rethrow（main().catch stderr 出口）");
  });

  await test("A3 main().catch 对称收口：interruptPending 与 turnDelivered 双分流 + exit 0", () => {
    const mainCatch = bridgeSrc.slice(bridgeSrc.indexOf("main().catch"));
    assert.ok(mainCatch.includes("if (interruptPending)"), "打断迟到异常按取消收口（v3.49.4 修复②）");
    assert.ok(mainCatch.includes("if (turnDelivered)"), "finally 段迟到异常按完成收口（v3.49.5 对称）");
    const interruptIdx = mainCatch.indexOf("if (interruptPending)");
    const deliveredIdx = mainCatch.indexOf("if (turnDelivered)");
    const fatalIdx = mainCatch.indexOf("Agent SDK bridge failed:");
    assert.ok(
      interruptIdx < deliveredIdx && deliveredIdx < fatalIdx,
      "分流顺序：interruptPending → turnDelivered → 真 fatal stderr"
    );
    // 两个成功路径都必须在 stderr / exitCode=1 之前 return
    const deliveredSection = mainCatch.slice(deliveredIdx, fatalIdx);
    assert.ok(deliveredSection.includes("bridge_turn_complete_confirmed"), "main 迟到路径也应发 confirmed（与迭代 catch 同语义）");
    assert.ok(deliveredSection.includes("return;"), "成功收口必须 return，不得落入 stderr 路径");
    // 真 fatal 前缀保留（客户端 F3 classifyClaudeExitFailure 噪音分类依赖）
    assert.ok(mainCatch.includes("Agent SDK bridge failed:"), "真 fatal 的 stderr 前缀保留（客户端 F3 分类靠它）");
    assert.ok(mainCatch.includes("process.exitCode = 1"), "真 fatal 仍以 exit 1 退场");
  });

  await test("A4 turnDelivered 不跨轮泄漏语义（复位点全清单）", () => {
    // 防回归锚：如果未来出现第三处「turnDelivered = false;」之外的复位/置位点，计数即碎
    const setCount = (bridgeSrc.match(/turnDelivered = true;/g) || []).length;
    const resetCount = (bridgeSrc.match(/turnDelivered = false;/g) || []).length;
    assert.strictEqual(setCount, 1, `result 置位点应恰 1 处（实际 ${setCount}）`);
    assert.strictEqual(resetCount, 2, `复位声明+follow_up 复位点应恰 2 处（声明 + follow_up 段，实际 ${resetCount}）`);
    // follow_up 复位必须在 messages.push 成功路径内（push 失败=未开启新一轮，不得复位）
    const followUpBlock = bridgeSrc.slice(
      bridgeSrc.indexOf('value.type === "follow_up"'),
      bridgeSrc.indexOf('value.type === "close_input"')
    );
    const pushIdx = followUpBlock.indexOf("messages.push(userMessage(text");
    const resetIdx = followUpBlock.indexOf("turnDelivered = false;");
    assert.ok(pushIdx !== -1 && resetIdx !== -1 && pushIdx < resetIdx, "复位必须在「follow_up 被接受（push 成功）」路径内");
  });

  await test("A5 ssh.cjs confirmed 接线：handleEvents 挂日志可回溯（修复④同教训）", () => {
    assert.ok(sshSrc.includes('item.value.type === "bridge_turn_complete_confirmed"'), "ssh 侧应识别桥端完成确认事件");
    const handlerBlock = sshSrc.slice(
      sshSrc.indexOf('item.value.type === "bridge_turn_complete_confirmed"'),
      sshSrc.indexOf("const text = textFromEvent")
    );
    assert.ok(handlerBlock.includes("claude_bridge_turn_complete_confirmed"), "应挂 onLog 事件名（排障回溯）");
    assert.ok(handlerBlock.includes("exitNote"), "日志应带退出异常摘要");
    assert.ok(handlerBlock.includes("continue;"), "确认事件应 continue，不再落入兜底 extractor（未知事件被忽略的语义升级为显式接线）");
  });
}

/* ═══════════ B 组：源码锚 ═══════════ */

async function runAnchorTests() {
  await test("B1 桥端修复注释版本锚：v3.49.5 收口注释在案（turnDelivered 三处）", () => {
    assert.ok(bridgeSrc.includes("v3.49.5 群聊桥修复⑤"), "迭代 catch 的 turnDelivered 收口注释版本锚");
    assert.ok(bridgeSrc.includes("v3.49.5 群聊桥修复⑤配套"), "follow_up 复位注释版本锚");
    assert.ok(bridgeSrc.includes("v3.49.5 群聊桥修复⑤对称收口"), "main().catch 对称收口注释版本锚");
  });

  await test("B2 ssh.cjs 接线注释版本锚 + 既有桥事件面零位移", () => {
    assert.ok(sshSrc.includes("v3.49.5 群聊桥修复⑤"), "ssh 接线注释版本锚");
    // v3.49.4 既有桥事件处理面零位移（回归面；注：bridge_interrupt_closed 是桥端事件，
    // ssh 侧靠兜底 extractor 忽略+close(0) 收口，无显式分支——不在锚点清单）
    for (const anchor of ["bridge_ready", "bridge_follow_up_received", "bridge_follow_up_rejected", "bridge_interrupt_received", "bridge_permission_request", "bridge_query_force_closed"]) {
      assert.ok(sshSrc.includes(anchor), `既有桥事件 ${anchor} 处理面零位移`);
    }
    // v3.49.4 F3 分类器原样保留
    assert.ok(sshSrc.includes("function classifyClaudeExitFailure(stderrText)"), "F3 分类器保留");
    assert.ok(sshSrc.includes("return \"productive\";") && sshSrc.includes("return \"model-adapter-noise\";") && sshSrc.includes("return \"fatal\";"), "F3 三分类返回值保留");
  });

  await test("B3 桥端 v3.49.4 打断收口面零位移（回归面）", () => {
    assert.ok(bridgeSrc.includes("bridge_interrupt_closed"), "桥端打断收口事件保留");
    const mainCatch = bridgeSrc.slice(bridgeSrc.indexOf("main().catch"));
    assert.ok(mainCatch.includes("bridge_interrupt_closed"), "main 迟到异常的打断收口事件保留");
    assert.ok(bridgeSrc.includes("v3.49.4 群聊桥修复②"), "v3.49.4 收口注释保留");
  });
}

/* ═══════════ C 组：版本自洽 ═══════════ */

async function runVersionTests() {
  await test("C1 版本自洽：package.json ≥ 3.49.5", () => {
    const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(pkg.version);
    assert.ok(m, `版本号形态异常: ${pkg.version}`);
    const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])];
    assert.ok(a > 3 || (a === 3 && b > 49) || (a === 3 && b === 49 && c >= 5), `版本应 ≥3.49.5（实际 ${pkg.version}）`);
  });

  await test("C2 README badge 自洽：版本同 package.json + tests 文件数动态对账（21-1 D1 教训）", () => {
    assert.ok(readme.includes(`version-${pkg.version}`), `README 版本徽章应含 version-${pkg.version}`);
    const count = fs.readdirSync(ROOT).filter((f) => /^test-.*\.cjs$/.test(f)).length;
    assert.ok(readme.includes(`tests-${count}%20files`), `README tests 徽章应含 tests-${count}%20files（实际文件数 ${count}）`);
  });
}

/* ═══════════ 主流程 ═══════════ */

(async () => {
  await runBehaviorTests();
  await runAnchorTests();
  await runVersionTests();
  console.log(`\nv3.49.5 守门：通过 ${passed} / ${passed + failed}`);
  if (failed > 0) {
    console.error("失败清单：");
    for (const f of failures) console.error(`  ✗ ${f}`);
    process.exit(1);
  }
})();
