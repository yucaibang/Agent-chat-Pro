"use strict";

/**
 * Agent Chat Pro fallback loader 桥模板（v3.12.0）
 *
 * 独立模块（无副作用、可被测试 require）——build-pipeline.cjs step2 生成各 .cjs 的 loader 桥用。
 *
 * fallbackLoaderTemplate（有 .jsc）：
 *   同平台：require("./x.jsc") 成功 → 字节码直接生效。
 *   跨平台：.jsc 抛 cachedDataRejected → isCachedDataError 放行 → 解密 "./x.enc" 执行。
 *   其他错误（真 bug / MODULE_NOT_FOUND，如 .jsc 被删）原样抛出——防篡改从严，不静默降级。
 *
 * encOnlyLoaderTemplate（仅 .enc）：.jsc 编译失败/逃生门时的纯降级形态。
 */

/**
 * v3.50.1 修复（装机启动即炸实录）：bytecode-fallback.cjs 在 src/main/ 根，而 BYTECODE_FILES
 * 扩面后子目录模块（modes/network/adapters/modules/...）的 loader 桥落在各自目录——旧模板写死
 * `require("./bytecode-fallback.cjs")` 会解析到子目录内 → MODULE_NOT_FOUND 启动即炸
 * （报错栈实锤：mode-params.cjs / ssh.cjs，Cannot find module './bytecode-fallback.cjs'）。
 * 修复=第二参 fallbackRef 由 build-pipeline 构建期按模块目录深度算相对路径传入
 * （根文件="./bytecode-fallback.cjs"，modes/ 下="../bytecode-fallback.cjs"，以此类推）。
 * 缺省保持 "./bytecode-fallback.cjs" 向后兼容（test-bytecode-fallback.cjs 单参调用形态）。
 */
function fallbackLoaderTemplate(cjsBasename, fallbackRef = "./bytecode-fallback.cjs") {
  const jscRef = `./${cjsBasename.replace(/\.cjs$/, ".jsc")}`;
  const encRef = `./${cjsBasename.replace(/\.cjs$/, ".enc")}`;
  return [
    `"use strict";`,
    `try {`,
    `  require("bytenode");`,
    `  module.exports = require("${jscRef}");`,
    `} catch (__e) {`,
    `  const __fb = require("${fallbackRef}");`,
    `  if (!__fb.isCachedDataError(__e)) throw __e;`,
    `  module.exports = __fb.executeFallback(__filename, "${encRef}");`,
    `}`,
    ``,
  ].join("\n");
}

function encOnlyLoaderTemplate(cjsBasename, fallbackRef = "./bytecode-fallback.cjs") {
  const encRef = `./${cjsBasename.replace(/\.cjs$/, ".enc")}`;
  return [
    `"use strict";`,
    `module.exports = require("${fallbackRef}").executeFallback(__filename, "${encRef}");`,
    ``,
  ].join("\n");
}

module.exports = { fallbackLoaderTemplate, encOnlyLoaderTemplate };