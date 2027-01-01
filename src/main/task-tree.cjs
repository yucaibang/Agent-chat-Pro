"use strict";

// ─────────────────────────────────────────────────────────────────────────────
// v3.60.0 任务树 Harness 化（设计案 s2 落码·方向①）：Plan→Act→Verify 任务树
// 状态机 + 节点级审批/验收悬等注册表。参照 DSH-better-sidebar 任务面板形态
// （调研报告 2027-01-01：子代理拓扑视图+后台任务抽屉）；克制边界：不追画布
// 编排（不做清单第 1 条）、spawn_agent 包工头模式保留不动（本模块只加任务树
// 高级面）、SSH/本机 CLI 链不接（云端轮先行，与审批闸注入惯例同）。
//
// 六态状态机（设计案守门口径：计划/执行/验收/重试/暂停/续跑）：
//   planned ──start──▶ executing ──verify-request──▶ verifying
//   verifying ──verify-pass──▶ done      verifying ──verify-fail──▶ failed
//   executing/verifying ──reject──▶ failed（用户打回=节点重建入重试链）
//   failed ──retry（预算内）──▶ retrying ──start──▶ executing
//   planned/executing/verifying/retrying ──pause──▶ paused ──resume──▶ 原态
//   planned ◀──unskip── skipped ◀──skip── planned（计划态勾选跳过）
//   done/skipped 定格；failed 只接受 retry（超预算定格=树停滞等待用户）。
//
// 安全边界（不碰「完全权限需确认」铁闸）：
//   节点级审批闸=加闸不是放行闸——节点 policy="ask" 先经用户批准才进 executing；
//   批准后节点内 run_command 仍走既有命令级审批闸（tool-approval.cjs 决策矩阵
//   原样生效），本模块不提供任何绕过通道。
//
// 悬等语义（对齐 tool-approval.cjs APPROVAL_TIMEOUT_MS 惯例）：
//   验收悬等超时=自动认可（auto-verified，防用户离场卡死整树，回填带超时注记）；
//   审批悬等超时=拒绝（安全语义：未获批准 AI 必须改道）；
//   停止请求（cancelAll）=stopped，回填「用户已停止」。
//
// 注入式（可测）：本模块为纯函数+注册表面，不触 fs/IPC；守门测试以真状态机
// 真跑六态转移、超限截断、审批/验收悬等三线（test-v3-60-0.cjs）。
// ─────────────────────────────────────────────────────────────────────────────

/** 树上限（设计案风险条目：树爆炸 → 节点数上限+深度上限） */
const MAX_TREE_NODES = 32;
const MAX_TREE_DEPTH = 4;
/** 每节点默认重试预算（最大尝试次数=2：首做+1 次重做） */
const RETRY_BUDGET_DEFAULT = 2;
/** 节点级审批悬等超时（对齐 tool-approval APPROVAL_TIMEOUT_MS） */
const NODE_APPROVAL_TIMEOUT_MS = 120000;
/** 验收悬等超时（超时=自动认可，防用户离场整树卡死） */
const NODE_VERIFY_TIMEOUT_MS = 600000;

/** 节点合法状态集 */
const NODE_STATES = ["planned", "executing", "verifying", "done", "failed", "retrying", "paused", "skipped"];

/** 节点级审批策略：auto=不拦（默认）；ask=执行前送用户批准（节点级闸，命令级闸照旧） */
const NODE_POLICIES = ["auto", "ask"];

/** 悬等结果常量（对齐 ask_user ASK_USER_TIMEOUT/STOPPED 惯例） */
const TASK_TREE_STOPPED = "task-tree-stopped";
const TASK_TREE_APPROVAL_TIMEOUT = "task-tree-approval-timeout";
/** 验收超时=自动认可（带回注记，非拒绝语义） */
const TASK_TREE_VERIFY_AUTO_APPROVED = "task-tree-verify-auto-approved";

