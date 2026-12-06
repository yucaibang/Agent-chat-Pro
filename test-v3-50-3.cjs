"use strict";

/**
 * v3.50.3 — IDE 补账轮守门（三件挂账）
 *
 * 挂账登记于 v3.47.0 交付说明（说明书-04 期）：v3.47.0 开发面板 IDE 首版留三件挂账，
 * 本轮（v3.50.3）逐件补齐：
 *   ① 语法高亮：pre 覆盖层（textarea 文字透明/caret 可见）+ ide-highlight.cjs 纯前端
 *      tokenizer（UMD 双形态，Node 可测/浏览器可载；未识别扩展名=纯 escape 保底）。
 *      注：行号/等宽/脏标记 v3.47.0 已交付，此挂账的本体=真 token 分色。
 *   ② 删除/重命名文件：树上文件行 hover 双钮；目录一律拒（防误删/误挪整树）。
 *      主进程侧 ssh.cjs 双函数 + dev-ide.cjs 双面 + main.cjs IPC + preload 双桥。
 *   ③ create 父目录自动 mkdir：本地面 fs.mkdir(recursive) 前置；SSH 面 ssh.cjs
 *      mkdirSftpParents 逐级 stat 跳过+mkdir（SFTP 无 recursive mkdir）。
 *
 *  A 组：dev-ide.cjs 新三面行为真跑（真 fs 临时目录 + 假 ssh 注入）
 *  B 组：ssh.cjs 层（sftpParentDirs 纯函数真跑 + exports/形态锚）
 *  C 组：ide-highlight.cjs 真跑（各语言分色/未闭合逃生/路由/128KB 性能/UMD 双形态）
 *  D 组：接线源码锚（renderer/main/preload/html/styles/obfuscate/package）
 *  E 组：旧测试牵动（test-v3-47-0 fakeFs mkdir 桩）
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");

let passed = 0;
let failed = 0;
const failures = [];

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✅ ${name}`);
  } catch (error) {
    failed += 1;
    failures.push(`${name}: ${error.message}`);
    console.log(`  ❌ ${name}: ${error.message}`);
  }
}

async function awaitCheck(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✅ ${name}`);
  } catch (error) {
    failed += 1;
    failures.push(`${name}: ${error.message}`);
    console.log(`  ❌ ${name}: ${error.message}`);
  }
}

const repoRoot = __dirname;
function sourceOf(rel) { return fs.readFileSync(path.join(repoRoot, rel), "utf8"); }

const ideSrc = sourceOf("src/main/dev-ide.cjs");
const sshSrc = sourceOf("src/main/ssh.cjs");
const mainSrc = sourceOf("src/main/main.cjs");
const preloadSrc = sourceOf("src/main/preload.cjs");
const rendererSrc = sourceOf("src/renderer/renderer.js");
const htmlSrc = sourceOf("src/renderer/index.html");
const stylesSrc = sourceOf("src/renderer/styles.css");
const hlSrc = sourceOf("src/renderer/ide-highlight.cjs");
const obfSrc = sourceOf("scripts/obfuscate.cjs");
const legacyTestSrc = sourceOf("test-v3-47-0.cjs");
const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
const readme = sourceOf("README.md");

const ide = require("./src/main/dev-ide.cjs");
const hl = require("./src/renderer/ide-highlight.cjs");

/* ══ A 组：dev-ide.cjs 新三面行为真跑 ══ */
const asyncTests = [
  ["A-1 真跑①（挂账 c）：本地面 create 深链 a/b/c/new.txt 自动建父链 + 已存在拒", async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "acp-503-create-"));
    try {
      const tool = ide.makeIdeToolkit({ ssh: {}, fs: fs.promises });
      await tool.create({ config: { workingDirectory: work }, mode: "local", rel: "a/b/c/new.txt" });
      assert.ok(fs.existsSync(path.join(work, "a/b/c/new.txt")), "深链文件应真落盘");
      assert.ok(fs.statSync(path.join(work, "a/b/c")).isDirectory(), "父目录链应自动建成");
      await assert.rejects(() => tool.create({ config: { workingDirectory: work }, mode: "local", rel: "a/b/c/new.txt" }), /该路径已存在/, "同 rel 二次新建应拒（wx 语义保留）");
    } finally { fs.rmSync(work, { recursive: true, force: true }); }
  }],
  ["A-2 真跑②（挂账 b）：本地面 deleteFile 真删 + 目录拒 + 不存在拒", async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "acp-503-del-"));
    try {
      fs.writeFileSync(path.join(work, "gone.txt"), "x");
      fs.mkdirSync(path.join(work, "adir"));
      const tool = ide.makeIdeToolkit({ ssh: {}, fs: fs.promises });
      await tool.deleteFile({ config: { workingDirectory: work }, mode: "local", rel: "gone.txt" });
      assert.ok(!fs.existsSync(path.join(work, "gone.txt")), "文件应真删");
      await assert.rejects(() => tool.deleteFile({ config: { workingDirectory: work }, mode: "local", rel: "adir" }), /这是目录，删除暂只支持文件/, "目录删应拒（防误删整树）");
      await assert.rejects(() => tool.deleteFile({ config: { workingDirectory: work }, mode: "local", rel: "nope.txt" }), /文件不存在或已被删除/, "不存在应友好拒");
      assert.ok(fs.existsSync(path.join(work, "adir")), "目录应原样保留");
    } finally { fs.rmSync(work, { recursive: true, force: true }); }
  }],
  ["A-3 真跑③（挂账 b）：本地面 renameFile 改名 + 搬缺级子目录 + 目标存在拒 + 目录拒 + 同名拒 + 原缺失拒", async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "acp-503-ren-"));
    try {
      fs.writeFileSync(path.join(work, "old.txt"), "data");
      fs.mkdirSync(path.join(work, "adir"));
      fs.writeFileSync(path.join(work, "occupied.txt"), "o");
      const tool = ide.makeIdeToolkit({ ssh: {}, fs: fs.promises });
      // 改名
      await tool.renameFile({ config: { workingDirectory: work }, mode: "local", rel: "old.txt", to: "renamed.txt" });
      assert.ok(fs.existsSync(path.join(work, "renamed.txt")) && !fs.existsSync(path.join(work, "old.txt")), "改名应真生效");
      // 搬到不存在的子目录（父链自动补）
      await tool.renameFile({ config: { workingDirectory: work }, mode: "local", rel: "renamed.txt", to: "sub/deep/moved.txt" });
      assert.ok(fs.readFileSync(path.join(work, "sub/deep/moved.txt"), "utf8") === "data", "搬子目录应真生效且父链自动建");
      // 目标已存在拒
      fs.writeFileSync(path.join(work, "target.txt"), "t");
      await assert.rejects(() => tool.renameFile({ config: { workingDirectory: work }, mode: "local", rel: "sub/deep/moved.txt", to: "target.txt" }), /目标路径已存在/, "目标已被占用应拒");
      // 目录改拒
      await assert.rejects(() => tool.renameFile({ config: { workingDirectory: work }, mode: "local", rel: "adir", to: "adir2" }), /这是目录，重命名暂只支持文件/, "目录改名应拒");
      assert.ok(fs.existsSync(path.join(work, "adir")), "目录应原样保留");
      // 同名拒
      await assert.rejects(() => tool.renameFile({ config: { workingDirectory: work }, mode: "local", rel: "target.txt", to: "target.txt" }), /新路径与原路径相同/, "同名改应拒");
      // 原文件缺失拒
      await assert.rejects(() => tool.renameFile({ config: { workingDirectory: work }, mode: "local", rel: "ghost.txt", to: "any.txt" }), /原文件不存在或已被删除/, "原文件缺失应拒");
    } finally { fs.rmSync(work, { recursive: true, force: true }); }
  }],
  ["A-4 真跑④：SSH 面 delete/rename 透传假 ssh（收护栏后绝对路径）+ to 越界拒 + 目录行无此面", async () => {
    const calls = [];
    const fakeSsh = {
      deleteRemoteFile: async (config, remotePath) => { calls.push(["deleteRemoteFile", remotePath]); },
      renameRemoteFile: async (config, from, to) => { calls.push(["renameRemoteFile", from, to]); }
    };
    const work = "/remote/proj";
    const tool = ide.makeIdeToolkit({ ssh: fakeSsh, fs: fs.promises });
    await tool.deleteFile({ config: { workingDirectory: work }, mode: "ssh", rel: "a/b.txt" });
    calls.length = 0;
    await tool.renameFile({ config: { workingDirectory: work }, mode: "ssh", rel: "a/b.txt", to: "c/d.txt" });
    assert.deepStrictEqual(calls, [["renameRemoteFile", "/remote/proj/a/b.txt", "/remote/proj/c/d.txt"]], "rename 应收护栏后双绝对路径");
    await assert.rejects(() => tool.renameFile({ config: { workingDirectory: work }, mode: "ssh", rel: "a/b.txt", to: "../esc.txt" }), /超出工作目录/, "to 越界应拒（同 rel 护栏）");
    await assert.rejects(() => tool.deleteFile({ config: { workingDirectory: work }, mode: "ssh", rel: "/abs.txt" }), /请使用工作目录内的相对路径/, "绝对路径应拒");
  }],
  ["A-5 真跑⑤：旧面回归——本地面 create wx 语义/write 事务写/read/list 不受本轮牵动", async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "acp-503-reg-"));
    try {
      const tool = ide.makeIdeToolkit({ ssh: {}, fs: fs.promises });
      fs.writeFileSync(path.join(work, "save.txt"), "old");
      await tool.write({ config: { workingDirectory: work }, mode: "local", rel: "save.txt", content: "新内容" });
      assert.strictEqual(fs.readFileSync(path.join(work, "save.txt"), "utf8"), "新内容", "事务写应生效");
      const reading = await tool.read({ config: { workingDirectory: work }, mode: "local", rel: "save.txt" });
      assert.strictEqual(reading.content, "新内容", "read 应回读");
      const noTmp = fs.readdirSync(work).every((name) => !name.includes(".agent-chat-pro-part"), "临时件痕应全部收口");
      assert.ok(noTmp, "事务写完成后不应残留临时件");
    } finally { fs.rmSync(work, { recursive: true, force: true }); }
  }]
];

