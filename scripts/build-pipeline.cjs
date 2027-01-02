"use strict";

/**
 * Agent Chat Pro 构建流水线 v2 — 强化防破解
 *
 * 流程：密钥注入 → 混淆 → 字节码编译+AES加密 → 打包 → Fuse 烧录 → 还原 → 验证
 *
 * 用法：
 *   node scripts/build-pipeline.cjs           # 完整构建（NSIS）
 *   node scripts/build-pipeline.cjs portable   # Portable 版本
 *   node scripts/build-pipeline.cjs verify     # 仅验证当前构建产物
 *
 * 防破解层级：
 *   1. 代码混淆（javascript-obfuscator 中/轻量）
 *   2. V8 字节码 + AES 加密 fallback（v3.12.0）— asar 内只剩 .jsc + .enc + loader 桥
 *   3. ASAR 完整性校验（Electron Fuse）
 *   4. Electron Fuse 烧录（禁用 Node REPL/调试/NODE_OPTIONS）
 *   5. 运行时自检（integrity-guard.cjs）
 *   6. 商业壳加固（需在 Windows 端手动执行，见文档）
 *
 * 注意：bytenode 编译必须用 Electron 本体执行（electron: true + electronPath）。
 *       ⚠️ v3.11.0 重大更正（2026-09-19 Windows 真机实测）：V8 字节码与 V8 版本强绑定，
 *       且**跨操作系统不兼容**——Linux Electron 35.7.5 编译的 .jsc 在 Windows Electron
 *       加载即抛 `Invalid or incompatible cached data (cachedDataRejected)`，v3.8.0~v3.10.0
 *       的包启动即崩。v3.11.0 改为跨平台构建完全跳过 .jsc（asar 退回明文混淆源码，防破解降级）。
 *
 *       ⚙️ v3.12.0 fallback 方案（两全）：跨平台也编译 .jsc + 每文件附 AES-256-GCM
 *       加密混淆源码（.enc），loader 桥 try .jsc → catch（cachedData 特征）→ 解密 .enc
 *       按 CJS 语义执行（src/main/bytecode-fallback.cjs）。效果：
 *         - 同平台构建（未来 Windows 端）：.jsc 直接生效，fallback 永不触发
 *         - 跨平台构建（NAS 上）：.jsc rejected → 自动降级，功能完整不崩
 *         - 无论哪种：明文 JS（连混淆版）从 asar 消失，只剩 .jsc + .enc + 混淆 fallback
 *       密钥每次构建随机生成、拆 4 段注入 bytecode-fallback.cjs（step0，混淆前——
 *       混淆器会把段值编码进 stringArray，运行时透明还原）。
 *       设 ACP_FORCE_BYTECODE=0 可跳过 .jsc 编译（仅 .enc fallback，用于 bytenode 故障时）。
 */

const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const DIST_DIR = path.join(PROJECT_ROOT, "dist");

/** v3.16.0：发布包 SHA-256 清单——只覆盖本次构建版本，随包交付（Bridge 版写 SHA256SUMS-bridge.txt） */
function step7_checksums(info) {
  const crypto = require("crypto");
  const installer = path.join(DIST_DIR, info.installer);
  if (!fs.existsSync(installer)) throw new Error(`未找到安装包：${installer}`);
  const buffer = fs.readFileSync(installer);
  const digest = crypto.createHash("sha256").update(buffer).digest("hex");
  const content = `# ${info.productName} ${info.version} · SHA-256 · 构建于 ${new Date().toISOString()}\n`
    + `# 校验命令（Windows）：certutil -hashfile "${info.installer}" SHA256\n`
    + `${digest}\n`
    + `文件大小：${buffer.length} bytes\n`;
  fs.writeFileSync(path.join(DIST_DIR, info.sumsFile), content, "utf8");
  log("✅", `SHA-256 清单已写入 dist/${info.sumsFile}：${digest.slice(0, 32)}…`);
  return `${digest}  ${path.basename(installer)}`;
}

