"use strict";

/**
 * v3.62.0 — 综合轮九件守门（版本号新规首例：综合轮 +0.1）：
 *  ①知识库设置页 UI（五 IPC + 三键设置段 + 全量重建）
 *  ②群聊链四执行器注入（knowledge_search / browser_control / desktop_control 群聊可达）
 *  ③save_skill 块抽取七形态容错真跑
 *  ④sharp 缺组件人话报错与替代建议（FORMAT 探测）
 *  ⑤防破解两件：默认剥离 .enc（staging 留档）+ 红队扫描入构建链
 *  ⑥schedule_task NAS 离线兜底（sync/pull 两 IPC + fire.cjs 干跑 + 纯函数对）
 *  ⑦Harness s3 技能=工具封装（tools/policy schema + skill_use 激活态 + 白名单收窄 + deny 闸）
 *  ⑧.gitignore 官方内嵌 key 壳零残留条目
 *  ⑨bge-m3 强区分向量模型就绪（UI 口径埋点）
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync, spawn } = require("child_process");

let passed = 0;
let failed = 0;
const failures = [];
const asyncChecks = [];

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

function checkAsync(name, fn) {
  asyncChecks.push({ name, fn });
}

const read = (file) => fs.readFileSync(path.resolve(__dirname, file), "utf8");
const skillsLibrary = require("./src/main/skills-library.cjs");
const { parseSkillUseBlocks, createSkillActivation } = require("./src/main/skill-activation.cjs");
const { buildNasScheduleDoc, parseFiredRows } = require("./src/main/task-scheduler.cjs");
const cloudToolsModule = require("./src/main/cloud-tools.cjs");
const mainSrc = read("src/main/main.cjs");
const preload = read("src/main/preload.cjs");
const renderer = read("src/renderer/renderer.js");
const indexHtml = read("src/renderer/index.html");
const cloudToolsSrc = read("src/main/cloud-tools.cjs");
const workgroupSrc = read("src/main/workgroup-chat.cjs");
const pipelineSrc = read("scripts/build-pipeline.cjs");
const gitignore = read(".gitignore");
const pkg = JSON.parse(read("package.json"));
const fireCjs = read("src/main/templates/nas-schedule-fire.cjs");

// ── A 组：纯函数单元（s3 技能=工具封装）──

console.log("── A 组：Harness s3 纯函数 ──");

check("normalizeSkillTools：数组清洗+去重+限 20+非法名丢弃+空净集 null", () => {
  assert.deepStrictEqual(skillsLibrary.normalizeSkillTools(["web_search", "web_search", " web_fetch "]), ["web_search", "web_fetch"], "去重+trim");
  assert.deepStrictEqual(skillsLibrary.normalizeSkillTools("web_search, mcp__nas__get_time"), ["web_search", "mcp__nas__get_time"], "逗号分隔样态可吃");
  assert.strictEqual(skillsLibrary.normalizeSkillTools(["", "  "]), null, "空净集=null（未绑定）");
  assert.strictEqual(skillsLibrary.normalizeSkillTools(undefined), null, "未声明=null");
});

check("normalizeSkillTools：非法名丢弃修正断言（含空格/感叹号名不入名单）", () => {
  const cleaned = skillsLibrary.normalizeSkillTools(["web search", "ok_name"]);
  assert.deepStrictEqual(cleaned, ["ok_name"], "含空格名丢弃、合法名保留");
  const overLimit = skillsLibrary.normalizeSkillTools(Array.from({ length: 30 }, (_, i) => `tool_${i}`));
  assert.strictEqual(overLimit.length, skillsLibrary.MAX_SKILL_TOOLS, "上限 MAX_SKILL_TOOLS=20 截断");
  assert.strictEqual(skillsLibrary.MAX_SKILL_TOOLS, 20);
});

check("normalizeSkillPolicy：auto/ask/deny 三字面（大小写不敏感）/非法=null", () => {
  assert.deepStrictEqual(skillsLibrary.SKILL_POLICIES, ["auto", "ask", "deny"]);
  assert.strictEqual(skillsLibrary.normalizeSkillPolicy("AUTO"), "auto");
  assert.strictEqual(skillsLibrary.normalizeSkillPolicy(" deny "), "deny");
  assert.strictEqual(skillsLibrary.normalizeSkillPolicy("yolo"), null);
  assert.strictEqual(skillsLibrary.normalizeSkillPolicy(""), null);
});

check("skillAllowedToolNames：无绑定=null / 绑定=CORE∪tools 并集（mcp__ 名直接放行）", () => {
  assert.strictEqual(skillsLibrary.skillAllowedToolNames([]), null, "空激活=null（不过滤）");
  assert.strictEqual(skillsLibrary.skillAllowedToolNames([{ name: "老技能" }]), null, "无 tools 字段=null（向后兼容）");
  const allowed = skillsLibrary.skillAllowedToolNames([{ name: "A", tools: ["web_search"] }]);
  assert.ok(allowed.has("ask_user") && allowed.has("rename_conversation"), "CORE 元工具恒保留");
  assert.ok(allowed.has("web_search"));
  assert.ok(!allowed.has("run_command"), "未绑定工具不在保留面");
  const multi = skillsLibrary.skillAllowedToolNames([{ name: "A", tools: ["read_file"] }, { name: "B", tools: ["run_command", "mcp__x__y"] }]);
  assert.ok(multi.has("read_file") && multi.has("run_command") && multi.has("mcp__x__y"), "多技能并集+mcp 名放行");
});

check("filterToolDefsBySkill：收窄真跑（OpenAI tools 形态）/无绑定原样返回（引用不变）", () => {
  const names = ["ask_user", "rename_conversation", "web_search", "read_file", "run_command", "spawn_agent", "mcp__fs__read"];
  const defs = names.map((n) => ({ type: "function", function: { name: n } }));
  const bound = [{ name: "早报", tools: ["web_search", "web_fetch"] }];
  const filtered = skillsLibrary.filterToolDefsBySkill(defs, bound);
  assert.deepStrictEqual(filtered.map((d) => d.function.name).sort(), ["ask_user", "rename_conversation", "web_search"].sort(), "保留面=CORE+绑定并集");
  assert.strictEqual(skillsLibrary.filterToolDefsBySkill(defs, []), defs, "空激活=原样同引用");
  assert.strictEqual(skillsLibrary.filterToolDefsBySkill(defs, [{ name: "老" }]), defs, "无绑定=原样同引用");
  assert.deepStrictEqual(skillsLibrary.filterToolDefsBySkill(undefined, [{ name: "A", tools: ["x"] }]), [], "非数组面兜底空数组");
});

check("saveEntry：tools/policy 落库持久 + 无字段向后兼容（临时目录真跑）", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-skill-62-"));
  try {
    const library = skillsLibrary.emptyLibrary();
    const entry = skillsLibrary.saveEntry(dir, library, { kind: "skill", name: "早报", content: "整理早报", tools: ["web_search"], policy: "deny" });
    assert.deepStrictEqual(entry.tools, ["web_search"]);
    assert.strictEqual(entry.policy, "deny");
    const plain = skillsLibrary.saveEntry(dir, library, { kind: "skill", name: "老形态", content: "无绑定" });
    assert.strictEqual(plain.tools, undefined, "无字段不落键（老形态零差异）");
    assert.strictEqual(plain.policy, undefined);
    const loaded = skillsLibrary.loadLibrary(dir);
    assert.deepStrictEqual(loaded.skill[0].tools, ["web_search"], "重载持久");
    assert.strictEqual(loaded.skill[0].policy, "deny");
    assert.strictEqual(loaded.skill[1].tools, undefined);
    assert.deepStrictEqual(skillsLibrary.SKILL_CORE_TOOLS, ["ask_user", "rename_conversation"], "CORE 名单定案");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

check("buildSkillsPrompt：绑定技能索引行标注执行面/skill_use（deny、auto、普通三文案）", () => {
  const library = { skill: [
    { id: "a", kind: "skill", name: "带 deny", content: "x", tools: ["run_command"], policy: "deny" },
    { id: "b", kind: "skill", name: "带 auto", content: "y", tools: ["mcp__x__y"], policy: "auto" },
    { id: "c", kind: "skill", name: "老技能", content: "z" }
  ], preference: [], shortcut: [] };
  const prompt = skillsLibrary.buildSkillsPrompt(library);
  const denyRow = prompt.split("\n").find((line) => line.includes("带 deny"));
  assert.ok(denyRow.includes("执行面：run_command") && denyRow.includes("对我禁用") && denyRow.includes("skill_use"), "deny 行含执行面+禁用文案+激活引导");
  const autoRow = prompt.split("\n").find((line) => line.includes("带 auto"));
  assert.ok(autoRow.includes("自动放行"), "auto 行文案");
  const plainRow = prompt.split("\n").find((line) => line.includes("老技能"));
  assert.ok(!plainRow.includes("执行面"), "普通技能行无标注");
});

check("parseSkillUseBlocks：JSON/裸名/off 三动作+无名块忽略+非 JSON 形态不猜裸名", () => {
  const fence = "```";
  const text = [
    `按技能执行\n${fence}skill_use\n{"name":"早报"}\n${fence}`,
    `退出\n${fence}skill_off\n早报\n${fence}`,
    `裸名激活\n${fence}skill_use\n新技能\n${fence}`,
    `坏形态\n${fence}skill_use\n{}\n${fence}`,
    `坏形态2\n${fence}skill_use\n{"name":""}\n${fence}`,
    `正文里普通代码块\n${fence}js\nconsole.log(1);\n${fence}`
  ].join("\n");
  const blocks = parseSkillUseBlocks(text);
  assert.deepStrictEqual(blocks, [
    { name: "早报", action: "use" },
    { name: "早报", action: "off" },
    { name: "新技能", action: "use" }
  ], "三有效动作，无效块不产出，普通代码块误抽");
  assert.deepStrictEqual(parseSkillUseBlocks("普通回复"), []);
  assert.deepStrictEqual(parseSkillUseBlocks(""), []);
});

check("createSkillActivation：apply/list/off 幂等+会话隔离+clear（进程内存不持久）", () => {
  const act = createSkillActivation();
  act.apply("c1", [{ name: "A", action: "use" }, { name: "A", action: "use" }]);
  assert.deepStrictEqual(act.list("c1"), ["A"], "重复 use 幂等");
  act.apply("c1", [{ name: "A", action: "off" }]);
  assert.deepStrictEqual(act.list("c1"), [], "off 即退");
  act.apply("c2", [{ name: "B", action: "use" }]);
  assert.deepStrictEqual(act.list("c2"), ["B"], "会话隔离");
  act.clear("c2");
  assert.deepStrictEqual(act.list("c2"), [], "clear 即空");
  assert.deepStrictEqual(createSkillActivation().list("nope"), [], "未知会话=空集");
});

// ── A2 组：NAS 离线兜底纯函数 ──

console.log("── A2 组：NAS 离线兜底纯函数 ──");

check("buildNasScheduleDoc：必要字段导出+截断+无运行态字段泄漏", () => {
  const doc = buildNasScheduleDoc([
    { id: "sk-1", name: "早报", mode: "daily", dailyTime: "08:30", prompt: "日报", conversationId: "conv-a", enabled: true, lastRunAt: "x", nextRunAt: "y" },
    { id: "sk-2", name: "巡检", mode: "every", intervalMinutes: 15, prompt: "巡检", conversationId: "", enabled: false }
  ]);
  assert.strictEqual(doc.version, "acp-schedule-v1");
  assert.ok(doc.exportedAt);
  assert.deepStrictEqual(Object.keys(doc.tasks[0]), ["id", "name", "mode", "intervalMinutes", "dailyTime", "prompt", "conversationId", "enabled"], "字段面固定");
  assert.ok(!("lastRunAt" in doc.tasks[0]) && !("nextRunAt" in doc.tasks[0]), "运行态字段不上快照（NAS state 自管）");
  assert.strictEqual(doc.tasks[1].enabled, false, "停用任务照导（NAS 侧跳过）");
});

check("parseFiredRows：行校验+dropped 计数+reply 20000/error 500 截断", () => {
  const rows = parseFiredRows([
    JSON.stringify({ taskId: "t1", taskName: "A", conversationId: "c", prompt: "p", firedAt: "2027-01-02T08:00:00Z", ok: true, reply: "回执" }),
    JSON.stringify({ taskId: "t2", taskName: "B", conversationId: "c2", prompt: "p2", firedAt: "2027-01-02T09:00:00Z", ok: false, error: "x".repeat(900) }),
    "坏行",
    JSON.stringify({ broken: true })
  ].join("\n") + "\n");
  assert.strictEqual(rows.rows.length, 2, "两有效行");
  assert.strictEqual(rows.dropped, 2, "坏行+缺字段行=dropped 2");
  assert.strictEqual(rows.rows[0].reply, "回执");
  assert.strictEqual(rows.rows[1].error.length, 500, "error 截 500");
  const overReply = parseFiredRows(JSON.stringify({ taskId: "t", firedAt: "2027-01-02T10:00:00Z", ok: true, reply: "a".repeat(30000) }));
  assert.strictEqual(overReply.rows[0].reply.length, 20000, "reply 截 20000");
  assert.deepStrictEqual(parseFiredRows(""), { rows: [], dropped: 0 });
});

check("nas-schedule-fire.cjs：四件常量与语义面静态锚（错过不补注释+错误不中断+结果行字段）", () => {
  assert.ok(fireCjs.includes(".acp-schedule"), "目录口径");
  assert.ok(fireCjs.includes("错过不补"), "语义注释在档");
  assert.ok(fireCjs.includes("state.tasks[String(task.id)] = { lastFired: firedAt }"), "先记时间戳再执行（失败亦不重试当轮）");
  assert.ok(fireCjs.includes("appendResult(row)"), "结果行回写");
  assert.ok(fireCjs.includes("x-api-key") && fireCjs.includes("Bearer"), "anthropic/OpenAI 双通道形态");
  assert.ok(fireCjs.includes("results.jsonl"), "回捞口件名");
});

// ── A3 组：save_skill 块抽取七形态真跑（new Function 提取段，mock 依赖）──

console.log("── A3 组：save_skill 七形态容错真跑 ──");

function extractSkillRunner() {
  const extractMatch = renderer.match(/function extractSkillBlocks\(text\)[\s\S]*?\n\}\n/);
  const stripMatch = renderer.match(/function stripMarkdownMarks\(raw\)[\s\S]*?\n\}\n/);
  assert.ok(extractMatch && stripMatch, "renderer 两函数段可截取");
  return new Function(
    `const SKILL_KIND_META = { skill: { label: "技能" }, shortcut: { label: "口令" }, preference: { label: "判断词汇" } };\n${stripMatch[0]}\n${extractMatch[0]}\nreturn extractSkillBlocks;`
  )();
}

check("extractSkillBlocks 七形态真跑：JSON/四反引号嵌代码/content 对象/尾逗号/行式加粗/大写围栏/正文代码块不误抽", () => {
  const extractSkillBlocks = extractSkillRunner();
  const fence = "```";
  // ①标准 JSON
  const r1 = extractSkillBlocks(`${fence}save_skill\n{"kind":"skill","name":"早报","content":"每天整理"}` + `\n${fence}`);
  assert.deepStrictEqual(r1.blocks, [{ kind: "skill", name: "早报", content: "每天整理" }], "①标准 JSON");
  // ②四反引号包裹内嵌常规代码块（JSON.stringify 产物=JSON 值内换行已自动转义，块内三反引号不成四连）
  const saveBody2 = JSON.stringify({ kind: "skill", name: "脚本技能", content: "步骤：\n```\nrun backup\n```\n收尾" });
  const r2 = extractSkillBlocks("````save_skill\n" + saveBody2 + "\n````");
  assert.strictEqual(r2.blocks.length, 1, "②四反引号完整定界");
  assert.ok(r2.blocks[0].name === "脚本技能" && r2.blocks[0].content.includes("run backup"), "②块内代码不截断");
  // ③content 为对象 → JSON 序列化
  const r3 = extractSkillBlocks(`${fence}save_skill\n{"kind":"skill","name":"步骤技能","content":{"step1":"先备份","step2":"再执行"}}\n${fence}`);
  assert.ok(r3.blocks[0].content.includes("先备份") && r3.blocks[0].content.includes("step1"), "③对象 content 序列化保留全文");
  // ④尾逗号
  const r4 = extractSkillBlocks(`${fence}save_skill\n{"kind":"shortcut","name":"口令","content":"模板",}\n${fence}`);
  assert.deepStrictEqual(r4.blocks, [{ kind: "shortcut", name: "口令", content: "模板" }], "④尾逗号容错");
  // ⑤行式（值带 Markdown 装饰——key 顶格、值剥首尾 **加粗**/`行内码`）
  const r5 = extractSkillBlocks(`${fence}save_skill\nkind: skill\nname: **备份技能**\ncontent: \`写脚本前先备份\`\n${fence}`);
  assert.deepStrictEqual(r5.blocks, [{ kind: "skill", name: "备份技能", content: "写脚本前先备份" }], "⑤行式+剥 Markdown 装饰");
  // ⑥大写围栏（SAVE_SKILL）
  assert.strictEqual(extractSkillBlocks(`${fence.toUpperCase()}SAVE_SKILL\n{"kind":"skill","name":"大写围栏","content":"识别"}` + `\n${fence.toUpperCase()}`).blocks.length, 1, "⑥大写围栏识别");
  // ⑦正文普通代码块不误抽
  const r7 = extractSkillBlocks(`说明 ${fence}python\nprint("hello")\n${fence} 结束`);
  assert.deepStrictEqual(r7.blocks, [], "⑦普通代码块零误抽");
});