/* ══ B 组：ssh.cjs 层 ══ */
function loadSftpParentDirs() {
  const start = sshSrc.indexOf("function sftpParentDirs(");
  if (start < 0) throw new Error("sftpParentDirs 函数缺失");
  const open = sshSrc.indexOf("{", start);
  let depth = 0;
  let end = -1;
  for (let i = open; i < sshSrc.length; i += 1) {
    if (sshSrc[i] === "{") depth += 1;
    else if (sshSrc[i] === "}") {
      depth -= 1;
      if (depth === 0) { end = i + 1; break; }
    }
  }
  const sandbox = { path: require("path"), module: { exports: {} } };
  vm.createContext(sandbox);
  vm.runInContext(sshSrc.slice(start, end), sandbox, { filename: "sftpParentDirs" });
  sandbox.module.exports = { sftpParentDirs: sandbox.sftpParentDirs };
  return sandbox.sftpParentDirs;
}

check("B-1 sftpParentDirs 纯函数真跑：深链浅→深序列 / 文件在根=空 / ≤30 层截断", () => {
  const fn = loadSftpParentDirs();
  // vm 上下文的 Array 与宿主原型不同（deepStrictEqual 比原型）——JSON 往返归一宿主形态
  const plain = (value) => JSON.parse(JSON.stringify(value));
  assert.deepStrictEqual(plain(fn("/home/u/proj/deep/file.txt")), ["/home", "/home/u", "/home/u/proj", "/home/u/proj/deep"], "深链应产出浅→深父序列");
  assert.deepStrictEqual(plain(fn("/root.txt")), [], "文件在根应无父链（目录本身必存在）");
  assert.deepStrictEqual(plain(fn("a/b.txt")), ["a"], "相对路径父=第一级");
  const longPath = `/${Array.from({ length: 60 }, (_, i) => `d${i}`).join("/")}/f.txt`;
  const many = plain(fn(longPath));
  assert.strictEqual(many.length, 30, "循环上限 30 层防失控");
  // 语义：每条是「从该深度到文件父目录」的完整后缀路径；最浅（dirs[0]）是可建的
  // 第 30 层（工作目录必存在，更深超出部分由 mkdirSftpParents 竞态复核如实上抛）。
  assert.strictEqual(many[0], longPath.split("/").slice(0, 32).join("/"), "最浅一条=工作目录（d0..d29）下第一个缺失父（d0..d30）");
  assert.strictEqual(many[many.length - 1], longPath.slice(0, longPath.lastIndexOf("/")), "最深层=文件全父链");
});

