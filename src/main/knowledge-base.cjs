"use strict";
// v3.53.0 内置知识库：云端模式工具 knowledge_search 的检索后端。
//
// 数据库 = Electron 主进程自带 node:sqlite（SQLite 3.49：FTS5 + trigram 分词已在 Electron 35.7.5
// 主进程实证可用），零新增 npm 依赖、零 native 平台件、零 rebuild。
// 向量 = BLOB 存 Float32Array，检索端纯 JS 余弦（个人语料千级 chunk 完全够用；
// 未来上规模再换 vec0 加载扩展——node 22 LTS 线未开 enableLoadExtension，故不采用）。
//
// 检索 = 三路融合：
//   ① FTS5 trigram（≥3 字子串命中，中文/英文一致）
//   ② LIKE 兜底（≤2 字短词——trigram 机制吃不下 1~2 字词）
//   ③ 向量余弦（embed 服务可用时；失败自动降级仅 FTS5，不阻断检索）
//   融合 = RRF（reciprocal rank fusion，k=60）。
//
// 文档源 = 知识库目录（settings.knowledgeDir，默认 userData/知识库），.md/.txt 递归扫描，
// mtime+size 快比对 → sha256 变更 → 标题上下文切块（~1200 字符）→ embed → 双写（chunks + FTS）。
// 目录不存在时自动创建（用户放入文件即自动生效，无 UI 首版）。
//
// embed = ollama /api/embed（settings.knowledgeEmbedUrl 默认 http://192.168.0.111:11434、
// settings.knowledgeEmbedModel 默认 nomic-embed-text 768 维）。模型/维度指纹变了自动全量重嵌。

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const CHUNK_TARGET = 1200;            // 单 chunk 目标字符数（中文为主）
const CHUNK_MAX = 1800;
const EMBED_BATCH = 8;                // 单批 embed 条数（nomic-embed-text 单输入 8192 token，充裕）
const EMBED_TIMEOUT_MS = 60 * 1000;   // 111 ollama CPU 推理，给足
const INDEX_THROTTLE_MS = 10 * 1000;  // ensureIndexed 节流（每条 AI 消息都会触发，扫描很轻但别刷）
const VEC_MIN_SIM = 0.7;              // 向量候选阈值（nomic-embed 中文余弦区分度弱：无关句实测也 0.52~0.71，0.7 阈下向量路只作辅路；
                                      // 真实相关查询主力=FTS+LIKE 兜底。设置端换 bge-m3 等强区分模型后阈值自动受益）
const RRF_K = 60;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_DOC_COUNT = 500;
const MAX_EXCERPT = 500;

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

