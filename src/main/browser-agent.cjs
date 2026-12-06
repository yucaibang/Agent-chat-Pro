"use strict";

/*
 * v3.52.0 浏览器操作执行器（browser_control 工具）— Electron 内置渲染引擎
 *
 * 设计（ACAP 工具二期·调研定案「Electron 原生隐藏窗口」路线）：
 *  - 单例隐藏 BrowserWindow（跨工具调用复用）；登录态走独立持久分区 persist:browser-agent（与主应用 session 隔离）
 *  - 仅 http/https；弹窗拦截（setWindowOpenHandler → 同窗 loadURL 转发）
 *  - snapshot/eval/click/type 走 webContents.executeJavaScript（页面上下文）；screenshot 走 capturePage→PNG
 *  - 截图/存盘路径一律经工作目录校验（resolveInsideWorkdir，同 read_file 先例）
 *  - 纯逻辑（参数校验/脚本限额/URL 校验）不触 electron 实例——无 electron 环境可单测
 *  - ⚠ 真机复验点：隐藏窗口 capturePage 依赖 paintWhenInitiallyHidden+backgroundThrottling:false，
 *    若真机出现截图全黑，把 open 的 wait_ms 加大或窗口改为 1x1 移屏外（届时再改）
 */

const { BrowserWindow, session } = require("electron");
const fs = require("fs");
const path = require("path");
const { resolveInsideWorkdir } = require("./cloud-tools.cjs");

const BROWSER_EVAL_MAX_SCRIPT_CHARS = 32 * 1024; // eval/内联脚本字符上限
const BROWSER_SNAPSHOT_MAX_CHARS = 6000;         // snapshot 文本上限
const BROWSER_LOAD_TIMEOUT_MS = 45 * 1000;       // open/loadURL 上限
const BROWSER_EVAL_TIMEOUT_MS = 15 * 1000;       // eval/动作上限
const BROWSER_ACTIONS = new Set(["open", "snapshot", "eval", "screenshot", "click", "type", "close"]);

/** 纯参数校验（无 electron 依赖——测试面） */
function validateBrowserArgs(args) {
  const action = String(args.action || "").trim().toLowerCase();
  if (!action) throw new Error("browser_control 缺少 action 参数。");
  if (!BROWSER_ACTIONS.has(action)) throw new Error(`不支持的 action：${action}（支持 open/snapshot/eval/screenshot/click/type/close）`);
  if (action === "open") {
    const url = String(args.url || "").trim();
    if (!url) throw new Error("open 需要 url 参数。");
    let parsed;
    try { parsed = new URL(url); } catch { throw new Error(`无效 URL：${url}`); }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("browser_control 仅支持 http/https 页面。");
  }
  if (action === "eval") {
    const script = String(args.script || "");
    if (!script.trim()) throw new Error("eval 需要 script 参数。");
    if (script.length > BROWSER_EVAL_MAX_SCRIPT_CHARS) throw new Error(`脚本过长（${script.length} 字符），上限 ${BROWSER_EVAL_MAX_SCRIPT_CHARS}。`);
  }
  if ((action === "click" || action === "type") && !String(args.selector || "").trim()) throw new Error(`${action} 需要 selector 参数（CSS 选择器）。`);
  if (action === "type" && typeof args.text !== "string") throw new Error("type 需要 text 参数。");
  return action;
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error(`${label} 超时（${Math.round(ms / 1000)}s）`)), ms);
      if (typeof timer.unref === "function") timer.unref();
    })
  ]);
}