check("B-2 ssh.cjs exports 锚：deleteRemoteFile/renameRemoteFile/sftpParentDirs/mkdirSftpParents 四导出在册", () => {
  const exportsLine = sshSrc.split("\n").find((line) => line.startsWith("module.exports = {"));
  for (const name of ["deleteRemoteFile", "renameRemoteFile", "sftpParentDirs", "mkdirSftpParents"]) {
    assert.ok(new RegExp(`[,{ ]${name},`).test(exportsLine), `导出 ${name} 应在册`);
  }
});

check("B-3 ssh.cjs 形态锚：createRemoteFile 前置父链补 + delete 目录拒文案 + rename 目录/存在拒文案", () => {
  const create = sshSrc.slice(sshSrc.indexOf("async function createRemoteFile("), sshSrc.indexOf("async function deleteRemoteFile("));
  assert.ok(create.includes("await mkdirSftpParents(sftp, remotePath);"), "createRemoteFile 应前置父链补链");
  assert.ok(create.includes("该路径已存在文件或目录。"), "create 存在即拒语义保留");
  const del = sshSrc.slice(sshSrc.indexOf("async function deleteRemoteFile("), sshSrc.indexOf("async function renameRemoteFile("));
  assert.ok(del.includes("这是目录，删除暂只支持文件"), "delete 应目录拒");
  assert.ok(del.includes("sftp.unlink"), "delete 应走 sftp.unlink");
  assert.ok(del.includes("文件不存在或已被删除。"), "delete 不存在应友好拒");
  const ren = sshSrc.slice(sshSrc.indexOf("async function renameRemoteFile("));
  assert.ok(ren.includes("这是目录，重命名暂只支持文件"), "rename 应目录拒");
  assert.ok(ren.includes("目标路径已存在文件或目录。"), "rename 目标存在应拒");
  assert.ok(ren.includes("await renameSftpReplace("), "rename 应走三段改名替换");
  assert.ok(ren.includes("await mkdirSftpParents(sftp, to);"), "rename 目标父应先补链");
});

