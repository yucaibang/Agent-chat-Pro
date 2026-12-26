"use strict";

/**
 * v3.54.0 工具审批执行层（用户令 2026-12-19「真正做到高危审批/按需审批」）。
 *
 * 背景：v3.25.1 模式体系重写（用户拍板 2026-10-24）已把三内置工作模式重定位为审批语义
 * （automatic=完全权限 / regular=高危审批 / eco=按需审批），但执行层从未落地——executeToolCall
 * 只查 allowCommand/desktopControlEnabled 两个设置开关，workModeId 从未参与执行决策，
 * 审批语义只随 system prompt 注入（AI「知道」却无闸）。本模块补上缺的执行端：
 *   - classifyCommand：run_command 命令文本危险分类（delete > system > dangerous > none）
 *   - memoryAllows / recordFromChoice：审批记忆名单（精确命令 / 删除类首词 / 大类），持久落盘
 *   - buildOptions：审批选项集（用户拍板文案，三类记忆选项按需出现）
 *   - loadMemory / saveMemory：userData/tool-approval-memory.json 读写（损坏自愈重写）
 *
 * 决策矩阵（cloudApprovalGate 落在 main.cjs，本模块提供纯函数面供其消费与单测）：
 *   automatic → 一律放行（不读记忆不分类）
 *   regular   → 记忆命中放行；分类 none 放行；其余拦截送审
 *   eco       → 记忆命中放行；其余一律送审（每条命令都要审批）
 *   拒绝语义  → 不 throw（防断工具循环），返回「未获得执行权限」让模型自行改道
 *
 * 边界（与 mode-defaults 注释一致）：SSH/本机 CLI 链硬编码 bypassPermissions（无交互通道）
 * 不注入 approvalGate；desktop_control 写类动作维持 desktop-agent 内 consent 弹窗闸（不双弹）；
 * 桥面 12 件无 run_command（桥端 AI 命令走原生 Bash）。
 */

const fs = require("fs");
const path = require("path");

/** 审批记忆文件名（userData 下） */
const MEMORY_FILENAME = "tool-approval-memory.json";

/** 审批无响应超时（主进程嵌卡通道用；超时=拒绝，防 AI 永挂） */
const APPROVAL_TIMEOUT_MS = 120000;

/**
 * 危险词表（首词/整段启发式双判，Windows cmd/PowerShell 与 POSIX 双覆盖）。
 * 设计取舍：词表=粗筛+记忆名单+终审弹窗三道防线，宁可误拦不可漏拦（误拦用户可一键放行+记忆）。
 */
const DELETE_TOKENS = new Set([
  // POSIX 删除
  "rm", "rmdir", "unlink", "shred", "wipefs", "mkfs", "mkfs.ext2", "mkfs.ext3", "mkfs.ext4",
  "mkfs.ntfs", "mkfs.vfat", "mkswap", "mdadm",
  // Windows cmd 删除（del/erase/rd/rdel 等）
  "del", "erase", "rd", "rmdir", "format", "cipher", "vssadmin", "bdehdcfg", "robocopy-mirror-hazard"
]);
/** PowerShell Remove-Item 别名族（v3.54.5 补判：首词命中即按 delete 级——无旗标单文件删除同样送审，宁可误拦不可漏拦） */
const DELETE_POWERSHELL_TOKENS = new Set(["remove-item", "ri", "del", "erase", "rd", "rm", "rm-dir", "remove-wmobject"]);
/** 系统修改类首词（注册表/服务/引导/账户/系统目录写入） */
const SYSTEM_TOKENS = new Set([
  "reg", "regini", "regedit", "regedit32", "sc", "netsvc", "netsh", "bcdedit", "bootcfg", "wevtutil",
  "schtasks", "setx", "wmic", "taskkill", "shutdown", "logoff", "tsdiscon", "psshutdown",
  "dism", "sfc", "takeown", "icacls", "attrib", "secedit", "auditpol", "srvutil",
  "systemctl", "service", "update-rc.d", "crontab", "useradd", "userdel", "usermod", "groupadd",
  "net", "netlocalgroup", "adduser", "deluser", "passwd", "visudo",
  "msiexec", "wusa", "pkgmgr", "pnputil", "install-windowsfeature", "set-service", "new-service",
  "restart-service", "stop-service", "disable-computerrestore", "enable-computerrestore",
  "set-itemproperty", "new-itemproperty", "remove-itemproperty", "new-service", "register-scheduledtask", "unregister-scheduledtask"
]);
/** 高危指令词表（提权/混淆远程执行/权限放开/磁盘底层写；v3.54.5 起首词接线生效——修复「定义未接线」死代码缺陷） */
const DANGEROUS_TOKENS = new Set([
  // 提权
  "sudo", "su", "doas", "runas", "psexec", "gsudo", "elevate",
  // 混淆/远程执行
  "invoke-expression", "iex", "mshta", "rundll32", "regsvr32", "certutil", "bitsadmin",
  // 权限放开
  "chmod", "chown", "icacls-grant-all", "attrib-hidesys",
  // 磁盘/内核底层写
  "dd", "diskpart", "hdparm", "smartctl-w"
]);

