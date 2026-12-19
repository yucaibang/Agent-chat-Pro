"use strict";

/*
 * v3.53.0 桌面控制执行器（desktop_control 工具）— robotjs（N-API，包内自带全平台 prebuilds 免 rebuild）
 *
 * 护栏（ACAP 三期调研定案：接受桌面级控制必须配齐安全护栏）：
 *  - settings.desktopControlEnabled 开关默认关：关时工具不注册（toolDefinitions 条件注册）+ run 兜底拒
 *  - 写类动作（click/type_string/type_key/scroll）需桌面级授权：主进程 dialog 确认一次，
 *    同意后 TTL（10 分钟）内免重复弹（实例内存记 consentedUntil，重启即失效）
 *  - 全量动作审计日志（onLog：含动作、参数摘要、结果摘要）
 *  - modifiers 白名单（control/shift/alt），锁定键/系统键（win/meta/command/super）一律拒
 *  - 类型安全：坐标/文本长度上限；robotjs 惰性 require（构建/无桌面环境不触发加载）
 *
 * 纯逻辑（参数校验/动作白名单/授权 TTL 判定）不触 electron 实例——无 electron 环境可单测
 * （同 browser-agent 先例：文件顶层 require("electron") 在 node 运行时会退化为路径字符串，不炸）。
 *
 * v3.53.4 修复（真机雷 E，p330tiny 装机复验现场实锤）：robotjs captureScreen 用
 * napi_create_external_arraybuffer 转发系统截屏内存，Electron 20+ V8 沙箱拒绝 external buffer
 * （napi_no_external_buffers_allowed，electron#35801）→ 主屏截图必炸「External buffers are not
 * allowed」（robotjs#735 未修，JS 层绕不开）。修复=截屏主路改注入式 screenshotHook（main.cjs
 * 侧走 Electron 原生 desktopCapturer→thumbnail.toPNG 写盘，零原生模块零沙箱冲突）；键鼠四动作
 * 仍走 robotjs（不走 buffer，不受影响）；无 hook 时 robotjs 截屏兜底（99 无显示环境/旧链）。
 *
 * ⚠ 真机复验点：Windows 下 type_string 对非 ASCII（中文）输入受键盘布局限制，中文建议拆 type_key 或后续接剪贴板路线。
 */

const { resolveInsideWorkdir } = require("./cloud-tools.cjs");

const DESKTOP_ACTIONS = new Set(["screenshot", "click", "type_string", "type_key", "scroll"]);
const WRITE_ACTIONS = new Set(["click", "type_string", "type_key", "scroll"]);
const MODIFIER_WHITELIST = new Set(["control", "shift", "alt"]);
const LOCKED_KEYS = new Set(["command", "meta", "super", "windows", "win", "cmd"]);
const CONSENT_TTL_MS = 10 * 60 * 1000;
const TYPE_STRING_MAX_CHARS = 2000;
const SCREENSHOT_MAX_FILE_CHARS = 120;