/* ══ C 组：ide-highlight.cjs 真跑 ══ */
check("C-1 JS 分色：kw/num/cmt/str 齐 + escape 保底（< 与 \" 转义）", () => {
  const html = hl.ideHighlightToHtml("x.js", "const a = 1; // hi\nfn(\"s<\", 2.5);");
  assert.ok(html.includes('<span class="tok-kw">const</span>'), "关键字应上色");
  assert.ok(html.includes('<span class="tok-num">1</span>') && html.includes('<span class="tok-num">2.5</span>'), "数字应上色");
  assert.ok(html.includes('<span class="tok-cmt">// hi</span>'), "注释应上色");
  assert.ok(html.includes('tok-str') && html.includes("&quot;s&lt;&quot;"), "字符串应上色且内部逃逸");
});

check("C-2 JSON：键名与值串分色 + 字面量/数字", () => {
  const html = hl.ideHighlightToHtml("a.json", '{"k": "v", "n": 1, "ok": true, "x": null}');
  assert.ok(html.includes('<span class="tok-key">&quot;k&quot;</span>'), "键名应 tok-key");
  assert.ok(html.includes('<span class="tok-str">&quot;v&quot;</span>'), "值串应 tok-str");
  assert.ok(html.includes('<span class="tok-num">1</span>'), "数字上色");
  assert.ok(html.includes('<span class="tok-kw">true</span>') && html.includes('<span class="tok-kw">null</span>'), "字面量应上色");
});