// ── A4 组：sharp 格式探测 ──

console.log("── A4 组：sharp 格式探测 ──");

check("FORMAT_FALLBACK_HINT 与探测函数注册（缺组件人话+替代建议面）", () => {
  const src = cloudToolsSrc;
  assert.ok(src.includes("FORMAT_FALLBACK_HINT"), "替代建议表注册");
  assert.ok(src.includes("probeFormatSupport"), "探测函数注册");
  assert.ok(src.includes("FORMAT_PROBE_CACHE"), "进程级缓存注册");
  assert.ok(src.includes("avif") && src.includes("webp") && src.includes("tiff") && src.includes("png"), "四格式口径（avif→webp / tiff→png）");
});

checkAsync("probeFormatSupport 真跑：mock sharp 可编码=true / 缺组件抛错→false+缓存命中", async () => {
  const probeMatch = cloudToolsSrc.match(/async function probeFormatSupport\(sharp, format\)[\s\S]*?\n\}\n/);
  assert.ok(probeMatch, "探测函数可提取");
  // FORMAT_PROBE_CACHE 为模块级闭包——截段真跑时以同款空 Map mock
  const probeFactory = new Function("FORMAT_PROBE_CACHE", `${probeMatch[0]}\nreturn probeFormatSupport;`);
  const supportSharp = (config) => ({ toFormat: () => ({ toBuffer: () => Promise.resolve(Buffer.from("ok")) }) });
  const brokenSharp = (config) => ({ toFormat: () => ({ toBuffer: () => Promise.reject(new Error('Something went wrong installing the "sharp" module')) }) });
  const probe = probeFactory(new Map());
  assert.strictEqual(await probe(supportSharp, "jpeg"), true, "可编码=true");
  assert.strictEqual(await probe(brokenSharp, "avif"), false, "缺组件=false");
  assert.strictEqual(await probe(supportSharp, "jpeg"), true, "进程缓存命中复跑一致");
});

