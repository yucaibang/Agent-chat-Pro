"use strict";

/**
 * v3.60.0 — 任务树 Harness 化守门（设计案 s2 落码·方向①+④，参照 DSH-better-sidebar
 * 任务面板/文件树 git 形态，调研报告 2027-01-01）：
 *  ①方向①：task-tree.cjs 六态状态机（计划/执行/验收/重试/暂停/续跑）+树上限/重试预算
 *    +task_tree_start / task_node_status 两工具+节点级审批闸（加闸不放行，命令级闸照旧）
 *  ②方向④：三态面板（计划态勾选跳过/执行态高亮/验收态自检结论+认可打回两键）+三 IPC
 *  ③开发面板改造（用户令「开发面板也得改」）：git 状态只读面+文件树 git 着色+feed 改动分组
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

let passed = 0;
let failed = 0;
const failures = [];
/** async 校验队列：同步组即时跑，async 组串行收尾真跑（防 await 断言假绿） */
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
const taskTree = require("./src/main/task-tree.cjs");
const devIdeModule = require("./src/main/dev-ide.cjs");
const renderer = read("src/renderer/renderer.js");
const styles = read("src/renderer/styles.css");
const mainSrc = read("src/main/main.cjs");
const cloudTools = read("src/main/cloud-tools.cjs");
const devIde = read("src/main/dev-ide.cjs");
const preload = read("src/main/preload.cjs");
const pkg = JSON.parse(read("package.json"));

// ── A 组：六态状态机真跑 ──

console.log("── A 组：task-tree 六态状态机真跑 ──");

const mkTree = () => taskTree.createTaskTree("验证用树", [
  { id: "n1", title: "节点一" },
  { id: "n2", title: "节点二", retryBudget: 2 },
  { id: "n3", title: "节点三", policy: "ask" }
]);

check("计划→执行→验收→完成 主链（planned→executing→verifying→done）", () => {
  const tree = mkTree();
  assert.strictEqual(taskTree.transition(tree, "n1", "start").node.state, "executing");
  assert.strictEqual(taskTree.transition(tree, "n1", "verify-request", { note: "做完了" }).node.state, "verifying");
  const r = taskTree.transition(tree, "n1", "verify-pass", { note: "自检通过" });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.node.state, "done");
  assert.strictEqual(tree.startedTick > 0, true, "首 start 应回填 startedTick");
});

check("执行态非法转移拒（planned 不可直 verify-pass；done 定格不可再动）", () => {
  const tree = mkTree();
  const r0 = taskTree.transition(tree, "n1", "verify-pass");
  assert.strictEqual(r0.ok, false, "planned 直接 verify-pass 应拒");
  assert.ok(r0.reason.includes("非法转移"));
  taskTree.transition(tree, "n1", "start");
  taskTree.transition(tree, "n1", "verify-request", { note: "x" });
  taskTree.transition(tree, "n1", "verify-pass");
  assert.strictEqual(taskTree.transition(tree, "n1", "start").ok, false, "done 定格后再 start 应拒");
  assert.strictEqual(taskTree.transition(tree, "n1", "reject").ok, false, "done 定格后打回也应拒");
});

check("重试预算：failed→retry（预算内）→…→超预算定格失败", () => {
  const tree = mkTree();
  const run = () => {
    taskTree.transition(tree, "n2", "start");
    taskTree.transition(tree, "n2", "verify-request", { note: "x" });
    return taskTree.transition(tree, "n2", "verify-fail", { note: "又失败" });
  };
  assert.strictEqual(run().node.state, "failed", "第一次尝试（attempts=1）失败");
  assert.strictEqual(taskTree.transition(tree, "n2", "retry").ok, true, "预算 2 内可重试");
  assert.strictEqual(taskTree.transition(tree, "n2", "start").node.attempts, 2, "第二次尝试 attempts=2");
  run();
  const r = taskTree.transition(tree, "n2", "retry");
  assert.strictEqual(r.ok, false, "2/2 已用尽不可再 retry");
  assert.ok(r.reason.includes("重试预算已用尽"));
  assert.strictEqual(tree.byId.get("n2").state, "failed", "定格失败");
});

