"use strict";

/**
 * v3.50.0 — 内置工具集四件套 + 技能自生长 + 防破解扩面
 *
 * 覆盖面：
 *  ① cloud-tools 四件套：search_files（本机分支真文件）、web_search 源注册表、
 *     http_request（本地 http 服务器真请求）、schedule_task dispatch（注入执行器）
 *  ② task-scheduler：parseDailyTime / computeNextRunAt（every+daily+禁用）/ tick 到点 /
 *     validateTaskInput 错误面 / manageTasks list·delete·toggle / startScheduler「错过不补」
 *  ③ skills-library：三层 save/load/重名拒/容量护栏/delete/buildSkillsPrompt 注入段
 *  ④ 守门：混淆清单覆盖全部主进程 .cjs（除豁免集）；BYTECODE 派生集=medium 全量-豁免；
 *     toolDefinitions 11 工具；SAVE_SKILL_HINT 在场
 */

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

let passed = 0;
let failed = 0;
const failures = [];

function check(name, fn) {
  try {
    const result = fn();
    if (result instanceof Promise) throw new Error("check() 不支持异步，请改用 awaitCheck");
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
const skillsLibrary = require("./src/main/skills-library.cjs");

console.log("── ① cloud-tools 四件套 ──");

check("toolDefinitions 共 18 个（四件套+二期两件+knowledge_search+run_command+rename_conversation+v3.60.0 任务树两件+v3.64.0 edit_file）", () => {
  const names = cloudTools.toolDefinitions(true).map((tool) => tool.function.name);
  assert.deepStrictEqual(names, [
    "ask_user", "rename_conversation", "spawn_agent", "task_tree_start", "task_node_status",
    "read_file", "write_file", "edit_file", "list_directory", "web_fetch",
    "search_files", "web_search", "http_request", "schedule_task",
    "image_process", "browser_control", "knowledge_search", "run_command"
  ]);
});

check("toAnthropicTools 对四件套转换保真", () => {
  const anthropic = cloudTools.toAnthropicTools(cloudTools.toolDefinitions(false));
  const names = anthropic.map((tool) => tool.name);
  for (const expected of ["search_files", "web_search", "http_request", "schedule_task"]) {
    if (!names.includes(expected)) throw new Error(`缺 ${expected}`);
  }
  const search = anthropic.find((tool) => tool.name === "search_files");
  assert(search.input_schema.required.includes("pattern"));
});

check("SAVE_SKILL_HINT 约定在场且含三型与抑制语", () => {
  const hint = cloudTools.SAVE_SKILL_HINT;
  if (!hint.includes("save_skill")) throw new Error("缺 save_skill 标记");
  if (!hint.includes("skill") || !hint.includes("shortcut") || !hint.includes("preference")) throw new Error("缺三型定义");
  if (!hint.includes("至多建议一次")) throw new Error("缺抑制策略");
});

check("SEARCH_SOURCES 首源 bing-html（99 实测国内可达）+duckduckgo 备选+真样 parse", () => {
  const sources = cloudTools.SEARCH_SOURCES;
  if (sources[0].id !== "bing-html") throw new Error(`首源应为 bing-html（国内可达默认），实际 ${sources[0].id}`);
  if (sources[1].id !== "duckduckgo-html") throw new Error("duckduckgo 应保留为备选第二源");
  const sample = '<li class="b_algo" data-id><h2><a href="https://example.com/a">飞牛 fnOS</a></h2><p>第一个摘要</p></li>'
    + '<li class="b_algo"><h2><a href="https://example.com/b">第二条</a></h2><p>第二个摘要</p></li>';
  const parsed = sources[0].parse(sample).filter((item) => item.url && item.title);
  if (parsed.length !== 2 || parsed[0].title !== "飞牛 fnOS" || parsed[0].url !== "https://example.com/a") throw new Error("bing parse 断言失败");
  if (parsed[0].snippet !== "第一个摘要") throw new Error("bing 摘要缺失");
});

check("fetchSearchSource 重定向跟随在库（Node 原生不跟随的手动防线）", () => {
  const src = require("fs").readFileSync("./src/main/cloud-tools.cjs", "utf8");
  if (!src.includes("function fetchSearchSource")) throw new Error("fetchSearchSource 抽函数缺");
  for (const code of [301, 302, 303, 307, 308]) {
    if (!src.includes(`${code},`) && !src.includes(`${code}]`)) throw new Error(`缺重定向状态码 ${code}（fetchSearchSource 数组内）`);
  }
});

check("globToRegExp：*.js / **/*.md / ? 单字符", () => {
  assert(cloudTools.globToRegExp("*.js").test("a.js"));
  assert(!cloudTools.globToRegExp("*.js").test("dir/x/a.js"));
  assert(cloudTools.globToRegExp("**/*.md").test("a/b/c.md"));
  assert(cloudTools.globToRegExp("**/*.md").test("c.md"));
  assert(cloudTools.globToRegExp("file-?.txt").test("file-1.txt"));
  assert(!cloudTools.globToRegExp("file-?.txt").test("file-12.txt"));
});

check("isPrivateHost：RFC1918/环回/本地后缀判内网，公网判外", () => {
  for (const host of ["192.168.0.1", "10.0.0.2", "172.20.1.1", "127.0.0.1", "localhost", "nas.local", "::1", "fd00::1"]) {
    if (!cloudTools.isPrivateHost(host)) throw new Error(`${host} 应判内网`);
  }
  for (const host of ["www.qq.com", "8.8.8.8", "api.deepseek.com"]) {
    if (cloudTools.isPrivateHost(host)) throw new Error(`${host} 应判公网`);
  }
});

awaitCheck("search_files 本机分支：真目录多文件命中+上下文行+glob 过滤+二进制跳过", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-search-"));
  fs.writeFileSync(path.join(dir, "app.js"), "const alpha = 1;\nfunction betaFix() {}\nalphaFix 另一处;\n", "utf8");
  fs.writeFileSync(path.join(dir, "note.txt"), "提到 alpha 的文档一行\n", "utf8");
  fs.writeFileSync(path.join(dir, "skip.bin"), Buffer.from([0x00, 0x01, 0x02, 0x61, 0x62]), "oct");
  fs.mkdirSync(path.join(dir, "sub"));
  fs.writeFileSync(path.join(dir, "sub", "deep.md"), "deep alpha line\n", "utf8");
  const context = { workdir: dir, allowCommand: false };
  const all = await cloudTools.executeToolCall({ name: "search_files", arguments: { pattern: "alpha" } }, context);
  assert(all.includes("app.js:1:const alpha = 1;"), `缺主文件行：${all}`);
  assert(all.includes("note.txt:"), "缺 note.txt");
  assert(all.includes("sub/deep.md:1:deep alpha line"), "缺递归子目录");
  if (all.includes("skip.bin")) throw new Error("二进制应被跳过");
  const globbed = await cloudTools.executeToolCall({ name: "search_files", arguments: { pattern: "alpha", glob: "*.txt" } }, context);
  if (globbed.includes("app.js")) throw new Error("glob 过滤失效");
  assert(globbed.includes("note.txt"), "glob 命中 note.txt 失败");
  try {
    await cloudTools.executeToolCall({ name: "search_files", arguments: { pattern: "(bad[" } }, context);
    throw new Error("坏正则应报错");
  } catch (error) {
    assert(error.message.includes("正则无效"));
  }
});

awaitCheck("http_request：本地 GET/POST 闭环+SSRF 内网开关", async () => {
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      if (request.url === "/echo") {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ method: request.method, echoed: body, gotAuth: Boolean(request.headers.authorization) }));
      } else {
        response.writeHead(200, { "Content-Type": "text/plain" });
        response.end("pong");
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  try {
    const context = { workdir: os.tmpdir(), allowPrivateNetwork: true };
    const result = await cloudTools.executeToolCall({ name: "http_request", arguments: { url: `http://127.0.0.1:${port}/ping` } }, context);
    assert(result.startsWith("HTTP 200"), `状态行异常：${result.slice(0, 40)}`);
    assert(result.includes("pong"));
    const postResult = await cloudTools.executeToolCall({
      name: "http_request",
      arguments: { url: `http://127.0.0.1:${port}/echo`, method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer t" }, body: "{\"k\":1}" }
    }, context);
    assert(postResult.includes('"method":"POST"'));
    assert(postResult.includes('"echoed":"{\\"k\\":1}"') || postResult.includes("k\\\":1"), "回显体异常");
    assert(postResult.includes('"gotAuth":true'));
    const rejected = await cloudTools.executeToolCall({ name: "http_request", arguments: { url: `http://127.0.0.1:${port}/ping` } }, { workdir: os.tmpdir(), allowPrivateNetwork: false });
    if (!rejected.includes("禁止访问内网")) throw new Error("allowPrivateNetwork=false 应拒绝内网");
    try {
      await cloudTools.executeToolCall({ name: "http_request", arguments: { url: "ftp://example.com/x" } }, context);
      throw new Error("非 http 协议应报错");
    } catch (error) {
      assert(error.message.includes("仅支持 http/https"));
    }
  } finally {
    server.close();
  }
});