/** 单节点结构规范化（非法字段剔除，不给状态机脏输入） */
function normalizeNode(raw, depth, counter) {
  if (!raw || typeof raw !== "object") return { node: null, dropped: "非对象节点" };
  const id = String(raw.id || "").trim();
  const title = String(raw.title || "").trim();
  if (!id) return { node: null, dropped: `节点缺 id（title=${title.slice(0, 40) || "无"}）` };
  if (!title) return { node: null, dropped: `节点 ${id} 缺 title` };
  if (counter.seen.has(id)) return { node: null, dropped: `节点 id 重复：${id}` };
  const policy = NODE_POLICIES.includes(String(raw.policy || "")) ? String(raw.policy) : "auto";
  const retryBudgetRaw = Number(raw.retryBudget);
  const retryBudget = Number.isFinite(retryBudgetRaw) && retryBudgetRaw >= 1 && retryBudgetRaw <= 5
    ? Math.floor(retryBudgetRaw)
    : RETRY_BUDGET_DEFAULT;
  counter.seen.add(id);
  counter.count += 1;
  const node = {
    id, title,
    detail: String(raw.detail || "").slice(0, 500),
    policy, retryBudget,
    children: [],
    state: "planned",
    attempts: 0,            // 已尝试次数（每次 start +1）
    note: "",               // 最近验收结论/失败原因注记
    prevState: "",          // pause 暂存原态
    history: []             // 状态变化流水 [{from,to,at,note}]（面板验收态显示自检链）
  };
  return { node, dropped: null };
}

/**
 * 计划树规范化+超限截断（守门「超限截断」）：
 *   - 总节点数 > MAX_TREE_NODES：按 DF 序截断，如实返回 dropped 描述
 *   - 嵌套深度 > MAX_TREE_DEPTH：超深子树丢弃
 *   - 缺 id/title / id 重复的节点剔除
 * 返回 { roots, byId, dropped:[描述] }——dropped 只描述不含裁决，截断不静默。
 */
function normalizePlanNodes(inputNodes, collect) {
  const collect_ = collect || { seen: new Set(), count: 0, dropped: [] };
  const roots = [];
  const walk = (list, depth, parent) => {
    if (!Array.isArray(list)) return;
    for (const raw of list) {
      if (collect_.count >= MAX_TREE_NODES) {
        collect_.dropped.push(`节点总数超上限 ${MAX_TREE_NODES}，多余节点已截断`);
        return;
      }
      if (depth > MAX_TREE_DEPTH) {
        collect_.dropped.push(`嵌套深度超上限 ${MAX_TREE_DEPTH}，节点「${String(raw?.title || raw?.id || "?").slice(0, 30)}」以下丢弃`);
        return;
      }
      const { node, dropped } = normalizeNode(raw, depth, collect_);
      if (dropped) {
        collect_.dropped.push(dropped);
        continue;
      }
      (parent ? parent.children : roots).push(node);
      if (Array.isArray(raw.children) && raw.children.length) walk(raw.children, depth + 1, node);
    }
  };
  walk(Array.isArray(inputNodes) ? inputNodes : [], 1, null);
  return { roots, dropped: collect_.dropped.slice(0, 8) };
}

/** 建树：roots + 双向索引；不合法输入（零节点/超 objective 长度）由调用层裁决 */
function createTaskTree(objective, inputNodes) {
  const { roots, dropped } = normalizePlanNodes(inputNodes);
  const byId = new Map();
  const walk = (nodes) => {
    for (const node of nodes || []) {
      byId.set(node.id, node);
      walk(node.children);
    }
  };
  walk(roots);
  return {
    objective: String(objective || "").slice(0, 200),
    roots,
    byId,
    nodeCount: byId.size,
    dropped,
    createdAt: Date.now(),
    startedTick: 0        // 首个 start 的时间（面板显示耗时长短用）
  };
}

/**
 * 状态机转移（纯函数，守门六态真跑的裁定核心）。
 * events: start | verify-request | verify-pass | verify-fail | reject | retry |
 *         pause | resume | skip | unskip
 * 返回 { ok, node?, reason?, autoRetry? }——autoRetry=true 表示打回后预算内自动进
 * retrying（main 层据此对 AI 回填「请修正后重做」引导）。
 */