/** 系统目录写入判定（> / >> / tee / New-Item 落系统路径即按 system 级） */
const SYSTEM_PATH_WRITE_RE = /(?:>|>>|\btee\s|\bnew-item\s|\bout-file\s|\bset-content\s|\badd-content\s)[^\n]*(?:c:\\+windows|c:\\+program files|c:\\+programdata|\/etc\/|\/usr\/|\/bin\/|\/sbin\/|\/boot\/|\/lib\/|\/lib64\/)/i;
/** 远程执行管道（curl/wget/iwr 接 bash/sh/pwsh 即 dangerous 级），无论首词 */
const REMOTE_EXEC_RE = /\b(?:curl|wget|invoke-webrequest|iwr|invoke-restmethod)\b[^|&\n]*\|\s*(?:sudo\s+)?(?:ba|z)?sh\b|\|\s*pwsh\b|\|\s*powershell\b/i;
/** PowerShell 注册表写（HKLM\SYSTEM 等） */
const PS_REGISTRY_WRITE_RE = /\b(?:set-itemproperty|new-itemproperty|remove-itemproperty|remove-item|new-item)\b[^\n]*\b(?:hklm|hkcu)\\+(?:system|software\\+microsoft\\+windows\\+currentversion|software\\+policies)/i;
/** Set-ItemProperty/Remove-Item 等对系统路径（等价 SYSTEM_PATH_WRITE_RE 的 cmdlet 变体已并入上两行） */

/**
 * 危险分类。输入=run_command 的 command 字符串，输出={risk, label, head}。
 * 判定优先级 delete > system > dangerous > none（删除最重的先中即止）。
 * 多命令链（&& || ; | ）全段扫描：任意一段命中即按该段级别归类。
 */