awaitCheck("schedule_task dispatch：注入执行器 create 绑定会话/list/delete", async () => {
  const managed = [];
  const context = {
    workdir: os.tmpdir(),
    schedulerExecutor: {
      run: (toolArgs) => {
        managed.push(toolArgs);
        if (!toolArgs.action && toolArgs.prompt) return `已创建定时任务「${toolArgs.name}」（测试桩）`;
        return "（测试桩管理结果）";
      }
    }
  };
  const created = await cloudTools.executeToolCall({ name: "schedule_task", arguments: { name: "巡检", mode: "daily", daily_time: "08:30", prompt: "看日志" } }, context);
  assert(created.includes("已创建定时任务「巡检」"));
  assert.strictEqual(managed[0].prompt, "看日志");
  const noExecutor = await cloudTools.executeToolCall({ name: "schedule_task", arguments: { action: "list" } }, { workdir: os.tmpdir() });
  assert(noExecutor.includes("未就绪"), "调度器缺席应报未就绪");
});

console.log("── ② task-scheduler ──");

check("parseDailyTime 形态", () => {
  assert.deepStrictEqual(schedulerModule.parseDailyTime("08:30"), { h: 8, m: 30 });
  assert.deepStrictEqual(schedulerModule.parseDailyTime("23:59"), { h: 23, m: 59 });
  assert.strictEqual(schedulerModule.parseDailyTime("24:00"), null);
  assert.strictEqual(schedulerModule.parseDailyTime("bad"), null);
});

