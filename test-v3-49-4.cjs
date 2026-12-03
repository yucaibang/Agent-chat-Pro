"use strict";

/**
 * v3.49.4 守门：群聊 Agent SDK 桥「先报错后输出 / 思考工具不显示」修复波次
 * （用户 2026-12-03 报障轮：「我求你了能不能给我修完整，而且它有概率能活过来输出对话，
 *   但是它在输出之前就是报错，然后到后面才正常突然输出，而且也不会正常的显示
 *   思考过程和工具栏等等之类的」）
 *
 *   实证链（99 NAS 本地对照 + LISA-PC 日志四条 claude_command_close）：
 *   ① CLI 2.1.309 收到 interrupt 后退出码恒为 1；SDK 0.3.x getProcessExitError 无法区分
 *      「打断」与「真崩」，把迭代流抛 fatal「Claude Code process exited with code 1」，
 *      stderr 附全程累积的 [claude-code:unrecognized_model]（generate_session_title 的
 *      haiku 路径 / sdk 路径的 [1m] 标记）——老桥 main().catch → exit 1 → UI 大段英文报错。
 *      老桥对照（形态3：interrupt 后 immediate EOF）EXIT=1 逐字复现；新桥 EXIT=0。
 *   ② executeBridge 的 start JSON 手写形态丢掉 modelConfig/thinkingLevel/maxTokens/
 *      systemPrompt——mode-params 的 buildBridgeStartWithMode 自 v3.24 上线以来从未进入
 *      bridge 通道，桥端 sanitizeModelName + modelOverrides（Claude 内部 ID→用户模型）
 *      是沉睡代码；标题生成直撞 ollama 报 unrecognized_model。
 *   ③ close(1) 一律把 stderr 全文 friendlyClaudeLaunchError → 群聊失败气泡轰炸；
 *      而实测四条致命 close 全部 cancelled=true（打断收尾）rcv=0。
 *   ④ 主进程 onThinking 无 work_status_signal 日志（onDelta/onToolEvent 均有）——
 *      排障「思考过程不显示」时事件是否到达完全无从回溯。
 *
 *   修复映射：
 *   F1 ssh.cjs executeBridge start 经 buildBridgeStartWithMode（automatic/claudePath/
 *      workingDirectory 用 config 原值覆盖保行为）
 *   F2 agent-sdk-bridge.mjs 打断收口：catch(interruptPending) → bridge_interrupt_closed
 *      + exit 0；main().catch 同旗收口不写 bridge failed
 *   F3 ssh.cjs 双 close handler 退场分类收口 classifyClaudeExitFailure（productive 按完成
 *      收口 / model-adapter-noise 中文短提示 / fatal 走原 friendly 路径）
 *   F4 main.cjs onThinking 首增量补 work_status_signal 日志（thinking 事件可回溯）
 *
 * A 组行为级（buildBridgeStartWithMode 真跑 + protocol 提取器真跑 + bridge 源结构断言）
 * B 组源码锚（F1 接线锚 / F3 三分支锚 / F2 收口锚 / F4 日志锚——按 v3.49.2 教训锚引号形态）
 * C 组版本自洽（≥3.49.4 + badge 双向自洽 + tests 文件数动态对账——21-1 D1 教训）
 */

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const ROOT = __dirname;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const sshSrc = read("src/main/ssh.cjs");
const bridgeSrc = read("src/bridge/agent-sdk-bridge.mjs");
const mainSrc = read("src/main/main.cjs");
const protocolSrc = read("src/main/protocol.cjs");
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
  const { buildBridgeStartWithMode } = require("./src/main/modes/mode-params.cjs");

  await test("A1 buildBridgeStartWithMode 产出完整桥 start 消息（F1 桥端消费面）", () => {
    const msg = buildBridgeStartWithMode("regular", "你好", "abc-123", {
      skipPermissions: true,
      workingDirectory: "/data",
      wakeName: "claude"
    });
    assert.strictEqual(msg.type, "start");
    assert.strictEqual(msg.prompt, "你好");
    assert.strictEqual(msg.sessionId, "abc-123");
    assert.ok("modelConfig" in msg, "start 必须携带 modelConfig（空对象也带——桥端判 model 才注 overrides）");
    assert.ok("modelConfig" in msg && typeof msg.modelConfig === "object");
    assert.ok("thinkingLevel" in msg, "start 必须携带 thinkingLevel（桥端白名单注入 SDK）");
    assert.ok("maxTokens" in msg, "start 必须携带 maxTokens（桥端注入 SDK options.maxTokens）");
    assert.ok("systemPrompt" in msg, "start 必须携带 systemPrompt（桥端注入 SDK options.systemPrompt）");
    assert.ok("hallucinationControl" in msg && "energyPriority" in msg, "hallucinationControl/energyPriority 必须随行");
  });

  await test("A2 内置 regular 模式 modelConfig 为空对象——不得携带默认模型名覆盖 NAS env 模型", () => {
    const msg = buildBridgeStartWithMode("regular", "p", "", { wakeName: "claude" });
    assert.deepStrictEqual(msg.modelConfig, {}, "内置模式 modelConfig 应为 {}（99 settings env 的 glm 模型不被覆盖——2026-12-03 排障结论）");
    assert.strictEqual(msg.modelConfig.model, undefined, "不得默认携带 model 字段");
  });

  await test("A3 modelConfig.model [1m] 后缀在 builder 内被清理（sanitizeModelName 接线）", () => {
    const modeSrc = read("src/main/modes/mode-params.cjs");
    assert.ok(modeSrc.includes("sanitizeModelName"), "mode-params 应有 sanitizeModelName");
    assert.ok(modeSrc.includes("modelConfig.model = sanitizeModelName(modelConfig.model)"), "builder 应对 modelConfig.model 清理后缀——桥端 unrecognized_model 第一道闸");
  });

  await test("A4 protocol textFromEvent/thinkingFromEvent 双格式提取（思考流显示链）", () => {
    delete require.cache[require.resolve("./src/main/protocol.cjs")];
    const { textFromEvent, thinkingFromEvent } = require("./src/main/protocol.cjs");
    // stream_event 包装帧（SDK includePartialMessages 形态）
    assert.strictEqual(textFromEvent({ type: "stream_event", event: { delta: { type: "text_delta", text: "正文" } } }), "正文");
    assert.strictEqual(thinkingFromEvent({ type: "stream_event", event: { delta: { type: "thinking_delta", thinking: "思考" } } }), "思考");
    // content_block_delta 直出帧
    assert.strictEqual(textFromEvent({ type: "content_block_delta", delta: { type: "text_delta", text: "直出" } }), "直出");
    assert.strictEqual(thinkingFromEvent({ type: "content_block_delta", delta: { type: "thinking_delta", thinking: "直出思考" } }), "直出思考");
    // 非 delta 帧零提取
    assert.strictEqual(textFromEvent({ type: "assistant", message: { content: [{ type: "text", text: "x" }] } }), "");
    assert.strictEqual(thinkingFromEvent({ type: "result" }), "");
  });

  await test("A5 bridge 模板打断收口结构性验证（interruptPending 双点位 + exit 0 语义）", () => {
    assert.ok(bridgeSrc.includes("catch (error) {"), "for-await 应有 catch（打断收口）");
    // 收口点位 1：for-await catch
    const loopCatch = bridgeSrc.slice(bridgeSrc.indexOf("for await (const message of activeQuery)"), bridgeSrc.indexOf("} finally {"));
    assert.ok(loopCatch.includes("interruptPending"), "for-await catch 应按 interruptPending 分流");
    assert.ok(loopCatch.includes("bridge_interrupt_closed"), "应发 bridge_interrupt_closed（客户端取消语义收尾）");
    // 收口点位 2：main().catch 迟到异常
    const mainCatch = bridgeSrc.slice(bridgeSrc.indexOf("main().catch"));
    assert.ok(mainCatch.includes("interruptPending"), "main().catch 应同样按 interruptPending 收口");
    assert.ok(mainCatch.indexOf("process.exitCode = 1") > mainCatch.indexOf("if (interruptPending)"), "interruptPending 分流应在 exitCode=1 之前（打断不走 fatal 退出码）");
    // 错误消息仍保留
    assert.ok(bridgeSrc.includes("Agent SDK bridge failed:"), "真 fatal 的 stderr 前缀保留（客户端 F3 分类靠它）");
  });
}

