"use strict";
// ─────────────────────────────────────────────────────────────────────────────
//  v3.62.0 NAS 离线定时任务执行器（schedule_task 关机也跑尾巴 · fire.cjs）
//
//  由 ACP 主进程上传到 NAS `~/.acp-schedule/fire.cjs`，由 crontab 每分钟拉起：
//    * * * * * node ~/.acp-schedule/fire.cjs >> ~/.acp-schedule/fire.log 2>&1
//
//  读 ~/.acp-schedule/ 下三件：
//    schedule.json   任务快照（ACP「同步到 NAS」时写；{version, exportedAt, tasks:[…]}）
//    credentials.json 云端凭据快照（0600，仅 NAS 本用户可读；{provider,baseUrl,apiKey,model,maxTokens}）
//    state.json      上次执行时间戳（fire 自管，原子写）
//  写 results.jsonl（一行一 JSON，ACP「回捞离线结果」时取走并清空）
//
//  语义对齐 ACP 端（task-scheduler.cjs）：
//    - daily = 每天 HH:MM 到点；every = 每 N 分钟（精度 ±1 分钟）
//    - 错过不补：关机期间错过的到达点不补跑，恢复后从当前时刻起算（防雪崩）
//    - 到点判定容差：daily 当天该时刻已过且 state 无当天记录 → 触发一次
//
//  与 ACP 客户端复用同语义：单发单收非流式（离线兜底无需流式），请求 120s 超时，
//  失败/空凭据如实写 error 行不中断其余任务。
// ─────────────────────────────────────────────────────────────────────────────

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const http = require("node:http");
const https = require("node:https");

const SCHEDULE_DIR = path.join(os.homedir(), ".acp-schedule");
const SCHEDULE_FILE = path.join(SCHEDULE_DIR, "schedule.json");
const CREDENTIALS_FILE = path.join(SCHEDULE_DIR, "credentials.json");
const STATE_FILE = path.join(SCHEDULE_DIR, "state.json");
const RESULTS_FILE = path.join(SCHEDULE_DIR, "results.jsonl");
const REQUEST_TIMEOUT_MS = 120 * 1000;
const MAX_REPLY_CHARS = 50000;

function logLine(...parts) {
  try { console.log(`[fire ${new Date().toISOString()}]`, ...parts); } catch { /* 日志失败不阻断 */ }
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
}

function atomicWriteJson(file, value) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

function appendResult(row) {
  try {
    fs.appendFileSync(RESULTS_FILE, `${JSON.stringify(row)}\n`);
  } catch (error) {
    logLine("结果写入失败", error.message);
  }
}

/** 到点判定：返回 true=该任务此刻应触发 */
function due(task, stateTasks, exportedAt) {
  if (!task || task.enabled === false) return false;
  const now = new Date();
  const last = stateTasks[String(task.id)];
  const lastMs = last && last.lastFired ? Date.parse(last.lastFired) : NaN;
  if (task.mode === "daily") {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(task.dailyTime || "").trim());
    if (!m) return false;
    const h = Number(m[1]); const minute = Number(m[2]);
    if (h > 23 || minute > 59) return false;
    const todaySlot = new Date(now);
    todaySlot.setHours(h, minute, 0, 0);
    if (now.getTime() < todaySlot.getTime()) return false;          // 未到点
    if (Number.isFinite(lastMs) && lastMs >= todaySlot.getTime()) return false; // 今天已触发（错过不补）
    return true;
  }
  if (task.mode === "every") {
    const minutes = Number(task.intervalMinutes);
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 1440) return false;
    const baseline = Number.isFinite(lastMs) ? lastMs
      : (Date.parse(String(exportedAt || "")) || now.getTime() - minutes * 60 * 1000);
    if (now.getTime() - baseline < minutes * 60 * 1000) return false; // 未到间隔
    return true;
  }
  return false;
}

