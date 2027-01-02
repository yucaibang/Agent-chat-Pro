"use strict";

const fs = require("fs");
const path = require("path");

/**
 * v3.50.0 定时任务调度器 — schedule_task 工具的主进程侧
 *
 * 职责边界（与规格档一致）：
 *  - 调度与持久化在本模块；到点后经 options.fire 回调交给 main.cjs 呈现
 *    （系统通知 + 主窗口 task-scheduler:fire 事件 → 渲染层自动发会话）。
 *  - 「错过不补」语义：应用关闭期间错过的到达点不补跑（防雪崩），打开后从当前时刻
 *    起算下一个到达点（every 模式从「现在」起算；daily 模式取今天/明天最近的 HH:MM）。
 *  - 纯函数核心（computeNextRunAt / tick / validateTaskInput）与文件 IO 分离，单测可覆盖。
 */

const MAX_TASKS = 50;
const MAX_NAME_LEN = 60;
const MAX_PROMPT_LEN = 4000;
const TICK_INTERVAL_MS = 30 * 1000;
const MIN_INTERVAL_MINUTES = 1;
const MAX_INTERVAL_MINUTES = 1440;
const FILE_NAME = "schedules.json";

/** 解析 HH:MM → {h,m}；非法返回 null */
function parseDailyTime(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || "").trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h > 23 || m > 59) return null;
  return { h, m };
}

/** 计算 nextRunAt（ISO 字符串；禁用/参数缺失返回 null）
 *  「错过不补」：every 从 now 起算；daily 取今天剩余或明天的 HH:MM */
function computeNextRunAt(task, now) {
  if (!task || task.enabled === false) return null;
  const base = now instanceof Date ? now : new Date(now || Date.now());
  if (task.mode === "every") {
    const minutes = Number(task.intervalMinutes);
    if (!Number.isFinite(minutes) || minutes < MIN_INTERVAL_MINUTES) return null;
    return new Date(base.getTime() + minutes * 60 * 1000).toISOString();
  }
  if (task.mode === "daily") {
    const parsed = parseDailyTime(task.dailyTime);
    if (!parsed) return null;
    const candidate = new Date(base);
    candidate.setHours(parsed.h, parsed.m, 0, 0);
    if (candidate.getTime() <= base.getTime()) candidate.setDate(candidate.getDate() + 1);
    return candidate.toISOString();
  }
  return null;
}

/** 创建入参校验（tool create 形态）→ 任务对象；抛中文错误供工具结果回填 */
function validateTaskInput(args) {
  const name = String(args.name || "").trim().slice(0, MAX_NAME_LEN);
  if (!name) throw new Error("schedule_task 创建任务缺 name（给任务起个名字）。");
  const prompt = String(args.prompt || "").trim().slice(0, MAX_PROMPT_LEN);
  if (!prompt) throw new Error("schedule_task 创建任务缺 prompt（到点要 AI 做的事）。");
  const mode = String(args.mode || "").trim().toLowerCase();
  const task = { id: "", name, prompt, mode, enabled: args.enabled !== false, conversationId: String(args.conversationId || "").trim(), createdAt: "", lastRunAt: null, nextRunAt: null };
  if (mode === "every") {
    const minutes = Number(args.interval_minutes);
    if (!Number.isFinite(minutes) || minutes < MIN_INTERVAL_MINUTES || minutes > MAX_INTERVAL_MINUTES) {
      throw new Error(`interval_minutes 必须在 ${MIN_INTERVAL_MINUTES}~${MAX_INTERVAL_MINUTES} 之间（分钟）。`);
    }
    task.intervalMinutes = Math.round(minutes);
  } else if (mode === "daily") {
    if (!parseDailyTime(args.daily_time)) throw new Error("daily 模式需要 daily_time（HH:MM，24 小时制，如 08:30）。");
    task.dailyTime = String(args.daily_time).trim();
  } else {
    throw new Error("mode 必须是 every（每隔 N 分钟）或 daily（每天固定时刻）。");
  }
  return task;
}

