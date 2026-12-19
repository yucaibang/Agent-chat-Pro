"use strict";

/**
 * v3.53.3 contest — Codex CLI 对照组驱动（对照组 B，原生形态）
 *
 * 同端点同模型同指令（contest-config INSTRUCTION），Codex 原生装配：
 *  codex exec --json --skip-git-repo-check（workspace-write 沙箱 + approval never）
 * 采集：JSONL 事件流 → 摘要 JSON（与 acp-run.json 字段对齐）。
 * 注意：Codex 会在 cwd 塞 .git/.agents/.aws/.codex 探针目录——判分器忽略点开头条目。
 */

const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { INSTRUCTION } = require("./contest-config.cjs");

const CODEX_BIN = path.join(os.homedir(), ".npm-global", "bin", "codex");
const sandbox = process.argv[2];
if (!sandbox) { console.error("用法：node codex-runner.cjs <沙盘目录>"); process.exit(1); }

const child = spawn(CODEX_BIN, ["exec", "--json", "--skip-git-repo-check", INSTRUCTION], {
  cwd: sandbox,
  env: { ...process.env, OPENAI_API_KEY: "ollama" },
  stdio: ["ignore", "pipe", "pipe"]
});

const startedAt = Date.now();
let raw = "";
child.stdout.on("data", (chunk) => { const text = chunk.toString(); raw += text; process.stdout.write(text); });
child.stderr.on("data", (chunk) => process.stderr.write(chunk));
child.on("close", (code) => {
  const wallMs = Date.now() - startedAt;
  // 解析 JSONL
  const events = raw.split("\n").filter((line) => line.startsWith("{")).map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
  const usageTotal = { prompt: 0, completion: 0, total: 0, requests: 0 };
  const rounds = [];
  const tools = [];
  const interventions = [];
  let finalText = "";
  for (const ev of events) {
    if (ev.type === "turn.completed" && ev.usage) {
      usageTotal.prompt += Number(ev.usage.input_tokens || 0);
      usageTotal.completion += Number(ev.usage.output_tokens || 0) + Number(ev.usage.reasoning_output_tokens || 0);
      usageTotal.total += usageTotal.prompt + usageTotal.completion;
      usageTotal.requests += 1;
    } else if (ev.type === "item.started" && ev.item?.type === "command_execution") {
      rounds.push({ command: ev.item.command });
      tools.push({ name: "run_command", round: rounds.length, input: { command: ev.item.command }, result: "" });
    } else if (ev.type === "item.completed" && ev.item?.type === "agent_message") {
      finalText = ev.item.text || "";
    } else if (ev.type === "item.completed" && ev.item?.type === "error" && ev.item.severity === "warning") {
      // 模型元数据 fallback 警告——记录即可
    } else if (ev.type === "item.completed" && ev.item?.type === "reasoning") {
      // 思维链——不进工具链
    }
  }
  const summary = { ok: code === 0, wallMs, rounds, tools, interventions, usage: usageTotal, text: finalText, stopReason: code === 0 ? "done" : `exit-${code}` };
  const outDir = path.join(__dirname, "contest-out");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "codex-run.json"), JSON.stringify(summary, null, 2), "utf8");
  console.log(`\n[codex 摘要] ok=${summary.ok} wallMs=${wallMs} turns=${rounds.length} usage=${usageTotal.total}`);
});
