"use strict";

/**
 * 代码混淆脚本 — Electron 打包前源码保护（v2 修复版）
 *
 * v1 问题（导致白屏）：
 *   - preload.cjs 被混淆 → contextBridge.exposeInMainWorld 序列化失败
 *   - selfDefending:true → 反调试代码导致 Electron 渲染进程崩溃
 *   - debugProtection:true → 阻止 DevTools，白屏时无法排查
 *   - transformObjectKeys:true → 对象键名被篡改，DOM 属性/IPC 通道断裂
 *   - .orig 备份被删除 → 还原路径断裂
 *
 * v2 修复策略：
 *   - preload.cjs 完全跳过混淆（Electron 沙箱限制）
 *   - renderer.js 仅轻量混淆（变量重命名 + 字符串编码）
 *   - 主进程中等混淆（去掉 selfDefending/debugProtection/transformObjectKeys）
 *   - 备份改用 git checkout HEAD（不依赖 .orig 文件）
 *   - cloud-chat.cjs 纳入中等混淆列表
 *
 * 用法：
 *   node scripts/obfuscate.cjs obfuscate  — 混淆所有源文件
 *   node scripts/obfuscate.cjs restore     — 从 git 还原原始文件
 *   node scripts/obfuscate.cjs check        — 检查当前是否已混淆
 */

const JavaScriptObfuscator = require("javascript-obfuscator");
const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const SRC_DIR = path.join(PROJECT_ROOT, "src");

// ── 文件列表（相对于 src/）──────────────────────────────