check("computeNextRunAt：every/daily/禁用/昨天时刻", () => {
  const now = new Date("2026-12-05T20:00:00");
  assert.strictEqual(schedulerModule.computeNextRunAt({ mode: "every", intervalMinutes: 30, enabled: true }, now).length > 0, true);
  const daily = new Date(schedulerModule.computeNextRunAt({ mode: "daily", dailyTime: "08:30", enabled: true }, now));
  assert.strictEqual(daily.getDate(), 6, "20:00 过后 08:30 应是明天");
  const dailyToday = new Date(schedulerModule.computeNextRunAt({ mode: "daily", dailyTime: "23:00", enabled: true }, now));
  assert.strictEqual(dailyToday.getDate(), 5, "23:00 未到应是今天");
  assert.strictEqual(schedulerModule.computeNextRunAt({ mode: "every", intervalMinutes: 30, enabled: false }, now), null);
  assert.strictEqual(schedulerModule.computeNextRunAt({ mode: "bad" }, now), null);
});

check("tick：到点进 due 且 lastRunAt 落账+重算 nextRunAt", () => {
  const now = new Date("2026-12-05T08:30:10");
  const tasks = [{
    id: "t1", name: "巡检", mode: "daily", dailyTime: "08:30", prompt: "p", enabled: true,
    nextRunAt: new Date(now.getTime() - 10 * 1000).toISOString()
  }];
  const result = schedulerModule.tick(tasks, now);
  assert.strictEqual(result.due.length, 1);
  assert(Boolean(result.tasks[0].lastRunAt));
  const nextRun = new Date(result.tasks[0].nextRunAt);
  assert.strictEqual(nextRun.getDate() === 5 || nextRun.getDate() === 6, true, "重算应在未来");
  const notYet = schedulerModule.tick([{ ...tasks[0], nextRunAt: new Date(now.getTime() + 3600 * 1000).toISOString() }], now);
  assert.strictEqual(notYet.due.length, 0);
});

