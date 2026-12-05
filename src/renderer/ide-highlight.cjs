"use strict";
// ─────────────────────────────────────────────────────────────────────────────
// v3.50.3（IDE 补账）编辑器语法高亮 — 纯前端 tokenizer（零依赖，双形态 UMD）
//
// 形态：module.exports 存在 → Node require 可测（守门装置真跑各语言分色）；
//       否则挂 window.IdeHighlight → 浏览器 <script defer> 直载（index.html）。
//
// 原理：每种语言一条「交替大正则」，单趟 exec 扫全文；命中组序 → 类名映射，
//       未命中区间原样 escapeHtml——escape 保底、token 精确定位不串色。
//       类名 tok-cmt/tok-str/tok-kw/tok-num/tok-attr/tok-tag/tok-var/tok-key/tok-meta
//       主题色由 styles.css 的 CSS 变量提供（深浅主题中立）。
//
// 语言路由（按扩展名，大小写不敏感；未识别 = 纯 escape 不上色）：
//   js/mjs/cjs/ts/tsx/jsx → JS（行+块注释/三种串/关键字/数字）
//   json                → JSON（键名 vs 值串分色）
//   sh/bash             → Shell（#/串/变量/命令字）
//   ps1                 → PowerShell（#/串/变量/关键字）
//   py                  → Python（#/串含三引号/关键字/装饰器）
//   css/scss/less       → CSS（块注释/串/@规则/色值/属性名）
//   html/htm/xml/svg    → HTML/XML（注释/标签名/属性值/属性名）
//   md/markdown         → Markdown（围栏/标题/行内代码/链接/加粗）
//
// 性能预算：单趟正则扫 128KB（IDE_MAX_FILE_BYTES 上限）远低于人眼等待阈值；
//   渲染层另有 60ms 防抖 + 未变化跳过（renderer.js idePaintHighlight）。
// ─────────────────────────────────────────────────────────────────────────────

