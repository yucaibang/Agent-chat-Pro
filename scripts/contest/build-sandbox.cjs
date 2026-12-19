"use strict";

/** v3.53.3 contest 沙盘生成器 — 两份完全相同的乱目录（acp / codex），幂等（先清后建） */

const fs = require("fs");
const path = require("path");
const { ARENA_ROOT, SANDBOX_FILES } = require("./contest-config.cjs");

function buildSandbox(label) {
  const root = path.join(ARENA_ROOT, `sandbox-${label}`);
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  for (const file of SANDBOX_FILES) {
    fs.writeFileSync(path.join(root, file.name), file.content, "utf8");
  }
  return root;
}

module.exports = { buildSandbox };

if (require.main === module) {
  console.log("acp  :", buildSandbox("acp"));
  console.log("codex:", buildSandbox("codex"));
}