check("validateTaskInput 错误面（name/prompt/mode/interval）", () => {
  assert.throws(() => schedulerModule.validateTaskInput({ mode: "every", interval_minutes: 5 }), /缺 name/);
  assert.throws(() => schedulerModule.validateTaskInput({ name: "x", mode: "every", interval_minutes: 5 }), /缺 prompt/);
  assert.throws(() => schedulerModule.validateTaskInput({ name: "x", prompt: "p", mode: "bad" }), /mode 必须是/);
  assert.throws(() => schedulerModule.validateTaskInput({ name: "x", prompt: "p", mode: "every", interval_minutes: 0 }), /1~1440/);
  const ok = schedulerModule.validateTaskInput({ name: "x", prompt: "p", mode: "daily", daily_time: "08:30" });
  assert.strictEqual(ok.dailyTime, "08:30");
});

awaitCheck("createTask+manageTasks+startScheduler 全链（真临时目录）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-sched-"));
  const instance = schedulerModule.startScheduler({ userDataDir: dir, log: () => {}, fire: () => {} });
  instance.stop();
  const created = instance.create({ name: "每日备份", mode: "daily", daily_time: "02:00", prompt: "跑备份脚本", conversationId: "conv-1" });
  assert(created.includes("已创建定时任务「每日备份」"));
  assert.throws(() => instance.create({ name: "每日备份", mode: "daily", daily_time: "03:00", prompt: "重复名" }), /同名/);
  const listed = instance.manage({ action: "list" });
  assert(listed.includes("每日备份"));
  assert(instance.manage({ action: "toggle", task_name: "每日备份" }).includes("停用"));
  assert(instance.manage({ action: "toggle", task_name: "每日备份" }).includes("启用"));
  assert(instance.manage({ action: "delete", task_name: "每日备份" }).includes("已删除"));
  assert(instance.manage({ action: "list" }).includes("没有定时任务"));
  // 「错过不补」：手工写一个过去到达点，重启调度器应把 nextRunAt 推向未来而不是触发
  const staleFile = path.join(dir, "schedules.json");
  const past = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  fs.writeFileSync(staleFile, JSON.stringify({ tasks: [{ id: "s1", name: "过点任务", mode: "every", intervalMinutes: 10, prompt: "p", enabled: true, conversationId: "c", createdAt: past, nextRunAt: past }] }), "utf8");
  const second = schedulerModule.startScheduler({ userDataDir: dir, log: () => {}, fire: () => {} });
  second.stop();
  const reloaded = second.list()[0];
  assert(new Date(reloaded.nextRunAt).getTime() > Date.now(), "重启后 nextRunAt 应被推向未来（错过不补）");
  await new Promise((resolve) => setTimeout(resolve, 10));
});

console.log("── ③ skills-library ──");

check("三层 save/load/重名/删除/buildSkillsPrompt", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-skls-"));
  let library = skillsLibrary.loadLibrary(dir);
  const saved = skillsLibrary.saveEntry(dir, library, { kind: "preference", name: "先备份", content: "写脚本前先备份" });
  skillsLibrary.saveEntry(dir, library, { kind: "skill", name: "巡检法", content: "df → grep ERROR" });
  skillsLibrary.saveEntry(dir, library, { kind: "shortcut", name: "日报", content: "整理今日进展" });
  const reloaded = skillsLibrary.loadLibrary(dir);
  assert(reloaded.preference.length === 1 && reloaded.skill.length === 1 && reloaded.shortcut.length === 1);
  assert.throws(() => skillsLibrary.saveEntry(dir, skillsLibrary.loadLibrary(dir), { kind: "preference", name: "先备份", content: "dup" }), /同名/);
  assert.throws(() => skillsLibrary.saveEntry(dir, skillsLibrary.loadLibrary(dir), { kind: "bad", name: "x", content: "y" }), /类型无效/);
  const prompt = skillsLibrary.buildSkillsPrompt(reloaded);
  assert(prompt.includes("判断词汇"), "偏好段在场");
  assert(prompt.includes("巡检法"), "技能索引在场");
  assert(!prompt.includes("整理今日进展"), "口令不进 prompt");
  const removed = skillsLibrary.deleteEntry(dir, reloaded, saved.id);
  assert.strictEqual(removed.name, "先备份");
  assert(skillsLibrary.buildSkillsPrompt(skillsLibrary.loadLibrary(dir)).includes("巡检法"));
});

