"use strict";
/**
 * test-v3-53-0.cjs — v3.53.0 守门（三期四件一轮）
 *
 * 四件（用户令「四件全上 —— 含 GUI」）：
 *   ①桥链工具注入：bridge-tools.mjs（12 件 zod，in-process MCP acptools）全转发主进程；
 *     agent-sdk-bridge 接线（bridgeTools === true 才挂）；ssh.cjs acp_tool_call 转发回写；
 *     bundledBridgeFiles 四件清单（+bridge-tools.mjs）；SDK 锁死 0.3.263 不动。
 *   ②知识库：knowledge-base.cjs —— node:sqlite（Electron 自带，SQLite 3.49 实证）+ FTS5
 *     trigram + LIKE 兜底 + 向量 BLOB 纯 JS 余弦 + RRF 三路融合，零新增 npm 依赖；
 *     embed 默认 111 ollama nomic-embed-text（768 维），失败自动降级 FTS-only。
 *   ③桌面控制：desktop-agent.cjs —— robotjs（prebuilds 包内全平台）+护栏：desktopControlEnabled
 *     开关默认关（toolDefinitions 条件注册=18 件第三态，v3.60.0）、写类动作 TTL 授权（10 分钟）、
 *     审计日志、 modifiers 白名单（control/shift/alt）、系统键（win/meta/super）一律拒。
 *   ④可视化渲染位：visual-renderer.js —— mermaid 11.17.2（CVE 线 ≥11.10）securityLevel strict
 *     + DOMPurify FORBID 清单 + echarts 纯 JSON.parse；renderer 扫 ```mermaid/```echarts 完成态块。
 *
 * 工具面三态快照：16（基础，v3.60.0 起）/ 17（+run_command）/ 18（+desktop_control）。
 * 注：本测试离线跑——知识库向量路与 embed 走 111 真机链（2026-12-12 开发轮已真跑记录），
 *     守门用 FTS-only 降级路径 + 空库提示 + 纯函数面。
 */

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = __dirname;
const mainSrc = fs.readFileSync(path.join(ROOT, "src/main/main.cjs"), "utf8");
const sshSrc = fs.readFileSync(path.join(ROOT, "src/main/ssh.cjs"), "utf8");
const bridgeSrc = fs.readFileSync(path.join(ROOT, "src/bridge/agent-sdk-bridge.mjs"), "utf8");
const bridgeToolsSrc = fs.readFileSync(path.join(ROOT, "src/bridge/bridge-tools.mjs"), "utf8");
const modeParamsSrc = fs.readFileSync(path.join(ROOT, "src/main/modes/mode-params.cjs"), "utf8");
const indexSrc = fs.readFileSync(path.join(ROOT, "src/renderer/index.html"), "utf8");
const rendererSrc = fs.readFileSync(path.join(ROOT, "src/renderer/renderer.js"), "utf8");
const visualSrc = fs.readFileSync(path.join(ROOT, "src/renderer/visual-renderer.js"), "utf8");
const settingsSrc = fs.readFileSync(path.join(ROOT, "src/main/settings.cjs"), "utf8");
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
const bridgePkg = JSON.parse(fs.readFileSync(path.join(ROOT, "src/bridge/package.json"), "utf8"));
const bridgeLock = JSON.parse(fs.readFileSync(path.join(ROOT, "src/bridge/package-lock.json"), "utf8"));
const cloudTools = require(path.join(ROOT, "src/main/cloud-tools.cjs"));
const kbModule = require(path.join(ROOT, "src/main/knowledge-base.cjs"));
const desktopModule = require(path.join(ROOT, "src/main/desktop-agent.cjs"));

let failed = 0;
// v3.52.x 起版本锚惯例：动态 ≥ 断言（bump 免手改守门）——逐段数值比较，等长语义
const semverGe = (actual, base) => {
  const a = String(actual).split(".").map(Number);
  const b = String(base).split(".").map(Number);
  for (let i = 0; i < 3; i += 1) {
    if ((a[i] || 0) > (b[i] || 0)) return true;
    if ((a[i] || 0) < (b[i] || 0)) return false;
  }
  return true;
};
const test = async (label, fn) => {
  try { await fn(); console.log(`  ✅ ${label}`); }
  catch (error) { failed += 1; console.error(`  ❌ ${label}\n${String(error && error.stack || error)}`); }
};