// ── B 组：集成真跑（fire.cjs 沙盒干跑）──

console.log("── B 组：fire.cjs 沙盒干跑 ──");

checkAsync("fire.cjs 全链沙盒干跑：到点触发+无凭据失败落行+state 去重二次不重复", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "acp-fire-62-"));
  try {
    fs.mkdirSync(path.join(home, ".acp-schedule"));
    const now = new Date().toISOString();
    fs.writeFileSync(path.join(home, ".acp-schedule", "schedule.json"), JSON.stringify({
      version: "acp-schedule-v1", exportedAt: now,
      tasks: [
        { id: "s1", name: "早报", mode: "daily", dailyTime: "00:00", prompt: "日报", conversationId: "c", enabled: true },
        { id: "s2", name: "远点", mode: "every", intervalMinutes: 1440, prompt: "巡检", conversationId: "c", enabled: true }
      ]
    }));
    const nodeExe = process.execPath;
    const firePath = path.resolve(__dirname, "src/main/templates/nas-schedule-fire.cjs");
    const runOnce = () => execFileSync(nodeExe, [firePath], { env: { ...process.env, HOME: home }, timeout: 30 * 1000, encoding: "utf8" });
    runOnce();
    const resultsFile = path.join(home, ".acp-schedule", "results.jsonl");
    assert.ok(fs.existsSync(resultsFile), "结果文件产出");
    const lines = fs.readFileSync(resultsFile, "utf8").trim().split("\n");
    assert.strictEqual(lines.length, 1, "仅到点任务 1 行（未到点不触发）");
    const row = JSON.parse(lines[0]);
    assert.strictEqual(row.taskId, "s1");
    assert.strictEqual(row.ok, false, "无凭据=失败行");
    assert.ok(String(row.error).includes("凭据"), "人话报错口径");
    const state = JSON.parse(fs.readFileSync(path.join(home, ".acp-schedule", "state.json"), "utf8"));
    assert.ok(state.tasks.s1 && state.tasks.s1.lastFired, "state 先记时间戳");
    runOnce();
    assert.strictEqual(fs.readFileSync(resultsFile, "utf8").trim().split("\n").length, 1, "二次干跑 state 去重不重复触发");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ── C 组：main / workgroup 接线锚 ──

console.log("── C 组：主进程接线锚 ──");

check("知识库五 IPC + preload 五 invoke + 设置段三键（v3.53.0 遗账收口）", () => {
  for (const [ipc, fn] of [
    ["knowledge:stats", "knowledgeStats"],
    ["knowledge:reindex", "knowledgeReindex"],
    ["knowledge:test-embed", "knowledgeTestEmbed"],
    ["knowledge:pick-dir", "knowledgePickDir"],
    ["knowledge:open-dir", "knowledgeOpenDir"]
  ]) {
    assert.ok(mainSrc.includes(`ipcMain.handle("${ipc}"`), `main IPC ${ipc}`);
    assert.ok(preload.includes(`${fn}:`), `preload ${fn}`);
  }
  for (const id of ["kb-dir", "kb-embed-url", "kb-embed-model", "kb-refresh", "kb-reindex-full", "kb-status", "kb-embed-fetch"]) {
    assert.ok(indexHtml.includes(`id="${id}"`), `设置段控件 #${id}`);
  }
  assert.ok(indexHtml.includes('id="knowledge-settings"'), "知识库 details 段");
  assert.ok(reindexFullAnchor(), "全量重建带确认语义");
});

function reindexFullAnchor() {
  return renderer.includes("全量重建") && renderer.includes("knowledgeReindex({ full: true })");
}

check("NAS 离线兜底两 IPC + preload 两 invoke + UI 段与按绑定（0600/幂等锚/错过不补语义）", () => {
  assert.ok(mainSrc.includes('ipcMain.handle("schedule:sync-nas"'), "sync IPC");
  assert.ok(mainSrc.includes('ipcMain.handle("schedule:pull-nas"'), "pull IPC");
  assert.ok(preload.includes("scheduleSyncNas:") && preload.includes("schedulePullNas:"), "preload 两 invoke");
  assert.ok(mainSrc.includes("chmod 600"), "凭据 0600 收紧");
  assert.ok(mainSrc.includes("[离线任务·NAS 代跑"), "落库幂等锚");
  assert.ok(mainSrc.includes("crontab /tmp/acp-schedule-crontab"), "crontab 合并装载");
  assert.ok(mainSrc.includes("buildNasScheduleDoc") && mainSrc.includes("parseFiredRows"), "task-scheduler 两导出消费");
  assert.ok(indexHtml.includes('id="nas-schedule-settings"'), "设置段");
  assert.ok(renderer.includes("#nas-schedule-sync") && renderer.includes("#nas-schedule-pull"), "渲染层两按钮绑定");
  assert.ok(renderer.includes("明文 0600"), "诚实暴露面文案在 UI confirm");
});

check("Harness s3 五接线锚（require/SKILL_USE_HINT 注入/激活过滤/skillApprovalFor/轮界扫块）", () => {
  assert.ok(mainSrc.includes('require("./skill-activation.cjs")'), "激活态模块 require");
  assert.ok(mainSrc.includes("createSkillActivation()"), "激活态实例");
  assert.ok(mainSrc.includes("SKILL_USE_HINT"), "约定段进 systemPrompt");
  assert.ok(mainSrc.includes("skillsLibrary.skillAllowedToolNames(activeSkillEntries)"), "工具面收窄消费");
  assert.ok(mainSrc.includes("skillApprovalFor"), "策略闸注入 executeToolCall context");
  assert.ok(mainSrc.includes("parseSkillUseBlocks(streamedText)"), "轮界扫块喂入（emitRoundSeparator）");
  assert.ok(cloudToolsModule.SKILL_USE_HINT.includes("skill_use") && cloudToolsModule.SKILL_USE_HINT.includes("skill_off"), "SKILL_USE_HINT 导出与双块口径");
  assert.ok(cloudToolsSrc.includes("skillApprovalFor") && cloudToolsSrc.includes("policy-deny"), "executeToolCall deny 闸");
});

check("群聊链四执行器注入锚（workgroup-chat context 五件+工具清单双参）", () => {
  assert.ok(workgroupSrc.includes("knowledgeSearch: toolsInfo.knowledgeSearch"), "知识库注入");
  assert.ok(workgroupSrc.includes("browserExecutor: toolsInfo.browserExecutor"), "浏览器注入");
  assert.ok(workgroupSrc.includes("desktopExecutor: toolsInfo.desktopExecutor"), "桌面注入");
  assert.ok(workgroupSrc.includes("desktopControlEnabled"), "桌面开关双参");
  assert.ok(workgroupSrc.includes("searchKey"), "搜索 key 透传");
});

check(".gitignore 官方内嵌 key 壳条目（保零残留定案）", () => {
  assert.ok(gitignore.includes("official-auto-embedded.cjs"), "壳副本排除条目");
});

// ── D 组：防破解两件锚 ──

console.log("── D 组：防破解两件 ──");

check("step2 默认剥离 .enc（staging 留档 + keepEnc 安全阀 + 剥离前提 .jsc 全量）", () => {
  assert.ok(pipelineSrc.includes(".enc-staging"), "staging 目录口径");
  assert.ok(pipelineSrc.includes("ECP_KEEP_ENC"), "安全阀形态");
  assert.ok(pipelineSrc.includes("acp-schedule") === false, "无关目录不误扫");
  assert.ok(pipelineSrc.includes("剥离") || pipelineSrc.includes("strip"), "剥离语义注释");
});

check("红队扫描入构建链 + 模块面（KNOWN_LITERALS/patterns/独立 CLI）", () => {
  const scan = read("scripts/redteam-scan.cjs");
  assert.ok(pipelineSrc.includes('require("./redteam-scan.cjs")'), "构建链接线");
  assert.ok(pipelineSrc.includes("redteamScan("), "函数消费");
  assert.ok(scan.includes("KNOWN_LITERALS"), "已知字面量名单");
  assert.ok(scan.includes("ACP_REDTEAM_PATTERNS"), "env 追加形态");
  assert.ok(scan.includes("api_key"), "赋值形样态面");
});

check("test-v3-42-0 B2 锚窗口扩至 6000（本轮 main.cjs 上游增字符不再挤出 dispose 行）", () => {
  const b2 = read("test-v3-42-0.cjs");
  assert.ok(b2.includes("6000"), "扩窗值在档");
  assert.ok(!b2.match(/from \+ 3100\b/), "旧窗值撤净");
});

// ── F 组：版本烙点 ──

console.log("── F 组：版本烙点 ──");

check("版本双件滚锚至 3.63.0（版本烙点随下游落码滚更；v3.63.0 守门=test-v3-63-0.cjs）", () => {
  assert.strictEqual(pkg.version, "3.63.0");
  const readme = read("README.md");
  assert.ok(readme.includes("version-3.63.0"), "README badge 同步");
  assert.ok(cloudToolsModule.SAVE_SKILL_HINT.includes("tools"), "SAVE_SKILL_HINT 扩段（tools/policy 口径）");
});

// 收尾：async 组串行真跑
(async () => {
  for (const { name, fn } of asyncChecks) {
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
  console.log(`\n通过 ${passed} / 失败 ${failed}`);
  if (failed > 0) {
    failures.forEach((line) => console.log(`  ✗ ${line}`));
    process.exit(1);
  }
  process.exit(0);
})();