/** 标题上下文切块：按 markdown 标题/空行边界聚合到 CHUNK_TARGET，绝不中途截断一个标题块。 */
function chunkDocument(baseTitle, text) {
  const clean = String(text || "").replace(/\r\n/g, "\n").trim();
  if (!clean) return [];
  // 拆块：优先 markdown 标题（#*），退化到空行双换行
  const blocks = [];
  for (const seg of clean.split(/\n(?=#{1,6}\s)/)) {
    for (const para of seg.split(/\n{2,}/)) {
      const p = para.trim();
      if (p) blocks.push(p);
    }
  }
  if (!blocks.length) blocks.push(clean);
  const chunks = [];
  let cur = "";
  let curTitle = baseTitle;
  for (const block of blocks) {
    // 单块直接超上限时硬切（罕见：无结构长文）
    if (block.length > CHUNK_MAX) {
      if (cur) { chunks.push({ title: curTitle, body: cur }); cur = ""; }
      for (let i = 0; i < block.length; i += CHUNK_TARGET) {
        chunks.push({ title: curTitle, body: block.slice(i, i + CHUNK_TARGET) });
      }
      continue;
    }
    // markdown 标题行作为后续块的标题前缀来源（就近标题，找不到才回退文件名）
    const heading = block.match(/^#{1,6}\s+(.+)$/m);
    const nextTitle = heading ? heading[1].trim() : curTitle;
    if (cur && (cur.length + block.length) > CHUNK_TARGET) {
      chunks.push({ title: curTitle, body: cur });
      cur = "";
    }
    if (heading) curTitle = nextTitle;
    cur = cur ? `${cur}\n\n${block}` : block;
  }
  if (cur) chunks.push({ title: curTitle, body: cur });
  return chunks.slice(0, 400); // 单文档 chunk 上限（2MB 上限下正常远达不到）
}

/** 查询拆词：连续段做 trigram 子串（≥3 字）+ 2/3-gram 增强到 LIKE 兜底（中文 2 字词 trigram 吃不下）。
 *  独立短词优先入 LIKE，长段 ngram 补充放第二轮（防长段 ngram 挤顶把独立词挤出兜底）。 */
function buildQueries(query) {
  const segments = String(query || "").match(/[\p{Script=Han}\p{L}\p{N}]+/gu) || [];
  const ftsTokens = [];   // ≥3 字，走 FTS MATCH（短语=子串命中）
  let likeTokens = [];    // 1~2 字词 + 长段内的 2-gram，走 LIKE
  const gramCandidates = [];
  for (const seg of segments) {
    if (seg.length >= 3) {
      ftsTokens.push(seg);
      if (seg.length > 3 && seg.length <= 24) { // 段内 3-gram 提召回（长段截顶防爆炸）
        for (let i = 0; i + 3 <= seg.length && ftsTokens.length < 12; i += 1) {
          ftsTokens.push(seg.slice(i, i + 3));
        }
      }
      for (let i = 0; i + 2 <= seg.length; i += 1) {
        gramCandidates.push(seg.slice(i, i + 2)); // 第二轮再入 LIKE（独立短词优先）
      }
    } else if (seg.length >= 1) {
      likeTokens.push(seg); // 独立 1~2 字词第一优先
    }
    if (ftsTokens.length >= 12) break;
  }
  likeTokens = [...new Set(likeTokens)].concat(gramCandidates.filter((t) => !likeTokens.includes(t)));
  return { ftsTokens: [...new Set(ftsTokens)].slice(0, 12), likeTokens: [...new Set(likeTokens)].slice(0, 4) };
}

function cosSimilarity(a, b) {
  const n = Math.min(a.length, b.length);
  let dot = 0; let na = 0; let nb = 0;
  for (let i = 0; i < n; i += 1) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

function createKnowledgeBase({ dbPath, defaultDir, settingsGet, onLog } = {}) {
  const log = (event, fields) => { try { onLog?.(event, fields); } catch { /* 日志失败不阻断 */ } };
  let sqliteOk = false;
  let dbTried = false;       // openDb 是否已尝试（区分「未开」与「开不了」）
  let db = null;
  let indexPromise = null;   // singleflight
  let indexedAt = 0;

  function openDb() {
    if (db || (dbTried && !sqliteOk)) return db;
    dbTried = true;
    let instance = null;
    try {
      const { DatabaseSync } = require("node:sqlite");
      instance = new DatabaseSync(dbPath); // sqlite 默认 journal 模式足够（主进程单写者）
      instance.exec(`
        CREATE TABLE IF NOT EXISTS kb_meta (key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE IF NOT EXISTS kb_documents (
          path TEXT PRIMARY KEY, mtime_ms INTEGER, size INTEGER, sha TEXT, chunk_count INTEGER
        );
        CREATE TABLE IF NOT EXISTS kb_chunks (
          id INTEGER PRIMARY KEY AUTOINCREMENT, doc TEXT, seq INTEGER, title TEXT, body TEXT, vec BLOB
        );
        CREATE INDEX IF NOT EXISTS idx_kb_chunks_doc ON kb_chunks(doc);
        CREATE VIRTUAL TABLE IF NOT EXISTS kb_fts USING fts5(text, tokenize='trigram');
      `);
      // v3.53.3 自查修复（发现 C）：建表全套成功后才接管实例——半初始化句柄（连接成功但建表失败，
      // 如极端平台 FTS5 缺失）绝不外漏，避免后续 prepare("…kb_fts…") 直接抛 no such table
      db = instance;
      sqliteOk = true;
    } catch (error) {
      sqliteOk = false;
      try { instance?.close?.(); } catch { /* 关闭失败不阻断（进程级单写者，无长事务） */ }
      log("knowledge_db_open_failed", { error: String(error?.message || error) });
    }
    return db;
  }

  function metaGet(key) {
    const row = db.prepare("SELECT value FROM kb_meta WHERE key = ?").get(key);
    return row ? row.value : "";
  }
  function metaSet(key, value) {
    db.prepare("INSERT INTO kb_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, value);
  }

  function settings() {
    try { return settingsGet?.() || {}; } catch { return {}; }
  }
  function embedUrl() {
    const raw = String(settings().knowledgeEmbedUrl || "").trim().replace(/\/+$/, "");
    return raw || "http://192.168.0.111:11434";
  }
  function embedModel() {
    return String(settings().knowledgeEmbedModel || "").trim() || "nomic-embed-text";
  }
  function knowledgeDir() {
    return String(settings().knowledgeDir || "").trim() || defaultDir;
  }

  /** ollama /api/embed 多文本；任一批失败整个 throw（caller 决定降级）。 */
  async function embedTexts(texts) {
    const out = [];
    for (let i = 0; i < texts.length; i += EMBED_BATCH) {
      const batch = texts.slice(i, i + EMBED_BATCH);
      const res = await fetch(`${embedUrl()}/api/embed`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: embedModel(), input: batch }),
        signal: AbortSignal.timeout(EMBED_TIMEOUT_MS)
      });
      if (!res.ok) throw new Error(`embed HTTP ${res.status}`);
      const data = await res.json();
      if (!Array.isArray(data.embeddings) || data.embeddings.length !== batch.length) {
        throw new Error("embed 返回结构与请求不符");
      }
      for (const e of data.embeddings) out.push(e);
    }
    return out; // number[][]（每条 dim 维）
  }

  /** 首次拿到 embeddings 时落 dim+模型指纹；指纹变更 → 清档全量重嵌。返回 false=需要重建已发生（caller 重走）。 */
  function checkEmbedFingerprint(dim) {
    const fp = `${embedUrl().slice(0, 120)}|${embedModel()}|${dim}`;
    const old = metaGet("embed_fp");
    if (!old) { metaSet("embed_fp", fp); metaSet("dim", String(dim)); return true; }
    if (old === fp) return true;
    // 模型/服务/维度变了：向量全废，元数据清理后全量重索引
    db.exec("DELETE FROM kb_chunks; DELETE FROM kb_documents; DELETE FROM kb_fts;");
    db.exec("DELETE FROM kb_meta WHERE key IN ('embed_fp','dim')");
    metaSet("embed_fp", fp); metaSet("dim", String(dim));
    log("knowledge_embed_model_changed", { from: old, to: fp });
    return false;
  }

  /** 扫描知识库目录增量索引（节流 + singleflight）。返回 {docs, chunks, indexed} 摘要。
   *  v3.62.0：增 force（设置页「重新扫描」按钮——绕过 10s 节流；并发面 singleflight 自然合并）。 */
  function ensureIndexed({ force = false } = {}) {
    if (!openDb()) return { ready: false };
    if (!force && indexedAt && (Date.now() - indexedAt) < INDEX_THROTTLE_MS) return { ready: true, throttled: true };
    if (indexPromise) return indexPromise;
    indexPromise = (async () => {
      const dir = knowledgeDir();
      const summary = { ready: true, dir, docs: 0, chunks: 0, indexedDocs: 0, skipped: 0 };
      try {
        fs.mkdirSync(dir, { recursive: true });
      } catch (error) {
        log("knowledge_dir_unusable", { dir, error: String(error?.message || error) });
        return { ready: false, dir };
      }
      // 收集 .md/.txt（递归），文件名排序保证写入稳定
      let files = [];
      try {
        const walk = (cur) => {
          for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
            if (ent.name.startsWith(".")) continue;
            const full = path.join(cur, ent.name);
            if (ent.isDirectory()) walk(full);
            else if (/\.(md|txt)$/i.test(ent.name)) files.push(full);
          }
        };
        walk(dir);
        files = files.sort().slice(0, MAX_DOC_COUNT);
      } catch (error) {
        log("knowledge_scan_failed", { error: String(error?.message || error) });
      }
      // 已消失文档清理
      const alive = new Set(files);
      for (const row of db.prepare("SELECT path FROM kb_documents").all()) {
        if (!alive.has(row.path)) {
          db.prepare("DELETE FROM kb_chunks WHERE doc = ?").run(row.path);
          db.prepare("DELETE FROM kb_documents WHERE path = ?").run(row.path);
        }
      }
      // 增量处理（mtime+size 变化才重读+重 hash）
      const staleDocs = [];
      for (const file of files) {
        let st;
        try { st = fs.statSync(file); } catch { continue; }
        if (st.size > MAX_FILE_BYTES) { summary.skipped += 1; continue; }
        const prev = db.prepare("SELECT mtime_ms, size, sha FROM kb_documents WHERE path = ?").get(file);
        if (prev && prev.size === st.size && Number(prev.mtime_ms) === Math.floor(st.mtimeMs)) continue;
        staleDocs.push({ file, mtimeMs: Math.floor(st.mtimeMs), size: st.size });
      }
      if (!staleDocs.length) { indexedAt = Date.now(); summary.indexedDocs = 0; return summary; }

      // 读+切块+embed+写回（逐文档，失败单文档跳过不阻断整轮）
      const pendingChunks = [];
      for (const stale of staleDocs) {
        try {
          const text = fs.readFileSync(stale.file, "utf8");
          const titleHint = path.basename(stale.file, path.extname(stale.file));
          const chunks = chunkDocument(titleHint, text);
          if (!chunks.length) continue;
          db.prepare("DELETE FROM kb_chunks WHERE doc = ?").run(stale.file);
          pendingChunks.push({ file: stale.file, chunks, mtimeMs: stale.mtimeMs, size: stale.size });
        } catch (error) {
          log("knowledge_doc_failed", { path: stale.file, error: String(error?.message || error) });
        }
      }
      let vecs = null;
      const allBodies = pendingChunks.flatMap((d) => d.chunks.map((c) => `${c.title}\n${c.body}`));
      if (allBodies.length) {
        try {
          vecs = await embedTexts(allBodies);
          checkEmbedFingerprint(vecs[0]?.length || 0);
        } catch (error) {
          vecs = null; // 降级：仅 FTS5（vec NULL，本轮 indexedAt 仍生效防重刷；向量下次有文档变更时补嵌）
          log("knowledge_embed_failed", { fallback: "fts_only", error: String(error?.message || error) });
        }
      }
      const insChunk = db.prepare("INSERT INTO kb_chunks(doc, seq, title, body, vec) VALUES (?, ?, ?, ?, ?)");
      const insFts = db.prepare("INSERT INTO kb_fts(rowid, text) VALUES (?, ?)");
      let vecIdx = 0;
      for (const doc of pendingChunks) {
        const sha = sha256(Buffer.from(JSON.stringify(doc.chunks.map((c) => c.body)), "utf8"));
        for (let i = 0; i < doc.chunks.length; i += 1) {
          const c = doc.chunks[i];
          const res = insChunk.run(doc.file, i, c.title, c.body, vecs ? Buffer.from(Float32Array.from(vecs[vecIdx]).buffer) : null);
          insFts.run(Number(res.lastInsertRowid), `${c.title}\n${c.body}`);
          vecIdx += 1;
        }
        db.prepare(`INSERT INTO kb_documents(path, mtime_ms, size, sha, chunk_count) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(path) DO UPDATE SET mtime_ms=excluded.mtime_ms, size=excluded.size, sha=excluded.sha, chunk_count=excluded.chunk_count`)
          .run(doc.file, doc.mtimeMs, doc.size, sha, doc.chunks.length);
        summary.indexedDocs += 1;
        summary.chunks += doc.chunks.length;
      }
      indexedAt = Date.now();
      summary.docs = db.prepare("SELECT COUNT(*) c FROM kb_documents").get().c;
      return summary;
    })().finally(() => { indexPromise = null; });
    return indexPromise;
  }

  /** 三路检索 + RRF 融合，返回 AI 可读文本。 */
  async function searchAndFormat(args) {
    const query = String(args?.query || "").trim();
    const k = Math.max(1, Math.min(20, Number(args?.k) || 6));
    if (!query) throw new Error("query 不能为空。");
    if (!openDb()) return "知识库不可用（本地 SQLite 初始化失败），无法检索。";
    const summary = await ensureIndexed();
    if (!summary?.ready) {
      const dir = summary?.dir || knowledgeDir();
      return `知识库目录暂不可用（${dir}）。`;
    }
    const docCount = db.prepare("SELECT COUNT(*) c FROM kb_documents").get().c;
    if (!docCount) {
      const dir = knowledgeDir();
      return `知识库为空。用户还没有放任何文档：知识库目录是 ${dir}，把参考资料（.md / .txt）放进去即可自动索引。`;
    }
    const { ftsTokens, likeTokens } = buildQueries(query);

    // 路① FTS5 trigram
    const ftsRanked = [];
    if (ftsTokens.length) {
      const needle = ftsTokens.map((t) => `"${t.replace(/"/g, '""')}"`).join(" OR ");
      try {
        const rows = db.prepare(
          `SELECT rowid AS id, bm25(kb_fts) AS score FROM kb_fts WHERE kb_fts MATCH ? ORDER BY score LIMIT ?`
        ).all(needle, k * 3);
        rows.forEach((r, i) => ftsRanked.push({ id: r.id, rank: i }));
      } catch (error) {
        log("knowledge_fts_failed", { error: String(error?.message || error) });
      }
    }
    // 路② LIKE 兜底（2 字以下短词）
    const likeRanked = [];
    if (likeTokens.length) {
      const cond = likeTokens.map(() => "text LIKE ?").join(" OR ");
      const params = likeTokens.map((t) => `%${t}%`);
      try {
        const rows = db.prepare(`SELECT rowid AS id FROM kb_fts WHERE ${cond} LIMIT ?`).all(...params, k * 3);
        rows.forEach((r, i) => likeRanked.push({ id: r.id, rank: i }));
      } catch (error) {
        log("knowledge_like_failed", { error: String(error?.message || error) });
      }
    }
    // 路③ 向量余弦（有向量才走）
    const vecRanked = [];
    let queryVec = null;
    const hasVec = db.prepare("SELECT COUNT(*) c FROM kb_chunks WHERE vec IS NOT NULL").get().c;
    if (hasVec) {
      try {
        queryVec = (await embedTexts([query]))[0];
      } catch (error) {
        queryVec = null;
        log("knowledge_query_embed_failed", { fallback: "fts_and_like", error: String(error?.message || error) });
      }
      if (queryVec && queryVec.length) {
        const qv = Float32Array.from(queryVec);
        const rows = db.prepare("SELECT id, vec FROM kb_chunks WHERE vec IS NOT NULL").all();
        const scored = [];
        for (const row of rows) {
          const v = new Float32Array(row.vec.buffer, row.vec.byteOffset, Math.floor(row.vec.byteLength / 4));
          if (v.length === qv.length) {
            const sim = cosSimilarity(qv, v);
            if (sim >= VEC_MIN_SIM) scored.push({ id: row.id, sim }); // 阈值下不进融合（防无关系强行凑数）
          }
        }
        scored.sort((a, b) => b.sim - a.sim);
        scored.slice(0, k * 3).forEach((r, i) => vecRanked.push({ id: r.id, rank: i }));
      }
    }

    // RRF 融合
    const rrf = new Map();
    const addRoute = (list) => { for (const r of list) rrf.set(r.id, (rrf.get(r.id) || 0) + 1 / (RRF_K + r.rank + 1)); };
    addRoute(ftsRanked); addRoute(likeRanked); addRoute(vecRanked);
    const topIds = [...rrf.entries()].sort((a, b) => b[1] - a[1]).slice(0, k).map((e) => e[0]);
    if (!topIds.length) {
      return `知识库没有命中「${query}」（已索引 ${docCount} 个文档）。没有命中的内容不要编造；可换关键词再试，或向用户说明资料未覆盖。`;
    }
    const placeholders = topIds.map(() => "?").join(",");
    const rows = db.prepare(`SELECT id, doc, title, body FROM kb_chunks WHERE id IN (${placeholders})`).all(...topIds);
    const byId = new Map(rows.map((r) => [r.id, r]));
    const lines = [];
    topIds.forEach((id, i) => {
      const r = byId.get(id);
      if (!r) return;
      const relDoc = path.relative(knowledgeDir(), r.doc) || path.basename(r.doc);
      const excerpt = (r.body || "").slice(0, MAX_EXCERPT);
      lines.push(`[${i + 1}] 【${relDoc} · ${r.title}】\n${excerpt}`);
    });
    const head = [`知识库检索结果（query="${query}"，${ftsRanked.length ? `FTS${ftsRanked.length}条` : ""}${VecLabel(vecRanked)}${likeRanked.length ? `·LIKE${likeRanked.length}条` : ""}，取前 ${lines.length} 条）：`];
    return head.concat(lines).join("\n\n");
  }

  function VecLabel(list) { return list.length ? `·向量${list.length}条` : ""; }

  /** v3.62.0 全量重建（设置页「重建索引」）：清库+清嵌入指纹 → 强制全量重扫重嵌。
   *  唯一事实源=知识库目录文档，库里无独占数据，操作安全幂等；换模型也可用 checkEmbedFingerprint 自动触发。 */
  async function reindexFull() {
    if (!openDb()) return { ready: false };
    db.exec("DELETE FROM kb_chunks; DELETE FROM kb_documents; DELETE FROM kb_fts;");
    db.exec("DELETE FROM kb_meta WHERE key IN ('embed_fp','dim')");
    indexedAt = 0;
    return ensureIndexed({ force: true });
  }

  return {
    ensureIndexed,
    reindexFull,
    searchAndFormat,
    ready: () => Boolean(sqliteOk && db), // 半初始化（连接在而表未建）不算 ready——v3.53.3 发现 C
    stats: () => {
      if (!openDb()) return { ready: false };
      try {
        return {
          ready: true,
          docs: db.prepare("SELECT COUNT(*) c FROM kb_documents").get().c,
          chunks: db.prepare("SELECT COUNT(*) c FROM kb_chunks").get().c,
          vecChunks: db.prepare("SELECT COUNT(*) c FROM kb_chunks WHERE vec IS NOT NULL").get().c,
          dir: knowledgeDir(),
          embedUrl: embedUrl(),   // v3.62.0 设置页状态卡直读
          embedModel: embedModel()
        };
      } catch (error) {
        return { ready: false, error: String(error?.message || error) };
      }
    }
  };
}

module.exports = { createKnowledgeBase, chunkDocument, buildQueries, cosSimilarity };
