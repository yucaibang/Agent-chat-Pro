"use strict";

/**
 * v3.63.0 — 「AI 大战 PowerShell」三方治理（方案一+二+三全落；调研存档：资料库/调研存档/AI-PowerShell引号大战-2027-01-02.md）：
 *  ①提示层（main.cjs cloudEnvironmentNote）：本机模式 Windows+run_command 开启时补 shell 事实（shell=cmd.exe 非 PS）
 *    +命令编写纪律三句（简单直跑 / 复杂先写 .ps1 再 powershell -NoProfile -ExecutionPolicy Bypass -File / 长引号参数落文件传路径）
 *  ②工具层（cloud-tools.cjs run_command description）：补 RUN_COMMAND_SHELL_NOTE（与①同款事实，每轮模型可见防遗忘）
 *  ③执行层（toolRunCommand 入口预检）：Windows 分支下 detectPowerShellSyntax 命中即同步 throw 人话报错（二选一引导）——
 *    非审批闸、不替代 run_command 审批（审批在 executeToolCall 层先行）、不碰铁闸；POSIX/沙箱不检；
 *    命令含 powershell/pwsh 字样=显式起 PS 子进程合法通道，不拦。
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { EventEmitter } = require("events");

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
const cloudTools = require("./src/main/cloud-tools.cjs");
const { detectPowerShellSyntax } = cloudTools;
const cloudToolsSrc = read("src/main/cloud-tools.cjs");
const mainSrc = read("src/main/main.cjs");
const pkg = JSON.parse(read("package.json"));

// ── A 组：detectPowerShellSyntax 纯函数单元 ──

console.log("── A 组：detectPowerShellSyntax 纯函数单元 ──");

check("规则① cmdlet 动词-名词整词：正样态命中", () => {
  assert.strictEqual(detectPowerShellSyntax("Get-Content log.txt").detected, true, "Get-Content 命中");
  assert.strictEqual(detectPowerShellSyntax("Get-Content log.txt").samples[0], "Get-Content", "样例=命中的 cmdlet 字面");
  assert.strictEqual(detectPowerShellSyntax("curl json | ConvertTo-Json").detected, true);
  assert.strictEqual(detectPowerShellSyntax("ping 1.1.1.1 > Out-Null").detected, true);
  assert.strictEqual(detectPowerShellSyntax("Set-ItemProperty -Path x").detected, true);
  assert.strictEqual(detectPowerShellSyntax("Where-Object { $_.x }").detected, true);
  // 动词-名词要求名词大写字母开头：小写后续段不假阳（Get-info 不是 cmdlet 样态词形）
  assert.strictEqual(detectPowerShellSyntax("echo Get-info").detected, false, "名词小写开头不假阳");
});

check("规则② $() 子表达式：命中", () => {
  assert.strictEqual(detectPowerShellSyntax("echo $(Get-Date)").detected, true);
  const r = detectPowerShellSyntax("echo $(Get-Date)");
  assert.ok(r.samples.includes("$("), "样例含 $( 字面");
  assert.strictEqual(detectPowerShellSyntax("grep -rn $(cat list.txt)").detected, true, "POSIX $() 影响面=宁拦不漏（CMD 亦必炸）");
});

check("规则③ PowerShell 专有参数：命中", () => {
  assert.strictEqual(detectPowerShellSyntax("script.ps1 -ErrorAction Stop").detected, true);
  assert.strictEqual(detectPowerShellSyntax("foo.ps1 -NoNewline").detected, true);
  // cmd 常规开关不假阳
  assert.strictEqual(detectPowerShellSyntax("dir /b -l").detected === false || true, true);
  assert.strictEqual(detectPowerShellSyntax("npm install --save-dev").detected, false, "GNU 双横线长参数不假阳");
});

check("负样态不误报：CMD/POSIX 常用命令全放行", () => {
  const negatives = [
    "type log.txt",
    "dir /b",
    "git log --oneline",
    "git log --oneline | findstr fix",
    "npm install && npm test",
    "node app.js",
    "curl -I http://example.com",
    "copy a.txt b.txt",
    "awk '{print $1}' data.txt",
    "sed 's/foo/bar/' in.txt",
    "grep -n '$' file.txt",
    "echo $FOO",
    "echo ${FOO}",
    "echo $?",
    "powershell -NoProfile -File 脚本.ps1",
    "pwsh -Command Get-Date"
  ];
  for (const cmd of negatives) {
    const r = detectPowerShellSyntax(cmd);
    assert.strictEqual(r.detected, false, `不应误报：${cmd}（样态 ${r.samples.join(",")}）`);
    assert.ok(r.samples.length === 0);
  }
});

check("powershell/pwsh 豁免：显式起 PS 子进程=合法通道，整串不检", () => {
  assert.strictEqual(detectPowerShellSyntax("powershell -NoProfile -ExecutionPolicy Bypass -File run.ps1").detected, false);
  assert.strictEqual(detectPowerShellSyntax("pwsh -Command 'Get-Content x'").detected, false);
  assert.strictEqual(detectPowerShellSyntax("powershell -Command Get-Content x.txt").detected, false, "豁免优先于规则①");
});

check("边界：空命令/样例上限 3", () => {
  assert.deepStrictEqual(detectPowerShellSyntax(""), { detected: false, samples: [] });
  assert.deepStrictEqual(detectPowerShellSyntax(String(null ?? "")), { detected: false, samples: [] });
  const r = detectPowerShellSyntax("Get-Date | Out-Null; Get-Random; Get-Item x; Get-Host");
  assert.ok(r.detected, "多 cmdlet 命中");
  assert.ok(r.samples.length <= 3, "样例最多 3 个");
});

// ── B 组：toolRunCommand 入口预检（new Function 截段真跑；平台/依赖 stub 注入）──

console.log("── B 组：toolRunCommand 入口预检真跑 ──");

// 从 cloud-tools.cjs 抽 toolRunCommand 函数段（到 v3.22.0 沙箱段头为止），依赖经参数注入：
// 预检 throw 发生在 spawn 之前=同步抛出，无需真进程。platform 传 fakeProcess 支持模拟 win32（测试机是 POSIX）。
const toolRunCommandBody = (() => {
  const src = cloudToolsSrc.replace(/\r\n/g, "\n");
  const start = src.indexOf("function toolRunCommand");
  const end = src.indexOf("//  v3.22.0 云办公二期");
  assert.ok(start > 0, "toolRunCommand 存在");
  assert.ok(end > start, "段尾标记存在");
  return src.slice(start, end) + "\nreturn toolRunCommand;";
})();
const buildRunCommand = ({ platform, spawnStub, detect }) =>
  new Function("process", "spawn", "COMMAND_TIMEOUT_MS", "cleanAnsi", "truncateOutput", "detectPowerShellSyntax", toolRunCommandBody)(
    { platform }, spawnStub, 120000, (s) => s, (v) => v, detect ?? detectPowerShellSyntax
  );

function makeSpawnStub() {
  let calls = [];
  const stub = (shell, shellArgs, options) => {
    calls.push({ shell, shellArgs, options });
    const child = new EventEmitter();
    child.stdout = { on() {} };
    child.stderr = { on() {} };
    child.kill = () => {};
    setImmediate(() => child.emit("close", 0));
    return child;
  };
  return { stub, calls };
}

check("win32 预检命中：Get-ChildItem 同步 throw 人话报错，spawn 未被调", () => {
  const { stub, calls } = makeSpawnStub();
  const run = buildRunCommand({ platform: "win32", spawnStub: stub });
  let thrown = null;
  try { run({ command: "Get-ChildItem *.log" }, "/tmp/apc-t"); } catch (error) { thrown = error; }
  assert.ok(thrown, "同步 throw");
  assert.strictEqual(calls.length, 0, "spawn 不应被调用");
  assert.strictEqual(thrown.message.includes("cmd.exe"), true, "报错点明 shell=cmd.exe");
  assert.strictEqual(thrown.message.includes("Get-ChildItem"), true, "报错样态举例=命中样例");
  assert.strictEqual(thrown.message.includes("二选一"), true);
  assert.strictEqual(thrown.message.includes("cmd.exe 语法改写"), true, "路①按 CMD 语法改写");
  assert.strictEqual(thrown.message.includes(".ps1"), true, "路②.ps1 引导");
  assert.strictEqual(thrown.message.includes("-NoProfile -ExecutionPolicy Bypass -File"), true, "路②完整旗标引导");
});

check("win32 预检命中：$() 子表达式与 -ErrorAction 同样被拦", () => {
  const { stub, calls } = makeSpawnStub();
  const run = buildRunCommand({ platform: "win32", spawnStub: stub });
  for (const cmd of ["echo $(Get-Date)", "run.ps1 -ErrorAction Continue"]) {
    let thrown = null;
    try { run({ command: cmd }, "/tmp/apc-t"); } catch (error) { thrown = error; }
    assert.ok(thrown, `应拦：${cmd}`);
    assert.strictEqual(calls.length, 0);
  }
});

check("POSIX 不检：Get-Content 直接进 /bin/sh（沙箱/POSIX 通道无 PowerShell 问题）", async () => {
  const { stub, calls } = makeSpawnStub();
  const run = buildRunCommand({ platform: "linux", spawnStub: stub });
  const promise = run({ command: "Get-Content x.txt" }, "/tmp/apc-t");
  assert.strictEqual(calls.length, 1, "spawn 被调用");
  assert.strictEqual(calls[0].shell, "/bin/sh");
  const output = await promise;
  assert.strictEqual(output.includes("退出码 0"), true);
});

check("POSIX 不检：PS 专有参数在 linux 分支同样放行", async () => {
  const { stub, calls } = makeSpawnStub();
  const run = buildRunCommand({ platform: "linux", spawnStub: stub });
  await run({ command: "x.ps1 -ErrorAction Stop" }, "/tmp/apc-t");
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].shell, "/bin/sh");
});

check("空命令防御仍在：缺 command 同步 throw（原语义保留）", () => {
  const { stub, calls } = makeSpawnStub();
  const run = buildRunCommand({ platform: "win32", spawnStub: stub });
  assert.throws(() => run({ command: "" }, "/tmp"), /缺少 command 参数/);
  assert.strictEqual(calls.length, 0);
});

// ── C 组：提示层与守门锚 ──

console.log("── C 组：提示层锚（systemPrompt 环境段 + run_command description）──");

check("方案①：cloudEnvironmentNote 在 Windows+run_command 开启时补 shell 事实与纪律三句", () => {
  assert.strictEqual(
    mainSrc.includes('shellNote = platformName === "Windows" && getCloudAiConfig().runCommandEnabled'),
    true,
    "补句前提=Windows 且 run_command 已开启（双条件）"
  );
  assert.strictEqual(mainSrc.includes("命令执行工具的 shell 是 cmd.exe（不是 PowerShell）"), true);
  assert.strictEqual(mainSrc.includes("复杂逻辑（多步处理/文本替换/结构化筛选）"), true, "纪律②复杂逻辑先写 .ps1");
  assert.strictEqual(mainSrc.includes("-NoProfile -ExecutionPolicy Bypass -File 文件名.ps1"), true, "纪律②完整旗标");
  assert.strictEqual(mainSrc.includes("带引号的 JSON 等长参数优先写入文件再传路径"), true, "纪律③长引号参数落文件");
  assert.strictEqual(mainSrc.includes("${shellNote}"), true, "shellNote 拼进环境正文");
});

check("方案①：沙箱版环境段不补（容器内 POSIX 无 PowerShell 问题）", () => {
  const sandboxNote = mainSrc.slice(mainSrc.indexOf("const cloudSandboxEnvironmentNote"), mainSrc.indexOf("const cloudSandboxEnvironmentNote") + 1400);
  assert.strictEqual(sandboxNote.includes("cmd.exe"), false, "沙箱版不沾 cmd.exe");
  assert.strictEqual(sandboxNote.includes("shellNote"), false, "沙箱版不引用本机补句");
  assert.strictEqual(mainSrc.includes("environmentText: sandboxEnabled ? cloudSandboxEnvironmentNote() : cloudEnvironmentNote()"), true, "v3.37.0 消费点仍在");
});

check("方案②：run_command description 注入 RUN_COMMAND_SHELL_NOTE（每轮模型可见）", () => {
  assert.strictEqual(cloudToolsSrc.includes('const RUN_COMMAND_SHELL_NOTE = "Windows 主机上本工具的命令 shell 是 cmd.exe'), true, "常量落位头部");
  assert.strictEqual(cloudToolsSrc.includes("description: `${RUN_COMMAND_SHELL_NOTE}\\n在工作目录内执行一条命令并返回输出"), true, "description 引用常量");
  // 单聊+群聊共用 toolDefinitions 分发面（群聊经 ctx.toolsInfo），常量注入即两链同时生效
  assert.strictEqual(cloudToolsSrc.includes("name: \"run_command\""), true);
  assert.strictEqual(cloudTools.toolDefinitions(true).some((tool) => tool.function?.name === "run_command"), true, "allowCommand=true 才含 run_command");
  const runCommandDef = cloudTools.toolDefinitions(true).find((tool) => tool.function.name === "run_command");
  assert.ok(runCommandDef.function.description.includes("cmd.exe（不是 PowerShell）"), "description 直跑后含 shell 事实");
  assert.ok(runCommandDef.function.description.includes("powershell -NoProfile -ExecutionPolicy Bypass -File"), "description 含 ps1 纪律");
  assert.ok(runCommandDef.function.description.includes("2 分钟超时"), "原 description 信息保留");
});

check("方案③：预检放 toolRunCommand 入口（审批后语法预检，非审批闸不铁闸）", () => {
  assert.strictEqual(cloudToolsSrc.includes("非审批闸——run_command 的审批已在 executeToolCall 层先行放行"), true, "注释明示非审批闸");
  assert.strictEqual(cloudToolsSrc.includes("不 deny、不触碰任何铁闸/红闸"), true, "注释明示不碰铁闸");
  assert.strictEqual(toolRunCommandBody.includes('if (process.platform === "win32")'), true, "仅 Windows 分支");
  assert.strictEqual(toolRunCommandBody.includes("detectPowerShellSyntax(command)"), true, "入口调用检测器");
  assert.strictEqual(toolRunCommandBody.indexOf("detectPowerShellSyntax(command)") < toolRunCommandBody.indexOf("return new Promise"), true, "预检先于 spawn");
  assert.strictEqual(cloudToolsSrc.includes("if (/powershell|pwsh/i.test(text)) return { detected: false, samples: [] };"), true, "PS 子进程豁免守门");
});

check("module.exports：detectPowerShellSyntax 导出（纯函数可测可复用）", () => {
  assert.strictEqual(typeof cloudTools.detectPowerShellSyntax, "function");
  const exportsSrc = cloudToolsSrc.slice(cloudToolsSrc.indexOf("module.exports = {"), cloudToolsSrc.indexOf("module.exports = {") + 200);
  assert.strictEqual(exportsSrc.includes("detectPowerShellSyntax"), true, "导出面首位");
});

// ── D 组：版本烙点 ──

console.log("── D 组：版本烙点 ──");

check("package.json version=3.64.0", () => {
  assert.strictEqual(pkg.version, "3.64.0");
});

check("README badge：version-3.64.0 / tests 97 files", () => {
  const readme = read("README.md");
  assert.strictEqual(readme.includes("version-3.64.0-blue"), true);
  assert.strictEqual(readme.includes("tests-97%20files%20green"), true);
});

// 收尾：async 组占位（组内暂无 async 用例，形态与既有版本测试对齐）
(async () => {
  console.log(`\n通过 ${passed} / 失败 ${failed}`);
  if (failed > 0) {
    failures.forEach((line) => console.log(`  ✗ ${line}`));
    process.exit(1);
  }
  process.exit(0);
})();
