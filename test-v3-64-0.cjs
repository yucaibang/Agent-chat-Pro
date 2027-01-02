"use strict";

/**
 * v3.64.0 — 「同模型不同软件」优化线（GPT 六条对照 ACP 落地·两真缺口，综合轮 +0.1）：
 *  ①edit_file 精确替换式编辑（GPT 第 2 条「编辑方式：精确 diff，避免整份重写」）：
 *    - 工具面基础 19 件（write_file 后插入）；本机 toolEditFile + 沙箱 sandboxEditFile（容器内 node）
 *    - 安全语义：old_string 严格一致 + 唯一命中；0 命中拒绝（提示先 read_file 核对）、≥2 命中拒绝
 *      （要求扩上下文使唯一）——两种拒绝都发生在写回前，文件保持原样（无半写态、无丢尾破坏）
 *    - new_string 可为空串=删除该段；行号人话反馈
 *  ②truncateOutput 头尾双保留（GPT 第 3 条「失败反馈：只传关键错误」）：
 *    - 旧形态只保留头部——报错信息（编译/测试/npm error）几乎都在尾部，长输出时 AI 恰好看不到错误
 *    - 新形态：头部 40% 上下文 + 尾部留错误 + 中段一行简注；总长仍在 MAX_OUTPUT_CHARS 预算内
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

let passed = 0;
let failed = 0;
const failures = [];

async function run(name, fn) {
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

const read = (file) => fs.readFileSync(path.resolve(__dirname, file), "utf8");
const cloudTools = require("./src/main/cloud-tools.cjs");
const { toolEditFile, truncateOutput, executeToolCall, toolDefinitions, MAX_OUTPUT_CHARS } = cloudTools;
const cloudToolsSrc = read("src/main/cloud-tools.cjs");
const pkg = JSON.parse(read("package.json"));
const readme = read("README.md");

const WORKDIR = path.join(os.tmpdir(), "acp-v3640-test");

function setup() {
  fs.rmSync(WORKDIR, { recursive: true, force: true });
  fs.mkdirSync(WORKDIR, { recursive: true });
}

function teardown() {
  try { fs.rmSync(WORKDIR, { recursive: true, force: true }); } catch { /* 清理尽力 */ }
}

// ── A 组：edit_file 本机形态真跑 ──