check("用户打回=预算内自动重排（reject→failed→retrying，autoRetry 旗标）", () => {
  const tree = mkTree();
  taskTree.transition(tree, "n1", "start");
  taskTree.transition(tree, "n1", "verify-request", { note: "x" });
  const r = taskTree.transition(tree, "n1", "reject", { reason: "用户验收打回" });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.autoRetry, true, "预算内打回应自动重排");
  assert.strictEqual(r.node.state, "retrying");
  assert.strictEqual(r.node.note, "用户验收打回");
});

check("暂停/续跑（pause 存原态，resume 回原态）+ 勾选跳过/恢复后可再 start", () => {
  const tree = mkTree();
  taskTree.transition(tree, "n1", "start");
  assert.strictEqual(taskTree.transition(tree, "n1", "pause").node.state, "paused");
  assert.strictEqual(taskTree.transition(tree, "n1", "resume").node.state, "executing");
  assert.strictEqual(taskTree.transition(tree, "n2", "skip").node.state, "skipped");
  assert.strictEqual(taskTree.transition(tree, "n2", "unskip").node.state, "planned");
  assert.strictEqual(taskTree.transition(tree, "n2", "start").ok, true, "unskip 回 planned 后 start 应成功");
});

check("计划态勾选跳过的节点不可直接 start（skipped 定格，须先恢复）", () => {
  const tree = mkTree();
  taskTree.transition(tree, "n1", "skip");
  const r = taskTree.transition(tree, "n1", "start");
  assert.strictEqual(r.ok, false);
  assert.ok(r.reason.includes("skipped"));
});

check("超限截断：33 节点截到 32（如实上报 dropped）、深度 5 丢子树、缺 id/title/id 重复剔除", () => {
  const many = Array.from({ length: 33 }, (_, i) => ({ id: `n${i + 1}`, title: `节点${i + 1}` }));
  const t1 = taskTree.createTaskTree("上限", many);
  assert.strictEqual(t1.nodeCount, 32, "应截到 MAX_TREE_NODES");
  assert.ok(t1.dropped.length >= 1 && t1.dropped[0].includes("上限"), "截断要如实上报");
  const t2 = taskTree.createTaskTree("深度", [
    { id: "a", title: "一层", children: [{ id: "b", title: "二层", children: [{ id: "c", title: "三层", children: [{ id: "d", title: "四层", children: [{ id: "e", title: "五层应丢" }] }] }] }] }
  ]);
  assert.strictEqual(t2.byId.has("e"), false, "第五层应丢弃");
  assert.ok(t2.dropped.some((d) => d.includes("深度")), "深度截断如实上报");
  const t3 = taskTree.createTaskTree("脏节点", [
    { title: "无 id 应剔" }, { id: "x", title: "首个 x 入树" }, { id: "x", title: "重复 id 应剔" }, { id: "ok", title: "合法" }
  ]);
  assert.strictEqual(t3.nodeCount, 2, "合法 x 与 ok 两个入树（重复判据=已入树的 id 再现）");
  assert.strictEqual(t3.dropped.length, 2, "缺 id 与重复 id 各报一条");
});

check("快照/展平/摘要：DFS 序 index 与 depth、digest 计数、nextRunnableNode 取首个待跑", () => {
  const tree = taskTree.createTaskTree("结构", [
    { id: "a", title: "根", children: [{ id: "a1", title: "子一" }, { id: "a2", title: "子二" }] },
    { id: "b", title: "次根" }
  ]);
  const flat = taskTree.flattenNodes(tree);
  assert.deepStrictEqual(flat.map((n) => n.node.id), ["a", "a1", "a2", "b"]);
  assert.strictEqual(flat[1].index, "1.1");
  assert.strictEqual(flat[1].depth, 2);
  taskTree.transition(tree, "a", "start");
  taskTree.transition(tree, "a", "verify-request", { note: "自检完成" });
  const snap = taskTree.treeSnapshot(tree);
  assert.ok(snap.digest.active >= 1, "digest 应计 active");
  assert.strictEqual(snap.nodes.find((n) => n.id === "a1").depth, 2, "快照平铺带 depth");
  // DFS 序首个 planned：a 在 verifying 非待跑，a1 是首个可执行节点
  assert.strictEqual(taskTree.nextRunnableNode(tree).id, "a1");
});

