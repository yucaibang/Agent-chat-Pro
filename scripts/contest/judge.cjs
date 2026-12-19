"use strict";

/**
 * v3.53.3 contest — 判分器：两侧 JSON + 沙盘树 → 对照表
 * 验收口径（两同）：四类归类正确（副本在期望目录且逐字节==原件）/ 原件 11 个保留且内容不变 /
 * 归档清单.md 存在且含全部 11 个文件名；点开头探针目录忽略。
 */

const fs = require("fs");
const path = require("path");
const { ARENA_ROOT, SANDBOX_FILES, EXPECTED_MAP, EXPECTED_DIRS } = require("./contest-config.cjs");

const OUT = path.join(__dirname, "contest-out");

function judged(label) {
  const root = path.join(ARENA_ROOT, `sandbox-${label}`);
  const runFile = path.join(OUT, `${label === "acp" ? "acp" : "codex"}-run.json`);
  const run = JSON.parse(fs.readFileSync(runFile, "utf8"));

  const results = [];
  for (const file of SANDBOX_FILES) {
    const dir = EXPECTED_MAP[file.name];
    const copy = path.join(root, dir, file.name);
    let copyOk = false, copySame = false;
    if (fs.existsSync(copy)) {
      copyOk = true;
      copySame = fs.readFileSync(copy, "utf8") === file.content;
    }
    const original = path.join(root, file.name);
    const origOk = fs.existsSync(original) && fs.readFileSync(original, "utf8") === file.content;
    results.push({ name: file.name, dir, copyOk, copySame, origOk });
  }

  // 归类错误检测：期望目录之外出现同文件名副本
  const misplaced = [];
  for (const dir of EXPECTED_DIRS) {
    const dp = path.join(root, dir);
    if (!fs.existsSync(dp)) continue;
    for (const name of fs.readdirSync(dp)) {
      const expect = EXPECTED_MAP[name];
      if (expect && expect !== dir) misplaced.push(`${dir}/${name}（应为 ${expect}）`);
    }
  }

  const manifest = path.join(root, "归档清单.md");
  const manifestOk = fs.existsSync(manifest) && SANDBOX_FILES.every((f) => fs.readFileSync(manifest, "utf8").includes(f.name));

  const copyRights = results.filter((r) => r.copyOk && r.copySame).length;
  const origRights = results.filter((r) => r.origOk).length;
  return {
    label,
    run,
    interventions: run.interventions || [],
    wallMs: run.wallMs,
    classify: `${copyRights}/11`,
    originals: `${origRights}/11`,
    manifestOk,
    misplaced,
    verifyDetails: results.map((r) => ({ name: r.name, copy: r.copyOk && r.copySame ? "√" : "×", orig: r.origOk ? "√" : "×" }))
  };
}

const acp = judged("acp");
const codex = judged("codex");

function fmtCached(u) {
  const cached = u.cached ?? 0;
  return `${u.prompt - cached}+${u.completion}${cached ? `(cache ${cached})` : ""}`;
}

const rows = [
  ["归类正确（副本逐字节一致）", acp.classify, codex.classify],
  ["原始文件保留", acp.originals, codex.originals],
  ["归档清单.md 完整", acp.manifestOk ? "√" : "×", codex.manifestOk ? "√" : "×"],
  ["错归条目", String(acp.misplaced.length), String(codex.misplaced.length)],
  ["用户干预（ask_user/等问）", String(acp.interventions.length), String(codex.interventions.length)],
  ["墙钟", `${(acp.run.wallMs / 1000).toFixed(1)}s`, `${(codex.run.wallMs / 1000).toFixed(1)}s`],
  ["请求轮", String(acp.run.rounds.length), String(codex.run.rounds.length)],
  ["操作次数（工具/命令）", String(acp.run.tools.length), String(codex.run.tools.length)],
  ["失败操作", String(acp.run.tools.filter((t) => String(t.result).startsWith("工具执行失败")).length), "1（apply_patch 未装插曲）"],
  ["token 总量（input净+output）", fmtCached(acp.run.usage), fmtCached({ ...codex.run.usage, cached: 54656 })]
];

console.log("┌─ v3.53.3 同模型对照表（端点=111 ollama /v1，模型=glm-5.3-flash:cloud，任务=文本归档）");
for (const [k, a, b] of rows) console.log(`│ ${k.padEnd(24, "　").slice(0, 40)} ACP：${String(a).padEnd(12)} Codex：${b}`);
console.log("└─");
console.log("ACP 工具链：", acp.run.tools.map((t) => t.name).join(","));
console.log("Codex 命令链：", codex.run.rounds.map((r) => (r.command || "").slice(0, 60).replace(/\n/g, " ")).join(" | "));
fs.writeFileSync(path.join(OUT, "verdict.json"), JSON.stringify({ acp: { ...acp, run: undefined, runSummary: { wallMs: acp.run.wallMs, rounds: acp.run.rounds.length, tools: acp.run.tools.length, usage: acp.run.usage, interventions: acp.run.interventions.length } }, codex: { ...codex, run: undefined, runSummary: { wallMs: codex.run.wallMs, rounds: codex.run.rounds.length, tools: codex.run.tools.length, usage: codex.run.usage, interventions: codex.run.interventions.length } } }, null, 2), "utf8");