(async () => {
setup();
console.log("── A 组：edit_file 本机形态真跑 ──");

await run("A1 唯一命中替换成功：内容正确 + 返回行号人话", async () => {
  const file = "a1.txt";
  fs.writeFileSync(path.join(WORKDIR, file), "line1\nline2\nold value here\nline4\n");
  const result = await executeToolCall(
    { name: "edit_file", arguments: { path: file, old_string: "old value here", new_string: "new value" } },
    { workdir: WORKDIR }
  );
  assert.strictEqual(fs.readFileSync(path.join(WORKDIR, file), "utf8"), "line1\nline2\nnew value\nline4\n", "替换后内容正确");
  assert.ok(result.includes("第 3 行"), `行号人话（命中第 3 行）：${result}`);
  assert.ok(result.includes("1 处"), "唯一命中说明");
  assert.ok(result.includes("文件其余部分未动"), "未动说明");
});

await run("A2 零命中拒绝：文件保持原样 + 提示 read_file 核对", async () => {
  const file = "a2.txt";
  const original = "alpha\nbeta\ngamma\n";
  fs.writeFileSync(path.join(WORKDIR, file), original);
  await assert.rejects(
    () => executeToolCall(
      { name: "edit_file", arguments: { path: file, old_string: "beta2", new_string: "x" } },
      { workdir: WORKDIR }
    ),
    (error) => {
      assert.ok(error.message.includes("没有找到"), `报错含没有找到：${error.message}`);
      assert.ok(error.message.includes("read_file"), "引导先 read_file 核对");
      assert.ok(error.message.includes("未被修改"), "说明文件未被修改");
      return true;
    }
  );
  assert.strictEqual(fs.readFileSync(path.join(WORKDIR, file), "utf8"), original, "拒绝后文件保持原样");
});

await run("A3 多命中拒绝：歧义报错带次数 + 文件保持原样", async () => {
  const file = "a3.txt";
  const original = "same\nsame\nsame\n";
  fs.writeFileSync(path.join(WORKDIR, file), original);
  await assert.rejects(
    () => executeToolCall(
      { name: "edit_file", arguments: { path: file, old_string: "same", new_string: "x" } },
      { workdir: WORKDIR }
    ),
    (error) => {
      assert.ok(error.message.includes("命中 3 处"), `报错含命中次数：${error.message}`);
      assert.ok(error.message.includes("唯一"), "引导扩上下文使唯一");
      return true;
    }
  );
  assert.strictEqual(fs.readFileSync(path.join(WORKDIR, file), "utf8"), original, "拒绝后文件保持原样");
});

await run("A4 多行 old_string 严格一致替换（含缩进空行）", async () => {
  const file = "a4.txt";
  fs.writeFileSync(path.join(WORKDIR, file), "function f() {\n  const a = 1;\n  return a;\n}\n");
  await executeToolCall(
    { name: "edit_file", arguments: { path: file, old_string: "  const a = 1;\n  return a;", new_string: "  const a = 2;\n  const b = a * 2;\n  return b;" } },
    { workdir: WORKDIR }
  );
  const after = fs.readFileSync(path.join(WORKDIR, file), "utf8");
  assert.ok(after.includes("const a = 2;") && after.includes("const b = a * 2;"), "多行替换内容正确");
  assert.ok(after.startsWith("function f() {") && after.endsWith("}\n"), "前后文未动");
});

await run("A5 new_string 为空串 = 删除该段", async () => {
  const file = "a5.txt";
  fs.writeFileSync(path.join(WORKDIR, file), "keep1\nremove me\nkeep2\n");
  await executeToolCall(
    { name: "edit_file", arguments: { path: file, old_string: "remove me\n", new_string: "" } },
    { workdir: WORKDIR }
  );
  assert.strictEqual(fs.readFileSync(path.join(WORKDIR, file), "utf8"), "keep1\nkeep2\n", "删除该段成功");
});

await run("A6 插入用法：锚点 + 追加内容", async () => {
  const file = "a6.txt";
  fs.writeFileSync(path.join(WORKDIR, file), "start\nend\n");
  await executeToolCall(
    { name: "edit_file", arguments: { path: file, old_string: "end", new_string: "middle\nend" } },
    { workdir: WORKDIR }
  );
  assert.strictEqual(fs.readFileSync(path.join(WORKDIR, file), "utf8"), "start\nmiddle\nend\n", "锚点前插入成功");
});

await run("A7 目标是文件夹 → 人话拒绝（同步 throw）", async () => {
  fs.mkdirSync(path.join(WORKDIR, "a7dir"));
  assert.throws(
    () => toolEditFile({ path: "a7dir", old_string: "x", new_string: "y" }, WORKDIR),
    (error) => {
      assert.ok(error.message.includes("是文件夹"), `报错含是文件夹：${error.message}`);
      return true;
    }
  );
});

await run("A8 参数防御：old_string 缺失/空 与 new_string 缺失（同步 throw）", async () => {
  assert.throws(() => toolEditFile({ path: "x.txt", new_string: "y" }, WORKDIR), /old_string/);
  assert.throws(() => toolEditFile({ path: "x.txt", old_string: "", new_string: "y" }, WORKDIR), /old_string/);
  assert.throws(() => toolEditFile({ path: "x.txt", old_string: "a" }, WORKDIR), /new_string/);
});

await run("A9 workdir 越界路径拒绝（护栏不绕过）", async () => {
  await assert.rejects(
    () => executeToolCall(
      { name: "edit_file", arguments: { path: "../outside.txt", old_string: "x", new_string: "y" } },
      { workdir: WORKDIR }
    ),
    /超出工作目录范围|路径/,
    "越界路径被 resolveInsideWorkdir 拒绝"
  );
});

await run("A10 超 512KB 大文件拒绝（同步 throw）", async () => {
  const file = "a10-big.txt";
  fs.writeFileSync(path.join(WORKDIR, file), Buffer.alloc(600 * 1024, "a"));
  assert.throws(
    () => toolEditFile({ path: file, old_string: "aaaa", new_string: "b" }, WORKDIR),
    (error) => {
      assert.ok(error.message.includes("512KB"), `报错含 512KB：${error.message}`);
      return true;
    }
  );
});

// ── B 组：sandboxEditFile 沙箱形态（假 executor 真跑 executeToolCall 分派） ──

console.log("── B 组：sandboxEditFile 沙箱形态（假 executor） ──");

function sandboxContext(handler) {
  return {
    workdir: WORKDIR,
    sandboxExecutor: {
      enabled: true,
      run: async (payload) => handler(payload)
    }
  };
}

await run("B1 沙箱命中替换：command 形态 + stdin JSON + 成功文案带行号", async () => {
  let captured = null;
  const result = await executeToolCall(
    { name: "edit_file", arguments: { path: "b1.txt", old_string: "old", new_string: "new" } },
    sandboxContext((payload) => {
      captured = payload;
      return { code: 0, stdout: "OK:7", stderr: "" };
    })
  );
  assert.ok(captured, "executor 被调用");
  assert.ok(captured.command.includes("docker exec -i sandbox node -e"), `command 走容器 node：${captured.command}`);
  assert.ok(captured.command.includes("/workspace/b1.txt"), "target 在 /workspace 视角");
  assert.strictEqual(typeof captured.stdin, "string", "stdin 为 JSON 串");
  const sent = JSON.parse(captured.stdin);
  assert.strictEqual(sent.old_string, "old", "old_string 经 stdin JSON 传递");
  assert.strictEqual(sent.new_string, "new", "new_string 经 stdin JSON 传递");
  assert.ok(captured.timeoutMs > 0, "带超时");
  assert.ok(result.includes("第 7 行"), `行号人话：${result}`);
  assert.ok(result.includes("1 处"), "唯一命中说明");
});

await run("B2 容器侧 OLD_NOT_FOUND → 与本机同语义人话", async () => {
  await assert.rejects(
    () => executeToolCall(
      { name: "edit_file", arguments: { path: "b2.txt", old_string: "x", new_string: "y" } },
      sandboxContext(() => ({ code: 3, stdout: "", stderr: "OLD_NOT_FOUND" }))
    ),
    (error) => {
      assert.ok(error.message.includes("没有找到"), `报错含没有找到：${error.message}`);
      assert.ok(error.message.includes("未被修改"), "说明文件未被修改");
      return true;
    }
  );
});

await run("B3 容器侧 OLD_AMBIGUOUS:N → 命中次数人话", async () => {
  await assert.rejects(
    () => executeToolCall(
      { name: "edit_file", arguments: { path: "b3.txt", old_string: "x", new_string: "y" } },
      sandboxContext(() => ({ code: 4, stdout: "", stderr: "OLD_AMBIGUOUS:3" }))
    ),
    (error) => {
      assert.ok(error.message.includes("命中 3 处"), `报错含次数：${error.message}`);
      return true;
    }
  );
});

await run("B4 容器侧 TOO_BIG / IS_DIR → 512KB 与文件夹人话", async () => {
  await assert.rejects(
    () => executeToolCall(
      { name: "edit_file", arguments: { path: "big.txt", old_string: "x", new_string: "y" } },
      sandboxContext(() => ({ code: 5, stdout: "", stderr: "TOO_BIG" }))
    ),
    /512KB/
  );
  await assert.rejects(
    () => executeToolCall(
      { name: "edit_file", arguments: { path: "dir/", old_string: "x", new_string: "y" } },
      sandboxContext(() => ({ code: 7, stdout: "", stderr: "IS_DIR" }))
    ),
    /是文件夹/
  );
});

await run("B5 容器侧执行器抛错（SSH 断连）→ 沙箱编辑失败人话", async () => {
  await assert.rejects(
    () => executeToolCall(
      { name: "edit_file", arguments: { path: "b5.txt", old_string: "x", new_string: "y" } },
      sandboxContext(() => { throw new Error("SSH connection lost"); })
    ),
    (error) => {
      assert.ok(error.message.includes("沙箱编辑失败"), `报错含沙箱编辑失败：${error.message}`);
      assert.ok(error.message.includes("SSH connection lost"), "保留底层原因");
      return true;
    }
  );
});

// ── C 组：truncateOutput 头尾双保留 ──

console.log("── C 组：truncateOutput 头尾双保留 ──");

await run("C1 短文本透传（≤MAX 原样返回）", async () => {
  assert.strictEqual(truncateOutput("abc"), "abc");
  const justMax = "x".repeat(MAX_OUTPUT_CHARS);
  assert.strictEqual(truncateOutput(justMax), justMax, "恰等于 MAX 不截断");
});

await run("C2 长输出：头部在 + 尾部在 + 中段简注 + 总长不超预算", async () => {
  const long = Array.from({ length: 10000 }, (_, i) => `line-${i}`).join("\n");
  const result = truncateOutput(long);
  assert.ok(result.startsWith(long.slice(0, 20)), "头部保留");
  assert.ok(result.endsWith(long.slice(-20)), "尾部保留");
  assert.ok(result.includes("中间省略"), "中段省略注记");
  assert.ok(result.includes(`输出共 ${long.length} 字符`), `注记含总长（第二行）：${result.split("\n")[1]}`);
  assert.ok(result.length <= MAX_OUTPUT_CHARS, `总长 ${result.length} ≤ ${MAX_OUTPUT_CHARS}`);
});

await run("C3 核心验收点：错误行在尾部时长输出仍可见", async () => {
  const body = Array.from({ length: 2000 }, (_, i) => `ok line ${i}`).join("\n");
  const long = `${body}\nnpm error code ELIFECYCLE\nnpm error command failed\nexit 1\n`;
  const result = truncateOutput(long);
  assert.ok(result.includes("npm error code ELIFECYCLE"), "尾部错误行在截断输出中可见");
  assert.ok(result.includes("npm error command failed"), "错误行上下文保留");
  assert.ok(result.includes("ok line 0"), "头部上下文保留");
});

// ── D 组：接线锚 ──

console.log("── D 组：接线锚 ──");

await run("D1 工具面含 edit_file 且 description 带安全语义与纪律", async () => {
  const def = toolDefinitions(true).find((tool) => tool.function.name === "edit_file");
  assert.ok(def, "edit_file 在工具面（allowCommand=true）");
  assert.ok(toolDefinitions(false).some((tool) => tool.function.name === "edit_file"), "与 run_command 无关：false 也在场");
  const desc = def.function.description;
  assert.ok(desc.includes("精确替换"), "description 说明精确替换");
  assert.ok(desc.includes("唯一"), "description 强调唯一命中");
  assert.ok(desc.includes("512KB"), "description 说明大小边界");
  assert.ok(desc.includes("局部改动首选") && desc.includes("整份重写"), "description 引导局部改动优先、避免整份重写");
  const required = def.function.parameters.required;
  assert.ok(required.includes("old_string") && required.includes("new_string") && required.includes("path"), "三参数必填");
});

await run("D2 write_file description 引导局部改动优先 edit_file", async () => {
  const def = toolDefinitions(true).find((tool) => tool.function.name === "write_file");
  assert.ok(def.function.description.includes("edit_file"), `write_file 引导局改用 edit_file：${def.function.description}`);
});

await run("D3 执行分派两形态 case 在场（本机 + 沙箱）", async () => {
  assert.ok(cloudToolsSrc.includes('case "edit_file": return sandboxEditFile(executor, args);'), "沙箱 case");
  assert.ok(cloudToolsSrc.includes('case "edit_file": return toolEditFile(args, workdir);'), "本机 case");
});

await run("D4 导出面含 toolEditFile 与 truncateOutput", async () => {
  assert.strictEqual(typeof cloudTools.toolEditFile, "function");
  assert.strictEqual(typeof cloudTools.truncateOutput, "function");
});

// ── E 组：版本烙点 ──

console.log("── E 组：版本烙点 ──");

await run("E1 版本 3.64.0", async () => {
  assert.strictEqual(pkg.version, "3.64.0");
});

await run("E2 README 版本徽章 3.64.0", async () => {
  assert.ok(readme.includes("version-3.64.0-blue"), "README badge 同步");
});

// ── 汇总 ──

console.log(`\n结果：${passed} 通过 / ${failed} 失败（共 ${passed + failed} 项）`);
if (failures.length) {
  console.log("失败清单：");
  for (const item of failures) console.log(`  - ${item}`);
  process.exit(1);
}
})();
