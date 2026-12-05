"use strict";

/**
 * v3.50.2 — v3.50.0 装机前自查轮（六缺陷修复守门）
 *
 * 背景：v3.50.0 大功能轮（内置工具四件套 + 技能自生长 + 防破解扩面）交付时未过自查轮，
 * 装机前深查实锤六处缺陷（A~F）。本轮逐件落码修复，此处逐件守门：
 *
 *  A（严重）main.cjs getSkillsDataDir() 全仓无定义——云端单聊每轮构建 systemPrompt 必炸
 *    ReferenceError（v3.50.1 只修了启动炸，一发云端消息立即踩雷）。修复改 schedulerSkillsDataDir()。
 *    守门缺口教训：TDZ 扫描器只查「声明前使用」，不查「完全未定义标识符」。本轮补形态锚。
 *  D（中）群聊成员 systemPrompt 拼 ASK_USER_HINT 却缺技能库段——判断词汇对群成员失明。
 *    修复 = groupSystemPrompt 第 6 参 skillsPrompt（文本由 main.cjs groupTools() 现取随 ctx 注入，
 *    函数保持纯拼接身份、四参旧调用形态兼容）；SAVE_SKILL_HINT 仍只进单聊（沉淀收口设计选择）。
 *  B（中高）renderer.js activated 通知回跳自动 sendMessage——fire 已自动执行过，点通知再发=双发。
 *    修复 = 切会话 + 输入框空则回填（不发送）+ 聚焦。
 *  F（低）fire 自动执行被 activeId 闸静默拦（sendMessage 静默 return 不抛错→catch 不触发），
 *    任务指令无声丢失。修复 = 正忙时放输入框+提示。
 *  C（中高）collectCandidateFiles 同步 readdirSync 递归无让出无上限——大工作区（node_modules
 *    数十万文件）冻结主进程全部窗口（v3.47.0 同步写冻结同型）。修复 = fs.promises.readdir 异步
 *    递归（每目录 await 让出）+ SEARCH_MAX_FILES=5000 上限 + truncated 注记。
 *  E（低中）createTask 重名检查在 validateTaskInput 截断之前——>60 字符任务名截断后可与既有
 *    任务撞名重复创建。修复 = dup 检查挪到 validate 之后、用截断后 task.name 比较。
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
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

async function awaitCheck(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✅ ${name}`);
  } catch (error) {
    failed += 1;
    failures.push(`${name}: ${error.message}`);
    console.log(`  ❌ ${name}: ${error.message}`);
  }
}

const cloudTools = require("./src/main/cloud-tools.cjs");
const schedulerModule = require("./src/main/task-scheduler.cjs");
const workgroup = require("./src/main/workgroup-chat.cjs");

const repoRoot = __dirname;
function sourceOf(rel) { return fs.readFileSync(path.join(repoRoot, rel), "utf8"); }
/** 滤掉 // 行注释后的源码（块注释不滤——锚都打在代码行形态上） */
function nonCommentLines(text) {
  return text.split("\n").filter((line) => !line.trim().startsWith("//")).join("\n");
}
/** 渲染层 handler 段提取：从 hookName 注册行起按花括号平衡截到收尾（防窗口过长误吞邻近段） */
function handlerBody(file, hookName) {
  const text = sourceOf(file);
  const start = text.indexOf(`${hookName}(async`);
  if (start < 0) throw new Error(`${hookName} 注册锚缺失`);
  const open = text.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === "{") depth += 1;
    else if (text[i] === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  throw new Error(`${hookName} handler 段未闭合`);
}

console.log("── ① Bug A：getSkillsDataDir 未定义标识符守门（单聊发消息必炸雷） ──");

check("A-1 main.cjs 注释行外 getSkillsDataDir 0 残留", () => {
  const code = nonCommentLines(sourceOf("src/main/main.cjs"));
  if (code.includes("getSkillsDataDir")) throw new Error("main.cjs 代码面仍有 getSkillsDataDir（全仓无定义，云端单聊发消息必炸 ReferenceError）");
});

check("A-2 调用形态锚：loadLibrary(schedulerSkillsDataDir()) ≥2 处（单聊链+群聊 groupTools）", () => {
  const code = nonCommentLines(sourceOf("src/main/main.cjs"));
  const count = (code.match(/loadLibrary\(schedulerSkillsDataDir\(\)\)/g) || []).length;
  assert.ok(count >= 2, `应 ≥2 处，实际 ${count}`);
});

check("A-3 schedulerSkillsDataDir 定义在场（动态读 settings.dataDirectory 口径）", () => {
  const code = nonCommentLines(sourceOf("src/main/main.cjs"));
  assert.ok(code.includes("function schedulerSkillsDataDir"), "定义在场");
});

console.log("── ② Bug D：群聊技能库段（判断词汇对群成员不再失明） ──");

check("D-1 groupSystemPrompt 第 6 参 + 调用点注入（源码锚）", () => {
  const code = nonCommentLines(sourceOf("src/main/workgroup-chat.cjs"));
  assert.ok(code.includes("function groupSystemPrompt(groupName, rosterNames, selfName, modeSystemPrompt, environmentText, skillsPrompt)"), "签名含第 6 参 skillsPrompt");
  assert.ok(code.includes('toolsInfo.skillsPrompt || ""'), "云端成员轮调用点注入");
});

