"use strict";

/**
 * v3.49.3 守门：SSH/本机 claude CLI 命令行 --max-tokens 不透传（用户 2026-12-03 报障轮）
 *
 *   报障：连接 192.168.0.111（111 NAS Claude）SSH 模式报
 *     Error invoking remote method 'chat:send': Error: error: unknown option '--max-tokens'
 *   复现：claude --max-tokens 100 doctor → error（111=2.1.288、99=2.1.309，官方 CLI 均无此选项）
 *   根因：mode-params.cjs 两处 CLI builder（buildCommandWithMode SSH 直连 -p one-shot /
 *     buildLocalArgsWithMode 本机 spawn）把 mode.maxTokens（内置默认 8192/16384/4096 恒有值）
 *     拼成 `--max-tokens N` 上命令行 → claude CLI 直接拒绝。.99 有 Agent SDK bridge 不经此路
 *     才一直没炸；.111 无 bridge 走 direct-cli 兜底 → 新会话首聊必炸。
 *
 *   修复：两处 CLI builder 的 --max-tokens 拼装移除（注释在案）；mode.maxTokens 数据本体
 *     保留不清理——合法消费面=云端 API 请求体（cloud-chat buildChatBody/buildAnthropicBody
 *     max_tokens）+ Bridge（agent-sdk-bridge options.maxTokens=Number(start.maxTokens)）。
 *   顺修①（同路相邻 bug）：THINKING_MAP 值带空格，此前 push 成单个数组元素 → shellQuote
 *     后一个 argv → 虚构 unknown option——拆「flag + 档位」两参数传递（SSH shell 引号与
 *     本机 spawn 数组两链同修）。
 *   顺修②（升级波次，同版号新 commit 重发沿 v3.25.1 先例）：官方 claude CLI 根本没有
 *     --thinking-level（2.1.288/2.1.309 两端 doctor 实测均 unknown option——P5 时代引入即
 *     无效，被 .99 bridge 通道与本 bug 先炸掩盖至今）→ THINKING_MAP 四挡换值
 *     --effort <low|medium|high>（现行 CLI 思考控制点；doctor 实测合法值
 *     low/medium/high/xhigh/max，非法值仅 Warning 降级默认，minimal 挡不存在），
 *     eco 落最低合法挡 low，v3.49.0 真实省语义保留。
 *
 * A 组行为级（electron mock + 真跑两个 builder + 数据本体保留面）
 * B 组源码锚（CLI 0 残留调用形态锚 + 合法消费面在册锚——按 v3.49.2 教训锚引号形态）
 * C 组版本自洽（≥3.49.3 + badge 双向自洽 + tests 文件数动态对账——21-1 D1 教训）
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const Module = require("module");

const ROOT = __dirname;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const modeParamsSrc = read("src/main/modes/mode-params.cjs");
const cloudChatSrc = read("src/main/cloud-chat.cjs");
const bridgeSrc = read("src/bridge/agent-sdk-bridge.mjs");
const managerSrc = read("src/main/modes/mode-manager.cjs");
const sshSrc = read("src/main/ssh.cjs");
const localSrc = read("src/main/local.cjs");
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const readme = read("README.md");
const defaultsSrc = read("src/main/modes/mode-defaults.cjs");

let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
  return Promise.resolve().then(fn)
    .then(() => { passed++; console.log(`  ✓ ${name}`); })
    .catch((error) => { failed++; failures.push(`${name}: ${error.message}`); console.log(`  ✗ ${name}: ${error.message}`); });
}

/* ═══════════ A 组：行为级真跑（electron mock + 临时目录） ═══════════ */