check("C-3 未闭合串逃生：不吞全文串色（半个串不能把余文染尽）", () => {
  const html = hl.ideHighlightToHtml("x.js", 'const a = "unclosed;\nlet b = 2;');
  assert.ok(!html.includes('<span class="tok-str">&quot;unclosed;\n'), "未闭合串不应跨行吞内容");
  assert.ok(html.includes('<span class="tok-kw">let</span>'), "下一行关键字应正常上色");
});

check("C-4 语言路由：sh 变量 / py 三引号 / css 色值 / html 标签注释 / md 围栏标题 / 无扩展名纯 escape", () => {
  const sh = hl.ideHighlightToHtml("e.sh", 'echo $HOME\n# c');
  assert.ok(sh.includes('<span class="tok-var">$HOME</span>') && sh.includes('<span class="tok-cmt"># c</span>'), "sh 变量/注释应分色");
  const py = hl.ideHighlightToHtml("f.py", '"""doc"""\ndef f(): pass');
  assert.ok(py.includes('tok-str') && py.includes('<span class="tok-kw">def</span>'), "py 三引号串与关键字应分色");
  const css = hl.ideHighlightToHtml("g.css", "body { color: #fff; }");
  assert.ok(css.includes('<span class="tok-num">#fff</span>'), "css 色值应上色");
  const htmlDoc = hl.ideHighlightToHtml("h.html", '<!-- c --><div class="a">');
  assert.ok(htmlDoc.includes('<span class="tok-cmt">') && htmlDoc.includes('<span class="tok-tag">'), "html 注释与标签应分色");
  const md = hl.ideHighlightToHtml("i.md", "# 标题\n```\ncode\n```\n[x](y)");
  assert.ok(md.includes('<span class="tok-kw"># 标题</span>') && md.includes('tok-cmt') && md.includes('<span class="tok-tag">[x](y)</span>'), "md 标题/围栏/链接应分色");
  const plain = hl.ideHighlightToHtml("Makefile", "all:\n\t<echo>");
  assert.ok(!plain.includes("<span"), "无扩展名应纯 escape 零 token");
  assert.ok(plain.includes("&lt;echo&gt;"), "纯 escape 保底生效");
  const unknown = hl.ideHighlightToHtml("x.zzzq", "<a>");
  assert.ok(!unknown.includes("<span"), "未识别扩展名同样纯 escape");
});

check("C-5 128KB 性能预算：IDE_MAX_FILE_BYTES 满载 paint 远低于人眼等待阈值", () => {
  const filler = [];
  for (let i = 0; i < 4096; i += 1) filler.push(`const v${i} = ${i * 3}; // line ${i * 7}`);
  let text = filler.join("\n");
  while (text.length < 128 * 1024) text += "\n// padding 注释占位行";
  const started = Date.now();
  const html = hl.ideHighlightToHtml("big.js", text.slice(0, 128 * 1024));
  const elapsed = Date.now() - started;
  assert.ok(html.length > text.length, "上色输出应展开");
  assert.ok(elapsed < 1000, `paint 耗时应 <1s（实耗 ${elapsed}ms）`);
});

check("C-6 UMD 双形态：Node require 可达（已证）+ 源码含 window.IdeHighlight 挂载与 module.exports 判测", () => {
  assert.ok(hlSrc.includes("module.exports = API"), "Node 形态导出在册");
  assert.ok(hlSrc.includes("window.IdeHighlight = API"), "浏览器形态挂载在册");
  assert.ok(hlSrc.includes('typeof module === "object" && module.exports'), "形态判测在场");
  for (const fn of ["ideHighlightToHtml", "escapeHtml", "ideLangOf"]) assert.ok(typeof hl[fn] === "function", `导出 ${fn} 在册`);
});