check("保存缺参/缺名字报错", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-skls2-"));
  const library = skillsLibrary.loadLibrary(dir);
  assert.throws(() => skillsLibrary.saveEntry(dir, library, { kind: "skill", name: "", content: "x" }), /缺 name/);
  assert.throws(() => skillsLibrary.saveEntry(dir, library, { kind: "skill", name: "x", content: "" }), /缺 content/);
});

console.log("── ④ 防破解扩面守门 ──");

check("混淆清单覆盖全部主进程 .cjs（豁免集除外）", () => {
  const { OBFUSCATE_FILES } = require("./scripts/obfuscate.cjs");
  const all = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".cjs")) all.push(full);
    }
  })(path.resolve(__dirname, "src/main"));
  const mediumSet = new Set((OBFUSCATE_FILES.medium || []).map((relative) => path.resolve(__dirname, "src", relative)));
  const exempt = new Set([path.resolve(__dirname, "src/main/preload.cjs")]); // 沙箱限制白名单
  const missed = all.filter((file) => !mediumSet.has(file) && !exempt.has(file));
  assert.strictEqual(missed.length, 0, `漏登记进混淆清单：${missed.join(", ")}`);
});

check("BYTECODE 派生集=medium 全量减豁免（防破解扩面在位）", () => {
  const source = fs.readFileSync(path.resolve(__dirname, "scripts/build-pipeline.cjs"), "utf8");
  if (!source.includes("BYTECODE_EXCLUDED")) throw new Error("build-pipeline 未接动态派生");
  if (!source.includes("OBFUSCATE_FILES.medium")) throw new Error("派生不以混淆清单为事实源");
  const excluded = ["src/main/bytecode-fallback.cjs", "src/main/preload.cjs", "src/main/markdown.cjs"];
  for (const file of excluded) {
    if (!source.includes(JSON.stringify(file).slice(1, -1))) throw new Error(`豁免集缺 ${file}`);
  }
});

check("loader 桥回退寻径按目录深度（v3.50.1 装机启动炸修复守门）", () => {
  const tpl = fs.readFileSync(path.resolve(__dirname, "scripts/loader-templates.cjs"), "utf8");
  if (!tpl.includes("fallbackRef")) throw new Error("模板未接 fallbackRef 参数");
  if (/require\("\.\/bytecode-fallback\.cjs"\)/.test(tpl)) throw new Error("模板仍写死 ./ 寻径（子目录桥会 MODULE_NOT_FOUND）");
  const pipeline = fs.readFileSync(path.resolve(__dirname, "scripts/build-pipeline.cjs"), "utf8");
  if (!pipeline.includes("path.posix.relative(path.posix.dirname")) throw new Error("build-pipeline 未按目录深度算回退相对路径");
  // 行为级：对三种层级深度的模块验证两点——①模板把 fallbackRef 原样植入桥体；
  // ②该 ref 从模块目录 require 解析后落点恰好是 src/main/bytecode-fallback.cjs
  // （解析语义独立验证，不与 build-pipeline 同公式复读）。文件覆盖根/1 层/3 层三种深度。
  const { fallbackLoaderTemplate } = require("./scripts/loader-templates.cjs");
  for (const file of ["src/main/ssh.cjs", "src/main/modes/mode-params.cjs", "src/main/modules/foundation/signal-contract/signal-chain.cjs"]) {
    let ref = path.posix.relative(path.posix.dirname(file), "src/main/bytecode-fallback.cjs");
    if (!ref.startsWith(".")) ref = `./${ref}`; // 与 build-pipeline 同步：require 非 ./ 开头会被当包名
    const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(file), ref));
    if (resolved !== "src/main/bytecode-fallback.cjs") throw new Error(file + " 的 fallbackRef 解析到 " + resolved + "（应落 src/main 根）");
    const loader = fallbackLoaderTemplate(path.basename(file), ref);
    if (!loader.includes("require(\"" + ref + "\");")) throw new Error(file + " 桥应 require(\"" + ref + "\")");
  }
});

(process.argv[1] === __filename ? (async () => {
  console.log(`\n通过 ${passed} / 失败 ${failed}`);
  if (failed > 0) {
    failures.forEach((line) => console.log(`  ✗ ${line}`));
    process.exit(1);
  }
  process.exit(0);
})() : undefined);