/** 非流式单发单收：按凭据 provider 形态选端点（anthropic /messages vs OpenAI 兼容 /chat/completions） */
function chatOnce(cred, prompt) {
  const provider = String(cred.provider || "");
  const isAnthropic = provider === "anthropic";
  const base = String(cred.baseUrl || "").replace(/\/+$/, "");
  const model = String(cred.model || "").trim();
  if (!base || !model || !cred.apiKey) throw new Error("凭据不完整（baseUrl/apiKey/model 缺失）——请回 ACP 重新「同步到 NAS」。");
  const maxTokens = Math.min(Math.max(Number(cred.maxTokens) || 4096, 256), 32768);

  let urlStr;
  let body;
  const headers = { "Content-Type": "application/json", "Accept": "application/json" };
  if (isAnthropic) {
    urlStr = `${base}/messages`;
    headers["x-api-key"] = cred.apiKey;
    headers["anthropic-version"] = "2023-06-01";
    body = { model, max_tokens: maxTokens, stream: false, messages: [{ role: "user", content: prompt }] };
  } else {
    urlStr = `${base}/chat/completions`;
    headers["Authorization"] = `Bearer ${cred.apiKey}`;
    body = { model, max_tokens: maxTokens, stream: false, messages: [{ role: "user", content: prompt }] };
  }

  return new Promise((resolve, reject) => {
    const url = new URL(urlStr);
    const isHttps = url.protocol === "https:";
    const req = (isHttps ? https : http).request({
      hostname: url.hostname,
      port: url.port || (isHttps ? 443 : 80),
      path: url.pathname + url.search,
      method: "POST",
      headers
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        if (res.statusCode !== 200) {
          reject(new Error(`云端请求 HTTP ${res.statusCode}：${text.slice(0, 200)}`));
          return;
        }
        try {
          const data = JSON.parse(text);
          if (isAnthropic) {
            const parts = Array.isArray(data.content) ? data.content.filter((c) => c && c.type === "text").map((c) => c.text) : [];
            resolve(parts.join("\n").slice(0, MAX_REPLY_CHARS));
          } else {
            const reply = data?.choices?.[0]?.message?.content;
            resolve(String(reply || "").slice(0, MAX_REPLY_CHARS));
          }
        } catch (error) {
          reject(new Error(`返回解析失败：${error.message}（原始 ${text.slice(0, 120)}…）`));
        }
      });
    });
    req.setTimeout(REQUEST_TIMEOUT_MS, () => { req.destroy(new Error(`云端请求超时（${Math.round(REQUEST_TIMEOUT_MS / 1000)}s）`)); });
    req.on("error", reject);
    req.write(JSON.stringify(body));
    req.end();
  });
}

async function main() {
  const schedule = readJson(SCHEDULE_FILE, null);
  if (!schedule || !Array.isArray(schedule.tasks) || !schedule.tasks.length) {
    logLine("无任务快照，退出。");
    return;
  }
  const cred = readJson(CREDENTIALS_FILE, null);
  const state = readJson(STATE_FILE, { tasks: {} });
  state.tasks = state.tasks || {};
  const dueTasks = schedule.tasks.filter((task) => due(task, state.tasks, schedule.exportedAt));
  if (!dueTasks.length) return;
  logLine(`到点任务 ${dueTasks.length}/${schedule.tasks.length} 个，开始执行。`);

  for (const task of dueTasks) {
    const firedAt = new Date().toISOString();
    // 先记时间戳再执行：失败也不重试当轮（错过不补语义同源；error 落行回捞可见）
    state.tasks[String(task.id)] = { lastFired: firedAt };
    atomicWriteJson(STATE_FILE, state);
    const row = {
      taskId: String(task.id || ""), taskName: String(task.name || ""),
      conversationId: String(task.conversationId || ""),
      prompt: String(task.prompt || "").slice(0, 4000),
      firedAt
    };
    if (!cred) {
      row.ok = false; row.error = "凭据文件缺失——请回 ACP 设置中心「同步到 NAS」重建凭据。";
      appendResult(row);
      continue;
    }
    try {
      const prompt = String(task.prompt || "").trim();
      if (!prompt) throw new Error("任务 prompt 为空。");
      row.reply = await chatOnce(cred, prompt);
      row.ok = true;
      appendResult(row);
      logLine(`✅ ${row.taskName || row.taskId} 已回执（${String(row.reply || "").length} 字）`);
    } catch (error) {
      row.ok = false;
      row.error = String(error?.message || error).slice(0, 500);
      appendResult(row);
      logLine(`❌ ${row.taskName || row.taskId} 失败：${row.error}`);
    }
  }
}

main()
  .catch((error) => logLine("执行器异常：", error?.message || error))
  .finally(() => { process.exit(0); });