/* ══ D 组：接线源码锚 ══ */
check("D-1 renderer.js 锚：paint/防抖/activate 直漆/scroll 同步/行内钮/删除重命名真名", () => {
  for (const anchor of [
    "function idePaintHighlight(tab, force)",
    "ideQueueHighlight(tab)", // input 防抖调用
    "clearTimeout(ideHlTimer)",
    "idePaintHighlight(tab, true)", // activate 即时直漆
    "hl.scrollTop = ideEditorEl.scrollTop",
    "hl.scrollLeft = ideEditorEl.scrollLeft",
    "pre.innerHTML = hl.ideHighlightToHtml(tab.rel, content)",
    'window.IdeHighlight',
    'renameBtn.className = "tree-act"',
    'deleteBtn.className = "tree-act"',
    "ideStartInlineRename(row, labelName, childRel)",
    "void ideDeleteFile(childRel)",
    "devIdeDelete({ rel })",
    "devIdeRename({ rel, to })",
    "if (tab.rel === rel) tab.rel = to", // 页签 rel 同步
    "删除文件「",
    "tree-rename"
  ]) assert.ok(rendererSrc.includes(anchor), `renderer.js 缺锚：${anchor}`);
});

check("D-2 main.cjs 锚：require/注入面/payload to/IPC delete+rename 四触点", () => {
  const requireLine = mainSrc.split("\n").find((line) => line.includes('} = require("./ssh.cjs")'));
  assert.ok(requireLine.includes("deleteRemoteFile,") && requireLine.includes("renameRemoteFile,"), "ssh.cjs require 行应含双函数");
  const injectLine = mainSrc.split("\n").find((line) => line.includes("makeIdeToolkit({ ssh: {"));
  assert.ok(injectLine.includes("deleteRemoteFile, renameRemoteFile"), "注入面应含双函数");
  assert.ok(mainSrc.includes('to: String(payload?.to || "")'), "handleIde payload 应透传 to");
  assert.ok(mainSrc.includes('ipcMain.handle("dev-ide:delete", handleIde("deleteFile"))'), "delete IPC 应接 deleteFile 面");
  assert.ok(mainSrc.includes('ipcMain.handle("dev-ide:rename", handleIde("renameFile"))'), "rename IPC 应接 renameFile 面");
});

check("D-3 preload 锚：devIdeDelete/devIdeRename 双桥", () => {
  assert.ok(preloadSrc.includes('devIdeDelete: (payload) => ipcRenderer.invoke("dev-ide:delete", payload)'), "devIdeDelete 桥在场");
  assert.ok(preloadSrc.includes('devIdeRename: (payload) => ipcRenderer.invoke("dev-ide:rename", payload)'), "devIdeRename 桥在场");
});

check("D-4 index.html 锚：wrap+pre 结构 / ide-highlight 引入先于 renderer.js / textarea 在 wrap 内", () => {
  assert.ok(htmlSrc.includes('<pre class="ide-hl" id="ide-hl" aria-hidden="true"></pre>'), "pre 覆盖层在场");
  assert.ok(htmlSrc.includes('<div class="ide-editor-wrap">') && htmlSrc.includes('<textarea class="ide-editor" id="ide-editor"'), "wrap 包裹 textarea 结构在场");
  const hlScript = htmlSrc.indexOf('<script defer src="ide-highlight.cjs"></script>');
  const mainScript = htmlSrc.indexOf('<script defer src="renderer.js"></script>');
  assert.ok(hlScript > -1 && mainScript > -1 && hlScript < mainScript, "高亮器 script 应先于 renderer.js 挂 window 全局");
});

check("D-5 styles.css 锚：pre 绝对铺底/指针穿透/color:transparent+caret/token 色变量/light 覆盖/树行钮 hover", () => {
  for (const anchor of [
    ".ide-editor-wrap { flex: 1; min-width: 0; position: relative;",
    ".ide-hl { position: absolute; inset: 0; z-index: 0; margin: 0; overflow: hidden; pointer-events: none;",
    "color: transparent; caret-color: var(--text-primary);",
    "--hl-cmt:", "--hl-str:", "--hl-kw:", "--hl-num:", "--hl-key:", "--hl-attr:", "--hl-tag:", "--hl-var:", "--hl-meta:",
    ':root[data-theme="light"] { --hl-cmt:',
    ".tok-cmt", ".tok-str", ".tok-kw", ".tok-num", ".tok-key", ".tok-attr", ".tok-tag", ".tok-var", ".tok-meta",
    ".dev-tree-row:hover .tree-act { opacity: 1; }",
    ".ide-hl .tok-",
    '"Cascadia Code", Consolas, ui-monospace, monospace'
  ]) assert.ok(stylesSrc.includes(anchor), `styles.css 缺锚：${anchor}`);
});