function createBrowserAgent({ onLog, workdir } = {}) {
  let win = null;
  let lastUrl = "";

  function log(event, extra) { try { onLog?.(event, extra); } catch { /* 日志失败不阻断 */ } }

  function ensureWindow() {
    if (win && !win.isDestroyed()) return win;
    win = new BrowserWindow({
      show: false,
      width: 1440,
      height: 900,
      webPreferences: {
        session: session.fromPartition("persist:browser-agent"),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false,
        paintWhenInitiallyHidden: true
      }
    });
    // 弹窗拦截：新开页一律转发回本窗（防弹窗风暴）
    win.webContents.setWindowOpenHandler(({ url }) => {
      try {
        const parsed = new URL(url);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") win.loadURL(url).catch(() => {});
      } catch { /* 非 http 页一律拒绝 */ }
      return { action: "deny" };
    });
    log("browser_agent_window_created", {});
    return win;
  }

  function execJS(script, label) {
    return withTimeout(win.webContents.executeJavaScript(script, true), BROWSER_EVAL_TIMEOUT_MS, label);
  }

  const SNAPSHOT_SCRIPT = `(() => {
    const metaDesc = document.querySelector('meta[name="description"]')?.content || "";
    const headings = Array.from(document.querySelectorAll("h1, h2, h3"))
      .slice(0, 12).map((h) => h.textContent.trim()).filter(Boolean);
    const body = (document.body?.innerText || "").replace(/\\n{3,}/g, "\\n\\n").trim();
    const links = Array.from(document.querySelectorAll("a[href]"))
      .slice(0, 25).map((a) => (a.textContent || "").trim().slice(0, 80) + " -> " + a.href)
      .filter((s) => s.length > 6);
    return JSON.stringify({
      title: document.title || "",
      description: metaDesc.slice(0, 300),
      headings,
      text: body.slice(0, 4000),
      links
    });
  })()`;

  async function run(args, workdirOverride) {
    const action = validateBrowserArgs(args);
    const activeWorkdir = workdirOverride || workdir;

    switch (action) {
      case "open": {
        const target = ensureWindow();
        const url = String(args.url || "").trim();
        await withTimeout(target.loadURL(url), BROWSER_LOAD_TIMEOUT_MS, `open(${url})`);
        lastUrl = url;
        const waitMs = Math.min(15000, Math.max(0, Number(args.wait_ms) || 800));
        if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs));
        const info = await execJS(`JSON.stringify({ title: document.title, url: location.href, ready: document.readyState })`, "open 读取标题");
        const parsedInfo = JSON.parse(info);
        return `已打开：${parsedInfo.url}\n标题=${parsedInfo.title}（readyState=${parsedInfo.ready}）\n后续可用 snapshot 读内容 / eval 执行脚本 / screenshot 截图。`;
      }
      case "snapshot": {
        ensureWindow();
        const raw = await execJS(SNAPSHOT_SCRIPT, "snapshot");
        const data = JSON.parse(raw);
        const lines = [];
        lines.push(`标题：${data.title}`);
        if (data.description) lines.push(`描述：${data.description}`);
        if (data.headings.length) lines.push(`结构：${data.headings.join(" | ")}`);
        if (data.links.length) lines.push(`链接：\n${data.links.slice(0, 15).map((l) => "  " + l).join("\n")}`);
        if (data.text) lines.push(`正文：\n${data.text.slice(0, BROWSER_SNAPSHOT_MAX_CHARS)}`);
        return lines.join("\n");
      }
      case "eval": {
        ensureWindow();
        const script = String(args.script || "");
        const result = await execJS(script, "eval");
        const text = result === undefined || result === null ? "undefined" : (typeof result === "string" ? result : JSON.stringify(result));
        return text.slice(0, 4000);
      }
      case "screenshot": {
        ensureWindow();
        const image = await withTimeout(win.webContents.capturePage(), BROWSER_EVAL_TIMEOUT_MS, "capturePage");
        const outputRelative = String(args.path || "").trim() || `browser-${Date.now()}.png`;
        const outputTarget = resolveInsideWorkdir(activeWorkdir || "", outputRelative);
        fs.writeFileSync(outputTarget, image.toPNG());
        return `截图已保存 → ${outputTarget}（${image.getSize().width}x${image.getSize().height}）。可用 image_process 的 meta 验图，或直接把路径给用户。`;
      }
      case "click": {
        ensureWindow();
        const selector = String(args.selector || "").trim().replace(/'/g, "\\'");
        const info = await execJS(`(() => {
          const el = document.querySelector('${selector}');
          if (!el) return JSON.stringify({ ok: false, error: "选择器未命中任何元素" });
          el.scrollIntoView({ block: "center" });
          el.click();
          return JSON.stringify({ ok: true, tag: el.tagName, text: (el.textContent || "").trim().slice(0, 80) });
        })()`, `click(${selector})`);
        const parsed = JSON.parse(info);
        if (!parsed.ok) throw new Error(parsed.error);
        await new Promise((resolve) => setTimeout(resolve, 300)); // 点击后给页面一点反应时间
        return `已点按 <${parsed.tag}>${parsed.text ? `「${parsed.text}」` : ""}。可用 snapshot 查看页面变化。`;
      }
      case "type": {
        ensureWindow();
        const selector = String(args.selector || "").trim().replace(/'/g, "\\'");
        const text = String(args.text ?? "");
        const safeText = text.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n");
        const info = await execJS(`(() => {
          const el = document.querySelector('${selector}');
          if (!el) return JSON.stringify({ ok: false, error: "选择器未命中任何元素" });
          el.focus();
          const proto = el.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
          setter.call(el, '${safeText}');
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
          return JSON.stringify({ ok: true, tag: el.tagName, value: String(el.value || "").slice(0, 80) });
        })()`, `type(${selector})`);
        const parsed = JSON.parse(info);
        if (!parsed.ok) throw new Error(parsed.error);
        return `已填入 <${parsed.tag}>（当前值=${parsed.value.slice(0, 80)}）。需要提交时用 click 点提交按钮或 eval 调用 form.submit()。`;
      }
      case "close": {
        if (win && !win.isDestroyed()) { win.destroy(); log("browser_agent_window_closed", {}); }
        win = null;
        lastUrl = "";
        return "浏览器窗口已关闭（登录态保留，下次 open 复用）。";
      }
      default:
        throw new Error(`不支持的 action：${action}`);
    }
  }

  function close() {
    if (win && !win.isDestroyed()) win.destroy();
    win = null;
  }

  return { run, close, get lastUrl() { return lastUrl; } };
}

module.exports = {
  createBrowserAgent,
  validateBrowserArgs,
  BROWSER_ACTIONS,
  BROWSER_EVAL_MAX_SCRIPT_CHARS,
  BROWSER_SNAPSHOT_MAX_CHARS
};