check("D-2 main.cjs groupTools() 现取 skillsPrompt 随 ctx 注入（源码锚）", () => {
  const code = nonCommentLines(sourceOf("src/main/main.cjs"));
  assert.ok(code.includes("skillsPrompt: skillsLibrary.buildSkillsPrompt(skillsLibrary.loadLibrary(schedulerSkillsDataDir()))"), "groupTools() 注入在场");
});

check("D-3 行为真跑：四参旧调用兼容（缺省不拼）+ 六参注入拼接且排序在 mode 段之后", () => {
  const four = workgroup.groupSystemPrompt("评审组", ["Astra", "Nova"], "Astra", "");
  assert.ok(four.includes("@Astra") && four.includes("层级锁死 1 层"), "既有协作协议断言形态保持");
  const injected = "群聊判断词汇·用户长期约定示例段XQ7";
  const six = workgroup.groupSystemPrompt("评审组", ["Astra", "Nova"], "Astra", "模式段ABC", "", injected);
  assert.ok(!four.includes(injected), "四参缺省不拼技能段");
  assert.ok(six.includes(injected), "六参 skillsPrompt 拼入");
  assert.ok(six.indexOf("模式段ABC") < six.indexOf(injected), "技能段在 mode 段之后");
  assert.ok(six.includes("——多智能体协作协议"), "协作协议段仍在场");
});

console.log("── ③ Bug B + F：渲染层定时任务 handler（双发/吞指令） ──");

check("B-1 activated 通知回跳不再自动发送（切会话+空则回填+聚焦）", () => {
  const body = handlerBody("src/renderer/renderer.js", "onTaskSchedulerActivated");
  if (body.includes("sendMessage")) throw new Error("activated 回跳仍自动 sendMessage——与 fire 自动执行同一任务双发（v3.50.2 Bug B）");
  assert.ok(body.includes("!elements.prompt.value.trim()"), "输入框为空才回填");
  assert.ok(body.includes("focusPrompt()"), "回跳聚焦在场");
});

check("F-1 fire 自动执行 activeId 闸：正忙时回填输入框不静默丢", () => {
  const body = handlerBody("src/renderer/renderer.js", "onTaskSchedulerFired");
  assert.ok(body.includes("if (activeId) {"), "activeId 闸在场（sendMessage 静默 return 不抛错，闸前须拦截）");
  assert.ok(body.includes("指令已放入输入框，稍后发送"), "正忙回填语义锚");
  assert.ok(body.includes("await sendMessage"), "非忙路径自动执行保留");
});

console.log("── ④ Bug C：search_files 候选收集异步化 + 条目上限 ──");

check("C-0 形态锚：SEARCH_MAX_FILES 常量 + fs.promises.readdir 异步递归（同步版移除）", () => {
  const code = nonCommentLines(sourceOf("src/main/cloud-tools.cjs"));
  assert.ok(code.includes("const SEARCH_MAX_FILES = 5000;"), "上限常量在场");
  assert.ok(code.includes("await fs.promises.readdir(dir"), "每目录 await 让出主进程事件循环");
  if (code.includes("fs.readdirSync(dir, { withFileTypes: true })")) throw new Error("同步 readdirSync 递归仍在场（大工作区冻结主进程风险，v3.47.0 同型）");
});