function transition(tree, nodeId, event, payload = {}) {
  const node = tree?.byId?.get(String(nodeId || ""));
  if (!node) return { ok: false, reason: `节点不存在：${nodeId}` };
  const note = String(payload?.note || payload?.reason || "").slice(0, 300);
  const mark = (from, to, extraNote) => {
    node.prevState = node.state;
    node.state = to;
    node.history.push({ from, to, at: Date.now(), note: extraNote || "" });
    if (node.history.length > 20) node.history.splice(0, node.history.length - 20);
    return { ok: true, node };
  };
  const from = node.state;
  switch (event) {
    case "start":
      if (from === "planned") {
        node.attempts += 1;
        if (!tree.startedTick) tree.startedTick = Date.now();
        return mark(from, "executing");
      }
      if (from === "retrying") {
        node.attempts += 1;
        return mark(from, "executing");
      }
      return { ok: false, reason: `非法转移 ${from}→start（仅 planned/retrying 可开始执行）` };
    case "verify-request":
      if (from !== "executing") return { ok: false, reason: `非法转移 ${from}→verify-request（仅 executing 可提交验收）` };
      node.note = note;
      return mark(from, "verifying");
    case "verify-pass":
      if (from !== "verifying") return { ok: false, reason: `非法转移 ${from}→verify-pass（仅 verifying 可验收通过）` };
      return mark(from, "done", note || "AI 自检通过");
    case "verify-fail":
      if (from !== "verifying") return { ok: false, reason: `非法转移 ${from}→verify-fail（仅 verifying 可验收失败）` };
      node.note = note || "AI 自检未通过";
      return mark(from, "failed");
    case "reject":
      if (from === "done" || from === "skipped") return { ok: false, reason: `非法转移 ${from}→reject（${from === "done" ? "已验收完成" : "已跳过"}的节点不可打回）` };
      node.note = note || "用户打回";
      {
        const result = mark(from, "failed");
        // 打回=节点重建入重试：预算内自动转 retrying（设计案方向④「打回=节点重建入重试」）
        if (result.ok && node.attempts < node.retryBudget) {
          node.state = "retrying";
          node.history.push({ from: "failed", to: "retrying", at: Date.now(), note: "预算内自动重排" });
          return { ...result, autoRetry: true };
        }
        return result;
      }
    case "retry":
      if (from !== "failed") return { ok: false, reason: `非法转移 ${from}→retry（仅 failed 可重试）` };
      if (node.attempts >= node.retryBudget) {
        return { ok: false, reason: `重试预算已用尽（已尝试 ${node.attempts}/${node.retryBudget}）——节点定格失败，整树停滞，等待用户处置` };
      }
      return mark(from, "retrying");
    case "pause":
      if (!["planned", "executing", "verifying", "retrying"].includes(from)) {
        return { ok: false, reason: `非法转移 ${from}→pause` };
      }
      return mark(from, "paused", note);
    case "resume":
      if (from !== "paused") return { ok: false, reason: "非法转移 paused→resume（仅暂停态可继续）" };
      return mark(from, node.prevState || "planned");
    case "skip":
      if (from !== "planned") return { ok: false, reason: `非法转移 ${from}→skip（仅未开始的计划节点可勾选跳过）` };
      return mark(from, "skipped", "计划态勾选跳过");
    case "unskip":
      if (from !== "skipped") return { ok: false, reason: "非法转移 skipped→unskip" };
      return mark(from, "planned");
    default:
      return { ok: false, reason: `未知事件：${event}` };
  }
}

/** DFS 展平（面板渲染序）：{index 路径号, depth, node} 列表；跳过的节点子树一并标 skipNote */
function flattenNodes(tree) {
  const out = [];
  const walk = (nodes, depth, path) => {
    (nodes || []).forEach((node, idx) => {
      const index = path ? `${path}.${idx + 1}` : `${idx + 1}`;
      out.push({ index, depth, node });
      walk(node.children, depth + 1, index);
    });
  };
  walk(tree?.roots, 1, "");
  return out;
}

/** 下一个可执行节点：首个 planned（或不 skip 祖先链通的 retrying）节点 */
function nextRunnableNode(tree) {
  for (const { node } of flattenNodes(tree)) {
    if (node.state === "planned" || node.state === "retrying") return node;
  }
  return null;
}

/** 面板摘要：done/verifying/executing/pending 计数一行 */
function treeDigest(tree) {
  let done = 0, active = 0, failed = 0, skipped = 0;
  for (const { node } of flattenNodes(tree)) {
    if (node.state === "done") done += 1;
    else if (node.state === "skipped") skipped += 1;
    else if (node.state === "failed") failed += 1;
    else if (node.state !== "planned") active += 1;
  }
  return { done, active, failed, skipped, total: tree?.nodeCount || 0 };
}

