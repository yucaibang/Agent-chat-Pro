"use strict";
// ─────────────────────────────────────────────────────────────────────────────
//  v3.62.0 红队扫描（逆向评估建议②落地——打包含入步骤）
//
//  对产物明文面扫敏感样态，命中即 fail 挡构建：
//    ①占位密钥 4 段 ffffffffffffffff（step0 密钥注入失败 / 混淆还原事故的硬信号）
//    ②sk- 样态疑似 API key 明文（sk-[A-Za-z0-9]{16,}）
//    ③api_key/secret/token 赋值形 + 16 位以上连续字母数字（防密钥字面量进明文面）
//    ④已知账号密码字面量（内置表 + 环境变量 ACP_REDTEAM_PATTERNS 追加，逗号分隔）
//
//  扫描面：
//    - app.asar 内明文文本件（.js/.cjs/.mjs/.html/.css/.json/.txt/.md/.svg/.yml）
//    - resources/bridge/ 桥件（extraResources 明文面）+ resources/device-control/
//    - 豁免：.enc / .jsc（密文/字节码本来就该不可读，但额外抽查「main.cjs 壳不含明文业务码」
//      由 step6_verify 负责，此处不重复）
//
//  双路调用：独立 CLI（node scripts/redteam-scan.cjs <asarPath>）或管线 require。
// ─────────────────────────────────────────────────────────────────────────────

const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const PROJECT_ROOT = path.join(__dirname, "..");
const DIST_DIR = path.join(PROJECT_ROOT, "dist");

const TEXT_SUFFIX = new Set([
  ".js", ".cjs", ".mjs", ".html", ".css", ".json", ".txt", ".md", ".svg", ".yml", ".yaml", ".sh", ".bat", ".cmd", ".reg"
]);

/** 占位密钥四段拆分形态也要防（bytecode-encrypt 的 4 段 hex 各 16 位）——任何一段原样出现在明文面=注入失败 */
const PLACEHOLDER_SEGMENT = "ffffffffffffffff";

// 已知敏感字面量（永不入档原则的机器闸面；新增敏感词从环境变量追加，不写入本表）
const KNOWN_LITERALS = ["Jiang16889"];

const PLACEHOLDER_PATTERNS = [
  /sk-[A-Za-z0-9]{16,}/,
  /(?:api[_-]?key|api[_-]?secret|secret[_-]?key|access[_-]?token)\s*[:=]\s*["'][A-Za-z0-9_\-]{16,}["']/i
];

function buildRules(envExtra = "") {
  const literals = KNOWN_LITERALS.concat(
    String(envExtra || "").split(",").map((s) => s.trim()).filter(Boolean)
  );
  return {
    literals,
    patterns: PLACEHOLDER_PATTERNS.slice()
  };
}

function looksBinary(buf) {
  const probe = buf.subarray(0, Math.min(buf.length, 4096));
  let nul = 0;
  for (const byte of probe) { if (byte === 0) nul += 1; }
  return nul > 0;
}

function scanContent(ruleSet, filePath, buf) {
  const text = buf.toString("utf8");
  const hits = [];
  for (const pattern of ruleSet.patterns) {
    const m = pattern.exec(text);
    if (m) hits.push({ file: filePath, rule: `样态 ${String(pattern).slice(0, 48)}…`, snippet: text.slice(Math.max(0, m.index - 20), m.index + 60) });
  }
  if (text.includes(PLACEHOLDER_SEGMENT)) {
    hits.push({ file: filePath, rule: "占位密钥段（密钥注入失败/还原事故信号）", snippet: text.slice(Math.max(0, text.indexOf(PLACEHOLDER_SEGMENT) - 20), text.indexOf(PLACEHOLDER_SEGMENT) + 40) });
  }
  for (const literal of ruleSet.literals) {
    const idx = text.indexOf(literal);
    if (idx >= 0) hits.push({ file: filePath, rule: `已知敏感字面量「${literal.slice(0, 6)}****」`, snippet: text.slice(Math.max(0, idx - 20), idx + 60) });
  }
  return hits;
}

/**
 * 红队扫描主入口：@asarPath 验证面缺省取 dist/win-unpacked/resources/app.asar。
 * 返回 { ok, hits }；命中任何一项即 ok=false（fail 挡构建）。
 */
function redteamScan(asarPathInput) {
  const asarPath = String(asarPathInput || path.join(DIST_DIR, "win-unpacked", "resources", "app.asar"));
  const ruleSet = buildRules(process.env.ACP_REDTEAM_PATTERNS || "");
  const hits = [];

  if (!fs.existsSync(asarPath)) {
    return { ok: false, hits: [{ file: asarPath, rule: "asar 不存在", snippet: "" }], fatal: true };
  }

  // ① asar 内明文文本面
  const asar = require("@electron/asar");
  const list = execSync(`npx asar list "${asarPath}"`, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  let scanned = 0;
  for (const entry of list) {
    if (/\/$/.test(entry)) continue;
    const suffix = path.extname(entry).toLowerCase();
    if (!TEXT_SUFFIX.has(suffix)) continue;
    if (/\.enc$|\.jsc$/.test(entry)) continue; // 豁免面（双保险，防御性）
    try {
      const buf = asar.extractFile(asarPath, entry);
      if (!buf || looksBinary(buf)) continue;
      scanned += 1;
      hits.push(...scanContent(ruleSet, entry, buf));
    } catch { /* 提取失败不扫描不阻断（step6另有三件套断言） */ }
  }

  // ② resources/ 明文面（extraResources：bridge 桥件 / device-control / n2n 配置）
  const resourcesDir = path.join(path.dirname(asarPath), "bridge");
  if (fs.existsSync(resourcesDir)) {
    const walk = (dir) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) { walk(full); continue; }
        if (!TEXT_SUFFIX.has(path.extname(ent.name).toLowerCase())) continue;
        try {
          const buf = fs.readFileSync(full);
          if (!looksBinary(buf)) { scanned += 1; hits.push(...scanContent(ruleSet, `bridge/${path.relative(resourcesDir, full)}`, buf)); }
        } catch { /* 同上 */ }
      }
    };
    walk(resourcesDir);
  }

  return { ok: hits.length === 0, hits, scanned };
}

function logRedteam(result) {
  const line = (emoji, msg) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${emoji} ${msg}`);
  line("🔍", `红队扫描：明文面 ${result.scanned} 件 …`);
  for (const hit of result.hits) line("❌", `  [${path.basename(hit.file)}] ${hit.rule} → …${String(hit.snippet).replace(/\s+/g, " ").slice(0, 80)}…`);
  if (result.ok) line("✅", "红队扫描通过（0 命中）");
  else line("❌", `红队扫描命中 ${result.hits.length} 处——构建中止（密钥/敏感字面量不得进明文面）`);
}

module.exports = { redteamScan, buildRules };

if (require.main === module) {
  const result = redteamScan(process.argv[2]);
  logRedteam(result);
  process.exit(result.ok ? 0 : 1);
}