// v3.50.0 防破解扩面（用户指令「普通模块也要粗糙」——GPT 逆向审核实：旧清单只护 7 个核心，
// 其余主进程模块仅 medium 混淆可被 AI 工具自动还原）：
// BYTECODE_FILES 改为**动态派生 = 混淆清单全量**（scripts/obfuscate.cjs OBFUSCATE_FILES.medium
// 为单一事实源——新主进程模块只要登记进混淆清单就自动进字节码+加密体体系，杜绝「登记了混淆
// 没进字节码」的分层裸奔态）。排除集三类（机理硬约束，不随功能扩张）：
//  ① bytecode-fallback.cjs —— 解密执行器本尊，loader 指向自身即循环；
//  ② preload.cjs —— Electron contextBridge 沙箱限制（混淆/编码必白屏，v1 教训，混淆清单天然 skip）；
//  ③ markdown.cjs —— **v3.51.0 装机实锤**（ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING 渲染炸）：
//     marked/sanitize-html 纯 ESM-only 只能动态 import()，而 .jsc 经 bytenode 在 vm 环境执行
//     不带 importModuleDynamically 回调 → 动态 import() 必炸。明文/medium 混淆的 CommonJS 环境
//     动态 import 原生可达，故本模块**退字节码、保 medium 混淆**（混淆不破坏 import() 语法）。
// edition.cjs 留在派生集：bridge 形态覆写（step 前置 489 行）先于混淆与 .enc 编译，加密内容 = 覆写后产物，语义正确。
const { OBFUSCATE_FILES } = require("./obfuscate.cjs");
const BYTECODE_EXCLUDED = new Set([
  "src/main/bytecode-fallback.cjs",
  "src/main/preload.cjs",
  "src/main/markdown.cjs",
]);
const BYTECODE_FILES = (OBFUSCATE_FILES.medium || [])
  .map((relative) => `src/${relative}`)
  .filter((file) => !BYTECODE_EXCLUDED.has(file))
  .sort();

// 构建目标平台（step3 的 electron-builder --win 恒为 Windows）
const TARGET_PLATFORM = "win32";

// v3.12.0：跨平台也编译 .jsc（rejected 时 loader 桥自动降级到 .enc fallback，不再崩）。
// skipJscCompile 仅在 ACP_FORCE_BYTECODE=0（bytenode 故障逃生门）或 bytenode/Electron
// 不可用时为 true —— 此时 asar 内只有 .enc fallback，功能仍完整。
function skipJscCompile() {
  return process.env.ACP_FORCE_BYTECODE === "0";
}

// fallback loader 桥模板（v3.12.0）— 独立模块（无副作用，测试可 require）
const { fallbackLoaderTemplate, encOnlyLoaderTemplate } = require(path.join(__dirname, "loader-templates.cjs"));

// step0 与 step2 之间的密钥传递文件（dist/ 不入 git、不进 asar）
const KEY_FILE_REL = path.join("dist", ".bytecode-key.json");

// ── 产品形态（v1：main / bridge）──────────────────────
// bridge 目标 = 阉割版「Agent Chat Pro Bridge」：同一仓库同一份代码，构建期把
// src/main/edition.cjs 覆写为 bridge 形态 + package.json 品牌临时改写；step5 统一还原。
// 铁律不变：构建前必须 commit（git checkout HEAD 是还原路径）。
const BRIDGE_PRODUCT = "Agent Chat Pro Bridge";
const BRIDGE_VERSION = "1.0.1";
const BRIDGE_APPID = "com.jiang.agentChatProBridge";

/** 目标形态信息：exe 名 / 安装包名 / 校验清单全部随形态走（step4/6/7 不再硬编码主版名） */
function editionInfoFor(target) {
  const isBridge = target === "bridge";
  const pkg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "package.json"), "utf8"));
  const version = isBridge ? BRIDGE_VERSION : pkg.version;
  const productName = isBridge ? BRIDGE_PRODUCT : "Agent Chat Pro";
  return {
    target,
    edition: isBridge ? "bridge" : "main",
    isBridge,
    productName,
    version,
    exeName: `${productName}.exe`,
    installer: `${productName}-${version}-Setup.exe`,
    sumsFile: isBridge ? "SHA256SUMS-bridge.txt" : "SHA256SUMS.txt",
    builderTarget: target === "portable" ? "portable" : "nsis"
  };
}

/** 形态覆写（bridge 专用，main 直通）：
 *  ① src/main/edition.cjs → bridge 形态（BRIDGE_EDITION 单值模块）；主版形态快照留存
 *  ② package.json → bridge 品牌（appId/productName/shortcutName/version/extraResources 去设备联动）
 *  还原在 step5_restore（obfuscate restore 还原 edition.cjs；package.json 从快照回拷）。 */