const OBFUSCATE_FILES = {
  // ⛔ 不混淆（Electron 沙箱限制，混淆必崩）
  skip: [
    "main/preload.cjs",          // contextBridge 沙箱，混淆必崩（白屏根因）
  ],

  // 🔵 渲染进程 — 轻量混淆
  light: [
    "renderer/renderer.js",
    "renderer/ide-highlight.cjs", // v3.50.3（IDE 补账）语法高亮 tokenizer——渲染层新文件必登记（不进 byte 码，浏览器 script 加载仍可达）
  ],

  // 🟠 主进程 — 中等混淆
  medium: [
    "main/main.cjs",
    "main/splash.cjs",          // 启动动画（splash loading，v3.46.1）——含品牌动画 HTML 资产，主进程模块必登记（v3.45.4 Bug#2 同型教训）
    "main/dev-ide.cjs",         // v3.47.0 开发面板 IDE 编辑（目录浏览/原位读写）——新主进程模块必登记
    "main/agent-detect.cjs",    // v3.48.0 本机 Agent 一键检测（claude/daemon 自发现/custom CLI）——新主进程模块必登记
    "main/ssh.cjs",
    "main/settings.cjs",
    "main/local.cjs",
    "main/protocol.cjs",
    "main/conversations.cjs",
    "main/archive.cjs",
    "main/storage.cjs",
    "main/device-control.cjs",
    "main/logger.cjs",
    "main/markdown.cjs",
    "main/official-auto.cjs",   // v3.55.0「官方自动」跨厂商旗舰通道解析点——新主进程模块必登记（防 release 缺件）
    "main/official-auto-embedded.cjs", // v3.57.0 内嵌官方密钥字面量（.gitignore 不入版本历史）——装机包随 medium 混淆管线派生，缺件即构建炸
    "main/network/transport-base.cjs",
    "main/network/ssh-direct.cjs",
    "main/network/frp-tunnel.cjs",
    "main/network/derp-relay.cjs",
    "main/network/p2p-nat.cjs",
    "main/network/n2n-mesh.cjs",
    "main/network/n2n-doctor.cjs",  // N2N 体检 + 一键部署（v3.23.0）
    "main/network/network-manager.cjs",
    "main/network/latency-monitor.cjs",
    "main/modes/mode-defaults.cjs",
    "main/modes/mode-manager.cjs",
    "main/modes/mode-params.cjs",
    "main/cloud-chat.cjs",        // 纯 Node.js 模块，可以混淆
    "main/thinking-levels.cjs",   // 模型思考挡位表 + 四字段族注入（v3.24.0）
    "main/cloud-models.cjs",     // 云端「拉取模型列表」（v3.21.0）
    "main/voice-transcribe.cjs", // 输入栏「听说」语音转文字（v3.36.0）
    "main/cloud-attachments.cjs", // 云端模式附件注入（v3.56.0，当轮请求正文不落库）
    "main/cloud-compact.cjs",     // 云端上下文压缩（v3.56.0，历史摘要归并）
    "main/memory-optimizer.cjs", // 百宝箱·内存优化（v3.45.3；v3.45.4 自查补登记——voice-transcribe 同型先例）
    "main/cloud-tools.cjs",     // 云端模式工具执行器（v3.14.0 云办公一期）
    "main/repetition-guard.cjs", // 复读检测折叠（v3.15.5）
    "main/cloud-brand.cjs",      // 品牌验证模块
    "main/integrity-guard.cjs",  // 完整性自检模块
    "main/model-config.cjs",      // 模型配置
    "main/status-event-normalizer.cjs", // 状态归一化
    "main/claude-launch-diagnostics.cjs", // Claude 启动失败诊断（v3.7.1）
    "main/cache-cleaner.cjs",   // Windows 系统缓存清理（v3.10.0）
    "main/edition.cjs",          // 产品形态门控（Bridge Edition）——构建期被 build-pipeline 覆写形态，step5 还原
    "main/agent-http-bridge.cjs", // Agent HTTP 桥（Bridge Edition 专属，零 electron 依赖）
    "main/bytecode-fallback.cjs", // 字节码降级执行器（v3.12.0，含拆分密钥——混淆前注入）
    "main/daemon-chat.cjs",     // AtomCode daemon 引擎 adapter（v3.13.0）
    "main/custom-cli.cjs",      // 自定义命令纯文本引擎（v3.13.0）
    "main/plan-convention.cjs", // Agent plan 云端路 ```plan 约定注入（v3.20.0 F5）
    "main/ask-convention.cjs",  // AI 选择题 ```ask_user 约定注入（v3.25.0 三模式补全）
    "main/task-notify.cjs",     // 任务完成系统通知：决策矩阵与通知文案纯函数（v3.41.0）
    "main/coexistence-scanner.cjs", // 共存扫描（v3.49.1 装机自查发现漏登记——v3.50.0 补登）
    "main/task-scheduler.cjs",  // 定时任务调度器：schedule_task 主进程侧（v3.50.0 四件套）
    "main/browser-agent.cjs",   // 浏览器操作执行器：browser_control 主进程侧（v3.52.0 工具二期）——新主进程模块必登记
    "main/knowledge-base.cjs",  // 内置知识库：knowledge_search 检索后端（v3.53.0 知识库）——新主进程模块必登记
    "main/desktop-agent.cjs",   // 桌面操作执行器：desktop_control 主进程侧（v3.53.0 工具三期）——新主进程模块必登记
    "main/task-tree.cjs",       // 任务树 Harness 化：六态状态机+重试预算+审批/验收悬等（v3.60.0，纯逻辑零 electron 依赖）——新主进程模块必登记
    "main/mcp.cjs",             // MCP 客户端管理器：stdio/http 双传输+工具面外挂（v3.61.0 生态入场券；惰性 require electron）——新主进程模块必登记
    "main/tool-approval.cjs",   // 工具审批执行层：危险分类/记忆名单/决策矩阵（v3.54.0）——新主进程模块必登记
    "main/skills-library.cjs",  // 技能库：技能自生长三层落库+system prompt 注入（v3.50.0）
    "main/skill-activation.cjs", // 技能激活态：```skill_use 声明块扫描+会话级激活 Map（v3.62.0 技能=工具封装 s3）
    "main/templates/nas-schedule-fire.cjs", // NAS 离线兜底 fire 执行器（v3.62.0 模板件随 schedule:sync-nas 写盘）
    "main/agent-pool.cjs",      // 多 AI 对话（工作）：Agent 池与工作组建档（v3.35.6 模块一）
    "main/workgroup-chat.cjs",  // 多 AI 对话（工作）：群聊引擎与 Sub-Agent 包工头（v3.35.6 模块三四）
    "main/updater.cjs",         // 应用内更新检测：双线路双判据 + 三层校验 + NSIS 静默装（v3.44.0）
    // SSH 远程 CLI 适配器（v3.19.0 F3）——五家选一，qwen/codex/hermes 走远端 CLI 直跑
    "main/adapters/ssh-cli-base.cjs",
    "main/adapters/qwen-cli.cjs",
    "main/adapters/codex-cli.cjs",
    "main/adapters/hermes-cli.cjs",
    // ── 模块化架构（移植自 Agent Orbit 0.9.6，v3.7.0 接线）──
    "main/modules/foundation/module-contract.cjs",
    "main/modules/foundation/module-registry.cjs",
    "main/modules/foundation/credential-vault/public.cjs",
    "main/modules/foundation/permissions/tool-permission-service.cjs",
    "main/modules/foundation/signal-contract/signal-contract.cjs",
    "main/modules/foundation/signal-contract/signal-chain.cjs",
    "main/modules/foundation/signal-contract/light-strip.cjs",
    "main/modules/foundation/signal-contract/bridge-followup-signal.cjs",
    "main/modules/status/status-center.cjs",
    "main/modules/status/status-audit-journal.cjs",  // 状态审计日志（v3.9.0）
    "main/modules/status/status-lifecycle.cjs",      // 生命周期终态判断（v3.9.0）
    "main/modules/agent/claude/runtime-compatibility.cjs",
  ],
};