// ── B 组：节点级审批/验收悬等注册表真跑（async 串行收尾）──

console.log("── B 组：悬等注册表（审批=拒绝语义/验收=超时自动认可）──");

checkAsync("验收悬等超时=auto-approved；审批悬等超时=timeout（拒绝语义，两超时分叉）", async () => {
  const reg = taskTree.createTaskTreeRegistry({ verifyTimeoutMs: 120, approveTimeoutMs: 120 });
  const [verify, approve] = await Promise.all([reg.wait("r1", "n1", "verify"), reg.wait("r1", "n2", "approve")]);
  assert.strictEqual(verify, taskTree.TASK_TREE_VERIFY_AUTO_APPROVED, "验收超时=自动认可（防用户离场整树卡死）");
  assert.strictEqual(approve, taskTree.TASK_TREE_APPROVAL_TIMEOUT, "审批超时=拒绝语义（未获批准必须改道）");
});

checkAsync("respond 认可/打回如实回传；停止=cancelAll 收 STOPPED；pendingCount 清零", async () => {
  const reg = taskTree.createTaskTreeRegistry({ verifyTimeoutMs: 60000 });
  const p1 = reg.wait("r2", "n3", "verify");
  const p2 = reg.wait("r2", "n4", "approve");
  assert.strictEqual(reg.respond("r2", "n3", "accepted").ok, true);
  assert.strictEqual(reg.respond("r2", "n4", "rejected").ok, true);
  assert.deepStrictEqual(await Promise.all([p1, p2]), ["accepted", "rejected"]);
  assert.strictEqual(reg.pendingCount(), 0, "回应后悬等应清零");
  const p3 = reg.wait("r3", "n1", "verify");
  assert.strictEqual(reg.cancelAll("r3"), 1);
  assert.strictEqual(await p3, taskTree.TASK_TREE_STOPPED);
});

// ── C 组：两工具定义 + main 接线锚 ──

console.log("── C 组：task_tree_start / task_node_status 工具与 main 接线 ──");

check("cloud-tools：两工具定义（openAI 格式+参数面锚）+TASK_TREE_HINT 导出", () => {
  assert.ok(cloudTools.includes('name: "task_tree_start"'), "task_tree_start 定义缺");
  assert.ok(cloudTools.includes('name: "task_node_status"'), "task_node_status 定义缺");
  assert.ok(cloudTools.includes('enum: ["start", "verify-request", "verify-pass", "verify-fail", "retry"]'), "phase 枚举缺");
  assert.ok(cloudTools.includes('policy: { type: "string", enum: ["auto", "ask"]'), "policy 枚举缺");
  assert.ok(cloudTools.includes('required: ["objective", "nodes"]'), "建树必填面缺");
  assert.ok(cloudTools.includes("const TASK_TREE_HINT = "), "任务树约定段缺");
  assert.ok(cloudTools.includes("TASK_TREE_HINT,"), "约定段导出缺");
  assert.ok(cloudTools.includes("一次对话只维护一棵树") && cloudTools.includes("每节点只做该节点目标内的事"), "推进纪律两条缺");
  assert.ok(cloudTools.includes("简单任务（单步问答、闲聊、一句话修改）禁止建树"), "克制口径缺");
});