function applyEditionOverlay(info) {
  if (!info.isBridge) return;
  const editionPath = path.join(PROJECT_ROOT, "src", "main", "edition.cjs");
  const { BRIDGE_EDITION } = require(editionPath); // 提交态恒为主版形态，但总导出携带 BRIDGE_EDITION 定义
  if (!BRIDGE_EDITION || BRIDGE_EDITION.edition !== "bridge") {
    throw new Error("src/main/edition.cjs 未导出 bridge 形态定义（BRIDGE_EDITION）——请先提交主版 edition.cjs");
  }
  const overlay = `/**
 * ⚠️ Bridge Edition 构建产物——由 build-pipeline（target=bridge）覆写生成，勿手改。
 * ⚠️ 仓库提交态恒为主版形态（edition.cjs 由 git HEAD 保护）；step5_restore 会还原。
 */
"use strict";
module.exports = ${JSON.stringify(BRIDGE_EDITION, null, 2)};
`;
  fs.writeFileSync(editionPath, overlay, "utf8");
  log("🎭", `形态覆写：edition.cjs → ${info.edition}（productName=${info.productName}）`);

  const brandingPath = path.join(PROJECT_ROOT, "package.json");
  fs.copyFileSync(brandingPath, path.join(PROJECT_ROOT, "dist", ".package.json.main-backup"));
  const pkg = JSON.parse(fs.readFileSync(brandingPath, "utf8"));
  pkg.version = info.version;
  pkg.description = `${BRIDGE_PRODUCT} — 阉割版（SSH/云端对话 + 云端AI Agent HTTP 桥）`;
  pkg.build.appId = BRIDGE_APPID;
  pkg.build.productName = info.productName;
  pkg.build.nsis.shortcutName = info.productName;
  // 阉割：设备联动安装资源不进 Bridge 包（SDK bridge 资源保留——SSH 工具确认/精确停止依赖）
  pkg.build.extraResources = pkg.build.extraResources.filter((entry) => entry.from !== "src/device-control");
  fs.writeFileSync(brandingPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
  log("🎭", `品牌覆写：package.json → ${info.productName} v${info.version}（appId=${BRIDGE_APPID}，设备联动资源已剔除）`);
}

// ── 工具函数 ──────────────────────────────────────────

function log(emoji, msg) {
  console.log(`${emoji} ${msg}`);
}

function run(cmd, options = {}) {
  try {
    execSync(cmd, {
      cwd: PROJECT_ROOT,
      stdio: options.silent ? "pipe" : "inherit",
      encoding: "utf8",
      ...options,
    });
    return true;
  } catch (e) {
    if (options.allowFail) {
      log("⚠️", `命令失败（允许）: ${cmd}`);
      return false;
    }
    log("❌", `命令失败: ${cmd}`);
    throw e;
  }
}

function fileExists(relativePath) {
  return fs.existsSync(path.join(PROJECT_ROOT, relativePath));
}

// ── 构建步骤 ──────────────────────────────────────────

/** v3.52.0 sharp 预检：Windows 目标包必须有 win32 平台二进制（asarUnpack 依赖；缺=装机 require 即炸）。
 * 教训同 v3.50.1 桥 require 可解析——「写死的假设」要在打包前 fail-fast。
 * 注：lib 下 .node 带 sharp 版本号后缀（如 sharp-win32-x64-0.35.6.node），按扩展名 glob 校验。 */
function step0b_verify_sharp() {
  log("🖼️", "步骤 0b/6: sharp 双平台预检（v3.52.0 image_process 依赖）...");
  const sharpPkg = path.join(PROJECT_ROOT, "node_modules", "sharp", "package.json");
  const winPkgDir = path.join(PROJECT_ROOT, "node_modules", "@img", "sharp-win32-x64");
  const winPkg = path.join(winPkgDir, "package.json");
  const winLibDir = path.join(winPkgDir, "lib");
  if (!fs.existsSync(sharpPkg)) { log("❌", "node_modules/sharp 不存在（package.json dependencies 漏装）"); throw new Error("sharp 未安装"); }
  let hasNative = false;
  if (fs.existsSync(winPkg) && fs.existsSync(winLibDir)) {
    hasNative = fs.readdirSync(winLibDir).some((name) => name.endsWith(".node"));
  }
  if (!hasNative) {
    log("❌", `node_modules/@img/sharp-win32-x64 缺失或缺 .node 二进制（构建机是 Linux，npm 的 EBADPLATFORM 会自动跳过 win32 包）`);
    log("  ℹ️", `修复：npm pack @img/sharp-win32-x64@$(node -p "require('./node_modules/sharp/package.json').version") 解压后拷入 node_modules/@img/sharp-win32-x64`);
    throw new Error("sharp-win32-x64 平台二进制缺失");
  }
  log("  ✅", "sharp 本体 + win32 平台二进制都在位");
  log("✅", "sharp 预检通过");
}

function step0_inject_key() {
  log("🔑", "步骤 0/6: fallback 密钥注入（v3.12.0）...");

  const encryptor = require(path.join(__dirname, "bytecode-encrypt.cjs"));
  const fallbackSrc = path.join(PROJECT_ROOT, "src", "main", "bytecode-fallback.cjs");

  if (!fs.existsSync(fallbackSrc)) {
    log("❌", `缺少解密执行器: src/main/bytecode-fallback.cjs`);
    throw new Error("bytecode-fallback.cjs 不存在");
  }
  if (!encryptor.isPlaceholderUntouched(fallbackSrc)) {
    log("⚠️", "  __K 非占位状态（上次构建中断残留），先还原占位再注入");
    run("git checkout -- src/main/bytecode-fallback.cjs");
    if (!encryptor.isPlaceholderUntouched(fallbackSrc)) {
      throw new Error("无法还原 __K 占位（bytecode-fallback.cjs 工作区状态异常）");
    }
  }

  const segments = encryptor.generateKeyMaterial();
  encryptor.injectKey(fallbackSrc, segments);
  fs.writeFileSync(
    path.join(PROJECT_ROOT, KEY_FILE_REL),
    JSON.stringify({ segments, injectedAt: new Date().toISOString() }, null, 2)
  );
  log("  ✅", `随机密钥已注入 __K（4 段 × 16 hex）+ 传递文件 ${KEY_FILE_REL}`);
  log("✅", "密钥注入完成（混淆前执行——混淆器会把段值编码进 stringArray）");
}

function step1_obfuscate() {
  log("🔒", "步骤 1/6: 代码混淆...");
  run("node scripts/obfuscate.cjs obfuscate");
  // v3.21.1：混淆后主进程模块加载冒烟（防线）——顶层求值级错误构建期拦截，不再等装机现形
  run("node scripts/obf-smoke.cjs");
  log("✅", "代码混淆完成（含模块加载冒烟）");
}

async function step2_bytenode() {
  log("⚙️", "步骤 2/6: V8 字节码编译 + AES 加密 fallback（v3.12.0）...");

  const encryptor = require(path.join(__dirname, "bytecode-encrypt.cjs"));
  const keyFile = path.join(PROJECT_ROOT, KEY_FILE_REL);
  if (!fs.existsSync(keyFile)) {
    throw new Error("密钥传递文件缺失（step0 未执行）");
  }
  const keySegments = JSON.parse(fs.readFileSync(keyFile, "utf8")).segments;
  const keyBuf = encryptor.deriveKeyBuffer(keySegments);
  log("📋", `构建密钥已装载（${encryptor.KEY_BYTES} 字节，仅存于产物内拆分注入）`);

  // .jsc 编译前置检查（可跳过：逃生门 / bytenode 缺失 / Electron 缺失）
  let jscEnabled = !skipJscCompile();
  if (jscEnabled) {
    try {
      require.resolve("bytenode");
    } catch {
      log("⚠️", "bytenode 不可用 → 跳过 .jsc 编译（.enc fallback 照常，功能不受影响）");
      jscEnabled = false;
    }
  }
  const electronPath = path.join(PROJECT_ROOT, "node_modules", "electron", "dist", "electron");
  if (jscEnabled && !fs.existsSync(electronPath)) {
    log("⚠️", `Electron 二进制不存在: ${electronPath} → 跳过 .jsc 编译（.enc fallback 照常）`);
    jscEnabled = false;
  }
  if (jscEnabled) {
    const electronVersion = require(path.join(PROJECT_ROOT, "node_modules/electron/package.json")).version;
    log("📋", `Electron 版本: ${electronVersion}（用其本体编译，V8 版本与运行时一致）`);
  } else {
    log("💡", "构建形态: 仅 .enc fallback（无 .jsc）。同平台用户运行走解密执行，功能完整。");
  }

  const bytenode = jscEnabled ? require("bytenode") : null;
  let encrypted = 0;
  let compiled = 0;

  for (const file of BYTECODE_FILES) {
    const srcPath = path.join(PROJECT_ROOT, file);
    const jscPath = srcPath.replace(/\.cjs$/, ".jsc");
    const encPath = srcPath.replace(/\.cjs$/, ".enc");
    const basename = path.basename(file);

    if (!fs.existsSync(srcPath)) {
      log("⚠️", `  跳过（文件不存在）: ${file}`);
      continue;
    }

    // ① bytenode 编译（尽力——失败仅影响 .jsc 主路径，.enc fallback 照常兜底）
    let hasJsc = false;
    if (jscEnabled) {
      try {
        await bytenode.compileFile({ filename: srcPath, output: jscPath, electron: true, electronPath });
        if (!fs.existsSync(jscPath)) throw new Error("编译后未生成 .jsc 文件");
        log("  🔩", `字节码: ${basename} → ${path.basename(jscPath)}`);
        compiled++;
        hasJsc = true;
      } catch (e) {
        log("⚠️", `  字节码编译失败（fallback 兜底）: ${basename} — ${e.message}`);
      }
    }

    // ② AES-256-GCM 加密混淆后源码 → .enc（必须成功——这是跨平台的功能保障）
    try {
      const encSize = encryptor.writeEnc(srcPath, encPath, keyBuf);
      log("  🔐", `加密体: ${basename} → ${path.basename(encPath)}（${(encSize / 1024).toFixed(1)} KB）`);
      encrypted++;
    } catch (e) {
      log("❌", `  加密失败: ${basename} — ${e.message}`);
      throw new Error(`.enc 加密失败（fallback 方案的关键产物），构建中止`);
    }

    // ③ 写 fallback loader 桥（有 .jsc → try/catch 双路径；无 → 纯 .enc）
    // v3.50.1：bytecode-fallback.cjs 在 src/main/ 根——子目录模块（modes/…）的桥按目录深度
    // 生成相对寻径（relative 无 ./ 前缀时补齐，require 非 ./ 开头会被当包名）。
    let fallbackRef = path.posix.relative(path.posix.dirname(file.replace(/\\/g, "/")), "src/main/bytecode-fallback.cjs");
    if (!fallbackRef.startsWith(".")) fallbackRef = `./${fallbackRef}`;
    const loader = hasJsc ? fallbackLoaderTemplate(basename, fallbackRef) : encOnlyLoaderTemplate(basename, fallbackRef);
    fs.writeFileSync(srcPath, loader);
    log("  📝", `loader 桥: ${basename}（${hasJsc ? ".jsc → 失败降级 .enc" : "仅 .enc"}）`);
  }

  if (encrypted < BYTECODE_FILES.length) {
    log("❌", `加密体不完整: ${encrypted}/${BYTECODE_FILES.length} —— .enc 是 fallback 方案关键产物`);
    return false;
  }


  // v3.62.0（逆向评估建议①落地）：win 发行剥离 .enc——官方产物恒 win x64+同 Electron 版本，
  // loader 桥 .jsc 主路径永不 rejected，.enc fallback 在装机包内不被消费；剥离=攻击面缩小
  // （.enc 的拆分密钥可被逆向拆出，加密防线有限，留着徒增面）。.enc 物理体照常生成供守门校验，
  // 生成后移入 dist/.enc-staging/（出 asar 收录范围）。默认剥离；ECP_KEEP_ENC=1 回退旧形态
  // （bytenode 事故诊断/无 .jsc 形态排查期间用——该形态需 .enc 在包内兜底）。
  const keepEnc = process.env.ECP_KEEP_ENC === "1";
  if (!keepEnc) {
    if (!compiled || compiled < BYTECODE_FILES.length) {
      log("❌", `剥 .enc 前提不成立：.jsc=${compiled}/${BYTECODE_FILES.length} 非全量——剥离后无 .jsc 的包将无法运行。`);
      log("💡", "请排查 bytenode/Electron 二进制；诊断期间可临时 ECP_KEEP_ENC=1 走 .enc 兜底旧形态。");
      return false;
    }
    const staging = path.join(DIST_DIR, ".enc-staging");
    fs.rmSync(staging, { recursive: true, force: true });
    fs.mkdirSync(staging, { recursive: true });
    let moved = 0;
    for (const file of BYTECODE_FILES) {
      const encPath = path.join(PROJECT_ROOT, file.replace(/\.cjs$/, ".enc"));
      if (!fs.existsSync(encPath)) continue;
      fs.mkdirSync(path.dirname(path.join(staging, file)), { recursive: true });
      fs.renameSync(encPath, path.join(staging, file.replace(/\.cjs$/, ".enc")));
      moved++;
    }
    log("🧹", `.enc 剥离模式：${moved}/${BYTECODE_FILES.length} 件移入 dist/.enc-staging（不随 asar 发行；ECP_KEEP_ENC=1 可回退）`);
  }

  log("✅", `字节码+加密完成: .jsc=${compiled}/${BYTECODE_FILES.length}（${jscEnabled ? "启用" : "跳过"}）, .enc=${encrypted}/${BYTECODE_FILES.length}`);
  return encrypted === BYTECODE_FILES.length;
}

function step3_build(target = "nsis") {
  log("📦", `步骤 3/6: electron-builder 打包 (${target})...`);
  const cmd =
    target === "portable"
      ? "electron-builder --win portable -c.npmRebuild=false"
      : "electron-builder --win nsis -c.npmRebuild=false";
  run(cmd);
  log("✅", "打包完成");
}

function step4_fuses(info) {
  log("🔐", "步骤 4/6: Electron Fuse 烧录...");
  run("node scripts/set-fuses.cjs", { env: { ...process.env, ACP_EXE_NAME: info.exeName } });
  log("✅", "Fuse 烧录完成");
}

function step5_restore(info) {
  log("🔄", "步骤 5/6: 还原混淆源码...");
  run("node scripts/obfuscate.cjs restore");

  // 还原 package.json 主版品牌（bridge 构建临时覆写；快照在 dist/，还原后即删）
  const brandBackup = path.join(PROJECT_ROOT, "dist", ".package.json.main-backup");
  if (fs.existsSync(brandBackup)) {
    fs.copyFileSync(brandBackup, path.join(PROJECT_ROOT, "package.json"));
    fs.unlinkSync(brandBackup);
    log("  ↩️", "package.json 已还原主版品牌");
  }

  // 清理字节码/加密体构建残留（asar 已打包，源码目录不留）
  for (const file of BYTECODE_FILES) {
    for (const suffix of [".jsc", ".enc"]) {
      const artifactPath = path.join(PROJECT_ROOT, file.replace(/\.cjs$/, suffix));
      if (fs.existsSync(artifactPath)) {
        fs.unlinkSync(artifactPath);
        log("  🗑️", `删除: ${path.basename(artifactPath)}`);
      }
    }
  }

  // 清理密钥传递文件（构建产物已含拆分密钥，明文传递文件不留盘）
  const keyFile = path.join(PROJECT_ROOT, KEY_FILE_REL);
  if (fs.existsSync(keyFile)) {
    fs.unlinkSync(keyFile);
    log("  🗑️", `删除: ${KEY_FILE_REL}`);
  }

  log("✅", "源码还原完成");
}

function step6_verify(info) {
  log("🔍", "步骤 6/6: 构建产物验证...");

  const exePath = path.join(DIST_DIR, "win-unpacked", info.exeName);
  if (!fs.existsSync(exePath)) {
    log("❌", "构建产物不存在，验证跳过");
    return false;
  }

  // 验证 Fuse
  const data = fs.readFileSync(exePath);
  const sentinel = Buffer.from("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX");
  const pos = data.indexOf(sentinel);

  if (pos === -1) {
    log("❌", "Fuse sentinel 未找到！");
    return false;
  }

  const after = data.slice(pos + sentinel.length, pos + sentinel.length + 10);
  const version = after[0];
  const count = after[1];
  const values = after.slice(2, 2 + count).toString("ascii");

  const expected = "01001100";
  const fuseOK = values.startsWith(expected);

  if (fuseOK) {
    log("✅", "Fuse 验证通过");
  } else {
    log("❌", `Fuse 验证失败! 期望=${expected} 实际=${values}`);
    return false;
  }

  // 验证 ASAR
  const asarPath = path.join(DIST_DIR, "win-unpacked", "resources", "app.asar");
  if (fs.existsSync(asarPath)) {
    log("✅", `ASAR 包存在 (${(fs.statSync(asarPath).size / 1024 / 1024).toFixed(1)} MB)`);
  } else {
    log("❌", "ASAR 包不存在！");
    return false;
  }

  // 验证字节码+加密 fallback 三件套（v3.12.0，不再按平台分支——两种构建形态同构）：
  //   ① loader 桥：main.cjs 必须是 try .jsc / catch 解密 .enc 的 fallback 桥
  //   ② .enc：每个 BYTECODE_FILE 都有 AES 加密体，且内容必须是密文（非明文源码）
  //   ③ .jsc + bytenode：启用编译时必须有；跳过编译（逃生门）时必须为 0
  try {
    const asarList = execSync(`npx asar list "${asarPath}"`, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    const jscCount = (asarList.match(/\.jsc\b/gm) || []).length;
    const encCount = (asarList.match(/\.enc\b/gm) || []).length;
    const hasBytenode = /bytenode[\\/]lib[\\/]index\.js/.test(asarList);
    const jscSkipped = skipJscCompile();
    const asar = require("@electron/asar");

    // ① loader 桥特征（用 @electron/asar API 读取，CLI extract-file 输出到 cwd basename，路径不可靠）
    const mainContent = asar.extractFile(asarPath, "src/main/main.cjs").toString("utf8");
    const isFallbackLoader =
      /\.\/main\.jsc/.test(mainContent) &&
      /\.\/main\.enc/.test(mainContent) &&
      /bytecode-fallback/.test(mainContent) &&
      /executeFallback/.test(mainContent) &&
      /isCachedDataError/.test(mainContent);
    if (!isFallbackLoader) {
      log("❌", "main.cjs 不是 fallback loader 桥（缺 .jsc/.enc/bytecode-fallback 特征）—— step2 未生效");
      return false;
    }
    if (mainContent.includes("_0x") || mainContent.includes("createWindow")) {
      log("❌", "main.cjs 疑似混淆源码/明文业务码残留（应为纯 loader 桥）");
      return false;
    }
    log("✅", "fallback loader 桥验证通过（try .jsc → catch 解密 .enc）");

    // ② + ③（v3.62.0 形态化）——默认剥离模式：.enc 应缺席 asar（staging 鞠躬面校验替代）＋
    // .jsc 必须全量（剥离后无兜底，半量=装包不可运行的硬伤，从警告升 fail）；ECP_KEEP_ENC=1 恢复
    // 旧形态断言（.enc 全量在包+密文抽查）。占位密钥检测两模式共用（密谱面见 redteam-scan）。
    const keepEncMode = process.env.ECP_KEEP_ENC === "1";
    const encStagingMain = path.join(DIST_DIR, ".enc-staging", "src", "main", "main.enc");
    if (keepEncMode) {
      // ── 旧形态断言（KEEP_ENC=1）──
      if (encCount < BYTECODE_FILES.length) {
        log("❌", `加密体打包不完整: .enc=${encCount}（期望≥${BYTECODE_FILES.length}）——跨平台运行将崩`);
        return false;
      }
      const mainEnc = asar.extractFile(asarPath, "src/main/main.enc");
      if (!mainEnc || mainEnc.length <= 12 + 16) {
        log("❌", "main.enc 密文体异常（过短）");
        return false;
      }
      const encText = mainEnc.toString("utf8");
      if (/createWindow|app\.on\(|_0x[0-9a-f]{4,}|require\("electron"\)/.test(encText)) {
        log("❌", "main.enc 疑似明文（AES 加密未生效）——fallback 方案失效");
        return false;
      }
      log("✅", `AES 加密体验证通过（${encCount} 个 .enc，main.enc ${(mainEnc.length / 1024).toFixed(1)} KB 密文）[KEEP_ENC 旧形态]`);
      if (jscCount >= BYTECODE_FILES.length && hasBytenode) {
        log("✅", `V8 字节码已打包（${jscCount} 个 .jsc + bytenode 运行时；跨平台 rejected 时自动降级 .enc）`);
      } else {
        log("⚠️", `.jsc 打包不完整: .jsc=${jscCount}（KEEP_ENC 形态由 .enc 兜底，不阻断）`);
      }
    } else {
      // ── 剥离形态断言（默认）──
      if (encCount !== 0) {
        log("❌", ` .enc 剥离模式但包内仍有 ${encCount} 个 .enc（staging 移动未生效或 files 面意外收录）`);
        return false;
      }
      if (!fs.existsSync(encStagingMain)) {
        log("❌", "staging main.enc 缺失（守门抽查面失效）");
        return false;
      }
      if (fs.statSync(encStagingMain).size <= 12 + 16) {
        log("❌", "staging main.enc 密文体异常（过短）");
        return false;
      }
      const stagedText = fs.readFileSync(encStagingMain).toString("utf8");
      if (/createWindow|app\.on\(|_0x[0-9a-f]{4,}|require\("electron"\)/.test(stagedText)) {
        log("❌", "staging main.enc 疑似明文（AES 加密未生效）——fallback 方案失效");
        return false;
      }
      log("✅", `.enc 剥离验证通过（包内 0 件 .enc；staging main.enc ${(fs.statSync(encStagingMain).size / 1024).toFixed(1)} KB 密文在档）`);
      if (jscSkipped) {
        log("❌", "ACP_FORCE_BYTECODE=0 与 .enc 剥离模式互斥（包内将无任何可用执行体）——诊断期请 ECP_KEEP_ENC=1。");
        return false;
      }
      if (jscCount >= BYTECODE_FILES.length && hasBytenode) {
        log("✅", `V8 字节码全量已打包（${jscCount} 个 .jsc；win 包 .enc 已剥离=唯一执行体，rejected 场景=平台错配不该发生）`);
      } else {
        log("❌", `.jsc 打包不完整: .jsc=${jscCount}（期望≥${BYTECODE_FILES.length}），bytenode=${hasBytenode ? "有" : "无"}——剥离模式下 .jsc 即全部执行体，半量=构建失败`);
        return false;
      }
    }
  } catch (e) {
    log("❌", `asar 三件套验证失败: ${e.message}`);
    return false;
  }

  // 验证 integrity-guard.cjs 存在
  const integrityGuard = path.join(DIST_DIR, "win-unpacked", "resources", "app.asar");
  // Note: can't easily verify files inside ASAR without extraction

  log("✅", "构建验证通过！");
  return true;
}

// ── 主流程 ────────────────────────────────────────────

async function main() {
  const target = process.argv[2] || "nsis";

  if (target === "verify") {
    process.exit(step6_verify(editionInfoFor("nsis")) ? 0 : 1);
  }

  const info = editionInfoFor(target);

  console.log("");
  console.log("╔══════════════════════════════════════════════════╗");
  console.log(`║   Agent Chat Pro 构建流水线 v2 — 形态：${info.edition.padEnd(8)}║`);
  console.log("╚══════════════════════════════════════════════════╝");
  console.log("");

  const startTime = Date.now();

  try {
    applyEditionOverlay(info); // bridge：覆写 edition.cjs + package.json 品牌（必须先于混淆）
    step0b_verify_sharp(); // v3.52.0：sharp 双平台预检（fail-fast）
    step0_inject_key(); // v3.12.0：必须在混淆前注入（混淆器把密钥段编码进 stringArray）
    step1_obfuscate();
    await step2_bytenode(); // .jsc 尽力编译，.enc 必须全量（fallback 方案关键产物）；默认剥 .enc 入 staging
    step3_build(info.builderTarget);
    // v3.62.0：红队扫描（逆向评估建议②落地)——打包后对明文面扫密钥/敏感样态，命中即中止
    const redteamResult = require("./redteam-scan.cjs").redteamScan(
      path.join(DIST_DIR, "win-unpacked", "resources", "app.asar")
    );
    log(redteamResult.ok ? "✅" : "❌", `红队扫描（逆向评估建议②）：明文面 ${redteamResult.scanned} 件、命中 ${redteamResult.hits.length} 处${redteamResult.ok ? "，0 命中" : ""}`);
    for (const hit of redteamResult.hits) log("❌", `  [${path.basename(hit.file)}] ${hit.rule} → …${String(hit.snippet).replace(/\s+/g, " ").slice(0, 80)}…`);
    if (!redteamResult.ok) throw new Error("红队扫描命中——密钥/敏感字面量不得进明文面（详情见上）");
    step4_fuses(info);
    step5_restore(info);
    const verified = step6_verify(info);
    if (!verified) throw new Error("构建产物验证未通过（见上方 ❌ 项）");
    step7_checksums(info); // v3.16.0：SHA-256 发布清单

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log("");
    log("🎉", `构建完成！耗时 ${elapsed}s「${info.productName} v${info.version}」`);

    // 商业壳加固提示
    console.log("");
    log("📋", "后续步骤（需在 Windows 端手动执行）：");
    console.log(`   1. 将 dist/win-unpacked 复制到 Windows 机器（形态：${info.edition}）`);
    console.log(`   2. 使用 Virbox Protector DS 模式加固 ${info.exeName}`);
    console.log("   3. 或使用 VMProtect Ultimate 加壳保护");
    console.log("   4. 重新打包为 NSIS 安装包");
    console.log("   5. 安装测试验证功能正常");
  } catch (error) {
    log("❌", `构建失败: ${error.message}`);

    // 尝试还原
    try {
      step5_restore(info);
    } catch (e) {
      // 忽略还原失败
    }

    process.exit(1);
  }
}

main();