/** HTML 逃逸（&<" 四字符；单引号不转——文本节点内无碍） */
const ESC_MAP = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
function escapeHtml(text) {
  return String(text ?? "").replace(/[&<>"]/g, (ch) => ESC_MAP[ch]);
}

function span(cls, text) {
  return `<span class="tok-${cls}">${escapeHtml(text)}</span>`;
}

/**
 * 交替大正则单趟上色。
 * spec: { re: 全局正则（N 个交替组，每组配一个类名）, map: ["cmt","str",...] }
 * 组序即优先序：最左最前组的 token 先吃掉文本（注释 > 字符串 > 关键字 > 数字），
 * 字符串内部不会再被关键字组染上——因为正则位置已在 token 消费端点之后。
 */
function paint(text, spec) {
  const { re, map } = spec;
  let out = "";
  let last = 0;
  re.lastIndex = 0;
  let match;
  while ((match = re.exec(text))) {
    if (match.index > last) out += escapeHtml(text.slice(last, match.index));
    let cls = null; // 命中的第一个非空交替组 → 类名
    for (let i = 1; i < match.length; i += 1) {
      if (match[i] !== undefined) { cls = map[i - 1] ?? null; break; }
    }
    out += cls ? span(cls, match[0]) : escapeHtml(match[0]);
    last = re.lastIndex;
    if (match[0].length === 0) re.lastIndex += 1; // 空匹配保险（防死循环）
  }
  if (last < text.length) out += escapeHtml(text.slice(last));
  return out || escapeHtml(text);
}

// ── 各语言 spec ──────────────────────────────────────────────────────────────
// 串规则统一单行闭合语义（`(?>\\.|[^"\\\n])*` 的 JS 等价）：未闭合串直接不匹配、
// 逃生为普通文本，避免「半个串把整篇吞掉串色」；三引号/围栏类跨行例外，各自声明。

const JS_SPEC = {
  map: ["cmt", "str", "kw", "num"],
  re: new RegExp(
    // 组1 注释：行注释 / 块注释（跨行用 [\s\S]）
    '(\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/)'
    // 组2 字符串：双引/单引（单行闭合）/ 模板串（容许跨行，JS 反引号串本来可跨行）
    + '|("(?:\\\\.|[^"\\\\\\n])*"|\'(?:\\\\.|[^\'\\\\\\n])*\'|`(?:\\\\.|[^`\\\\])*`)'
    // 组3 关键字+字面量
    + '|(\\b(?:const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|class|new|this|super|extends|static|async|await|yield|import|export|from|default|try|catch|finally|throw|typeof|instanceof|in|of|get|set|delete|void|null|undefined|true|false|NaN)\\b)'
    // 组4 数字：hex / 十进制（可带小数与指数）
    + '|(\\b0[xX][0-9a-fA-F]+\\b|\\b\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?\\b)',
    "g"
  )
};

const JSON_SPEC = {
  map: ["key", "str", "kw", "num"],
  re: new RegExp(
    // 组1 键名（后视 : 判键）：JSON 的 key 是串但与值分色
    '("(?:\\\\.|[^"\\\\\\n])*"(?=\\s*:))'
    // 组2 值串
    + '|("(?:\\\\.|[^"\\\\\\n])*")'
    // 组3 字面量
    + '|(\\b(?:true|false|null)\\b)'
    // 组4 数字（可为负）
    + '|(-?\\b\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?\\b)',
    "g"
  )
};

const SH_SPEC = {
  map: ["cmt", "str", "var", "kw", "num"],
  re: new RegExp(
    '(#[^\\n]*)' // 组1 注释
    + '|("(?:\\\\.|[^"\\\\\\n])*"|\'[^\'\\n]*\')' // 组2 串（单引号内无转义）
    + '|(\\$(?:\\{[^}\\n]*\\}|[a-zA-Z_][a-zA-Z0-9_]*|[0-9@?*#$!]))' // 组3 变量
    + '|(\\b(?:if|then|else|elif|fi|for|while|until|do|done|case|esac|function|return|local|export|source|set|unset|readonly|shift|trap|exit)\\b)' // 组4
    + '|(\\b\\d+(?:\\.\\d+)?\\b)', // 组5
    "g"
  )
};

const PS_SPEC = {
  map: ["cmt", "str", "var", "kw", "num"],
  re: new RegExp(
    '(#[^\\n]*)'
    + '|("[^"\\n]*"|\'[^\'\\n]*\')'
    + '|(\\$\\{?[a-zA-Z_][a-zA-Z0-9_]*(:[a-zA-Z0-9_.]+)?\\}?)'
    + '|(\\b(?:function|if|else|elseif|foreach|for|while|switch|return|try|catch|finally|param|begin|end|process|do|until|break|continue|throw|in)\\b)'
    + '|(\\b\\d+(?:\\.\\d+)?\\b)',
    "g"
  )
};

const PY_SPEC = {
  map: ["cmt", "str", "kw", "meta", "num"],
  re: new RegExp(
    '(#[^\\n]*)'
    + '|("""[\\s\\S]*?"""|\'\'\'[\\s\\S]*?\'\'\'|"(?:\\\\.|[^"\\\\\\n])*"|\'(?:\\\\.|[^\'\\\\\\n])*\')'
    + '|(\\b(?:def|class|return|if|elif|else|for|while|import|from|as|with|try|except|finally|raise|lambda|yield|pass|break|continue|global|nonlocal|assert|del|in|is|not|and|or|None|True|False|self|async|await|match|case)\\b)'
    + '|(@[a-zA-Z_][\\w.]*)' // 装饰器
    + '|(\\b0[xX][0-9a-fA-F]+\\b|\\b\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?\\b)',
    "g"
  )
};

const CSS_SPEC = {
  map: ["cmt", "str", "kw", "num", "attr", "num"],
  re: new RegExp(
    '(\\/\\*[\\s\\S]*?\\*\\/)' // 组1 块注释
    + '|("[^"\\n]*"|\'[^\'\\n]*\')' // 组2 串
    + '|(@[a-zA-Z-]+)' // 组3 @规则
    + '|(#[0-9a-fA-F]{3,8}\\b)' // 组4 色值
    + '|([-a-zA-Z]+(?=\\s*:))' // 组5 属性名（含伪类，简化接受）
    + '|(\\b\\d+(?:\\.\\d+)?(?:px|em|rem|vh|vw|deg|s|ms|%)?\\b)', // 组6 带单位数值
    "g"
  )
};

const HTML_SPEC = {
  map: ["cmt", "tag", "str", "attr"],
  re: new RegExp(
    '(<!--[\\s\\S]*?-->)' // 组1 注释
    + '|(<\\/?[a-zA-Z][\\w-]*|\\/?>)' // 组2 标签定界+标签名（组内属性不上色）
    + '|("[^"\\n]*"|\'[^\'\\n]*\')' // 组3 属性值（串）
    + '|([a-zA-Z-]+(?=\\s*=))', // 组4 属性名
    "g"
  )
};

const MD_SPEC = {
  map: ["cmt", "kw", "str", "tag", "kw"],
  re: new RegExp(
    // 组1 代码围栏 ``` 整块（未闭合到文末也收）
    '(^```[^\\n]*\\n[\\s\\S]*?^```$|^```[^\\n]*(?:\\n[\\s\\S]*)?$)'
    // 组2 标题行
    + '|(^#{1,6}[^\\n]*)'
    // 组3 行内代码
    + '|(`[^`\\n]*`)'
    // 组4 链接 [text](url)
    + '|(\\[[^\\]\\n]*\\]\\([^)\\n]*\\))'
    // 组5 加粗
    + '|(\\*\\*[^*\\n]+\\*\\*)',
    "gm"
  )
};

const LANG_OF_EXT = {
  js: JS_SPEC, mjs: JS_SPEC, cjs: JS_SPEC, ts: JS_SPEC, tsx: JS_SPEC, jsx: JS_SPEC,
  json: JSON_SPEC,
  sh: SH_SPEC, bash: SH_SPEC,
  ps1: PS_SPEC,
  py: PY_SPEC,
  css: CSS_SPEC, scss: CSS_SPEC, less: CSS_SPEC,
  html: HTML_SPEC, htm: HTML_SPEC, xml: HTML_SPEC, svg: HTML_SPEC,
  md: MD_SPEC, markdown: MD_SPEC
};

/** 文件名 → 语言 spec；未识别返回 null（纯 escape） */
function ideLangOf(name) {
  const base = String(name || "").toLowerCase().split(/[?#]/)[0];
  const dot = base.lastIndexOf(".");
  if (dot < 0) return null; // 无扩展名（Makefile/dockerfile 等）→ 纯文本
  return LANG_OF_EXT[base.slice(dot + 1)] || null;
}

/** 入口：文件名 + 全文 → 上色 HTML（pre 文本节点用，不引入换行/空白扰动） */
function ideHighlightToHtml(fileName, text) {
  const source = String(text ?? "");
  const spec = ideLangOf(fileName);
  if (!spec) return escapeHtml(source);
  try {
    return paint(source, spec);
  } catch {
    return escapeHtml(source); // 任何正则意外都不炸编辑器
  }
}

// ── UMD 双形态导出 ───────────────────────────────────────────────────────────
// Node（守门测试）：module.exports 在 → require 可达；
// 浏览器（index.html script 标签）：挂 window.IdeHighlight。
const API = { ideHighlightToHtml, escapeHtml, ideLangOf };
if (typeof module === "object" && module.exports) {
  module.exports = API;
}
if (typeof window === "object" && window) {
  window.IdeHighlight = API;
}