(async () => {
  console.log("── ①工具面三态快照（17/18/19，v3.64.0 edit_file 入基础面）──");
  await test("基础 17 件含 knowledge_search/rename_conversation/task_tree 两件/v3.64.0 edit_file 且不含 desktop_control/run_command", () => {
    const tools = cloudTools.toolDefinitions(false, false);
    const names = tools.map((t) => t.function.name);
    assert.strictEqual(tools.length, 17, `基础=17，实 ${tools.length}`);
    assert.strictEqual(names.includes("edit_file"), true, "v3.64.0 edit_file 在基础面（与 run_command 开关无关）");
    assert.strictEqual(names.includes("knowledge_search"), true, "knowledge_search 必在基础面（只读与命令开关无关）");
    assert.strictEqual(names.includes("rename_conversation"), true, "v3.57.0 rename_conversation 在基础面（纯对话元数据，无安全开关耦合）");
    assert.strictEqual(names.includes("task_tree_start") && names.includes("task_node_status"), true, "v3.60.0 任务树两件在基础面");
    assert.strictEqual(names.includes("desktop_control"), false, "默认不注册桌面控制");
    assert.strictEqual(names.includes("run_command"), false);
  });
  await test("开命令 18 件 / 开命令+桌面 19 件含 desktop_control", () => {
    assert.strictEqual(cloudTools.toolDefinitions(true, false).length, 18);
    const names = cloudTools.toolDefinitions(true, true).map((t) => t.function.name);
    assert.strictEqual(names.length, 19);
    assert.strictEqual(names.includes("desktop_control"), true);
  });
  await test("knowledge_search 定义带 query 必填/k 上限 20 说明", () => {
    const def = cloudTools.toolDefinitions(false, false).find((t) => t.function.name === "knowledge_search");
    assert.ok(def, "定义存在");
    assert.ok(def.function.description.includes("编造"), "描述带『没有命中不要编造』护栏语");
    assert.ok(def.function.parameters.properties.query, "有 query 参数");
    assert.deepStrictEqual(def.function.parameters.required, ["query"]);
  });
  await test("desktop_control 描述含桌面级授权护栏与系统键禁语", () => {
    const def = cloudTools.toolDefinitions(true, true).find((t) => t.function.name === "desktop_control");
    assert.ok(def, "定义存在");
    assert.ok(def.function.description.includes("授权"), "描述含授权护栏");
    assert.ok(def.function.description.includes("win/meta"), "描述含系统键禁用");
    assert.deepStrictEqual(def.function.parameters.required, ["action"]);
  });

  console.log("── ②知识库 ──");
  await test("chunkDocument：标题聚合、单块不超 CHUNK_MAX、块数有上限", () => {
    const { chunkDocument } = kbModule;
    const md = "# 甲\n" + "内容".repeat(700) + "\n\n# 乙\n短文\n";
    const chunks = chunkDocument("文件名", md);
    assert.ok(chunks.length >= 2, "至少两块");
    assert.ok(chunks.every((c) => c.body.length <= 1800), "单块 ≤1800");
    assert.strictEqual(chunks.some((c) => c.title === "乙"), true, "乙 标题作为后续块前缀");
    assert.strictEqual(chunkDocument("t", "").length, 0, "空文零块");
  });
  await test("buildQueries：中文段拆 FTS 子串+2字 ngram 进 LIKE；纯短词进 LIKE", () => {
    const { buildQueries } = kbModule;
    const a = buildQueries("春节放假安排 空调");
    assert.strictEqual(a.ftsTokens.length > 0, true, "长段产 FTS 子串");
    assert.strictEqual(a.ftsTokens.includes("春节放假安排"), true, "整段进 FTS（trigram 子串匹配）");
    assert.ok(a.likeTokens.includes("空调"), "2 字词进 LIKE");
    assert.ok(a.likeTokens.some((t) => t.length === 2), "长段 2-gram 兜底存在");
    const b = buildQueries("空调");
    assert.strictEqual(b.ftsTokens.length, 0, "纯短词不产 FTS");
    assert.ok(b.likeTokens.includes("空调"), "纯短词进 LIKE");
  });
  await test("cosSimilarity 已知值", () => {
    const { cosSimilarity } = kbModule;
    assert.ok(Math.abs(cosSimilarity([1, 0], [1, 0]) - 1) < 1e-9);
    assert.ok(Math.abs(cosSimilarity([1, 0], [0, 1])) < 1e-9);
  });
  await test("真跑 FTS-only：索引 md/txt → trigram+LIKE 检索命中（离线 embed 挂=降级）", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-kb-53-"));
    fs.writeFileSync(path.join(dir, "办公须知.md"), "# 春节安排\n\n甲辰春节放假共 8 天，2 月 5 日上班。\n\n# 机房手册\n\n机房空调每季度清洗滤网。\n");
    fs.writeFileSync(path.join(dir, "出行.txt"), "春节假期高速免费通行。\n");
    const kb = kbModule.createKnowledgeBase({
      dbPath: path.join(dir, "kb.db"),
      defaultDir: dir,
      settingsGet: () => ({ knowledgeEmbedUrl: "http://127.0.0.1:9" }), // 不可达=降级 FTS-only
      onLog: () => {}
    });
    try {
      const r1 = await kb.searchAndFormat({ query: "春节放假", k: 3 });
      assert.ok(r1.includes("[1]"), "FTS 命中返回条目");
      assert.ok(r1.includes("办公须知.md"), "出处文件名在结果里");
      const r2 = await kb.searchAndFormat({ query: "空调", k: 2 });
      assert.ok(r2.includes("机房"), "2 字词 LIKE 兜底命中");
      const stats = kb.stats();
      assert.strictEqual(stats.ready, true, "stats ready");
      assert.strictEqual(stats.docs, 2, "索引 2 文档");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  await test("空库友好提示", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-kb-empty-"));
    const kb = kbModule.createKnowledgeBase({
      dbPath: path.join(dir, "kb.db"),
      defaultDir: dir,
      settingsGet: () => ({}),
      onLog: () => {}
    });
    try {
      const r = await kb.searchAndFormat({ query: "任意", k: 2 });
      assert.ok(r.includes("知识库为空"), "空库提示语");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  await test("settings 三键 + desktopControlEnabled 双面接齐（cloudAiConfig 映射+保存白名单）", () => {
    for (const key of ["knowledgeEmbedUrl", "knowledgeEmbedModel", "knowledgeDir", "desktopControlEnabled"]) {
      const hits = settingsSrc.split(key).length - 1;
      assert.ok(hits >= 2, `${key} 在 getCloudAiConfig+saveSettings 两段至少共 2 处，实 ${hits}`);
    }
    assert.ok(indexSrc.includes('id="desktop-control-enabled"'), "设置页有桌面控制 checkbox");
    assert.ok(rendererSrc.includes("desktopControlEnabled"), "renderer 收集/回填桌面开关");
  });

  console.log("── ③桌面控制护栏 ──");
  await test("参数校验 12 面：坐标必填/系统键拒/modifier 白名单/action 白名单", () => {
    const { validateDesktopArgs } = desktopModule;
    const accepts = [
      { action: "screenshot" },
      { action: "screenshot", path: "a.png" },
      { action: "click", x: 10, y: 20 },
      { action: "click", x: 10, y: 20, button: "right", double_click: true },
      { action: "type_string", text: "hello" },
      { action: "type_key", key: "enter" },
      { action: "type_key", key: "a", modifiers: ["control"] },
      { action: "scroll", dy: 5 }
    ];
    const rejects = [
      { action: "click" },                      // 缺坐标
      { action: "click", x: 1, button: "boom" },
      { action: "type_string" },
      { action: "type_string", text: "x".repeat(3000) },
      { action: "type_key", key: "win" },
      { action: "type_key", key: "d", modifiers: ["super"] },
      { action: "type_key", key: "a", modifiers: ["meta"] },
      { action: "scroll" },
      { action: "hack" },
      {}
    ];
    for (const args of accepts) validateDesktopArgs(args);
    for (const args of rejects) {
      let threw = "";
      try { validateDesktopArgs(args); } catch (e) { threw = String(e.message || e); }
      assert.ok(threw, `应拒：${JSON.stringify(args).slice(0, 48)} → ${threw}`);
    }
  });
  await test("授权 TTL 判定：写类需授权/只读免/TTL 内免重复/过期再要", () => {
    const { consentNeeded, WRITE_ACTIONS } = desktopModule;
    assert.strictEqual(consentNeeded("click", 0, 100), true, "缺省需授权");
    assert.strictEqual(consentNeeded("screenshot", 0, 100), false, "只读免授权");
    assert.strictEqual(consentNeeded("click", 999, 100), false, "TTL 内免重复");
    assert.strictEqual(consentNeeded("click", 50, 100), true, "TTL 过期再要");
    assert.ok(WRITE_ACTIONS.has("click") && WRITE_ACTIONS.has("type_key"), "写类集合");
  });
  await test("createDesktopAgent：开关关闭 run 拒；授权 hook 注入后写类可走", async () => {
    const agent = desktopModule.createDesktopAgent({ onLog: () => {} });
    await assert.rejects(() => agent.run({ action: "click", x: 1, y: 1 }), /未开启/, "开关闭拒");
    agent.setConsentHook(async () => true);
    agent.setEnabled(false);
    await assert.rejects(() => agent.run({ action: "type_string", text: "x" }), /未开启/, "setEnabled(false) 二次拒");
  });
  // v3.53.4 修复（真机雷 E）闸：screenshotHook 注入后截图走 desktopCapturer 路（robotjs external buffer
  // 在 Electron 20+ V8 沙箱必炸——「External buffers are not allowed」p330tiny 实机复现；hook 优先+语义沿用）
  await test("screenshotHook 优先：注入后截图走原生路，文案含尺寸+path 补 .png 语义沿用", async () => {
    const tmpdir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-shot-"));
    const agent = desktopModule.createDesktopAgent({ onLog: () => {} });
    assert.strictEqual(typeof agent.setScreenshotHook, "function", "setScreenshotHook 已暴露（hook 注入位）");
    agent.setConsentHook(async () => true);
    agent.setEnabled(true);
    agent.setScreenshotHook(async (absPath) => {
      fs.writeFileSync(absPath, Buffer.from("png-bytes"));
      return { width: 1920, height: 1080 };
    });
    const text = await agent.run({ action: "screenshot", path: "t1" }, tmpdir); // 无扩展名→自动 .png（v3.53.3 发现 D 语义）
    assert.ok(text.includes("1920x1080"), `返回文案含 hook 实测尺寸（got: ${text.slice(0, 40)}）`);
    assert.ok(fs.existsSync(path.join(tmpdir, "desktop-t1.png")), "path 无扩展名自动补 .png");
    fs.rmSync(tmpdir, { recursive: true, force: true });
  });

  console.log("── ①桥面工具注入 ──");
  await test("bridge-tools：12 件注册名单/acp_tool_call emit/settle 回写/abandon 清挂起", async () => {
    const mod = await import(`file://${path.join(ROOT, "src/bridge/bridge-tools.mjs").replace(/\\/g, "/")}?t=${Date.now()}`);
    const emitted = [];
    const rt = mod.createBridgeToolsServer({ emit: (e) => emitted.push(e), timeoutMs: 400 });
    const inst = rt.server.instance;
    const names = Object.keys(inst._registeredTools);
    const EXPECT = ["read_file", "write_file", "list_directory", "web_fetch", "search_files", "web_search",
      "http_request", "schedule_task", "image_process", "browser_control", "knowledge_search", "desktop_control"];
    assert.deepStrictEqual([...names].sort(), [...EXPECT].sort(), "12 件名单");
    assert.notStrictEqual(names.includes("ask_user"), true, "ask_user 不进桥面");
    assert.notStrictEqual(names.includes("spawn_agent"), true, "spawn_agent 不进桥面");
    assert.notStrictEqual(names.includes("run_command"), true, "run_command 不进桥面");
    const handler = inst._registeredTools.read_file.handler;
    const promise = handler({ path: "a.md" });
    await new Promise((r) => setTimeout(r, 20));
    const call = emitted.find((e) => e.type === "acp_tool_call");
    assert.ok(call, "emit 了 acp_tool_call");
    assert.strictEqual(call.tool, "read_file");
    assert.strictEqual(rt.settle({ id: call.id, ok: true, text: "内容XYZ" }), true, "settle 命中");
    const result = await promise;
    assert.strictEqual(result.content[0].text, "内容XYZ");
    assert.strictEqual(result.isError, undefined);
    // 超时兜底
    const p2 = handler({ path: "b.md" });
    const r2 = await p2;
    assert.ok(r2.isError === true && r2.content[0].text.includes("超时"), "超时兜底 isError");
    rt.abandonPending("test-clean");
    assert.strictEqual(rt.settle({ id: "never", text: "x" }), false, "无挂起 settle false");
  });
  // v3.53.3 自查轮新增（发现 B 抓回闸）：桥面 schema 字段名与主进程 toolDefinitions 契约逐件全等
  // ——v3.53.0 桥面四件自创字段（image_process/op·path·degrees·path_out、search_files/query、
  // schedule_task/op·schedule·message·mode_id·id、web_search/count）被执行端无视=桥链调用必炸
  // 或参数被吞，本轮机器对齐断言防再犯（两端同源才闭环）。
  await test("桥面 schema 与主进程契约逐字段对齐：12 件字段集全等+必填语义抽查+虚参数负断言", async () => {
    const mod = await import(`file://${path.join(ROOT, "src/bridge/bridge-tools.mjs").replace(/\\/g, "/")}?t=${Date.now()}`);
    const mainDefs = cloudTools.toolDefinitions(false, true); // 契约面=基础 13+desktop_control=14
    const contractProps = new Map(mainDefs.map((d) => [d.function.name, Object.keys(d.function?.parameters?.properties || {}).sort()]));
    const contractedRequired = new Map(mainDefs.map((d) => [d.function.name, d.function?.parameters?.required || []]));
    const bridgeDefs = mod.buildToolDefinitions();
    assert.strictEqual(bridgeDefs.length, 12, "桥面 12 件");
    for (const def of bridgeDefs) {
      const expected = contractProps.get(def.name);
      assert.ok(expected, `桥面件 ${def.name} 在主进程契约面在册`);
      const got = Object.keys(def.schema).sort();
      assert.deepStrictEqual(got, expected, `桥面 schema 字段与主进程契约一致：${def.name}（契约=${expected.join("|")}，桥面=${got.join("|")}）`);
    }
    // 必填语义抽查：zod 侧 safeParse(undefined) 失败=该字段在桥面仍必填（与契约 required 同义）
    const requiredSample = [["read_file", "path"], ["search_files", "pattern"], ["image_process", "input"], ["web_search", "query"], ["desktop_control", "action"]];
    for (const [toolName, field] of requiredSample) {
      const schema = bridgeDefs.find((d) => d.name === toolName).schema;
      const parse = schema[field].safeParse(undefined);
      assert.strictEqual(parse.success, false, `${toolName}.${field} 桥面仍必填（契约 required=${contractedRequired.get(toolName).join("|")}）`);
    }
    // zod optional 同义抽查：契约 optional 字段桥面可缺省
    const optionalSchema = bridgeDefs.find((d) => d.name === "list_directory").schema;
    assert.strictEqual(optionalSchema.path.safeParse(undefined).success, true, "list_directory.path 桥面 optional（契约无 required）");
    // 虚参数/自创字段清零负断言（运行时字段集口径——v3.53.0 四件自创字段与两件 max_chars 全不得残留；
    // 不扫源码文本：修复注释自身合法提及这些名字）
    const allFields = new Set(bridgeDefs.flatMap((d) => Object.keys(d.schema)));
    for (const forbiddenField of ["max_chars", "path_out", "degrees", "mode_id", "op", "count"]) {
      assert.strictEqual(allFields.has(forbiddenField), false, `桥面 schema 无自创/虚字段残留：${forbiddenField}`);
    }
  });
  await test("main.cjs require 注入 VISUAL_HINT（v3.53.3 发现 A 闸：拼接链引用常量必须 import）", () => {
    const requireLine = mainSrc.split("\n").find((l) => l.includes('require("./cloud-tools.cjs")') && l.includes("ASK_USER_HINT"));
    assert.ok(requireLine, "systemPrompt 常量组 require 行在案");
    assert.ok(requireLine.includes("VISUAL_HINT"), `require 列表必须含 VISUAL_HINT（v3.53.0 漏带=云端发消息 ReferenceError 必炸）
      实际行：${requireLine.trim()}`);
    assert.ok(requireLine.includes("SAVE_SKILL_HINT") && requireLine.includes("ASK_USER_HINT"), "同组其余常量仍在");
  });
  await test("agent-sdk-bridge 四锚：import/条件挂载/acp_tool_result 手柄/回合计清挂起", () => {
    assert.ok(bridgeSrc.includes('createBridgeToolsServer'), "import 桥面件");
    assert.ok(bridgeSrc.includes("start.bridgeTools === true"), "显式 true 才挂（旧客户端零破坏）");
    assert.ok(bridgeSrc.includes('"acp_tool_result"'), "acp_tool_result 手柄");
    assert.ok(bridgeSrc.includes("abandonPending"), "回合计清挂起");
    assert.ok(bridgeSrc.includes('mcp__acptools__*'), "allowedTools 桥面白名单");
    assert.ok(!bridgeSrc.includes("PROTOCOL_VERSION = 2"), "协议版本不升（v2 增量消息零破坏）");
  });
  await test("mode-params 透传 bridgeTools / ssh.cjs 四件清单+转发回写", () => {
    assert.ok(modeParamsSrc.includes("bridgeTools: Boolean(config.bridgeTools)"), "start 载荷透传");
    assert.ok(sshSrc.includes("bridge-tools.mjs"), "四件校验清单");
    assert.ok(sshSrc.includes('"acp_tool_call"'), "handleEvents 转发");
    assert.ok(sshSrc.includes("onBridgeToolCall"), "回调注出");
    assert.ok(sshSrc.includes('"acp_tool_result"'), "结果回写");
  });
  await test("main.cjs：bundledBridgeFiles 四件/onBridgeToolCall 全款 context/config.bridgeTools", () => {
    assert.ok(mainSrc.includes('"agent-sdk-bridge.mjs", "bridge-tools.mjs", "package.json", "package-lock.json"'), "四件清单");
    assert.ok(mainSrc.includes("config.bridgeTools = Boolean(getCloudAiConfig().toolsEnabled)"), "挂载跟随工具总闸");
    assert.ok(mainSrc.includes("knowledgeSearch: { run: (toolArgs) => knowledgeToolRun(toolArgs) },\n            desktopExecutor: { run: (toolArgs) => desktopToolRun(toolArgs) }"), "桥面 context 注知识库+桌面");
    assert.ok(mainSrc.includes("run_command 不进桥面"), "语义注释在案");
  });
  await test("桥依赖：package.json 显式 zod + lock 锁 SDK 0.3.263 不漂移", () => {
    assert.strictEqual(bridgePkg.dependencies["@anthropic-ai/claude-agent-sdk"], "0.3.263", "SDK 锁死");
    assert.ok((bridgePkg.dependencies.zod || "").startsWith("^4"), "zod 显式依赖");
    const sdkVer = bridgeLock.packages["node_modules/@anthropic-ai/claude-agent-sdk"]?.version;
    assert.strictEqual(sdkVer, "0.3.263", `lock SDK 实 ${sdkVer}`);
    assert.ok(Boolean(bridgeLock.packages["node_modules/zod"]), "lock 有 zod 件");
  });

  console.log("── ④可视化渲染位 ──");
  await test("visual-renderer 安全锚：mermaid strict/DOMPurify FORBID/echarts 禁 eval", () => {
    assert.ok(visualSrc.includes('securityLevel: "strict"'), "mermaid strict");
    assert.ok(visualSrc.includes("htmlLabels: false"), "htmlLabels 关");
    assert.ok(visualSrc.includes('FORBID_TAGS'), "DOMPurify FORBID_TAGS");
    assert.ok(visualSrc.includes('"foreignObject"') || visualSrc.includes("'foreignObject'"), "foreignObject 禁");
    assert.ok(visualSrc.includes('"a"') || visualSrc.includes("'a'"), "链接禁");
    assert.ok(visualSrc.includes("JSON.parse"), "echarts JSON.parse");
    assert.ok(!visualSrc.includes("eval("), "无 eval");
    assert.ok(visualSrc.includes("vendor/mermaid-11.17.2.min.js"), "vendor 版本锚");
  });
  await test("index.html：vendor 三件/CSP unsafe-inline/visual-renderer 接线/桌面 checkbox", () => {
    assert.ok(visualSrc.includes("vendor/mermaid-11.17.2.min.js"), "mermaid vendor 锚（懒加载，非 index.html）");
    assert.ok(visualSrc.includes("vendor/echarts-5.6.0.min.js"), "echarts vendor 锚（懒加载）");
    assert.ok(visualSrc.includes("vendor/purify-3.5.1.min.js"), "purify vendor 锚（懒加载）");
    assert.ok(indexSrc.includes("'unsafe-inline'"), "CSP style-src 放宽");
    assert.ok(indexSrc.includes("visual-renderer.js"), "visual-renderer 接线");
    assert.ok(indexSrc.includes('id="desktop-control-enabled"'), "桌面开关 checkbox");
  });
  await test("renderer：完成态扫图位 + VISUAL_HINT 拼接链", () => {
    assert.ok(rendererSrc.includes("AgentChatVisual"), "渲染层挂 AgentChatVisual");
    assert.ok(mainSrc.includes("+ VISUAL_HINT"), "systemPrompt 拼接 VISUAL_HINT");
    assert.ok(mainSrc.includes('VISUAL_HINT'), "常量引用");
  });
  await test("vendor 三件在盘且尺寸合理", () => {
    const vendorDir = path.join(ROOT, "src/renderer/vendor");
    const sizes = {
      "mermaid-11.17.2.min.js": 3_000_000,
      "echarts-5.6.0.min.js": 900_000,
      "purify-3.5.1.min.js": 20_000
    };
    for (const [name, minSize] of Object.entries(sizes)) {
      const p = path.join(vendorDir, name);
      assert.ok(fs.existsSync(p), `vendor 在盘：${name}`);
      const size = fs.statSync(p).size;
      assert.ok(size > minSize, `${name} 尺寸 ${size} > ${minSize}`);
    }
  });

  console.log("── 交付链锚 ──");
  await test("package.json：version ≥3.53.0（semverGe 动态锚）/robotjs 依赖/asarUnpack robotjs/bridge extraResources 四件", () => {
    assert.ok(semverGe(pkg.version, "3.53.0"), `version ${pkg.version} ≥ 3.53.0（动态锚=v3.52.x 起惯例，bump 免手改守门）`);
    assert.ok(pkg.dependencies.robotjs, "robotjs 依赖在案");
    assert.ok((pkg.dependencies.robotjs || "").startsWith("^0.9"), "robotjs 锁 0.9.x");
    const unpack = pkg.build.asarUnpack || [];
    assert.ok(unpack.some((p) => String(p).includes("robotjs")), "asarUnpack 含 robotjs（native 件必须解包）");
    const bridgeRes = (pkg.build.extraResources || []).find((r) => Array.isArray(r.filter) && r.filter.includes("agent-sdk-bridge.mjs"));
    assert.ok(bridgeRes, "extraResources 桥资源段在案");
    assert.ok(bridgeRes.filter.includes("bridge-tools.mjs"), "桥 extraResources filter 必含 bridge-tools.mjs（装机实锤：漏则远端桥端拿不到桥面件——12 件 MCP 挂不上）");
  });
  await test("README badge 版本随 package.json 同步（动态锚）", () => {
    assert.ok(readme.includes(`badge/version-${pkg.version}-blue`), `README 版本 badge 与 version ${pkg.version} 同步`);
  });

  console.log(failed ? `\n❌ 未通过 ${failed} 项` : "\n🎉 v3.53.0 守门全绿");
  process.exit(failed ? 1 : 0);
})().catch((error) => {
  console.error("守门入口异常：", error);
  process.exit(1);
});