// ── 混淆配置 ──────────────────────────────────────────

// v3.21.1：导出名单供 obf-smoke.cjs（构建后冒烟防线）复用
module.exports = { OBFUSCATE_FILES };

const OBFUSCATOR_CONFIGS = {
  // 🔵 渲染进程 — 轻量混淆
  // 仅：变量重命名 + 字符串编码数组 + 代码压缩
  // 禁止：控制流平坦化、自我防御、调试保护、对象键变换（都会破坏 DOM 操作）
  light: {
    compact: true,
    controlFlowFlattening: false,
    deadCodeInjection: false,
    debugProtection: false,            // ← 禁止（渲染进程需要 DevTools 排错）
    disableConsoleOutput: false,
    identifierNamesGenerator: "hexadecimal",
    renameGlobals: false,
    selfDefending: false,              // ← 禁止（导致渲染进程崩溃白屏）
    simplify: true,
    splitStrings: false,                // ← 轻量级不拆字符串
    stringArray: true,
    stringArrayEncoding: ["base64"],
    stringArrayIndexShift: true,
    stringArrayRotate: true,
    stringArrayShuffle: true,
    stringArrayThreshold: 0.6,          // ← 渲染进程覆盖率稍低，避免过度膨胀
    transformObjectKeys: false,         // ← 禁止（会破坏 DOM 属性访问和 CSS 操作）
    unicodeEscapeSequence: false,
    // 保留 require/module/exports 和 Electron API
    reservedNames: ["^require$", "^module$", "^exports$", "^__dirname$", "^__filename$", "^process$"],
    reservedStrings: ["^node:", "^electron$", "^@electron/", "^app$", "^BrowserWindow$"],
  },

  // 🟠 主进程 — 中等混淆
  // 字符串编码 + 变量重命名
  // 禁止：自我防御、调试保护、对象键变换（防止 IPC 通道名/事件名断裂）
  // ⚠ v3.21.1 装机事故：controlFlowFlattening + deadCodeInjection 曾随机把语句重排/
  //   死代码注入 chat:send handler——「使用」被搬到「声明」之前 → 运行时 TDZ 崩溃
  //   （Cannot access '_0x4b1a81' before initialization，云端/SSH 发消息即炸）——永久禁用
  medium: {
    compact: true,
    controlFlowFlattening: false,          // ← 禁止（v3.21.1 装机事故：语句重排致 TDZ 崩溃）
    deadCodeInjection: false,              // ← 禁止（同上，死代码注入干扰语句流）
    debugProtection: false,                // ← 禁止（主进程也需要调试）
    disableConsoleOutput: false,
    identifierNamesGenerator: "hexadecimal",
    renameGlobals: false,
    selfDefending: false,                  // ← 禁止（v1 白屏根因之一）
    simplify: true,
    splitStrings: true,
    splitStringsChunkLength: 10,
    stringArray: true,
    stringArrayCallsTransform: true,
    stringArrayEncoding: ["base64"],
    stringArrayIndexShift: true,
    stringArrayRotate: true,
    stringArrayShuffle: true,
    stringArrayWrappersCount: 2,
    stringArrayWrappersChainedCalls: true,
    stringArrayWrappersParametersMaxCount: 2,
    stringArrayWrappersType: "function",
    stringArrayThreshold: 0.75,
    transformObjectKeys: false,             // ← 禁止（会破坏 IPC 通道名和事件名映射）
    unicodeEscapeSequence: false,
    // 保留 require 调用和 module.exports，防止 Electron 加载断裂
    reservedNames: ["^require$", "^module$", "^exports$", "^__dirname$", "^__filename$", "^process$"],
    reservedStrings: ["^node:", "^electron$", "^@electron/"],
  },
};

// ── 混淆文件 ──────────────────────────────────────────