function classifyCommand(command) {
  const raw = String(command || "");
  const cmd = raw.toLowerCase().replace(/["'`]/g, " ").replace(/\\\s*\n/g, " ");
  const segments = cmd.split(/[&|;()]+/).map((s) => s.trim()).filter(Boolean);
  const heads = segments
    .map((seg) => seg.split(/\s+/).filter((t) => t && !t.startsWith("-"))[0] || "")
    .map((t) => t.replace(/\.exe$/, "").replace(/^\.?\//, ""))
    .filter(Boolean);

  let found = null;
  const hit = (risk, label, token) => { if (!found) found = { risk, label, token: String(token || "") }; };

  for (const seg of segments) {
    const segHeads = seg.split(/\s+/).filter(Boolean).map((t) => t.replace(/\.exe$/, "").replace(/^\.?\//, ""));
    const head = segHeads[0] || "";
    // ── delete 级 ──
    if (DELETE_TOKENS.has(head)) hit("delete", "永久删除类命令", head);
    else if (DELETE_POWERSHELL_TOKENS.has(head)) hit("delete", "永久删除类命令", head); // v3.54.5 补判：无旗标单文件删除也送审（rm/del 同权）
    else if (head === "rm" || head === "del") hit("delete", "永久删除类命令", head);
    else if (/^dd\b/.test(head) && /of=\/dev\/|of=c:\\|of=\/disk|of=\\\.\\physicaldrive/.test(seg)) hit("delete", "永久删除类命令", head);
    else if (head === "vssadmin" && seg.includes("delete")) hit("delete", "永久删除类命令", head);
    else if (head === "diskpart") hit("delete", "永久删除类命令", head);
    else if (head === "format" || head === "format-volume") hit("delete", "永久删除类命令", head);
    else if (head === "cipher" && seg.includes("/w")) hit("delete", "永久删除类命令", head);
    // ── system 级 ──
    else if (SYSTEM_TOKENS.has(head)) hit("system", "修改系统文件/设置类命令", head);
    else if (PS_REGISTRY_WRITE_RE.test(seg)) hit("system", "修改系统文件/设置类命令", head);
    else if (head === "wmic" && /(delete|terminate|call\s+win32_process)/.test(seg)) hit("system", "修改系统文件/设置类命令", head);
    // ── dangerous 级（v3.54.5 词表接线：DANGEROUS_TOKENS 首词命中即高危——提权族/混淆远程执行族/
    //    rundll32/regsvr32/certutil/bitsadmin 等；icacls/attrib 在 SYSTEM_TOKENS 更早已按 system 命中，
    //    dd 在 of= 特征命中时更早已按 delete 命中，两表交叉取更早更重的判定）──
    else if (DANGEROUS_TOKENS.has(head)) hit("dangerous", "高危指令（远程执行/提权类）", head);
  }
  // 系统路径写入 / 远程执行（首词不管是谁，整段扫描）
  if (!found) {
    if (SYSTEM_PATH_WRITE_RE.test(cmd)) hit("system", "修改系统文件/设置类命令", "写系统路径");
    else if (REMOTE_EXEC_RE.test(cmd)) hit("dangerous", "高危指令（远程执行/提权类）", "远程执行");
    else if (segments.some((seg) => /^(sudo|su|doas|runas|psexec)\b/.test(seg))) hit("dangerous", "高危指令（远程执行/提权类）", (segments.find((seg) => /^(sudo|su|doas|runas|psexec)\b/.test(seg)) || "").split(/\s+/)[0]);
    else if (segments.some((seg) => /\b(invoke-expression|iex)\b/.test(seg) || /\b(powershell|pwsh)\b[^\n]*(\s-e\s|\s-enc\s|-encodedcommand)/.test(seg))) hit("dangerous", "高危指令（远程执行/提权类）", "混淆执行");
    else if (segments.some((seg) => /^\s*(chmod|chown)\b.*\b777\b/.test(seg))) hit("dangerous", "高危指令（远程执行/提权类）", "chmod 777");
  }
  if (found) return found;
  return { risk: "none", label: "", token: "" };
}

/**
 * 审批选项集（用户拍板文案 2026-12-19，三类记忆选项按需出现）。
 * risk=delete → 选项含「以后不再提示此类删除命令」；system/dangerous → 含「后续不再提醒这类命令」；
 * 所有情形第一个选项=记住这条精确命令。固定收尾「是的」（仅本次）与「不」（拒绝）。
 */
function buildOptions(risk) {
  const options = [
    { label: "是的，并且以后不再提示该命令的审批。", scope: "command" }
  ];
  if (risk === "delete") {
    options.push({ label: "是的，以后不再提示此类删除命令的审批。", scope: "delete-token" });
  } else if (risk === "system" || risk === "dangerous") {
    options.push({ label: "是的，后续不再提醒这类命令。", scope: "category" });
  }
  options.push({ label: "是的", scope: "none" });
  options.push({ label: "不", scope: "deny" });
  return options;
}

/** 空白名单 */
function emptyMemory() {
  return { commands: [], tokens: [], categories: [], updatedAt: 0 };
}

/**
 * 记忆命中判定（放行面）。item={command, risk, head}：
 *  - command：规范化命令全串在 commands 精确匹配
 *  - risk：当前分类 id 命中已放行大类（none 恒不命中）
 *  - head：本命令段首词命中已放行删除类首词
 */
function memoryAllows(memory, item) {
  const mem = memory || emptyMemory();
  const norm = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
  const command = norm(item && item.command);
  if (command && Array.isArray(mem.commands) && mem.commands.some((c) => norm(c) === command)) return true;
  const risk = String((item && item.risk) || "");
  if (risk && risk !== "none" && Array.isArray(mem.categories) && mem.categories.includes(risk)) return true;
  const head = String((item && item.head) || "").toLowerCase();
  if (head && Array.isArray(mem.tokens) && mem.tokens.includes(head)) return true;
  return false;
}

/**
 * 按用户选择记录名单。choice.scope 由 buildOptions 的选项给出：
 *  - command：记住精确命令（去重截断 1000 条）
 *  - delete-token：记住本命令段首词（仅 delete/risk 类有意义）
 *  - category：记住大类 id（delete/system/dangerous）
 *  - none / deny：不记
 */
function recordFromChoice(memory, command, classified, choice) {
  const mem = memory || emptyMemory();
  mem.commands = Array.isArray(mem.commands) ? mem.commands : [];
  mem.tokens = Array.isArray(mem.tokens) ? mem.tokens : [];
  mem.categories = Array.isArray(mem.categories) ? mem.categories : [];
  const scope = choice && choice.scope;
  const normCommand = String(command || "").toLowerCase().replace(/\s+/g, " ").trim();
  if (scope === "command" && normCommand && !mem.commands.includes(normCommand)) {
    mem.commands.push(normCommand);
    if (mem.commands.length > 1000) mem.commands.splice(0, mem.commands.length - 1000);
  }
  if (scope === "delete-token") {
    const head = String((classified && classified.head) || "").toLowerCase();
    if (head && !mem.tokens.includes(head)) mem.tokens.push(head);
  }
  if (scope === "category" && classified && classified.risk && classified.risk !== "none") {
    if (!mem.categories.includes(classified.risk)) mem.categories.push(classified.risk);
  }
  mem.updatedAt = Date.now();
  return mem;
}

/** 读取记忆名单（缺失/损坏 → 空白名单并尝试自愈重写） */
function loadMemory(dir) {
  const target = path.join(String(dir || "."), MEMORY_FILENAME);
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(target, "utf8")); } catch { raw = null; }
  if (!raw || typeof raw !== "object") {
    const fresh = emptyMemory();
    try { saveMemory(dir, fresh); } catch { /* 目录不可写则仅内存态 */ }
    return fresh;
  }
  return {
    commands: Array.isArray(raw.commands) ? raw.commands.map(String).filter(Boolean) : [],
    tokens: Array.isArray(raw.tokens) ? raw.tokens.map(String).filter(Boolean) : [],
    categories: Array.isArray(raw.categories) ? raw.categories.filter((c) => ["delete", "system", "dangerous"].includes(c)) : [],
    updatedAt: Number(raw.updatedAt || 0)
  };
}

/** 落盘记忆名单 */
function saveMemory(dir, memory) {
  const target = path.join(String(dir || "."), MEMORY_FILENAME);
  fs.mkdirSync(String(dir || "."), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(memory, null, 2) + "\n", "utf8");
  return target;
}

module.exports = {
  MEMORY_FILENAME,
  APPROVAL_TIMEOUT_MS,
  classifyCommand,
  buildOptions,
  emptyMemory,
  memoryAllows,
  recordFromChoice,
  loadMemory,
  saveMemory
};