/* ═══════════ B 组：源码锚 ═══════════ */

async function runAnchorTests() {
  await test("B1 F1 锚：executeBridge start 经 buildBridgeStartWithMode（旧手写形态删除）", () => {
    assert.ok(sshSrc.includes("const startMessage = buildBridgeStartWithMode(config.workModeId || \"regular\", startPrompt, sessionId, config);"), "executeBridge 应经 buildBridgeStartWithMode 构建 start 消息");
    const execBridge = sshSrc.slice(sshSrc.indexOf("function executeBridge()"));
    assert.ok(!execBridge.includes("type: \"start\",\n            prompt:"), "旧手写 start JSON 形态应已删除");
    assert.ok(execBridge.includes("startMessage.automatic = Boolean(config.skipPermissions);"), "automatic 用 config 原值覆盖（权限审批形态不变）");
    assert.ok(execBridge.includes("startMessage.claudePath = resolvedClaude;"), "claudePath 用 resolvedClaude 覆盖");
    assert.ok(execBridge.includes("startMessage.workingDirectory = config.workingDirectory || home;"), "workingDirectory 沿用 config||home 原行为");
  });

  await test("B2 F3 锚：双 close handler 退场分类收口三分支", () => {
    assert.ok(sshSrc.includes("function classifyClaudeExitFailure(stderrText)"), "分类函数在册");
    const fn = sshSrc.slice(sshSrc.indexOf("function classifyClaudeExitFailure"), sshSrc.indexOf("const MODEL_ADAPTER_NOISE_HINT"));
    assert.ok(fn.includes('responseText || tools.size || nextSessionId'), "productive 判定=正文/工具/会话任一存在");
    assert.ok(/unrecognized_model\|generate_session_title/.test(fn), "noise 判定正则在册（双噪音源）");
    const count = (sshSrc.match(/classifyClaudeExitFailure\(stderrText\)/g) || []).length;
    assert.strictEqual(count, 3, `定义(签名行) + executeDirect/executeBridge 双 close 接线，共 3 处（实际 ${count} 处）`);
    assert.strictEqual((sshSrc.match(/claude_exit_noisy_but_productive/g) || []).length, 2, "productive 收口日志双点位");
    assert.strictEqual((sshSrc.match(/MODEL_ADAPTER_NOISE_HINT/g) || []).length, 3, "noise 中文提示=定义+双引用（executeDirect/executeBridge）");
    assert.ok(sshSrc.includes("可直接重发消息"), "noise 提示含中文行动指引（替代 stderr stack 轰炸）");
  });

  await test("B3 F2 锚：ssh 侧 bridge_interrupt_received close 流保持 + 桥模板 v3.49.4 注释版本锚", () => {
    assert.ok(sshSrc.includes("bridge_interrupt_received"), "ssh 侧 interrupt ack 处理保留");
    // 桥模板 F2 注释锚（部署到 NAS 的文件与 repo 同源，防混淆器/手工改丢收口）
    assert.ok(bridgeSrc.includes("v3.49.4 群聊桥修复②"), "桥端打断收口注释版本锚");
    assert.ok(sshSrc.includes("v3.49.4 群聊桥修复①"), "ssh 端 start 构建注释版本锚");
    assert.ok(sshSrc.includes("v3.49.4 群聊桥修复③"), "ssh 端退场分类注释版本锚");
    assert.ok(mainSrc.includes("v3.49.4 群聊桥修复④"), "主进程 thinking 日志注释版本锚");
  });

  await test("B4 F4 锚：onThinking 首 delta 日志落地（thinking 事件可回溯）", () => {
    const onThinking = mainSrc.slice(mainSrc.indexOf("onThinking: (text) => {"), mainSrc.indexOf("onUploadProgress:"));
    assert.ok(onThinking.includes('eventType: "thinking"'), "首增量应写 work_status_signal thinking 日志");
    assert.ok(onThinking.includes("!streamedTurnThinking && text"), "只记首增量（避免每 token 刷日志）");
    assert.ok(onThinking.includes("sendWorkStatusSignal(event.sender, \"chat:event\", { id, type: \"thinking\", text"), "UI 外发通道保留");
  });
}

/* ═══════════ C 组：版本自洽 ═══════════ */

async function runVersionTests() {
  await test("C1 版本自洽：package.json ≥ 3.49.4", () => {
    const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(pkg.version);
    assert.ok(m, `版本号形态异常: ${pkg.version}`);
    const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])];
    assert.ok(a > 3 || (a === 3 && b > 49) || (a === 3 && b === 49 && c >= 4), `版本应 ≥3.49.4（实际 ${pkg.version}）`);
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
  console.log(`\nv3.49.4 守门：通过 ${passed} / ${passed + failed}`);
  if (failed > 0) {
    console.error("失败清单：");
    for (const f of failures) console.error(`  ✗ ${f}`);
    process.exit(1);
  }
})();