function obfuscateFile(relativePath, config) {
  const fullPath = path.join(SRC_DIR, relativePath);
  if (!fs.existsSync(fullPath)) {
    console.log(`  ⚠ 跳过（文件不存在）：${relativePath}`);
    return false;
  }

  const source = fs.readFileSync(fullPath, "utf8");
  const originalSize = Buffer.byteLength(source, "utf8");

  try {
    const result = JavaScriptObfuscator.obfuscate(source, {
      ...config,
      inputFileName: relativePath,
    });
    const obfuscated = result.getObfuscatedCode();

    const newSize = Buffer.byteLength(obfuscated, "utf8");
    fs.writeFileSync(fullPath, obfuscated, "utf8");
    const ratio = newSize / originalSize;
    console.log(`  ✓ ${relativePath}：${formatSize(originalSize)} → ${formatSize(newSize)}（${ratio.toFixed(1)}x）`);
    return true;
  } catch (error) {
    console.error(`  ✗ ${relativePath} 混淆失败：${error.message}`);
    return false;
  }
}

// ── 从 git 还原 ────────────────────────────────────────

function restoreFromGit() {
  const allFiles = [...OBFUSCATE_FILES.light, ...OBFUSCATE_FILES.medium];
  let restored = 0;

  for (const file of allFiles) {
    const fullPath = path.join(SRC_DIR, file);
    // git checkout 需要相对于仓库根目录的路径
    const gitPath = path.join("src", file);
    try {
      // 从 git HEAD 还原（始终有 git 历史）
      execSync(`git checkout HEAD -- "${gitPath}"`, {
        cwd: PROJECT_ROOT,
        stdio: "pipe",
      });
      restored++;
    } catch (error) {
      // 如果 HEAD 中也是混淆态，尝试从 P12 还原
      try {
        execSync(`git checkout 2b19fc9 -- "${gitPath}"`, {
          cwd: PROJECT_ROOT,
          stdio: "pipe",
        });
        console.log(`  ↻ ${file}：从 P12 还原`);
        restored++;
      } catch (e2) {
        console.error(`  ✗ ${file} 还原失败：${error.message}`);
      }
    }
  }

  // 清理可能残留的 .orig 备份文件
  let cleanedOrig = 0;
  for (const file of allFiles) {
    const origPath = path.join(SRC_DIR, file + ".orig");
    if (fs.existsSync(origPath)) {
      fs.unlinkSync(origPath);
      cleanedOrig++;
    }
  }
  if (cleanedOrig > 0) {
    console.log(`  🧹 清理 ${cleanedOrig} 个 .orig 备份文件`);
  }

  return restored;
}

// ── 检查混淆状态 ──────────────────────────────────────

function checkObfuscationStatus() {
  const allFiles = [...OBFUSCATE_FILES.skip, ...OBFUSCATE_FILES.light, ...OBFUSCATE_FILES.medium];
  let obfuscatedCount = 0;
  let cleanCount = 0;

  for (const file of allFiles) {
    const fullPath = path.join(SRC_DIR, file);
    if (!fs.existsSync(fullPath)) continue;

    const source = fs.readFileSync(fullPath, "utf8");
    // 混淆特征：大量十六进制变量名 _0x
    const hexVarCount = (source.match(/_0x[0-9a-f]{4,}/g) || []).length;
    const isObfuscated = hexVarCount > 10;

    if (OBFUSCATE_FILES.skip.includes(file)) {
      console.log(`  ⛔ ${file}：${isObfuscated ? "❌ 已混淆（应跳过）" : "✅ 干净（正确跳过）"}`);
      if (isObfuscated) obfuscatedCount++;
    } else {
      console.log(`  ${isObfuscated ? "🔒" : "📄"} ${file}：${isObfuscated ? "已混淆" : "干净"}`);
      if (isObfuscated) obfuscatedCount++;
      else cleanCount++;
    }
  }

  console.log(`\n状态：${obfuscatedCount} 已混淆 / ${cleanCount} 干净`);

  // 检查 skip 列表中的文件是否被误混淆
  const skipViolations = OBFUSCATE_FILES.skip.filter(file => {
    const fullPath = path.join(SRC_DIR, file);
    if (!fs.existsSync(fullPath)) return false;
    const source = fs.readFileSync(fullPath, "utf8");
    return (source.match(/_0x[0-9a-f]{4,}/g) || []).length > 10;
  });

  if (skipViolations.length > 0) {
    console.log(`\n⚠️ 警告：以下不应混淆的文件已被混淆（会导致白屏）：`);
    skipViolations.forEach(f => console.log(`  - ${f}`));
    console.log(`请运行: node scripts/obfuscate.cjs restore`);
    return false;
  }

  return true;
}