check("main：import+注册表+树仓（LRU 上限）+systemPrompt 拼接+两特判接线", () => {
  assert.ok(mainSrc.includes('const taskTree = require("./task-tree.cjs");'), "模块 import 缺");
  assert.ok(mainSrc.includes("taskTree.createTaskTreeRegistry()"), "注册表构建缺");
  assert.ok(mainSrc.includes("const taskTrees = new Map();"), "活跃树仓缺");
  assert.ok(mainSrc.includes("TASK_TREES_MAX"), "树仓 LRU 上限缺");
  assert.ok(mainSrc.includes("+ TASK_TREE_HINT +"), "systemPrompt 约定段拼接缺");
  assert.ok(mainSrc.includes('} else if (call.name === "task_tree_start") {'), "建树特判缺");
  assert.ok(mainSrc.includes('} else if (call.name === "task_node_status") {'), "推进特判缺");
  assert.ok(mainSrc.includes("taskTreeStore(id, tree)"), "建树入仓调用缺");
  assert.ok(mainSrc.includes("taskTreeEmit(event.sender, id)"), "快照推送调用缺");
});

check("main：节点级审批闸（policy=ask 悬等+超时拒绝+旗标清）与验收悬等（认可/打回/超时自动认可）", () => {
  assert.ok(mainSrc.includes("node.pendingApproval = true; // 面板「待批准」旗标（非状态机态；resolve 即清）"), "待批准旗标置位缺");
  assert.ok(mainSrc.includes("node.pendingApproval = false;"), "旗标 resolve 后清除缺");
  assert.ok(mainSrc.includes('await taskTreeRegistry.wait(id, nodeId, "approve")'), "审批悬等缺");
  assert.ok(mainSrc.includes("TASK_TREE_APPROVAL_TIMEOUT"), "审批超时拒绝分支缺");
  assert.ok(mainSrc.includes("不得擅自改低 policy 绕过。"), "越权拒绝引导语义缺");
  assert.ok(mainSrc.includes('await taskTreeRegistry.wait(id, nodeId, "verify")'), "验收悬等缺");
  assert.ok(mainSrc.includes("verify-request 必须附 note（一句话自检结论"), "自检结论必附缺");
  assert.ok(mainSrc.includes("验收超时自动认可（用户可能离场）"), "自动认可分支缺");
  assert.ok(mainSrc.includes("已自动重排（剩余预算"), "打回自动重排引导缺");
  assert.ok(mainSrc.includes("重试预算已用尽（"), "预算用尽停下语义缺");
  assert.ok(mainSrc.includes("不要擅自重建树绕过。"), "绕过禁令缺");
});

check("main：停止链双收口（群停+单停两处 cancelAll）+ 停止回填对齐 ask_user 语义", () => {
  const hits = mainSrc.split("try { taskTreeRegistry.cancelAll(id); } catch {}").length - 1;
  assert.ok(hits >= 2, `群停与单停两处都要收口（现 ${hits} 处）`);
  assert.ok(mainSrc.includes('throw new Error("用户已停止当前任务")'), "停止中断语义缺");
});

check("main：面板三 IPC（task-tree:accept/reject/toggle）+勾选走状态机 skip/unskip", () => {
  assert.ok(mainSrc.includes('ipcMain.handle("task-tree:accept"'), "认可 IPC 缺");
  assert.ok(mainSrc.includes('ipcMain.handle("task-tree:reject"'), "打回 IPC 缺");
  assert.ok(mainSrc.includes('ipcMain.handle("task-tree:toggle"'), "勾选 IPC 缺");
  assert.ok(mainSrc.includes('Boolean(payload?.skip) ? "skip" : "unskip"'), "勾选事件映射缺");
  assert.ok(mainSrc.includes("任务树不存在或已过期"), "树过期如实返回缺");
});

// ── D 组：preload + renderer 三态面板锚 ──

console.log("── D 组：preload 通道与 renderer 三态面板 ──");

check("preload：专用事件通道+三 invoke（accept/reject/toggle）", () => {
  assert.ok(preload.includes('ipcRenderer.on("chat:task-tree-event"'), "专用通道缺");
  assert.ok(preload.includes("onTaskTreeEvent:"), "onTaskTreeEvent 缺");
  assert.ok(preload.includes('ipcRenderer.invoke("task-tree:accept"'), "accept invoke 缺");
  assert.ok(preload.includes('ipcRenderer.invoke("task-tree:reject"'), "reject invoke 缺");
  assert.ok(preload.includes('ipcRenderer.invoke("task-tree:toggle"'), "toggle invoke 缺");
});