/** 纯参数校验（无 electron/robotjs 依赖——测试面） */
function validateDesktopArgs(args) {
  const action = String(args.action || "").trim().toLowerCase();
  if (!action) throw new Error("desktop_control 缺少 action 参数。");
  if (!DESKTOP_ACTIONS.has(action)) {
    throw new Error(`不支持的 action：${action}（支持 screenshot/click/type_string/type_key/scroll）`);
  }
  if (action === "click") {
    const x = Number(args.x);
    const y = Number(args.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("click 需要 x/y 坐标（get 屏幕尺寸见 screenshot 说明）。");
    const button = String(args.button || "left").toLowerCase();
    if (!["left", "right", "middle"].includes(button)) throw new Error("button 仅支持 left/right/middle。");
    return { action, x: Math.round(x), y: Math.round(y), button, doubleClick: Boolean(args.double_click) };
  }
  if (action === "type_string") {
    const text = String(args.text || "");
    if (!text) throw new Error("type_string 需要 text 参数。");
    if (text.length > TYPE_STRING_MAX_CHARS) throw new Error(`text 过长（上限 ${TYPE_STRING_MAX_CHARS} 字符）。`);
    return { action, text };
  }
  if (action === "type_key") {
    const key = String(args.key || "").trim().toLowerCase();
    if (!key || key.length > 24) throw new Error("type_key 需要 key 参数（如 enter/f5/a 等，单个按键名）。");
    if (LOCKED_KEYS.has(key)) throw new Error(`拒绝使用系统键：${key}。`);
    const modifiers = Array.isArray(args.modifiers) ? args.modifiers.map((m) => String(m).toLowerCase()) : [];
    for (const m of modifiers) {
      if (!MODIFIER_WHITELIST.has(m)) throw new Error(`modifier 不在白名单（${[...MODIFIER_WHITELIST].join("/")}）：${m}`);
      if (LOCKED_KEYS.has(m)) throw new Error(`拒绝使用系统键：${m}。`);
    }
    return { action, key, modifiers };
  }
  if (action === "scroll") {
    const dx = Number(args.dx) || 0;
    const dy = Number(args.dy) || 0;
    if (dx === 0 && dy === 0) throw new Error("scroll 需要 dx/dy 至少一个非零（负数向上/正向？dy 正数=向下）。");
    if (Math.abs(dx) > 20 || Math.abs(dy) > 20) throw new Error("scroll 步长过大（单次 ±20 内）。");
    return { action, dx: Math.round(dx), dy: Math.round(dy) };
  }
  // screenshot
  const relPath = String(args.path || "").trim();
  if (relPath.length > SCREENSHOT_MAX_FILE_CHARS) throw new Error("path 过长。");
  return { action, path: relPath };
}

/** 授权窗判定（纯逻辑——测试面） */
function consentNeeded(action, consentedUntil, now) {
  const t = now === undefined ? Date.now() : now;
  return WRITE_ACTIONS.has(action) && t >= consentedUntil;
}

function createDesktopAgent({ onLog } = {}) {
  const log = (event, fields) => { try { onLog?.(event, fields || {}); } catch { /* 日志失败不阻断 */ } };
  let robot = null;                 // robotjs 惰性加载（首动作时才 require）
  let consentedUntil = 0;           // 写类动作授权 TTL（dialog 同意后 +10min）
  let consentHook = null;           // main 注入的授权弹窗：async (detail) => boolean
  let screenshotHook = null;        // v3.53.4：main 注入的原生截屏（Electron desktopCapturer）：async (absPath) => {width,height}
  let enabled = false;              // settings.desktopControlEnabled（main 每次调用前同步——run 时实时取）

  function ensureRobot() {
    if (robot) return robot;
    // try/catch：无图形会话/Linux 无 X11 时给出可读错误
    // eslint-disable-next-line global-require
    robot = require("robotjs");
    if (typeof robot.updateScreenMetrics === "function") robot.updateScreenMetrics();
    return robot;
  }

  function formatAction(action, args) {
    if (action === "screenshot") return "screenshot";
    if (action === "click") return `click(${args.x},${args.y} ${args.button}${args.doubleClick ? " double" : ""})`;
    if (action === "type_string") return `type_string(${String(args.text).length} chars)`;
    if (action === "type_key") return `type_key(${args.key}${args.modifiers.length ? "+" + args.modifiers.join("+") : ""})`;
    if (action === "scroll") return `scroll(${args.dx},${args.dy})`;
    return action;
  }

  async function run(args, workdir) {
    if (!enabled) throw new Error("桌面控制未开启。请在设置中开启「允许桌面控制」（有风险：AI 可操作键鼠）。");
    const validated = validateDesktopArgs(args);
    const action = validated.action;
    if (consentNeeded(action, consentedUntil)) {
      if (!consentHook) throw new Error("桌面控制授权弹窗未就绪。");
      const granted = await consentHook({ action, summary: formatAction(action, validated) });
      log("desktop_consent", { action, granted });
      if (!granted) throw new Error("用户拒绝了本次桌面控制授权。");
      consentedUntil = Date.now() + CONSENT_TTL_MS;
    }
    if (action === "screenshot") {
      // v3.53.4 重排：screenshotHook（Electron desktopCapturer 注入）优先——robotjs captureScreen 的
      // external buffer 在 Electron 20+ V8 沙箱必炸（真机雷 E，p330tiny 实机复现）；无 hook 时 robotjs 兜底。
      // v3.53.3 自查修复（发现 D）沿用：path 不带 png/jpg 扩展名时自动补 .png（产物进 image_process 消费链）。
      const sanitized = validated.path ? `desktop-${validated.path.replace(/[\\/:*?"<>|]/g, "-")}` : "";
      const name = sanitized
        ? (/\.(png|jpe?g)$/i.test(sanitized) ? sanitized : `${sanitized}.png`)
        : `desktop-${Date.now()}.png`;
      const absPath = resolveInsideWorkdir(workdir, name);
      if (screenshotHook) {
        const shot = await screenshotHook(absPath);
        const width = Number(shot?.width || 0);
        const height = Number(shot?.height || 0);
        log("desktop_screenshot", { size: `${width}x${height}`, path: name, engine: "desktopCapturer" });
        return `已截图主屏（${width}x${height}），保存至工作目录：${name}。该图片可随后用 image_process 或（read_file 之外的图像链）处理。`;
      }
      const r = ensureRobot();
      if (typeof r.hasPNGSupport === "function" && !r.hasPNGSupport()) {
        throw new Error("当前环境不支持 PNG 截图输出。");
      }
      const size = r.getScreenSize();
      const bitmap = r.captureScreen();
      r.saveImage(bitmap, absPath);
      log("desktop_screenshot", { size: `${size.width}x${size.height}`, path: name, engine: "robotjs" });
      return `已截图主屏（${size.width}x${size.height}），保存至工作目录：${name}。该图片可随后用 image_process 或（read_file 之外的图像链）处理。`;
    }
    const r = ensureRobot();
    if (action === "click") {
      r.setMouseDelay(60);
      r.moveMouse(validated.x, validated.y);
      r.mouseClick(validated.button, validated.doubleClick);
      log("desktop_click", { x: validated.x, y: validated.y, button: validated.button, double: validated.doubleClick });
      return `已在 (${validated.x}, ${validated.y}) 点击${validated.doubleClick ? "（双击）" : ""}${validated.button === "left" ? "" : `（${validated.button} 键）`}。`;
    }
    if (action === "type_string") {
      r.typeString(validated.text);
      log("desktop_type_string", { chars: validated.text.length });
      return `已输入 ${validated.text.length} 字符（注意：非 ASCII 文本受键盘布局限制，见工具说明）。`;
    }
    if (action === "type_key") {
      if (validated.modifiers.length) r.keyTap(validated.key, validated.modifiers);
      else r.keyTap(validated.key);
      log("desktop_type_key", { key: validated.key, modifiers: validated.modifiers });
      return `已按键 ${validated.key}${validated.modifiers.length ? `（${validated.modifiers.join("+")}）` : ""}。`;
    }
    if (action === "scroll") {
      r.scrollMouse(validated.dx, validated.dy);
      log("desktop_scroll", { dx: validated.dx, dy: validated.dy });
      return `已滚动（dx=${validated.dx}, dy=${validated.dy}）。`;
    }
    throw new Error(`未知动作：${action}`);
  }

  return {
    run,
    hasConsent: () => Date.now() < consentedUntil,
    setConsentHook: (hook) => { consentHook = hook; },
    setScreenshotHook: (hook) => { screenshotHook = hook; },
    setEnabled: (value) => { enabled = Boolean(value); if (!value) consentedUntil = 0; }
  };
}

module.exports = { createDesktopAgent, validateDesktopArgs, consentNeeded, DESKTOP_ACTIONS, WRITE_ACTIONS };