// ── 工具函数 ───────────────────────────────────────────

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// ── 主逻辑 ────────────────────────────────────────────

// v3.21.1：仅直接运行时执行命令分发（被 obf-smoke.cjs require 时只取名单，不触发 process.exit）
if (require.main === module) {

const command = process.argv[2] || "check";

if (command === "restore") {
  console.log("🔄 从 git 还原原始文件…");
  const count = restoreFromGit();
  console.log(`✅ 已还原 ${count} 个文件`);
  process.exit(0);
}

if (command === "check") {
  console.log("🔍 检查混淆状态…\n");
  const ok = checkObfuscationStatus();
  process.exit(ok ? 0 : 1);
}

if (command === "obfuscate") {
  // 先检查 skip 列表中的文件是否干净
  console.log("🔍 预检查…");
  const skipViolations = OBFUSCATE_FILES.skip.filter(file => {
    const fullPath = path.join(SRC_DIR, file);
    if (!fs.existsSync(fullPath)) return false;
    const source = fs.readFileSync(fullPath, "utf8");
    return (source.match(/_0x[0-9a-f]{4,}/g) || []).length > 10;
  });

  if (skipViolations.length > 0) {
    console.log("❌ 以下不应混淆的文件已被混淆（会导致白屏）：");
    skipViolations.forEach(f => console.log(`  - ${f}`));
    console.log("请先运行: node scripts/obfuscate.cjs restore");
    process.exit(1);
  }

  // 检查 git 工作区是否干净（确保可以从 git 还原）
  try {
    const gitStatus = execSync("git status --porcelain", {
      cwd: PROJECT_ROOT,
      encoding: "utf8",
    }).trim();
    if (!gitStatus) {
      console.log("⚠️ git 工作区是干净的，混淆后无法用 git checkout HEAD 还原。");
      console.log("   建议：先 git add + commit 当前改动，再混淆。");
      console.log("   或者混淆后用 node scripts/obfuscate.cjs restore 从 P12 还原。");
    }
  } catch (e) {
    // git 不可用则跳过此检查
  }

  console.log("\n🔒 开始代码混淆（v2 安全策略）…\n");

  let total = 0;
  let success = 0;

  // 跳过列表
  if (OBFUSCATE_FILES.skip.length > 0) {
    console.log("⛔ 跳过（不可混淆）：");
    OBFUSCATE_FILES.skip.forEach(f => console.log(`  - ${f}`));
    console.log();
  }

  // 轻量混淆
  console.log("🔵 渲染进程 — 轻量混淆：");
  for (const file of OBFUSCATE_FILES.light) {
    total++;
    if (obfuscateFile(file, OBFUSCATOR_CONFIGS.light)) success++;
  }

  // 中等混淆
  console.log("\n🟠 主进程 — 中等混淆：");
  for (const file of OBFUSCATE_FILES.medium) {
    total++;
    if (obfuscateFile(file, OBFUSCATOR_CONFIGS.medium)) success++;
  }

  console.log(`\n✅ 混淆完成：${success}/${total} 个文件`);
  if (success < total) {
    console.log("⚠ 部分文件混淆失败，请检查上方错误信息");
    process.exit(1);
  }

  // 混淆后验证：确保 skip 列表中的文件仍然干净
  console.log("\n🔍 混淆后验证…");
  const postCheckViolations = OBFUSCATE_FILES.skip.filter(file => {
    const fullPath = path.join(SRC_DIR, file);
    if (!fs.existsSync(fullPath)) return false;
    const source = fs.readFileSync(fullPath, "utf8");
    return (source.match(/_0x[0-9a-f]{4,}/g) || []).length > 10;
  });

  if (postCheckViolations.length > 0) {
    console.log("❌ 混淆后检查发现异常！以下文件不应被混淆：");
    postCheckViolations.forEach(f => console.log(`  - ${f}`));
    process.exit(1);
  }

  console.log("✅ 所有文件混淆状态正确，skip 列表中的文件保持干净。");
  process.exit(0);
}

console.log("用法：node scripts/obfuscate.cjs [obfuscate|restore|check]");
console.log();
console.log("  obfuscate  — 混淆源文件（打包前执行）");
console.log("  restore     — 从 git 还原原始文件（打包后执行）");
console.log("  check       — 检查当前混淆状态");
process.exit(1);

} // end if (require.main === module)