/** tick：返回 {due, tasks}；due=到点的任务（含计算好的新 nextRunAt），tasks=更新后的全表 */
function tick(tasks, now) {
  const base = now instanceof Date ? now : new Date(now || Date.now());
  const due = [];
  const nextTasks = [];
  for (const task of tasks) {
    if (task.enabled === false) { nextTasks.push({ ...task, nextRunAt: null }); continue; }
    // 到点判定用任务表里存的 nextRunAt（≤ now 即触发）——重算无意义：computeNextRunAt
    // 是「严格未来」语义，任何时刻重算都得到未来值，会让 due 永远为空（调度器永不触发）。
    const dueAt = task.nextRunAt ? new Date(task.nextRunAt).getTime() : NaN;
    if (Number.isFinite(dueAt) && dueAt <= base.getTime()) {
      // 触发落账：lastRunAt=本次时刻，新到达点从 now+1ms 起算（严格未来，错过不补的姊妹语义）
      const fired = { ...task, lastRunAt: base.toISOString(), nextRunAt: computeNextRunAt(task, new Date(base.getTime() + 1)) };
      due.push(fired);
      nextTasks.push(fired);
      continue;
    }
    nextTasks.push(task); // 未到点原样保留（不重算，避免 nextRunAt 每 tick 漂移）
  }
  return { due, tasks: nextTasks };
}

function schedulePath(userDataDir) { return path.join(userDataDir, FILE_NAME); }

function loadTasks(userDataDir) {
  try {
    const raw = JSON.parse(fs.readFileSync(schedulePath(userDataDir), "utf8"));
    return Array.isArray(raw.tasks) ? raw.tasks : [];
  } catch {
    return [];
  }
}

/** 原子落盘（先写临时文件再 rename，断电/并发不截断——IDE 保存事务同型先例） */
function saveTasks(userDataDir, tasks) {
  fs.mkdirSync(userDataDir, { recursive: true });
  const target = schedulePath(userDataDir);
  const tmp = `${target}.tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  fs.writeFileSync(tmp, JSON.stringify({ tasks }, null, 2), "utf8");
  fs.renameSync(tmp, target);
}

/** 管理操作（list/delete/toggle）→ 返回给 AI 的文本 */
function manageTasks(tasks, args, userDataDir) {
  const action = String(args.action || "").trim().toLowerCase() || "list";
  if (action === "list") {
    if (!tasks.length) return "（当前没有定时任务。）";
    return tasks.map((task) => {
      const when = task.mode === "every" ? `每隔 ${task.intervalMinutes} 分钟` : `每天 ${task.dailyTime}`;
      const next = task.nextRunAt ? new Date(task.nextRunAt).toLocaleString("zh-CN", { hour12: false }) : "（已停用）";
      return `• ${task.name}（${when}${task.enabled === false ? "；已停用" : ""}）— 下次：${next} — 指令：${String(task.prompt).slice(0, 80)}`;
    }).join("\n");
  }
  const key = String(args.task_name || args.name || "").trim();
  if (!key) throw new Error(`${action} 操作需要 task_name（目标任务的名称或 id）。`);
  const index = tasks.findIndex((task) => task.name === key || task.id === key);
  if (index < 0) throw new Error(`找不到定时任务「${key}」。可用任务：\n${manageTasks(tasks, { action: "list" }, userDataDir)}`);
  if (action === "delete") {
    const [removed] = tasks.splice(index, 1);
    saveTasks(userDataDir, tasks);
    return `已删除定时任务「${removed.name}」。`;
  }
  if (action === "toggle") {
    const toggled = { ...tasks[index], enabled: tasks[index].enabled === false };
    toggled.nextRunAt = toggled.enabled ? computeNextRunAt(toggled, new Date()) : null;
    tasks[index] = toggled;
    saveTasks(userDataDir, tasks);
    return `已${toggled.enabled ? "启用" : "停用"}定时任务「${toggled.name}」。`;
  }
  throw new Error(`未知 action：${action}（可用 create/list/delete/toggle）。`);
}

/** 创建任务（含落盘；conversationId 绑定=到点自动发往的会话） */
function createTask(tasks, args, userDataDir) {
  if (tasks.length >= MAX_TASKS) throw new Error(`定时任务已达上限（${MAX_TASKS} 个），请先删除不再需要的任务。`);
  // v3.50.2 修复（Bug E）：重名检查必须在 validateTaskInput 之后、用截断后的 task.name 比较——
  // 库里落的是截断名（MAX_NAME_LEN=60），旧版用未截断 name 比较，>60 字符任务名截断后可与既有任务撞名重复创建。
  const task = validateTaskInput(args);
  const dup = tasks.find((existing) => existing.name === task.name);
  if (dup) throw new Error(`已存在同名任务「${dup.name}」，换一个名字或先删除。`);
  task.id = `sk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  task.createdAt = new Date().toISOString();
  task.nextRunAt = computeNextRunAt(task, new Date(task.createdAt));
  tasks.push(task);
  saveTasks(userDataDir, tasks);
  const when = task.mode === "every" ? `每隔 ${task.intervalMinutes} 分钟` : `每天 ${task.dailyTime}`;
  return `已创建定时任务「${task.name}」（${when}，${task.enabled ? "已启用" : "已停用"}）——到点会自动把指令发到绑定的会话执行。提示词：${String(task.prompt).slice(0, 100)}`;
}