check("D-6 obfuscate 档位锚：ide-highlight.cjs 进 light（不进 byte 码）+ 主进程 medium 不动", () => {
  const lightStart = obfSrc.indexOf("light: [");
  const lightEnd = obfSrc.indexOf("],", lightStart);
  const lightBlock = obfSrc.slice(lightStart, lightEnd);
  assert.ok(lightBlock.includes('"renderer/renderer.js"'), "renderer.js 应在 light 档");
  assert.ok(lightBlock.includes('"renderer/ide-highlight.cjs"'), "ide-highlight.cjs 应登记 light 档");
  const mediumStart = obfSrc.indexOf("medium: [");
  const mediumEnd = obfSrc.indexOf("],", mediumStart);
  assert.ok(!obfSrc.slice(mediumStart, mediumEnd).includes("ide-highlight"), "ide-highlight 不应进 medium（浏览器 script 加载需保持明文形态）");
});

// v3.51.0 起 D-7 版本/badge 锚全动态化（v3.50.3 当年写死 3.50.3/78 已成 stale 期望）：
// package 与 README 版本徽章向后兼容 ≥3.50.3（test-v3-49-3 semverGe 同款），files 数=守门件全量计数
function semverGe(a, b) {
  const pa = String(a).split(".").map(Number);
  const pb = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) > (pb[i] || 0)) return true;
    if ((pa[i] || 0) < (pb[i] || 0)) return false;
  }
  return true;
}

check("D-7 版本滚动锚：package/README 徽章 ≥3.50.3 + files 数动态（v3.51.0 起向后兼容）", () => {
  assert.ok(semverGe(pkg.version, "3.50.3"), `package.json version=${pkg.version} 应 ≥3.50.3（v3.51.0 起向后兼容锚）`);
  const versionBadge = (readme.match(/version-(\d+\.\d+\.\d+)/) || [])[1];
  assert.ok(versionBadge && semverGe(versionBadge, "3.50.3"), `README 版本徽章=${versionBadge || "缺"} 应 ≥3.50.3（v3.51.0 起向后兼容锚）`);
  const files = fs.readdirSync(__dirname).filter((name) => /^test-.*\.cjs$/.test(name));
  const badgeMatch = readme.match(/tests-(\d+)%20files%20green/);
  assert.ok(badgeMatch && Number(badgeMatch[1]) === files.length, `README 测试徽章应=守门文件数（badge=${badgeMatch ? badgeMatch[1] : "缺"} files=${files.length}）`);
});

check("E-1 旧测试牵动：test-v3-47-0 makeFakeFs 补 mkdir 桩（本地 create 前置补链依赖）", () => {
  // 截取终点用「行为级真跑」全称锚——文件头 L57 的「/* ── A 组装置」注释在 makeFakeFs 之前，
  // 短锚会截出负长度空段（本轮实测踩过）。
  const fakeFsBody = legacyTestSrc.slice(legacyTestSrc.indexOf("function makeFakeFs("), legacyTestSrc.indexOf("/* ── A 组：dev-ide.cjs 行为级真跑"));
  assert.ok(fakeFsBody.length > 100, "makeFakeFs 段应截到真身");
  assert.ok(/mkdir:\s*async/.test(fakeFsBody), "makeFakeFs 应含 mkdir 桩");
  assert.ok(fakeFsBody.includes("v3.50.3（IDE 补账）"), "mkdir 桩应标注本轮牵动来源");
});

(async () => {
  console.log("── A 组：dev-ide 新三面真跑 ──");
  for (const [name, fn] of asyncTests) await awaitCheck(name, fn);

  console.log(`\n通过 ${passed} / 失败 ${failed}`);
  if (failed > 0) {
    failures.forEach((line) => console.log(`  ✗ ${line}`));
    process.exit(1);
  }
  process.exit(0);
})();