async function runBehaviorTests() {
  let mp;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-maxtok-49-3-"));

  await test("A1 真跑：SSH 直连 builder 不再拼 --max-tokens（automatic 模式默认值恒在）", () => {
    const originalLoad = Module._load;
    Module._load = function intercepted(request, parent, isMain) {
      if (request === "electron") return { app: { getPath: () => dir } };
      return originalLoad.call(this, request, parent, isMain);
    };
    try {
      mp = require(path.join(ROOT, "src/main/modes/mode-params.cjs"));
    } finally { Module._load = originalLoad; }

    const cmd = mp.buildCommandWithMode("automatic", "你好", null, {});
    assert.ok(typeof cmd === "string" && cmd.length > 0, "buildCommandWithMode 应返回命令字符串");
    assert.ok(cmd.includes("-p"), "直连 one-shot 形态在册（-p）");
    assert.ok(cmd.includes("'--output-format' 'stream-json'"), "流式输出形态在册（逐参单引号形态）");
    assert.ok(cmd.includes("'--permission-mode' 'bypassPermissions'"), "权限形参在册");
    assert.ok(!cmd.includes("--max-tokens"), `直连命令行不得再含 --max-tokens（实际：${cmd}）`);
  });

  await test("A2 真跑：本机 spawn builder 不再拼 --max-tokens + 续接形式不受影响", () => {
    const args = mp.buildLocalArgsWithMode("automatic", null, {});
    assert.ok(Array.isArray(args), "buildLocalArgsWithMode 应返回 argv 数组");
    assert.ok(!args.includes("--max-tokens"), `本机 argv 不得含 --max-tokens（实际：${JSON.stringify(args)}）`);
    assert.ok(!args.some((a) => typeof a === "string" && a.startsWith("--max-tokens=")), "本机 argv 等值形态同样不得透传");

    const resumed = mp.buildCommandWithMode("regular", "继续", "session-abc123", {});
    assert.ok(resumed.includes("'--resume' 'session-abc123'"), "会话续接形态不受影响（逐参单引号形态）");
    assert.ok(!resumed.includes("--max-tokens"), "带续接时同样不透传");
  });

  await test("A3 数据本体保留面：mode.maxTokens 字段不被清除（云端/Bridge 消费面依赖）", () => {
    const resolved = mp.resolveMode("automatic", {});
    assert.strictEqual(resolved.maxTokens, 8192, "automatic 内置默认 maxTokens=8192 数据本体保留（mode-defaults）");
    const regular = mp.resolveMode("regular", {});
    assert.ok(regular.maxTokens === 16384 || typeof regular.maxTokens === "number", "regular maxTokens 数值在册");
    assert.ok(managerSrc.includes("maxTokens: validateMaxTokens(mode.maxTokens)"),
      "mode-manager 校验链保留（数据本体不动）");
  });

  await test("A4 顺修：thinking 挡位=--effort 两 argv（flag+档位），--thinking-level 绝迹", () => {
    const cmd = mp.buildCommandWithMode("regular", "你好", null, {});
    assert.ok(cmd.includes("'--effort' 'medium'"),
      `直连命令行挡位应为 '--effort' 'medium' 两个单引号参数（实际：${cmd.slice(0, 240)}）`);
    assert.ok(!cmd.includes("--thinking-level"),
      "官方 CLI 无 --thinking-level（2.1.288/2.1.309 doctor 实测），命令行不得再透传旧挡位 flag");

    const args = mp.buildLocalArgsWithMode("regular", null, {});
    const at = args.indexOf("--effort");
    assert.ok(at >= 0 && args[at + 1] === "medium",
      `本机 spawn 挡位应为相邻两元素 --effort/medium（实际：${JSON.stringify(args.slice(Math.max(0, at - 1), at + 3))}）`);
    assert.ok(!args.includes("--thinking-level medium") && !args.includes("--thinking-level"),
      "本机 argv 不得再含任何 --thinking-level 形态（整串/拆分均绝迹）");
  });

  fs.rmSync(dir, { recursive: true, force: true });
}

/* ═══════════ B 组：源码锚 ═══════════ */

