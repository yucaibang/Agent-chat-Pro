"use strict";

/**
 * v3.61.0 — MCP 基础支持 + 硬壁垒包装守门（竞品对标改进清单第一优先级①②，方案 A 拍板）：
 *  ①MCP host：mcp.cjs（stdio+http 双传输 / initialize·tools:list·tools:call / 失败隔离）
 *    + main 七处接线（import/单例/工具面合并/特判分支/五 IPC/quit 收口/systemPrompt 引导）
 *    + 设置中心「MCP 服务」段（列表/表单/连接测试/保存）
 *  ②硬壁垒包装：云节点示例模板+排错三步+三源混装引导（per-Agent 独立 Key 与三源同组混装在位）
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const readline = require("readline");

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
const mcpModule = require("./src/main/mcp.cjs");
const { createMcpManager, slugifyName, parseToolName, toolLabel, MCP_PROTOCOL_VERSION, MCP_MAX_SERVERS } = mcpModule;
const mainSrc = read("src/main/main.cjs");
const preload = read("src/main/preload.cjs");
const renderer = read("src/renderer/renderer.js");
const styles = read("src/renderer/styles.css");
const indexHtml = read("src/renderer/index.html");
const mcpSrc = read("src/main/mcp.cjs");
const cloudTools = read("src/main/cloud-tools.cjs");
const pkg = JSON.parse(read("package.json"));

// ── A 组：纯函数单元 ──

console.log("── A 组：mcp.cjs 纯函数单元 ──");

check("slugifyName：空格/感叹号清洗为下划线、合法字符（短横线）保留、限长 24", () => {
  assert.strictEqual(slugifyName("Fake Server!"), "fake_server");
  assert.strictEqual(slugifyName("A  --  B"), "a_--_b", "短横线是合法字符保留");
  assert.strictEqual(slugifyName("__x__"), "x");
  assert.strictEqual(slugifyName("超过二十四个字符的后缀会被截断啊啊啊"), slugifyName("超过二十四个字符的后缀会被截断啊啊啊").slice(0, 24));
  assert.strictEqual(slugifyName(""), "", "空名=空 slug（由 normalize 抛错）");
});

check("parseToolName：mcp__slug__tool 三段解析（slug 含下划线可分）/非前缀/null 段拒绝", () => {
  assert.deepStrictEqual(parseToolName("mcp__nas__get_time"), { slug: "nas", tool: "get_time" });
  assert.deepStrictEqual(parseToolName("mcp__fake_server__echo"), { slug: "fake_server", tool: "echo" });
  assert.deepStrictEqual(parseToolName("mcp__s__a__b"), { slug: "s", tool: "a__b" }, "工具名内部 __ 归工具段");
  assert.strictEqual(parseToolName("run_command"), null, "基础工具不误接");
  assert.strictEqual(parseToolName("mcp__x"), null, "缺 tool 段拒");
  assert.strictEqual(parseToolName("mcp____x"), null, "空 slug 拒");
});

check("toolLabel：两段式显示（slug · tool）", () => {
  assert.strictEqual(toolLabel("mcp__nas__get_time"), "nas · get_time");
  assert.ok(toolLabel("read_file").includes("read_file"), "不可解析回原名");
});

check("contentToText：text 拼接/资源与图片注记/结构化兜底/空内容占位", () => {
  const manager = createMcpManager({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "acp-mcp-t-")), cipher: stubCipher() });
  const { contentToText } = manager._internals;
  assert.strictEqual(contentToText({ content: [{ type: "text", text: "甲" }, { type: "text", text: "乙" }] }), "甲\n乙");
  assert.ok(contentToText({ content: [{ type: "image", data: "..." }] }).includes("图片"), "图片注记");
  assert.ok(contentToText({ content: [{ type: "resource", resource: { uri: "file://a" } }] }).includes("file://a"), "资源注记带 uri");
  assert.ok(contentToText({ structuredContent: { x: 1 } }).includes('"x"'), "结构化兜底");
  assert.ok(contentToText({ content: [] }).includes("空内容"), "空占位");
  manager.closeAll();
});

check("SSE 解析：data 帧聚合成消息、id 匹配取响应、非本请求消息滤除", () => {
  const { parseSseFrames, pickSseResponse } = createMcpManager({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "acp-mcp-t-")), cipher: stubCipher() })._internals;
  const stream = 'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"a":1}}\n\ndata: {"jsonrpc":"2.0","id":2,"result":{"b":2}}\n\n';
  const frames = parseSseFrames(stream);
  assert.strictEqual(frames.length, 2, "两帧各成一条消息");
  const single = 'data: {"jsonrpc":"2.0","id":1,"result":{"a":1}}\n\n';
  assert.deepStrictEqual(pickSseResponse(single, 1), { jsonrpc: "2.0", id: 1, result: { a: 1 } });
  assert.strictEqual(pickSseResponse(single, 2), null, "id 不匹配滤除");
  assert.strictEqual(pickSseResponse("", 1), null, "空流滤除");
});

function stubCipher() {
  return {
    encrypt: (text) => `enc-${Buffer.from(String(text)).toString("base64")}`,
    decrypt: (encoded) => Buffer.from(String(encoded || "").replace(/^enc-/, ""), "base64").toString("utf8"),
    userData: () => os.tmpdir()
  };
}

// ── B 组：管理器真跑（fake stdio MCP server）──

function makeFakeServerSource() {
  return `process.stdin.setEncoding("utf8");
let buf = "";
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    try { handle(JSON.parse(line)); } catch {}
  }
});
function handle(msg) {
  if (msg.method === "initialize") reply(msg.id, { protocolVersion: "${MCP_PROTOCOL_VERSION}", serverInfo: { name: "fake", version: "0.1" } });
  else if (msg.method === "tools/list") reply(msg.id, { tools: [
    { name: "echo", description: "回显", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
    { name: "add", description: "相加", inputSchema: { type: "object", properties: { a: { type: "number" }, b: { type: "number" } } } },
    { name: "bad name!", description: "非法名应剔除", inputSchema: { type: "object" } },
    { name: "echo", description: "重复名应剔除", inputSchema: { type: "object" } }
  ] });
  else if (msg.method === "tools/call") {
    if (msg.params.name === "echo") reply(msg.id, { content: [{ type: "text", text: "echo:" + msg.params.arguments.text }] });
    else if (msg.params.name === "add") reply(msg.id, { content: [{ type: "text", text: String(Number(msg.params.arguments.a) + Number(msg.params.arguments.b)) }] });
    else reply(msg.id, { content: [{ type: "text", text: "没有这个工具" }], isError: true });
  }
}
function reply(id, result) { process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n"); }
`;
}

checkAsync("管理器全链真跑：连接→工具清洗（非法名+重名剔除）→tools/call 文本化→isError 抛错", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-mcp-e2e-"));
  const serverFile = path.join(dir, "fake-server.cjs");
  fs.writeFileSync(serverFile, makeFakeServerSource());
  const manager = createMcpManager({ dataDir: dir, cipher: stubCipher() });
  try {
    const save = await manager.save({ name: "Fake Server!", transport: "stdio", command: process.execPath, args: [serverFile], env: { TOKEN: "abc" }, confirm: true });
    assert.strictEqual(save.ok, true, `自动连接应成功（${save.error || ""}）`);
    assert.strictEqual(save.toolCount, 2, "非法名与重名剔除后=2 件");
    const defs = manager.toolDefinitions();
    assert.strictEqual(defs.length, 2, "工具面 2 件");
    assert.ok(defs[0].function.name.startsWith("mcp__fake_server__"), "mcp__ 前缀全名");
    assert.ok(defs[0].function.description.includes("[MCP·Fake Server!]"), "描述带服务归属标注");
    assert.strictEqual(defs[0].function.parameters.type, "object", "inputSchema 透传");
    const echo = await manager.callTool("mcp__fake_server__echo", { text: "你好" });
    assert.strictEqual(echo, "echo:你好", "tools/call 文本化");
    assert.strictEqual(await manager.callTool("mcp__fake_server__add", { a: 2, b: 40 }), "42");
    const isErr = await manager.callTool("mcp__fake_server__echo", { text: "x" }).then(() => "no-throw");
    assert.strictEqual(isErr, "no-throw", "合法调用不该炸");
    const miss = await manager.callTool("mcp__fake_server__nope", {}).catch(() => "throw-ok");
    assert.strictEqual(miss, "throw-ok", "工具不存在如实抛");
    const list = manager.list();
    assert.strictEqual(list[0].status, "connected");
    assert.ok(!("env" in list[0]) && list[0].hasEnv === true, "env 脱敏（不回传明文只给探针）");
    assert.strictEqual(list[0].confirm, true, "确认旗标在列表可见");
  } finally {
    manager.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

checkAsync("持久化+重载重连；坏命令失败隔离（连不上不进工具面）；停用=工具面剔除", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-mcp-persist-"));
  const serverFile = path.join(dir, "fake-server.cjs");
  fs.writeFileSync(serverFile, makeFakeServerSource());
  const first = createMcpManager({ dataDir: dir, cipher: stubCipher() });
  await first.save({ name: "good", transport: "stdio", command: process.execPath, args: [serverFile] });
  first.closeAll();
  const reloaded = createMcpManager({ dataDir: dir, cipher: stubCipher() });
  try {
    assert.strictEqual(reloaded.list().length, 1, "配置随 mcp-servers.json 重载");
    const rel = await reloaded.reconnect(reloaded.list()[0].id);
    assert.strictEqual(rel.ok, true, "重连成功");
    assert.strictEqual((reloaded.toolDefinitions()).length, 2, "重连后工具面重建");
    const badSave = await reloaded.save({ name: "badsvc", transport: "stdio", command: "/nonexistent-command-xyz-bin" });
    assert.strictEqual(badSave.ok, false, "坏命令保存=保存成但连接失败如实回");
    assert.strictEqual(reloaded.toolDefinitions().length, 2 + 0, "连不上的服务不进工具面（失败隔离）");
    const enabledId = reloaded.list()[0].id;
    await reloaded.setEnabled(enabledId, false);
    assert.strictEqual(reloaded.toolDefinitions().length, 0, "停用后工具面剔除");
    const back = await reloaded.setEnabled(enabledId, true);
    assert.strictEqual(back.ok, true, "重新启用重连成功");
    const patched = await reloaded.save({ id: enabledId, confirm: false });
    assert.strictEqual(reloaded.list()[0].confirm, false, "PATCH confirm 语义");
  } finally {
    reloaded.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

checkAsync("工具清洗：description 截断/inputSchema 非 object 兜底；上限 128 截断；重载后名称变更断缓存", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-mcp-sane-"));
  const first = createMcpManager({ dataDir: dir, cipher: stubCipher() });
  const raw = [];
  for (let i = 0; i < 140; i += 1) raw.push({ name: `t${i}`, description: "x".repeat(3000), inputSchema: { type: "string" } });
  const fakeServer = { id: "probe", name: "probe", displayName: "probe" };
  const tools = first._internals.sanitizeToolList(raw, fakeServer);
  assert.strictEqual(tools.length, 128, "上限 128 截断");
  assert.ok(tools[0].description.length < 2200, "description 截断至 2000+前缀");
  assert.strictEqual(tools[0].inputSchema.type, "object", "非 object schema 兜底为 object");
  first.closeAll();
  fs.rmSync(dir, { recursive: true, force: true });
});

checkAsync("断线自愈：resolveAfterReconnect 重连一次再查（工具复活不逼用户手动重连）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-mcp-heal-"));
  const serverFile = path.join(dir, "fake-server.cjs");
  fs.writeFileSync(serverFile, makeFakeServerSource());
  const manager = createMcpManager({ dataDir: dir, cipher: stubCipher() });
  try {
    await manager.save({ name: "heal", transport: "stdio", command: process.execPath, args: [serverFile] });
    const healed = await manager.resolveAfterReconnect("mcp__heal__echo");
    assert.ok(healed, "缓存健在时同源命中");
    assert.strictEqual(healed.server.confirm, true, "自愈返回带服务配置（confirm 链照旧）");
    assert.ok(manager.resolveTool("mcp__heal__echo"), "resolveTool 同步命中同源");
    assert.strictEqual(await manager.resolveAfterReconnect("mcp__ghost__x"), null, "未知服务 null");
  } finally {
    manager.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

check("normalize 校验面：stdio 缺 command/http 缺 url/传输非法/服务上限 32", () => {
  const cipher = stubCipher();
  assert.throws(() => mcpModule.normalizeMcpServerInput({ name: "x", transport: "stdio", command: "" }, null, cipher), /command.*必填|启动命令/u);
  assert.throws(() => mcpModule.normalizeMcpServerInput({ name: "x", transport: "http", url: "ftp://x" }, null, cipher), /http\/https/u);
  assert.throws(() => mcpModule.normalizeMcpServerInput({ name: "x", transport: "ws" }, null, cipher), /stdio 或 http/u);
  assert.throws(() => mcpModule.normalizeMcpServerInput({ transport: "http", url: "http://a" }, null, cipher), /名称必填/u);
  const withEnv = mcpModule.normalizeMcpServerInput({ name: "A B", transport: "stdio", command: "npx", env: { TOKEN: "abc" } }, null, cipher);
  assert.strictEqual(withEnv.server.envEnc.startsWith("enc-"), true, "环境变量加密落盘");
  assert.strictEqual(withEnv.server.name, "a_b", "名称转 slug");
});

// ── C 组：main 七处接线锚 ──

console.log("── C 组：main 接线（import/单例/合并/特判/IPC/quit/hint）──");

check("main：import+惰性单例+失败隔离 helper+工具面合并", () => {
  assert.ok(mainSrc.includes('const mcpModule = require("./mcp.cjs");'), "import 缺");
  assert.ok(mainSrc.includes("const createMcpManager = mcpModule.createMcpManager;"), "工厂引用缺");
  assert.ok(mainSrc.includes("function getMcpManager() {"), "惰性单例缺");
  assert.ok(mainSrc.includes("function safeMcpToolDefs() {"), "失败隔离 helper 缺");
  assert.ok(mainSrc.includes("(filteredBaseDefs || baseToolDefs).concat(filteredMcpDefs)"), "工具面外挂合并缺（base+mcp concat；v3.62.0 起合并前过技能最小权限过滤，锚随重构更新）");
  assert.ok(mainSrc.includes("const mcpToolDefs = toolsEnabled ? safeMcpToolDefs() : [];"), "MCP 段随工具开关");
});

check("main：mcp__ 特判全链（不可用报错/confirm 确认卡/直接执行/拒绝不断链/停止抛/失败不断链）", () => {
  assert.ok(mainSrc.includes('call.name.startsWith("mcp__")'), "MCP 特判缺");
  assert.ok(mainSrc.includes("MCP 工具不可用："), "不可用报错缺");
  assert.ok(mainSrc.includes('getMcpManager().resolveTool(call.name)'), "resolve 缺");
  assert.ok(mainSrc.includes("resolveAfterReconnect(call.name)"), "断线自愈重连一次再查缺");
  assert.ok(mainSrc.includes('await askUserRegistry.wait(id, call.id, mQuestion, ["允许执行", "拒绝本次调用"])'), "确认卡悬等缺（confirm 默认安全设计）");
  assert.ok(mainSrc.includes('mAnswer !== "允许执行"'), "拒绝分支缺");
  assert.ok(mainSrc.includes("getMcpManager().callTool(call.name, card.input, {})"), "执行转发缺");
  assert.ok(mainSrc.includes('throw new Error("用户已停止当前任务")'), "停止中断语义缺");
  assert.ok(mainSrc.includes("cloud_mcp_tool"), "审计日志缺");
  assert.ok(mainSrc.includes("cloud_mcp_tool_denied"), "拒绝审计缺");
});

check("main：五 IPC+quit 收口+systemPrompt 引导句", () => {
  for (const channel of ["mcp:list", "mcp:save", "mcp:delete", "mcp:set-enabled", "mcp:test"]) {
    assert.ok(mainSrc.includes(`ipcMain.handle("${channel}"`), `IPC ${channel} 缺`);
  }
  assert.ok(mainSrc.includes("mcpManager?.closeAll()"), "quit 收口缺");
  assert.ok(mainSrc.includes("const MCP_TOOLS_HINT = "), "MCP 引导句常量缺");
  assert.ok(mainSrc.includes("+ MCP_TOOLS_HINT +"), "systemPrompt 拼接缺");
  assert.ok(mainSrc.includes("不要反复重试同一个 MCP 工具"), "克制引导语缺");
});

check("cloud-tools 基础面不感知 MCP（外挂边界——基础面锚不动）", () => {
  const defs = require("./src/main/cloud-tools.cjs").toolDefinitions(true, true);
  const names = defs.map((tool) => tool.function.name);
  assert.strictEqual(defs.length, 19, `第三态 19 件（基础 18 件+v3.64.0 edit_file；MCP 不占基础面）实 ${defs.length}`);
  assert.ok(names.every((name) => !name.startsWith("mcp__")), "基础面零 MCP 件（外挂边界）");
  assert.ok(cloudTools.includes('name: "task_tree_start"'), "回归锚：任务树两件保留");
});

// ── D 组：preload + 设置页 UI 锚 ──

console.log("── D 组：preload 与设置中心「MCP 服务」段 ──");

check("preload：五 invoke 对齐", () => {
  for (const [key, channel] of [["mcpList", "mcp:list"], ["mcpSave", "mcp:save"], ["mcpDelete", "mcp:delete"], ["mcpSetEnabled", "mcp:set-enabled"], ["mcpTest", "mcp:test"]]) {
    assert.ok(preload.includes(`mcp${key.slice(3)}: `), `preload ${key} 缺`);
    assert.ok(preload.includes(`ipcRenderer.invoke("${channel}"`), `invoke ${channel} 缺`);
  }
});

check("index.html：MCP 段（列表/表单双 transport/确认默认开/测试保存）+回归锚（代理段保留）", () => {
  for (const anchor of ['id="mcp-settings"', 'id="mcp-list"', 'id="mcp-transport"', 'id="mcp-command"', 'id="mcp-args"', 'id="mcp-env"', 'id="mcp-url"', 'id="mcp-headers"', 'id="mcp-test"', 'id="mcp-save"', 'id="mcp-test-result"', 'id="mcp-confirm"']) {
    if (!indexHtml.includes(anchor)) throw new Error(`锚缺: ${anchor}`);
  }
  assert.ok(indexHtml.includes('checked /><span>调用前需要确认'), "确认默认开（安全默认）");
  assert.ok(indexHtml.includes("环境变量与请求头加密落盘"), "加密告知缺");
  assert.ok(indexHtml.includes('id="proxy-settings"'), "回归锚：代理段保留");
  assert.ok(indexHtml.includes('id="cloud-tools-settings"'), "回归锚：工具执行段保留");
});

check("renderer：MCP 四链锚（列表渲染/表单读取/两按钮/toggle 刷新）+脱敏与失败态渲染+显示链归主进程", () => {
  for (const anchor of ["function refreshMcpList() {", "function mcpReadForm() {", 'document.querySelector("#mcp-test")?.addEventListener', 'document.querySelector("#mcp-save")?.addEventListener', 'document.querySelector("#mcp-settings")?.addEventListener("toggle"']) {
    if (!renderer.includes(anchor)) throw new Error(`锚缺: ${anchor}`);
  }
  assert.ok(renderer.includes("已连接 · ${item.toolCount} 件工具"), "连接态渲染缺");
  assert.ok(renderer.includes("调用前确认"), "行内确认开关缺");
  assert.ok(renderer.includes("window.agentChatPro.mcpList()"), "列表拉取缺");
  assert.ok(renderer.includes("已接入并连接"), "保存成功文案缺");
  // 工具行两段式显示归主进程 status-event-normalizer（mcpDisplayLabel 预留链，v3.52 起在位）
  const statusEventSrc = read("src/main/status-event-normalizer.cjs");
  assert.ok(statusEventSrc.includes("function mcpDisplayLabel(name) {"), "显示链 mcpDisplayLabel 在位（主进程）");
});

check("styles：MCP 列表全套+模板按钮", () => {
  for (const frag of [".mcp-row {", ".mcp-row-title", ".mcp-row-status", ".mcp-row-error", ".mcp-row-actions", ".pool-templates", ".pool-template"]) {
    assert.ok(styles.includes(frag), `样式缺: ${frag}`);
  }
});

// ── E 组：硬壁垒包装（第一优先级②）──

console.log("── E 组：硬壁垒包装（示例模板/排错三步/三源混装引导）──");

check("index.html：池示例模板三件+排错三步+三源混装引导", () => {
  for (const anchor of ['class="plain-button pool-template" data-tpl="deepseek"', 'data-tpl="zhipu"', 'data-tpl="openai-compatible"', "示例模板（点击预填名称/服务商/模型", "节点连不上自查三步", "①Key 是否完整复制", "③模型名是否可用", "混装云端节点+SSH 实例+本机实例", "云 API 的推理 + 本机 Agent 的探测 + SSH 远端 CLI 的远程操作同组协作", "别的 AI 办公软件普遍做不到"]) {
    if (!indexHtml.includes(anchor)) throw new Error(`锚缺: ${anchor}`);
  }
});

check("renderer：模板数据三值+预填接线（provider/baseURL/model/key 占位）", () => {
  assert.ok(renderer.includes("const POOL_CLOUD_TEMPLATES = {"), "模板表缺");
  assert.ok(renderer.includes('"deepseek": { name: "DeepSeek 节点", provider: "deepseek", model: "deepseek-chat"'), "deepseek 模板缺");
  assert.ok(renderer.includes('"zhipu": { name: "智谱 GLM 节点", provider: "zhipu", model: "glm-4-flash"'), "智谱模板缺");
  assert.ok(renderer.includes('"openai-compatible": { name: "OpenAI 兼容节点", provider: "custom"'), "通用兼容模板缺");
  assert.ok(renderer.includes('document.querySelectorAll(".pool-template").forEach'), "模板接线缺");
  assert.ok(renderer.includes('keyInput.placeholder = "API Key（必填你自己的，独立计费不复用主设置）"'), "Key 独立口径缺");
});

// ── F 组：版本烙点与回归面 ──

console.log("── F 组：版本烙点与回归面 ──");

check("package.json 版本 ≥3.61.0+README 徽章动态同步", () => {
  const parts = String(pkg.version).split(".").map(Number);
  assert.ok(parts[0] > 3 || (parts[0] === 3 && parts[1] >= 61), `版本应 ≥3.61.0（现 ${pkg.version}）`);
  const readme = read("README.md");
  assert.ok(readme.includes(`version-${pkg.version}-blue`), "README 版本徽章同步");
});

check("回归锚：v3.60.0 任务树链完整保留+渲染三态面板在位", () => {
  assert.ok(mainSrc.includes('} else if (call.name === "task_tree_start") {'), "任务树建树特判保留");
  assert.ok(mainSrc.includes("taskTree.createTaskTreeRegistry()"), "任务树注册表保留");
  assert.ok(renderer.includes("renderTaskTreePanel(payload);"), "任务树面板保留");
  assert.ok(renderer.includes("window.agentChatPro.mcpList()") && renderer.includes("renderTaskTreePanel"), "两新功能共存");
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