check("renderer：三态面板（快照全量重渲染+死引用清理+plans 勾选+验收两键+待批准卡）", () => {
  assert.ok(renderer.includes("function renderTaskTreePanel(payload) {"), "面板函数缺");
  assert.ok(renderer.includes("const taskTreePanels = new Map();"), "面板仓缺");
  assert.ok(renderer.includes("taskTreePanels.delete(requestId); // 切对话后的死引用"), "死引用清理缺");
  assert.ok(renderer.includes('panel.className = "task-tree";'), "面板容器缺");
  assert.ok(renderer.includes('"task-tree-body"'), "渲染体缺");
  assert.ok(renderer.includes("tree.digest"), "digest 摘要用上");
  assert.ok(renderer.includes('"task-tree-toggle"'), "计划态勾点缺");
  assert.ok(renderer.includes('taskTreeToggle?.({ requestId, nodeId: node.id, skip: node.state !== "skipped" })'), "勾选回传缺");
  assert.ok(renderer.includes('accept.textContent = node.pendingApproval ? "批准执行" : "认可 ✓"'), "认可/批准双形态缺");
  assert.ok(renderer.includes('reject.textContent = node.pendingApproval ? "不批准" : "打回 ↺"'), "打回双形态缺");
  assert.ok(renderer.includes('window.agentChatPro.taskTreeAccept?.({ requestId, nodeId: node.id })'), "认可 IPC 调用缺");
  assert.ok(renderer.includes('window.agentChatPro.taskTreeReject?.({ requestId, nodeId: node.id })'), "打回 IPC 调用缺");
  assert.ok(renderer.includes("AI 自检：${node.note}"), "验收态自检结论行缺");
  assert.ok(renderer.includes("该节点为高危节点，等待你批准后才开始执行"), "待批准卡文案缺");
  assert.ok(renderer.includes("快照为平铺节点（treeSnapshot"), "平铺结构锚缺");
  assert.ok(renderer.includes("window.agentChatPro.onTaskTreeEvent?.((payload) => {"), "事件订阅绑定缺");
  assert.ok(renderer.includes("renderTaskTreePanel(payload);"), "订阅转发缺");
});

check("styles：三态面板全套（勾点/执行高亮/验收/打回键/深度缩进）", () => {
  for (const frag of [".task-tree {", ".task-tree-body", ".task-tree-toggle", ".task-tree-executing", ".task-tree-verifying", ".task-tree-btn {", ".task-tree-btn-reject", ".task-tree-depth-2", ".task-tree-node"]) {
    assert.ok(styles.includes(frag), `样式缺: ${frag}`);
  }
});

// ── E 组：开发面板改造（git 着色+改动分组）──

console.log("── E 组：开发面板改造（git 只读面+文件树着色+feed 分组）──");

check("dev-ide：git 状态只读面（porcelain 解析+前缀换算+改名取新+失败 null）+local list 接线", () => {
  assert.ok(devIde.includes("async function localGitStatus(abs) {"), "git 面函数缺");
  assert.ok(devIde.includes('"git", ["rev-parse", "--show-prefix"]'), "仓库前缀换算缺");
  assert.ok(devIde.includes('"git", ["status", "--porcelain", "--untracked-files=normal"]'), "porcelain 查询缺");
  assert.ok(devIde.includes('const arrow = p.indexOf(" -> ");'), "改名行取新路径缺");
  assert.ok(devIde.includes("折叠目录行不映射单文件"), "目录行跳过缺");
  assert.ok(devIde.includes("只读不写，失败（无仓库/无 git/超时 8s）一律返回 null"), "只读边界声明缺");
  assert.ok(devIde.includes("localGitStatus,"), "导出缺");
  const seg = devIde.split("async list({ config, rel }) {")[1]?.split("async read(")?.[0] || "";
  assert.ok(seg.includes('rel === "" ? await localGitStatus(abs) : undefined'), "根目录顺带查一次接线缺");
  assert.ok(seg.includes("仅根目录列出时顺带查一次全仓 git 状态"), "接线注释缺");
});

