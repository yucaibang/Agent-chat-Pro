"use strict";

/*
 * v3.53.0 可视化渲染位（visual-renderer）
 *
 * 职责：assistant 正文 markdown 渲染完成后，扫描 ```mermaid / ```echarts 代码块并
 * 替换为图示渲染容器。挂 window.AgentChatVisual.scanVisualBlocks(root) 单入口。
 *
 * 安全面（调研档安全清单，缺一不可）：
 *  - mermaid 锁 11.17.2（≥11.10.0=含 CVE-2025-54880/54881 渲染时 sink 修复）；
 *    initialize 严格档 { startOnLoad:false, securityLevel:"strict", htmlLabels:false }
 *  - 渲染产物 SVG 一律过 DOMPurify（svg profile）并禁 foreignObject/script/style/iframe/a +
 *    onload/onerror/onclick/onmouseover/href/xlink:href
 *  - echarts 只吃 JSON.parse（绝不 eval），解析失败回退原代码块
 *  - 单块长度上限（防超大输入卡死主线程）；同块只渲染一次（dataset 锚）
 *  - vendor 按需注入（本地文件，script-src 'self' 允许；mermaid 渲染需 style-src 'unsafe-inline'）
 */

(function () {
  const MERMAID_SCRIPT = "vendor/mermaid-11.17.2.min.js";
  const PURIFY_SCRIPT = "vendor/purify-3.5.1.min.js";
  const ECHARTS_SCRIPT = "vendor/echarts-5.6.0.min.js";
  const MAX_BLOCK_CHARS = 100 * 1024;
  const ECHARTS_HEIGHT = 320;

  const scriptState = new Map(); // 文件名 -> Promise
  let mermaidSeq = 0;

  function loadScript(src) {
    let promise = scriptState.get(src);
    if (promise) return promise;
    promise = new Promise((resolve, reject) => {
      const node = document.createElement("script");
      node.src = src;
      node.async = true;
      node.onload = () => resolve();
      node.onerror = () => {
        scriptState.delete(src);
        reject(new Error(`可视化组件加载失败：${src}`));
      };
      document.head.append(node);
    });
    scriptState.set(src, promise);
    return promise;
  }

  const ensurePurify = () => loadScript(PURIFY_SCRIPT);
  const ensureMermaid = async () => {
    await loadScript(MERMAID_SCRIPT);
    /* mermaid.initialize 幂等：重复调用无害；strict 档禁 HTML 标签 = 安全面 */
    if (window.mermaid && !window.mermaid.__acpInitialized) {
      window.mermaid.initialize({ startOnLoad: false, securityLevel: "strict", htmlLabels: false });
      window.mermaid.__acpInitialized = true;
    }
  };
  const ensureEcharts = () => loadScript(ECHARTS_SCRIPT);

  function buildHolder(originalPre, label) {
    const holder = document.createElement("div");
    holder.className = "visual-block";
    holder.dataset.visualLabel = label;
    const header = document.createElement("div");
    header.className = "visual-block-header";
    header.textContent = label;
    const stage = document.createElement("div");
    stage.className = "visual-block-stage";
    holder.append(header, stage);
    originalPre.replaceWith(holder);
    return stage;
  }

  function fallbackToSource(stage, code, message) {
    const pre = document.createElement("pre");
    const codeEl = document.createElement("code");
    codeEl.textContent = code;
    pre.append(codeEl);
    stage.append(pre);
    const note = document.createElement("div");
    note.className = "visual-block-note";
    note.textContent = `⚠ 渲染未成功（${message}），已回退源码。`;
    stage.append(note);
  }

  async function renderMermaid(stage, code) {
    await ensurePurify();
    await ensureMermaid();
    if (!window.mermaid || !window.DOMPurify) throw new Error("组件未就绪");
    const { svg } = await window.mermaid.render(`acp-mmd-${Date.now()}-${mermaidSeq += 1}`, code);
    const clean = window.DOMPurify.sanitize(svg, {
      USE_PROFILES: { svg: true, svgFilters: true },
      FORBID_TAGS: ["foreignObject", "script", "style", "iframe", "a"],
      FORBID_ATTR: ["onload", "onerror", "onclick", "onmouseover", "href", "xlink:href"]
    });
    stage.innerHTML = `<div class="visual-block-scroll">${clean}</div>`;
  }

  async function renderEcharts(stage, code) {
    await ensureEcharts();
    if (!window.echarts) throw new Error("组件未就绪");
    let option;
    try {
      option = JSON.parse(code);
    } catch (error) {
      throw new Error(`option 不是合法 JSON（${error.message}）`);
    }
    if (!option || typeof option !== "object" || Array.isArray(option)) throw new Error("option 必须是 JSON 对象");
    const canvasHost = document.createElement("div");
    canvasHost.className = "visual-block-canvas";
    stage.append(canvasHost);
    const chart = window.echarts.init(canvasHost, null, { renderer: "canvas" });
    chart.setOption(option);
  }

  const RENDERERS = {
    mermaid: renderMermaid,
    echarts: renderEcharts
  };

  async function scanVisualBlocks(root) {
    const scope = root instanceof Element ? root : document;
    const codeNodes = Array.from(scope.querySelectorAll("pre > code")).filter((node) => {
      const cls = String(node.className || "");
      return cls.includes("language-mermaid") || cls.includes("language-echarts");
    });
    for (const codeNode of codeNodes) {
      const kind = String(codeNode.className).includes("language-echarts") ? "echarts" : "mermaid";
      const sourcePre = codeNode.closest("pre");
      if (!sourcePre || sourcePre.dataset.visualDone) continue;
      sourcePre.dataset.visualDone = "1";
      const code = codeNode.textContent || "";
      /* 大小保险丝：超长块不渲染（保留源码原样） */
      if (code.length > MAX_BLOCK_CHARS) continue;
      const stage = buildHolder(sourcePre, kind === "mermaid" ? "🖼 Mermaid 图示" : "📊 ECharts 图表");
      try {
        await RENDERERS[kind](stage, code);
      } catch (error) {
        stage.textContent = "";
        fallbackToSource(stage, code, String(error?.message || error));
      }
    }
  }

  window.AgentChatVisual = { scanVisualBlocks };
})();