check("E-1 行为真跑：61 字符名截断后撞既有 60 字符任务 → 拒绝", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "acp-502-e1-"));
  try {
    const longName = "每日报表汇总".repeat(10); // 6 字 × 10 = 60 字符
    const tasks = [{ id: "sk-x", name: longName, prompt: "例行汇报", mode: "every", intervalMinutes: 30, enabled: true, conversationId: "", createdAt: "2026-01-01T00:00:00.000Z", lastRunAt: null, nextRunAt: null }];
    let caught = null;
    try { schedulerModule.createTask(tasks, { name: longName + "尾差", prompt: "p", mode: "every", interval_minutes: 30, conversationId: "" }, tmp); }
    catch (error) { caught = error; }
    assert.ok(caught && /已存在同名任务/.test(caught.message), `截断撞名必须拒绝（实际：${caught ? caught.message : "未抛错，可重复创建=缺陷回归"}）`);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

check("E-2 行为真跑：不同名正常创建；落库名截 60；截断后再建同名被拒", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "acp-502-e2-"));
  try {
    const tasks = [];
    const name61 = "每".repeat(61);
    const result = schedulerModule.createTask(tasks, { name: name61, prompt: "p", mode: "every", interval_minutes: 5, conversationId: "" }, tmp);
    assert.ok(result.includes("已创建"), "创建成功");
    assert.strictEqual(tasks[0].name.length, 60, "落库名截 60");
    let caught = null;
    try { schedulerModule.createTask(tasks, { name: name61, prompt: "p2", mode: "daily", daily_time: "08:30", conversationId: "" }, tmp); }
    catch (error) { caught = error; }
    assert.ok(caught && /已存在同名任务/.test(caught.message), "同 61 字符名再建 → 截断撞既有 → 拒绝");
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

console.log("── ⑤ 版本与文档对账 ──");

check("V-1 package.json ≥ 3.50.2（v3.50.3 起按 test-v3-47-0 C1 先例放宽不写死——版本写死锚每轮滚更必牵动）", () => {
  const [major, minor, patch] = String(require("./package.json").version).split(".").map(Number);
  assert.ok(major > 3 || (major === 3 && (minor > 50 || (minor === 50 && patch >= 2))), `应 ≥3.50.2（实=${major}.${minor}.${patch}）`);
});

check("V-2 README 版本徽章 ≥3.50.2 且测试徽章随文件数滚动（77→78+）", () => {
  const readme = sourceOf("README.md");
  const versionMatch = readme.match(/version-(\d+\.\d+\.\d+)-blue/);
  assert.ok(versionMatch, "README 版本徽章应在档");
  const [major, minor, patch] = versionMatch[1].split(".").map(Number);
  assert.ok(major > 3 || (major === 3 && (minor > 50 || (minor === 50 && patch >= 2))), `版本徽章应 ≥3.50.2（实=${versionMatch[1]}）`);
  const testsMatch = readme.match(/tests-(\d+)%20files%20green/);
  assert.ok(testsMatch && Number(testsMatch[1]) >= 77, `测试徽章应 ≥77 files（实=${testsMatch ? testsMatch[1] : "缺失"}）`);
});

// 异步行为真跑（collectCandidateFiles 走 fs.promises）在尾部串行收口，同步 check 上面已逐项结算
const asyncTests = [
  ["C-1 行为真跑：目录树收集 + relPath 正斜杠 + 软链不追 + 小树不截断", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "acp-502-c1-"));
    try {
      fs.mkdirSync(path.join(tmp, "sub"), { recursive: true });
      fs.writeFileSync(path.join(tmp, "a.txt"), "needle\n");
      fs.writeFileSync(path.join(tmp, "sub", "b.md"), "needle\n");
      const { files, startAbs, truncated } = await cloudTools.collectCandidateFiles(tmp, ".", null);
      assert.strictEqual(truncated, false, "小树不截断");
      assert.deepStrictEqual(files.map((f) => f.relPath).sort(), ["a.txt", "sub/b.md"], "收集全文件（glob 过滤在外层）+ 正斜杠 relPath");
      assert.strictEqual(startAbs, path.resolve(tmp), "startAbs 绝对路径");
      try { fs.symlinkSync(tmp, path.join(tmp, "loopdir")); } catch { /* 平台不支持软链则跳过 */ }
      const r2 = await cloudTools.collectCandidateFiles(tmp, ".", null);
      assert.ok(r2.files.every((f) => !f.relPath.startsWith("loopdir")), "软链不追（防环+防越界）");
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }],
  ["C-2 行为真跑：单文件起点点名检索（起点文件直收，glob 不过滤）", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "acp-502-c2-"));
    try {
      fs.writeFileSync(path.join(tmp, "target.txt"), "needle\n");
      const { files, startAbs } = await cloudTools.collectCandidateFiles(tmp, "target.txt", null);
      assert.strictEqual(files.length, 1, "单文件起点收它本身");
      assert.strictEqual(files[0].relPath, "target.txt");
      assert.strictEqual(startAbs, path.resolve(tmp, "target.txt"), "startAbs=单文件绝对路径");
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }],
  ["C-3 行为真跑：5001 文件超上限截断（truncated=true 恰 5000 封顶）+ toolSearchFiles 尾部注记", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "acp-502-c3-"));
    try {
      fs.mkdirSync(path.join(tmp, "bulk"), { recursive: true });
      for (let i = 0; i < 5001; i += 1) fs.writeFileSync(path.join(tmp, "bulk", `f${i}.txt`), "x");
      const { files, truncated } = await cloudTools.collectCandidateFiles(tmp, ".", null);
      assert.strictEqual(truncated, true, "超限截断态产出");
      assert.strictEqual(files.length, cloudTools.SEARCH_MAX_FILES, `收集恰在 ${cloudTools.SEARCH_MAX_FILES} 封顶（不再无限吞）`);
      // 端到端：走 executeToolCall 分发（toolSearchFiles 不单独导出）
      const result = await cloudTools.executeToolCall({ name: "search_files", arguments: { pattern: "x", max_results: 5 } }, { workdir: tmp, allowCommand: false });
      assert.ok(result.includes("目录扫描已达候选上限"), "截断注记在场（防用户误判全量已检）");
      assert.ok(result.includes("命中已达上限"), "maxResults 注记在场");
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }]
];

console.log("── ⑥ Bug C：异步行为真跑（collectCandidateFiles） ──");

(process.argv[1] === __filename ? (async () => {
  for (const [name, fn] of asyncTests) await awaitCheck(name, fn);
  console.log(`\n通过 ${passed} / 失败 ${failed}`);
  if (failed > 0) {
    failures.forEach((line) => console.log(`  ✗ ${line}`));
    process.exit(1);
  }
  process.exit(0);
})() : undefined);