checkAsync("dev-ide：git 面真跑（临时仓：暂存新文件=A、未跟踪=??、非仓库=null）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-gitt-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["config", "user.email", "t@t"], { cwd: dir });
    execFileSync("git", ["config", "user.name", "t"], { cwd: dir });
    fs.writeFileSync(path.join(dir, "a.txt"), "a\n");
    fs.writeFileSync(path.join(dir, "b.txt"), "b\n");
    execFileSync("git", ["add", "a.txt"], { cwd: dir });
    const map = await devIdeModule.localGitStatus(dir);
    assert.strictEqual(map["a.txt"], "A ", "暂存新文件状态码");
    assert.strictEqual(map["b.txt"], "??", "未跟踪状态码");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), "acp-nogit-"));
  try {
    const none = await devIdeModule.localGitStatus(plain);
    assert.strictEqual(none, null, "非仓库目录应返回 null（树照常渲染）");
  } finally {
    fs.rmSync(plain, { recursive: true, force: true });
  }
});

check("renderer：ideState.gitStatus 缓存+树行着色徽标+feed 改动/查看分组", () => {
  assert.ok(renderer.includes("gitStatus: null                // v3.60.0 工作目录 git 状态"), "ideState 缓存位缺");
  assert.ok(renderer.includes('rel === "" && Object.prototype.hasOwnProperty.call(result, "gitStatus")'), "根目录响应接线缺");
  assert.ok(renderer.includes('? "dev-tree-untracked" : "dev-tree-git-modified"'), "着色分支（??=新文件绿色/其余=修改金色）");
  assert.ok(renderer.includes('badge.textContent = code === "??" ? "U" : code.replace(/\\s/g, "") === "A" ? "A" : "M"'), "徽标字缺");
  assert.ok(renderer.includes('{ label: "本轮改动", list: changed }'), "改动分组缺");
  assert.ok(renderer.includes('{ label: "只读查看", list: viewedOnly }'), "查看分组缺");
  assert.ok(renderer.includes("克制不引 diff/提交面"), "克制边界注记缺");
});

check("styles：开发面板 git 着色与分组样式", () => {
  for (const frag of [".dev-tree-row.dev-tree-git-modified", ".dev-tree-row.dev-tree-untracked", ".tree-git-badge {", ".dev-feed-group"]) {
    assert.ok(styles.includes(frag), `样式缺: ${frag}`);
  }
});

// ── F 组：版本烙点 ──

console.log("── F 组：版本烙点与回归面 ──");

check("package.json 版本 ≥3.60.0+README 徽章动态同步", () => {
  const parts = String(pkg.version).split(".").map(Number);
  const semverGe = (v, base) => v[0] > base[0] || (v[0] === base[0] && (v[1] > base[1] || (v[1] === base[1] && v[2] >= base[2])));
  assert.ok(semverGe(parts, [3, 60, 0]), `版本应 ≥3.60.0（现 ${pkg.version}）`);
  const readme = read("README.md");
  assert.ok(readme.includes(`version-${pkg.version}-blue`), "README 版本徽章应同步");
  const testFileCount = fs.readdirSync(__dirname).filter((f) => /^test-.*\.cjs$/.test(f)).length;
  assert.ok(readme.includes(`tests-${testFileCount}%20files%20green`), `README 测试徽章=${testFileCount} 件应更新`);
});

check("回归锚：spawn_agent 保留（兼容不拆）+定位红线（无画布编排新增）", () => {
  assert.ok(mainSrc.includes('} else if (call.name === "spawn_agent") {'), "spawn_agent 特判应保留");
  assert.ok(mainSrc.includes("subSummarize"), "子代理并账链应保留");
  assert.ok(!renderer.includes("workflow-canvas") && !styles.includes("workflow-canvas"), "不做画布编排红线");
});

// 收尾：同步组已跑完 → async 组串行真跑 → 统一出口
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