async function runAnchorTests() {
  await test("B1 mode-params 0 残留：两处 CLI builder 均无 --max-tokens 拼装（引号调用形态锚）", () => {
    assert.ok(!modeParamsSrc.includes(`args.push("--max-tokens"`),
      'mode-params.cjs 不得再出现 args.push("--max-tokens"…');
    assert.ok(!modeParamsSrc.includes(`push("--max-tokens"`),
      'mode-params.cjs 不得再出现任何 push("--max-tokens" 变体形态');
  });

  await test("B2 修复注释在案（两处 builder 同源说明）", () => {
    const hits = modeParamsSrc.split("不透传 CLI（v3.49.3）").length - 1;
    assert.ok(hits >= 2, `两处 builder 注释应同源在案（实际 ${hits} 处）`);
    const splitHits = modeParamsSrc.split("拆成「flag + 档位」两个参数传递").length - 1;
    assert.ok(splitHits === 2, `thinking 拆分注释应恰两处（实际 ${splitHits} 处）`);
  });

  await test("B3 云端 API 请求体合法消费面保留（不误伤）", () => {
    assert.ok(cloudChatSrc.includes("max_tokens: options.maxTokens || 8192"),
      "cloud-chat buildChatBody max_tokens 在册");
    assert.ok(cloudChatSrc.includes("maxTokens: config.maxTokens"),
      "cloud-chat 调用方透传 maxTokens 在册");
  });

  await test("B4 Bridge（Agent SDK）合法消费面保留（不误伤）", () => {
    assert.ok(bridgeSrc.includes("options.maxTokens = Number(start.maxTokens)"),
      "agent-sdk-bridge options.maxTokens 消费在册");
  });

  await test("B5 消费方接线未动（ssh 直连/local spawn 仍走两个 builder）", () => {
    assert.ok(sshSrc.includes("buildCommandWithMode(config.workModeId || \"regular\", directPrompt, sessionId, config)"),
      "ssh.cjs direct-cli 分支接线在册");
    assert.ok(localSrc.includes("buildLocalArgsWithMode(config.workModeId || \"regular\""),
      "local.cjs 本机 spawn 接线在册");
  });

  await test("B6 THINKING_MAP 换值 --effort（赋值形态锚 + 旧值赋值形态 0 残留）", () => {
    assert.ok(defaultsSrc.includes('eco: "--effort low"'), "eco=--effort low（最低合法挡，v3.49.0 真实省语义保留）");
    assert.ok(defaultsSrc.includes('low: "--effort low"'), "low=--effort low");
    assert.ok(defaultsSrc.includes('medium: "--effort medium"'), "medium=--effort medium");
    assert.ok(defaultsSrc.includes('high: "--effort high"'), "high=--effort high");
    assert.ok(!defaultsSrc.includes('eco: "--thinking-level'), "旧值赋值形态 0 残留（eco）");
    assert.ok(!defaultsSrc.includes('medium: "--thinking-level'), "旧值赋值形态 0 残留（medium）");
    assert.ok(defaultsSrc.includes("--effort <level>"), "换挡声明注释在案（现行 CLI 思考控制点）");
  });
}

/* ═══════════ C 组：版本自洽（滚动式） ═══════════ */

function semverGe(a, b) {
  const pa = String(a).split(".").map(Number);
  const pb = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) > (pb[i] || 0)) return true;
    if ((pa[i] || 0) < (pb[i] || 0)) return false;
  }
  return true;
}

async function runVersionTests() {
  await test("C1 版本 ≥3.49.3（本代起锚）", () => {
    assert.ok(semverGe(pkg.version, "3.49.3"), `package.json version=${pkg.version} 应 ≥3.49.3`);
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
  console.log(`\nv3.49.3 守门：通过 ${passed} / ${passed + failed}`);
  if (failed > 0) {
    console.error("失败清单：");
    for (const f of failures) console.error(`  ✗ ${f}`);
    process.exit(1);
  }
})();