/** 运行面：load→30s tick→due 逐个 fire→落盘。
 *  fire(task) 由 main.cjs 提供：通知+主窗事件。返回管理接口（IPC 用）。 */
function startScheduler(options) {
  const { userDataDir, log = () => {}, fire = () => {} } = options || {};
  if (!userDataDir) throw new Error("task-scheduler 缺少 userDataDir。");
  let tasks = loadTasks(userDataDir);
  // 启动时统一重算 nextRunAt（「错过不补」——过去的到达点不触发，从现在起算）
  tasks = tasks.map((task) => ({ ...task, nextRunAt: task.enabled === false ? null : computeNextRunAt(task, new Date()) }));
  saveTasks(userDataDir, tasks);
  let timer = null;
  const runTick = () => {
    try {
      const result = tick(tasks, new Date());
      tasks = result.tasks;
      if (!result.due.length) return;
      saveTasks(userDataDir, tasks);
      for (const task of result.due) {
        try { fire(task); log("task_scheduler_fired", { id: task.id, name: task.name, mode: task.mode }); }
        catch (error) { log("task_scheduler_fire_failed", { id: task.id, error: String(error && error.message || error) }); }
      }
    } catch (error) {
      log("task_scheduler_tick_failed", { error: String(error && error.message || error) });
    }
  };
  return {
    list: () => tasks.map((task) => ({ ...task })),
    create: (args) => createTask(tasks, args, userDataDir),
    manage: (args) => manageTasks(tasks, args, userDataDir),
    tick: runTick,
    start: () => { if (timer) return; timer = setInterval(runTick, TICK_INTERVAL_MS); },
    stop: () => { if (timer) { clearInterval(timer); timer = null; } },
    TASK_FILE: FILE_NAME
  };
}

/** v3.62.0：NAS 离线兜底——任务快照导出文档（同步到 NAS 用；fire.cjs 端同名语义）。
 *  只带必要字段（id/name/mode/intervalMinutes/dailyTime/prompt/conversationId/enabled），
 *  不带 lastRunAt/nextRunAt（NAS 侧 self-managed state，双端互不踩）。 */
function buildNasScheduleDoc(tasks) {
  return {
    version: "acp-schedule-v1",
    exportedAt: new Date().toISOString(),
    tasks: (Array.isArray(tasks) ? tasks : []).map((task) => ({
      id: String(task.id || ""),
      name: String(task.name || "").slice(0, MAX_NAME_LEN),
      mode: String(task.mode || ""),
      intervalMinutes: Number(task.intervalMinutes) || undefined,
      dailyTime: String(task.dailyTime || "").trim() || undefined,
      prompt: String(task.prompt || "").slice(0, MAX_PROMPT_LEN),
      conversationId: String(task.conversationId || "").trim(),
      enabled: task.enabled !== false
    }))
  };
}

/** v3.62.0：NAS 离线执行结果行解析+校验（回捞面——fire.cjs 的 results.jsonl 逐行）。
 *  丢弃结构不合规的行，返回 { rows, dropped }。 */
function parseFiredRows(text) {
  const lines = String(text || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const rows = [];
  let dropped = 0;
  for (const line of lines) {
    try {
      const row = JSON.parse(line);
      if (row && typeof row === "object" && row.taskId && row.firedAt && ("ok" in row)) {
        row.reply = String(row.reply || "").slice(0, 20000);
        row.error = row.error ? String(row.error).slice(0, 500) : "";
        rows.push(row);
      } else dropped += 1;
    } catch { dropped += 1; }
  }
  return { rows, dropped };
}

module.exports = {
  MAX_TASKS,
  TICK_INTERVAL_MS,
  parseDailyTime,
  computeNextRunAt,
  validateTaskInput,
  tick,
  loadTasks,
  saveTasks,
  createTask,
  manageTasks,
  startScheduler,
  buildNasScheduleDoc,
  parseFiredRows
};