/** 快照投影（chat:task-tree-event 载荷——全量重渲染，渲染层不存差分态） */
function treeSnapshot(tree) {
  const digest = treeDigest(tree);
  return {
    objective: tree.objective,
    createdAt: tree.createdAt,
    nodeCount: tree.nodeCount,
    dropped: tree.dropped,
    digest,
    nodes: flattenNodes(tree).map(({ index, depth, node }) => ({
      index, depth,
      id: node.id, title: node.title, detail: node.detail,
      state: node.state, attempts: node.attempts, retryBudget: node.retryBudget,
      note: node.note, policy: node.policy,
      childCount: node.children.length
    }))
  };
}

/**
 * 节点级悬等注册表（仿 cloud-tools createAskUserRegistry 惯例注入可测）。
 * 两种悬等不同超时语义：
 *   kind="verify"  验收认可/打回——超时=auto-approved（防用户离场整树卡死）
 *   kind="approve" 节点级高危批准——超时=timeout（拒绝语义：未获批准必须改道）
 */
function createTaskTreeRegistry(opts = {}) {
  const verifyTimeoutMs = Math.max(1000, Number(opts.verifyTimeoutMs) || NODE_VERIFY_TIMEOUT_MS);
  const approveTimeoutMs = Math.max(1000, Number(opts.approveTimeoutMs) || NODE_APPROVAL_TIMEOUT_MS);
  const waiters = new Map();
  const keyOf = (requestId, key) => `${String(requestId || "")}\u0000${String(key || "")}`;
  function wait(requestId, key, kind) {
    return new Promise((resolve) => {
      const fullKey = keyOf(requestId, key);
      const existing = waiters.get(fullKey);
      if (existing) existing.resolve(kind === "verify" ? TASK_TREE_VERIFY_AUTO_APPROVED : TASK_TREE_APPROVAL_TIMEOUT);
      const verify = kind === "verify";
      let timer = null;
      const entry = {
        requestId: String(requestId || ""),
        kind,
        resolve: (value) => {
          if (!waiters.has(fullKey)) return;
          waiters.delete(fullKey);
          if (timer) { clearTimeout(timer); timer = null; }
          resolve(value);
        }
      };
      timer = setTimeout(() => entry.resolve(verify ? TASK_TREE_VERIFY_AUTO_APPROVED : TASK_TREE_APPROVAL_TIMEOUT), verify ? verifyTimeoutMs : approveTimeoutMs);
      // 不加 unref——同 askUserRegistry 根因注释（单测静默中止 / 渲染层悬等无人再 resolve）
      waiters.set(fullKey, entry);
    });
  }
  function respond(requestId, key, decision) {
    const entry = waiters.get(keyOf(requestId, key));
    if (!entry) return { ok: false, error: "该节点悬等不存在或已解除（可能已超时/已停止）" };
    entry.resolve(String(decision || ""));
    return { ok: true };
  }
  function cancelAll(requestId) {
    let cancelled = 0;
    for (const [key, entry] of new Map(waiters).entries()) {
      if (entry.requestId !== String(requestId || "")) continue;
      entry.resolve(TASK_TREE_STOPPED);
      waiters.delete(key);
      cancelled += 1;
    }
    return cancelled;
  }
  function hasPending(requestId, key) { return waiters.has(keyOf(requestId, key)); }
  function pendingCount() { return waiters.size; }
  return { wait, respond, cancelAll, hasPending, pendingCount, TASK_TREE_STOPPED, TASK_TREE_APPROVAL_TIMEOUT, TASK_TREE_VERIFY_AUTO_APPROVED };
}

module.exports = {
  MAX_TREE_NODES, MAX_TREE_DEPTH, RETRY_BUDGET_DEFAULT,
  NODE_APPROVAL_TIMEOUT_MS, NODE_VERIFY_TIMEOUT_MS,
  NODE_STATES, NODE_POLICIES,
  TASK_TREE_STOPPED, TASK_TREE_APPROVAL_TIMEOUT, TASK_TREE_VERIFY_AUTO_APPROVED,
  normalizePlanNodes, createTaskTree, transition,
  flattenNodes, nextRunnableNode, treeDigest, treeSnapshot,
  createTaskTreeRegistry
};
