"use strict";

const elements = {
  dialog: document.querySelector("#settings-dialog"),
  form: document.querySelector("#settings-form"),
  status: document.querySelector("#settings-status"),
  messages: document.querySelector("#messages"),
  empty: document.querySelector("#empty-state"),
  prompt: document.querySelector("#prompt"),
  filePicker: document.querySelector("#file-picker"),
  attachmentList: document.querySelector("#attachment-list"),
  conversationList: document.querySelector("#conversation-list"),
  conversationSearch: document.querySelector("#conversation-search"),
  historyCount: document.querySelector("#history-count"),
  composer: document.querySelector("#composer"),
  send: document.querySelector("#send"),
  // v3.54.3（用户令）：「⚡ 完全权限」=工作模式快捷按钮（#composer-mode-trigger）整块删除——
  // 三档模式切换唯一入口收敛为「🛡 权限」菜单（v3.54.0 起功能已覆盖）；elements 表三行随 HTML 同步下线

  stateText: document.querySelector("#state-text"),
  stateDot: document.querySelector("#state-dot"),
  // 阉割版 Bridge Edition：云端AI 放行队列（composer 上方浮层卡片）
  bridgeQueue: document.querySelector("#bridge-queue")
};

let sessionId = "";
let activeId = "";
let conversationId = "";
// v3.41.0 任务完成系统通知：当前显示会话标题（loadConversation/refreshConversationList 单点维护），
// 供通知标题使用；发送时另做快照防「切走后收尾标错会话名」
let conversationTitle = "";
let attachments = [];
let conversationCache = [];
let automaticTools = false;
let currentConnectionMode = "ssh";
let currentLocalEngine = "claude";  // 本机模式引擎（v3.13.0）：claude / atomcode / custom

// ── v3.56.0（UI②+⑩）：统一线性 SVG 图标系统——功能按钮的表情符号（🎤🧩🛡✂⚙️🔄🔍⚡＋）替换为
// 与既有 .send-icon 同源的 stroke 线性图标（fill:none/stroke:currentColor/1.5px/round caps/joins，
// viewBox 0 0 16 16）。index.html 静态按钮内嵌同一份路径（本表为 JS 动态恢复文案的唯一来源，
// 两处形状逐字节同步——改图标必须两处同改）。消息正文里的语义 emoji（⚠️✅ 等）不在此列，保持原样。
const LINEAR_ICON_BODY = {
  mic: '<rect x="6" y="1.8" width="4" height="7.5" rx="2"/><path d="M3.8 6.8a4.2 4.2 0 0 0 8.4 0"/><path d="M8 11v2.7"/><path d="M5.6 13.7h4.8"/>',
  plus: '<path d="M8 3.2v9.6"/><path d="M3.2 8h9.6"/>',
  puzzle: '<rect x="2.2" y="9.2" width="5" height="4.4" rx="1.1"/><rect x="8.8" y="9.2" width="5" height="4.4" rx="1.1"/><rect x="5.5" y="2.4" width="5" height="4.4" rx="1.1"/>',
  shield: '<path d="M8 1.8l5 2v3.9c0 3.3-2.1 5.5-5 6.5-2.9-1-5-3.2-5-6.5V3.8z"/>',
  scissors: '<circle cx="4.6" cy="3.9" r="1.8"/><circle cx="4.6" cy="12.1" r="1.8"/><path d="M6.1 5.3 13 12.2"/><path d="M6.1 10.7 13 3.8"/>',
  sliders: '<path d="M2.5 4.6h11"/><path d="M2.5 8h11"/><path d="M2.5 11.4h11"/><circle cx="6" cy="4.6" r="1.4"/><circle cx="10" cy="8" r="1.4"/><circle cx="5.2" cy="11.4" r="1.4"/>',
  chatplus: '<path d="M2.5 5.2A2.7 2.7 0 0 1 5.2 2.5h5.6a2.7 2.7 0 0 1 2.7 2.7v3.6a2.7 2.7 0 0 1-2.7 2.7H8.3L5.1 13.8v-2.3A2.7 2.7 0 0 1 2.5 8.8Z"/><path d="M8 5.4v3.6"/><path d="M6.2 7.2h3.6"/>',
  panel: '<rect x="2" y="2.5" width="12" height="11" rx="2"/><path d="M6 2.5v11"/>',
  clock: '<circle cx="8" cy="8" r="5.8"/><path d="M8 4.6V8l2.4 1.5"/>',
  search: '<circle cx="7" cy="7" r="4.4"/><path d="M10.2 10.2 13.6 13.6"/>',
  searchcheck: '<circle cx="7" cy="7" r="4.4"/><path d="M10.2 10.2 13.6 13.6"/><path d="M5.2 7.1l1.2 1.2 2.2-2.4"/>',
  refresh: '<path d="M13.2 8a5.2 5.2 0 1 1-1.6-3.75"/><path d="M13.4 1.8v3h-3"/>',
  archive: '<rect x="2" y="2.5" width="12" height="3.4" rx="1"/><path d="M3.2 5.9v6.6a1.6 1.6 0 0 0 1.6 1.6h6.4a1.6 1.6 0 0 0 1.6-1.6V5.9"/><path d="M6.5 9.4h3"/>',
  bolt: '<path d="M8.8 1.5 3.5 9h3.4l-.7 5.5L11.5 7H8.1Z"/>'
};

/** 线性图标内联 SVG（动态恢复按钮文案用；与 index.html 静态内嵌同源） */
function iconSvg(name, size = 14) {
  return `<svg class="lini" viewBox="0 0 16 16" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${LINEAR_ICON_BODY[name] || ""}</svg>`;
}

/** 按钮「图标+文字」统一恢复点（innerHTML；textContent 恢复会抹掉内嵌图标，全走本函数） */
function setButtonIconLabel(button, iconName, text, size = 14) {
  if (!button) return;
  button.innerHTML = `${iconSvg(iconName, size)}<span>${text}</span>`;
}

/** 本机引擎显示名（不含"本机"前缀） */
function localEngineLabel() {
  if (currentConnectionMode !== "local") return "Claude";
  return currentLocalEngine === "atomcode" ? "AtomCode" : currentLocalEngine === "custom" ? "自定义命令" : "Claude";
}
let hasCloudApiKey = false;
let brandConfig = null;     // 云端品牌配置
let brandVerified = false;  // 是否通过云端验证
const messages = new Map();
let streamingConversationId = "";  // 进行中任务所属对话（v3.15.0：切走后后台继续，切回无缝衔接）
// v3.15.6：输入框草稿按对话隔离——切走时保存（文本+附件），进入时恢复，新对话干净待发送
const composerDrafts = new Map();  // conversationId → { text, attachments }
let streamingConnectionMode = "";  // 进行中任务发起时的连接模式（状态条文案用）

// ── 产品形态门控（阉割版 Bridge Edition）：getEdition IPC 返回，默认主版全开 ──
let editionState = {
  edition: "main",
  productName: "Agent Chat Pro",
  gates: { deviceLink: true, printLink: true, localEngines: true, easterEgg: true, agentBridge: false, cloudChat: true, cacheClean: true, signalLights: true }
};

/* ── v3.58.0 观感线（群友建议「拿 svg 矢量图会好很多」）：A 类结构图标 emoji→内联线性 SVG ──
 * 承 v3.56.0 lini 体系：16 视窗 / stroke 1.5 / 圆角笔端 / currentColor，单色描边随文字变色；
 * 图标作为字符串打进页面=零网络请求（Hecker 的性能顾虑只适用于外部 svg 文件请求，内联方案不适用）。
 * 只收结构图标（模式徽章/菜单/思考区/附件 chip/+号菜单/快捷面板段标/更新按钮/品牌徽章）；
 * 状态符号（✅⚠ℹ❌⏱⬇ 状态行）与文案/日志/注释里的 emoji 不在本轮边界。 */
const UI_ICON_PATHS = {
  "mode-ssh": '<rect x="2.2" y="2.6" width="11.6" height="8.2" rx="1.5"/><path d="M8 10.8v2.6"/><path d="M5.6 13.4h4.8"/>',
  "mode-cloud": '<path d="M11.67 12.67H6a4.67 4.67 0 1 1 4.47-6h1.19a3 3 0 1 1 0 6Z"/>',
  "mode-local": '<rect x="2.4" y="3" width="11.2" height="7.6" rx="1.4"/><path d="M1.6 13h12.8"/>',
  robot: '<path d="M8 5.3V2.7H5.3"/><rect x="2.7" y="5.3" width="10.6" height="8" rx="1.4"/><path d="M1.3 9.3h1.4"/><path d="M13.3 9.3h1.4"/><path d="M10 8.7v1.3"/><path d="M6 8.7V10"/>',
  think: '<path d="m8 2-1.27 3.87a1.33 1.33 0 0 1-.85.85L2 8l3.87 1.27a1.33 1.33 0 0 1 .85.85L8 14l1.27-3.87a1.33 1.33 0 0 1 .85-.85L14 8l-3.87-1.27a1.33 1.33 0 0 1-.85-.85L8 2Z"/>',
  attach: '<path d="M10.7 4.3 5.3 9.7a2.2 2.2 0 0 0 3.1 3.1l5-5a3.3 3.3 0 0 0-4.7-4.7L3.9 7.9a4.4 4.4 0 0 0 6.2 6.2l4.6-4.6"/>',
  archive: '<rect x="1.8" y="2.4" width="12.4" height="3.2" rx=".9"/><path d="M3 5.6v6.8a1.4 1.4 0 0 0 1.4 1.4h7.2a1.4 1.4 0 0 0 1.4-1.4V5.6"/><path d="M6.4 8.6h3.2"/>',
  pin: '<path d="M8 10.6H4.9l1.5-2.2V5h3.2v3.4l1.5 2.2Z"/><path d="M8 10.6v3.4"/>',
  bolt: '<path d="M8.8 1.5 3.5 9h3.4l-.7 5.5L11.5 7H8.1Z"/>',
  skill: '<rect x="2.2" y="9.2" width="5" height="4.4" rx="1.1"/><rect x="8.8" y="9.2" width="5" height="4.4" rx="1.1"/><rect x="5.5" y="2.4" width="5" height="4.4" rx="1.1"/>',
  resume: '<path d="M6 9.33 2.67 6 6 2.67"/><path d="M13.33 13.33V8.67A2.67 2.67 0 0 0 10.67 6H2.67"/>',
  install: '<path d="M14 10.3v2.2a1.4 1.4 0 0 1-1.4 1.4H3.4A1.4 1.4 0 0 1 2 12.5v-2.2"/><path d="m5 7.3 3 3 3-3"/><path d="M8 10.3v-8"/>',
  timer: '<circle cx="8" cy="8" r="5.8"/><path d="M8 4.6V8l2.4 1.5"/>',
  pencil: '<path d="m10.3 2.6 3.1 3.1-8.6 8.6-3.4.3.3-3.4 8.6-8.6Z"/>'
};

/** v3.58.0：内联线性 SVG 图标 helper（跟随文字色；textContent 不可渲染 SVG，凡 svg 一律挂 innerHTML） */
function uiIcon(name, size = 14) {
  return `<svg class="lini" viewBox="0 0 16 16" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${UI_ICON_PATHS[name] || ""}</svg>`;
}

/** v3.58.0：icon + 文字 的按钮/标签结构（svg 走 span.innerHTML，文字保持 textNode——用户数据不进 innerHTML） */
function appendLabeledIcon(element, iconName, text, size = 14) {
  const icon = document.createElement("span");
  icon.className = "lini-hold";
  icon.innerHTML = uiIcon(iconName, size);
  element.append(icon, document.createTextNode(text));
  return element;
}

// v3.15.0 功能2：历史列表模式图标（对话的 lastConnectionMode → 标题后徽标；v3.58.0 emoji→内联 SVG）
const CONVERSATION_MODE_ICONS = { ssh: "mode-ssh", cloud: "mode-cloud", local: "mode-local" };
const CONVERSATION_MODE_LABELS = { ssh: "SSH 远程", cloud: "云端 AI", local: "本机" };

// ── v3.35.6 工作区切换器（多 AI 对话（工作）· UI 重构需求）──
// 数据强隔离：single=一对一专攻（存量对话/缺省）/ team=多个高效合作。
// 会话列表按工作区物理过滤 + loadConversation 工作区入参校验，严禁串台。
const WORKSPACES = [
  { id: "single", name: "Agent Chat Pro", desc: "一对一专攻" },
  { id: "team", name: "Agents Chat Pro", desc: "多个高效合作" }
];
const WORKSPACE_TEAM_NAME = "Agents Chat Pro";
const normalizeWorkspace = (value) => (value === "team" ? "team" : "single");
let currentWorkspace = "";
let workspaceDropdownOpen = false;

// ── Token 计数器 ──
let conversationTokens = 0;  // 当前对话累计 token 数
let streamingTokens = 0;    // 当前流式响应估算的 token 数
let confirmedTokens = 0;    // 当前流式响应已确认的 token 数（来自 usage 事件）
let hasProxyPassword = false;  // 是否已保存代理密码

// ── 上下文进度条（v3.10.0）──
let contextTokens = 0;      // 当前上下文占用（input + cache 写入 + cache 读取）
let contextLimit = 0;       // 当前模型上下文窗口上限
let compactingNow = false;  // 是否正在压缩（禁用压缩按钮）
// v3.47.0 Bug①压缩终态幂等：同一轮压缩的终态文案最多弹一遍（事件流与按钮 IPC 双通道先到者定案，
// 后到者静默）——防止「压缩完成」弹完几秒后被 catch 线的「未完成/失败」覆盖。
let compactPromptSettled = false;

// ── 外观设置状态 ──
let appearanceSettings = {
  frostedGlass: false,
  frostedBlur: 20,
  frostedOpacity: 85,
  backgroundImage: "",
  backgroundBlur: 0,
  backgroundOpacity: 100
};

function settingsFromForm() {
  const data = new FormData(elements.form);
  const network = networkSettingsFromForm();
  const provider = document.querySelector("#cloud-provider")?.value || "zhipu";
  const config = CLOUD_PROVIDERS[provider];
  return {
    connectionMode: data.get("connectionMode"),
    // v3.18.0 F4：SSH 卡槽（活跃槽 hidden 字段 + 当前槽名称随表单保存）
    activeSshProfile: data.get("activeSshProfile") || "ssh-1",
    sshProfileName: data.get("sshProfileName") || "",
    host: data.get("host"),
    port: data.get("port"),
    username: data.get("username"),
    password: data.get("password"),
    wakeName: data.get("wakeName"),
    // 本机模式引擎（v3.13.0）
    localEngine: data.get("localEngine") || "claude",
    atomcodeHost: document.querySelector("#atomcode-host")?.value || "",
    atomcodePort: Number(document.querySelector("#atomcode-port")?.value) || 0,
    atomcodeToken: document.querySelector("#atomcode-token")?.value || "",
    customCliCommand: document.querySelector("#custom-cli-command")?.value || "",
    clientLabel: data.get("clientLabel"),
    workingDirectory: data.get("workingDirectory"),
    dataDirectory: data.get("dataDirectory"),
    skipPermissions: data.get("skipPermissions") === "on",
    showSignalLights: data.get("showSignalLights") === "on",
    // v3.41.0：任务完成系统通知开关（默认开）
    taskCompleteNotifications: data.get("taskCompleteNotifications") === "on",
    workModeId: currentModeId,
    networkType: document.querySelector("#network-type").value,
    externalMethod: document.querySelector("#external-method").value,
    // v3.44.0 更新线路（四态，v3.45.0 起含官网 manifest）：auto（默认三线路并查自动降级）/ web / gitcode / github
    updateChannel: ["web", "gitcode", "github"].includes(String(data.get("updateChannel") || "")) ? data.get("updateChannel") : "auto",
    cloudAiProvider: provider,
    // v3.21.0：custom 走模型名手填框（原先恒为字面 "custom" 的隐性 bug 修复）
    cloudAiModel: provider === "custom"
      ? (document.querySelector("#cloud-custom-model")?.value || "").trim()
      : (document.querySelector("#cloud-model")?.value || "glm-4.7-flash"),
    cloudAiBaseUrl: document.querySelector("#cloud-base-url")?.value || (config?.baseUrl || ""),
    cloudAiApiKey: document.querySelector("#cloud-api-key")?.value || "",
    clearCloudAiApiKey: !document.querySelector("#cloud-api-key")?.value && hasCloudApiKey,
    // v3.55.0「官方自动」：独立密钥（留空不修改语义与云端密钥同款）+ 旗舰模型手填
    officialAutoApiKey: document.querySelector("#cloud-official-key")?.value || "",
    officialAutoModel: document.querySelector("#cloud-official-model")?.value || "",
    // 云端模式工具执行（v3.14.0 云办公一期）
    cloudToolsEnabled: document.querySelector("#cloud-tools-enabled")?.checked || false,
    cloudRunCommandEnabled: document.querySelector("#cloud-run-command-enabled")?.checked || false,
    // v3.53.0 桌面控制开关（desktop_control 工具注册与执行双闸）
    desktopControlEnabled: document.querySelector("#desktop-control-enabled")?.checked || false,
    cloudWorkingDirectory: document.querySelector("#cloud-working-directory")?.value || "",
    // 云办公二期 v3.22.0：沙箱执行与临时联网状态
    cloudSandboxEnabled: document.querySelector("#cloud-sandbox-enabled")?.checked || false,
    cloudSandboxNetworkEnabled: document.querySelector("#cloud-sandbox-network-enabled")?.checked || false,
    // v3.52.0 web_search key 型源（可插拔；不填=纯免费链）
    cloudSearchProvider: document.querySelector("#cloud-search-provider")?.value || "auto",
    cloudSearchKey: document.querySelector("#cloud-search-key")?.value || "",
    // v3.62.0 知识库设置补 UI（embed/模型/目录三键随 settings:save 统一落盘）
    knowledgeDir: document.querySelector("#kb-dir")?.value || "",
    knowledgeEmbedUrl: document.querySelector("#kb-embed-url")?.value || "",
    knowledgeEmbedModel: document.querySelector("#kb-embed-model")?.value || "",
    // 代理设置
    proxyEnabled: document.querySelector("#proxy-enabled")?.checked || false,
    proxyType: document.querySelector("#proxy-type")?.value || "http",
    proxyHost: document.querySelector("#proxy-host")?.value || "",
    proxyPort: Number(document.querySelector("#proxy-port")?.value) || 0,
    proxyUsername: document.querySelector("#proxy-username")?.value || "",
    proxyPassword: document.querySelector("#proxy-password")?.value || "",
    clearProxyPassword: !document.querySelector("#proxy-password")?.value && hasProxyPassword,
    // 上下文压缩（v3.10.0）
    compactAuto: document.querySelector("#compact-auto")?.checked || false,
    compactThreshold: Number(document.querySelector("#compact-threshold")?.value) || 80,
    compactInstruction: document.querySelector("#compact-instruction")?.value || "",
    ...network
  };
}

function populateSettings(settings) {
  for (const key of ["host", "port", "username", "wakeName", "clientLabel", "workingDirectory", "dataDirectory"]) {
    const input = elements.form.elements.namedItem(key);
    input.value = settings[key] ?? "";
  }
  elements.form.elements.namedItem("skipPermissions").checked = Boolean(settings.skipPermissions);
  elements.form.elements.namedItem("showSignalLights").checked = settings.showSignalLights !== false;
  // v3.41.0：任务完成系统通知开关回填（默认开）
  elements.form.elements.namedItem("taskCompleteNotifications").checked = settings.taskCompleteNotifications !== false;
  document.body.classList.toggle("signal-lights-hidden", settings.showSignalLights === false);
  elements.form.elements.namedItem("connectionMode").value = settings.connectionMode || "ssh";
  currentConnectionMode = settings.connectionMode === "local" ? "local" : settings.connectionMode === "cloud" ? "cloud" : "ssh";
  elements.form.elements.namedItem("localEngine").value = settings.localEngine || "claude";
  currentLocalEngine = settings.localEngine || "claude";
  // v3.44.0：更新线路回填（非法值一律保持 default auto——不跟随脏数据）
  const updateChannelSelect = document.querySelector("#update-channel");
  if (updateChannelSelect && ["auto", "web", "gitcode", "github"].includes(String(settings.updateChannel || ""))) {
    updateChannelSelect.value = settings.updateChannel;
  }
  updateConnectionModeUI();
  // v3.24.0：不再按全局 skipPermissions 覆盖输入栏模式图标（根因见 setToolModeAppearance；图标随当前模式）
  const password = elements.form.elements.namedItem("password");
  password.value = "";
  password.type = "password";
  document.querySelector("#toggle-password").textContent = "显示";
  document.querySelector("#password-hint").textContent = settings.hasPassword
    ? "已安全保存密码；留空不会修改"
    : "尚未保存密码";
  password.placeholder = settings.hasPassword
    ? "已安全保存；留空则不更改"
    : "请输入 SSH 密码";
  const controlSource = document.querySelector("#device-control-source");
  if (!controlSource.value) controlSource.value = settings.host || "";
  // 云端 AI 设置填充（扁平字段）
  const cloudApiKey = document.querySelector("#cloud-api-key");
  const cloudBaseURL = document.querySelector("#cloud-base-url");
  const cloudProvider = document.querySelector("#cloud-provider");
  hasCloudApiKey = Boolean(settings.hasCloudAiConfig || settings.cloudAi?.hasApiKey);
  if (cloudApiKey) {
    cloudApiKey.value = "";
    cloudApiKey.type = "password";
    cloudApiKey.placeholder = hasCloudApiKey ? "已安全保存密钥；留空不会修改" : "在此粘贴你的 API 密钥";
    document.querySelector("#toggle-cloud-key").textContent = "显示";
  }
  // v3.55.0「官方自动」：key 不回显只报在场态（与云端密钥同款保密语义）；模型手填值回填
  const officialKeyInput = document.querySelector("#cloud-official-key");
  if (officialKeyInput) {
    const hasOfficialKey = Boolean(settings.officialAuto?.hasApiKey);
    officialKeyInput.value = "";
    officialKeyInput.type = "password";
    officialKeyInput.placeholder = hasOfficialKey ? "已安全保存密钥；留空不会修改" : "粘贴你自己的 API 密钥；留空则用内置密钥（v3.57.0 起）";
    document.querySelector("#toggle-cloud-official-key").textContent = "显示";
  }
  const officialModelInput = document.querySelector("#cloud-official-model");
  if (officialModelInput) officialModelInput.value = String(settings.officialAuto?.model || "");
  // 从扁平字段回填
  const provider = settings.cloudAiProvider || "zhipu";
  const baseURL = settings.cloudAiBaseUrl || "";
  const model = settings.cloudAiModel || "";
  if (cloudProvider) cloudProvider.value = provider;
  if (cloudBaseURL) cloudBaseURL.value = baseURL || (CLOUD_PROVIDERS[provider]?.baseUrl || "");
  // v3.21.0：custom 模型名回填手填框；固定服务商把已存模型传给 change 处理（重建下拉后恢复选中，防漂移）
  const customModelInput = document.querySelector("#cloud-custom-model");
  if (provider === "custom" && customModelInput) customModelInput.value = model;
  if (cloudProvider) applyCloudProviderChange(provider === "custom" ? "" : model);
  // 工具执行回填（v3.14.0 云办公一期）
  const cloudToolsEnabled = document.querySelector("#cloud-tools-enabled");
  const cloudRunCommandEnabled = document.querySelector("#cloud-run-command-enabled");
  const cloudWorkingDirectory = document.querySelector("#cloud-working-directory");
  if (cloudToolsEnabled) cloudToolsEnabled.checked = Boolean(settings.cloudToolsEnabled);
  if (cloudRunCommandEnabled) cloudRunCommandEnabled.checked = Boolean(settings.cloudRunCommandEnabled);
  // v3.53.0 桌面控制开关回填
  const desktopControlEnabled = document.querySelector("#desktop-control-enabled");
  if (desktopControlEnabled) desktopControlEnabled.checked = Boolean(settings.desktopControlEnabled);
  if (cloudWorkingDirectory) cloudWorkingDirectory.value = settings.cloudWorkingDirectory || "";
  // 云办公二期 v3.22.0：沙箱执行与临时联网回填
  const cloudSandboxEnabled = document.querySelector("#cloud-sandbox-enabled");
  const cloudSandboxNetwork = document.querySelector("#cloud-sandbox-network-enabled");
  if (cloudSandboxEnabled) cloudSandboxEnabled.checked = Boolean(settings.cloudSandboxEnabled);
  if (cloudSandboxNetwork) cloudSandboxNetwork.checked = Boolean(settings.cloudSandboxNetworkEnabled);
  // v3.52.0 web_search key 型源回填（明文回显本机已存 Key）
  const cloudSearchProvider = document.querySelector("#cloud-search-provider");
  const cloudSearchKey = document.querySelector("#cloud-search-key");
  if (cloudSearchProvider) cloudSearchProvider.value = settings.cloudSearchProvider || "auto";
  if (cloudSearchKey) cloudSearchKey.value = settings.cloudSearchKey || "";
  // v3.62.0 知识库设置补 UI（三键回填）
  const kbDirInput = document.querySelector("#kb-dir");
  const kbEmbedUrlInput = document.querySelector("#kb-embed-url");
  const kbEmbedModelInput = document.querySelector("#kb-embed-model");
  if (kbDirInput) kbDirInput.value = settings.knowledgeDir || "";
  if (kbEmbedUrlInput) kbEmbedUrlInput.value = settings.knowledgeEmbedUrl || "";
  if (kbEmbedModelInput) kbEmbedModelInput.value = settings.knowledgeEmbedModel || "";
  // 代理设置回填
  hasProxyPassword = Boolean(settings.hasProxyPassword);
  const proxyEnabled = document.querySelector("#proxy-enabled");
  const proxyType = document.querySelector("#proxy-type");
  const proxyHost = document.querySelector("#proxy-host");
  const proxyPort = document.querySelector("#proxy-port");
  const proxyUsername = document.querySelector("#proxy-username");
  const proxyPassword = document.querySelector("#proxy-password");
  if (proxyEnabled) proxyEnabled.checked = Boolean(settings.proxyEnabled);
  if (proxyType) proxyType.value = settings.proxyType === "socks5" ? "socks5" : "http";
  if (proxyHost) proxyHost.value = settings.proxyHost || "";
  if (proxyPort) proxyPort.value = settings.proxyPort || "";
  if (proxyUsername) proxyUsername.value = settings.proxyUsername || "";
  if (proxyPassword) {
    proxyPassword.value = "";
    proxyPassword.type = "password";
    proxyPassword.placeholder = hasProxyPassword ? "已安全保存；留空不会修改" : "留空则不认证";
  }
  // 代理开关联动
  updateProxyFieldsVisibility();
  // 上下文压缩回填（v3.10.0）
  const compactAuto = document.querySelector("#compact-auto");
  const compactThreshold = document.querySelector("#compact-threshold");
  const compactInstruction = document.querySelector("#compact-instruction");
  if (compactAuto) compactAuto.checked = Boolean(settings.compactAuto);
  if (compactThreshold) compactThreshold.value = settings.compactThreshold ?? 80;
  if (compactInstruction) compactInstruction.value = settings.compactInstruction || "";
  // 本机引擎回填（v3.13.0）
  const atomcodeHost = document.querySelector("#atomcode-host");
  const atomcodePort = document.querySelector("#atomcode-port");
  const atomcodeToken = document.querySelector("#atomcode-token");
  if (atomcodeHost) atomcodeHost.value = settings.atomcodeHost || "127.0.0.1";
  if (atomcodePort) atomcodePort.value = settings.atomcodePort ?? 13456;
  if (atomcodeToken) {
    atomcodeToken.value = "";
    atomcodeToken.placeholder = settings.hasAtomcodeToken ? "已安全保存 Token；留空不会修改" : "留空自动读取 ~/.atomcode/daemon-端口.json";
    document.querySelector("#toggle-atomcode-token").textContent = "显示";
  }
  const customCliCommand = document.querySelector("#custom-cli-command");
  if (customCliCommand) customCliCommand.value = settings.customCliCommand || "";
  // v3.18.0 F4：SSH 卡槽回填（活跃槽高亮 + 名称 + 两槽配置状态行）
  renderSshProfiles(settings);
  // v3.19.0 F3：高级设置三卡回填（自动/手动徽章 + 实值 + 适配器选中态）
  renderAdvancedPanels(settings);
  // v3.54.3（用户令「思考常显要跟随模型名称变化」）：设置中心保存链（submit→populateSettings）
  // 此前零触发——updateModeDisplay 才挂 requestThinkButtonSync，而设置保存走不到它 → 常显按钮
  // 死在旧模型名（真机实锤「强绑 GLM 5.3，拖挡位才变」）。此处补触发面：启动回填/保存回填
  // /切连接后所有 populateSettings 调用全量重算按钮文案（幂等+seq 竞态守卫，多触发无害）。
  requestThinkButtonSync();
}

// ── v3.18.0 F4：SSH 多卡槽（AO 0.9.6 同构 + ACP 切槽即落库语义） ──
const DEFAULT_SSH_PROFILE_NAMES = { "ssh-1": "卡槽 1", "ssh-2": "卡槽 2" };

// ── v3.19.0 F3：高级设置（网络/云端自动·手动两态 + SSH 连接适配器五选一） ──
const ADV_ADAPTER_META = {
  claude: { label: "Claude", note: "内置 agent-sdk-bridge / direct-cli 双链，无需在 NAS 上额外安装；模型页配置对它生效。" },
  atomcode: { label: "AtomCode", note: "通过 NAS 侧 atomcode daemon 调用（daemon 地址自动取当前 SSH 连接的 NAS IP），无需远端 CLI。" },
  qwen: { label: "Qwen Code", note: "NAS 需安装：npm install -g @qwen-code/qwen-code；附加参数可指定 -m 模型。" },
  codex: { label: "Codex", note: "NAS 需安装：npm install -g @openai/codex；附加参数可切沙箱（workspace-write / read-only）。" },
  hermes: { label: "Hermes", note: "NAS 需安装 hermes CLI（官方脚本或 NAS 容器内挂 PATH）；附加参数支持 --model 与 --provider。" }
};

let pendingAdapterKey = "claude";
let advancedSaving = false;

function setAdvBadge(panel, text, manual) {
  const badge = document.querySelector(`[data-adv-badge="${panel}"]`);
  if (!badge) return;
  badge.textContent = text;
  badge.classList.toggle("is-manual", Boolean(manual));
}

function advFieldValue(id, fallback) {
  const input = document.querySelector(id);
  if (!input || String(input.value ?? "").trim() === "") return fallback;
  const value = Number(input.value);
  return Number.isFinite(value) ? value : fallback;
}

function advNetworkPatch() {
  return {
    ssh: {
      requestTimeoutMin: advFieldValue("#adv-ssh-request-timeout", 30),
      connectTimeoutSec: advFieldValue("#adv-ssh-connect-timeout", 15),
      sftpTimeoutSec: advFieldValue("#adv-ssh-sftp-timeout", 30),
      reconnectAttempts: advFieldValue("#adv-ssh-reconnect-attempts", 3),
      reconnectBaseMs: advFieldValue("#adv-ssh-reconnect-base", 600),
      keepaliveSec: advFieldValue("#adv-ssh-keepalive", 15),
      debugLog: Boolean(document.querySelector("#adv-ssh-debug-log")?.checked)
    },
    external: {
      n2n: {
        cipher: document.querySelector("#adv-n2n-cipher")?.value || "",
        compression: document.querySelector("#adv-n2n-compression")?.value || "",
        protocol: document.querySelector("#adv-n2n-protocol")?.value || "",
        headerEncryption: Boolean(document.querySelector("#adv-n2n-header-encryption")?.checked)
      }
    }
  };
}

function advCloudPatch() {
  return {
    cloud: {
      connectTimeoutSec: advFieldValue("#adv-cloud-connect-timeout", 120),
      streamIdleTimeoutSec: advFieldValue("#adv-cloud-stream-idle", 300),
      maxTokens: advFieldValue("#adv-cloud-max-tokens", 8192),
      maxRetries: advFieldValue("#adv-cloud-max-retries", 0),
      maxToolRounds: advFieldValue("#adv-cloud-tool-rounds", 25)
    }
  };
}

/** v3.24.4 修复①：对比 patch 与落盘值，收集被边界钳制的数字字段（中文标签如实告知） */
const ADV_FIELD_LABELS = {
  ssh: { requestTimeoutMin: "请求超时", connectTimeoutSec: "连接超时", sftpTimeoutSec: "SFTP 超时", reconnectAttempts: "重试次数", reconnectBaseMs: "退避基数", keepaliveSec: "保活间隔" },
  cloud: { connectTimeoutSec: "连接超时", streamIdleTimeoutSec: "流式空闲超时", maxRetries: "重试次数", maxToolRounds: "工具循环轮次", maxTokens: "输出上限 tokens" }
};

function collectClampedFields(patch, advanced) {
  const fixed = [];
  for (const groupKey of ["ssh", "cloud"]) {
    const patchGroup = patch[groupKey];
    const savedGroup = advanced[groupKey];
    if (!patchGroup || typeof patchGroup !== "object" || !savedGroup || typeof savedGroup !== "object") continue;
    for (const [field, label] of Object.entries(ADV_FIELD_LABELS[groupKey])) {
      const input = Number(patchGroup[field]);
      const saved = Number(savedGroup[field]);
      if (Number.isFinite(input) && Number.isFinite(saved) && input !== saved) fixed.push(label);
    }
  }
  return fixed;
}

async function saveAdvancedGroup(patch, successText) {
  if (advancedSaving) return;
  advancedSaving = true;
  try {
    const latest = await window.agentChatPro.loadSettings();
    const baseAdvanced = latest.advanced && typeof latest.advanced === "object" ? latest.advanced : {};
    const settings = await window.agentChatPro.saveSettings({ ...latest, advanced: { ...baseAdvanced, ...patch } });
    populateSettings(settings);
    const advanced = settings.advanced && typeof settings.advanced === "object" ? settings.advanced : {};
    // v3.24.4 修复①：手动组不再整组回退自动（字段级钳边界/补默认），旧"整组回退"文案清理；
    //   新增落盘差异提示——被钳到边界的字段如实告知（超界值修正后与输入框回填值一致可见）
    const rolled = [];
    if (patch.ssh && !advanced.ssh) rolled.push("SSH 连接");
    if (patch.external && !advanced.external) rolled.push("外网传输");
    if (patch.cloud && !advanced.cloud) rolled.push("云端模型");
    if (rolled.length) {
      setStatus(`已保存；但 ${rolled.join("、")} 参数缺失，已回退自动识别。`, true);
      return;
    }
    const corrected = collectClampedFields(patch, advanced);
    setStatus(corrected.length
      ? `已保存；${corrected.join("、")} 超出合法范围，已自动修正到边界值。`
      : successText, false);
  } catch (error) {
    setStatus(error.message, true);
  } finally {
    advancedSaving = false;
  }
}

function renderAdapterCard(adapterOptions = {}) {
  document.querySelectorAll("#adv-panel-adapter [data-adapter-key]").forEach((button) => {
    button.classList.toggle("active", button.dataset.adapterKey === pendingAdapterKey);
  });
  const meta = ADV_ADAPTER_META[pendingAdapterKey] || { label: pendingAdapterKey, note: "" };
  document.querySelector("#adapter-note").textContent = meta.note || "";
  const showModel = pendingAdapterKey === "qwen" || pendingAdapterKey === "hermes";
  const showSandbox = pendingAdapterKey === "codex";
  const showProvider = pendingAdapterKey === "hermes";
  document.querySelectorAll("#adapter-options [data-adapter-opt]").forEach((field) => {
    const kind = field.dataset.adapterOpt;
    field.hidden = kind === "model" ? !showModel : kind === "sandbox" ? !showSandbox : !showProvider;
  });
  document.querySelector("#adapter-options").hidden = !(showModel || showSandbox || showProvider);
  const modelValue = typeof adapterOptions.model === "string" ? adapterOptions.model : "";
  document.querySelector("#adapter-opt-model").value = modelValue;
  document.querySelector("#adapter-opt-sandbox").value = adapterOptions.sandbox === "read-only" ? "read-only" : "";
  document.querySelector("#adapter-opt-provider").value = typeof adapterOptions.provider === "string" ? adapterOptions.provider : "";
}

function renderAdvancedPanels(settings) {
  const advanced = settings.advanced && typeof settings.advanced === "object" ? settings.advanced : {};
  const effective = settings.advancedEffective || {};
  const effSsh = effective.ssh || {};
  document.querySelector("#adv-ssh-request-timeout").value = advanced.ssh?.requestTimeoutMin ?? effSsh.requestTimeoutMin ?? 30;
  document.querySelector("#adv-ssh-connect-timeout").value = advanced.ssh?.connectTimeoutSec ?? effSsh.connectTimeoutSec ?? 15;
  document.querySelector("#adv-ssh-sftp-timeout").value = advanced.ssh?.sftpTimeoutSec ?? effSsh.sftpTimeoutSec ?? 30;
  document.querySelector("#adv-ssh-reconnect-attempts").value = advanced.ssh?.reconnectAttempts ?? effSsh.reconnectAttempts ?? 3;
  document.querySelector("#adv-ssh-reconnect-base").value = advanced.ssh?.reconnectBaseMs ?? effSsh.reconnectBaseMs ?? 600;
  document.querySelector("#adv-ssh-keepalive").value = advanced.ssh?.keepaliveSec ?? effSsh.keepaliveSec ?? 15;
  document.querySelector("#adv-ssh-debug-log").checked = Boolean(advanced.ssh?.debugLog ?? effSsh.debugLog);
  const effN2n = effective.external?.n2n || {};
  document.querySelector("#adv-n2n-cipher").value = advanced.external?.n2n?.cipher ?? effN2n.cipher ?? "";
  document.querySelector("#adv-n2n-compression").value = advanced.external?.n2n?.compression ?? effN2n.compression ?? "";
  document.querySelector("#adv-n2n-protocol").value = advanced.external?.n2n?.protocol ?? effN2n.protocol ?? "";
  document.querySelector("#adv-n2n-header-encryption").checked = Boolean(advanced.external?.n2n?.headerEncryption ?? effN2n.headerEncryption);
  setAdvBadge("network", advanced.ssh || advanced.external ? "手动" : "自动识别", Boolean(advanced.ssh || advanced.external));

  const effCloud = effective.cloud || {};
  document.querySelector("#adv-cloud-connect-timeout").value = advanced.cloud?.connectTimeoutSec ?? effCloud.connectTimeoutSec ?? 120;
  document.querySelector("#adv-cloud-stream-idle").value = advanced.cloud?.streamIdleTimeoutSec ?? effCloud.streamIdleTimeoutSec ?? 300;
  document.querySelector("#adv-cloud-max-tokens").value = advanced.cloud?.maxTokens ?? effCloud.maxTokens ?? 8192;
  document.querySelector("#adv-cloud-max-retries").value = advanced.cloud?.maxRetries ?? effCloud.maxRetries ?? 0;
  document.querySelector("#adv-cloud-tool-rounds").value = advanced.cloud?.maxToolRounds ?? effCloud.maxToolRounds ?? 25;
  setAdvBadge("cloud", advanced.cloud ? "手动" : "自动识别", Boolean(advanced.cloud));

  const adapter = String(advanced.adapter || effective.adapter || "claude");
  pendingAdapterKey = ["claude", "atomcode", "qwen", "codex", "hermes"].includes(adapter) ? adapter : "claude";
  renderAdapterCard(effective.adapterOptions || {});
  setAdvBadge("adapter", `${(ADV_ADAPTER_META[pendingAdapterKey] || { label: pendingAdapterKey }).label}${advanced.adapter ? "（手动选择）" : "（内置默认）"}`, Boolean(advanced.adapter));
}

function renderAdapterDetect(results) {
  const box = document.querySelector("#adapter-detect-result");
  if (!Array.isArray(results) || !results.length) { box.hidden = true; box.textContent = ""; return; }
  const rows = [];
  for (const item of results) {
    const meta = ADV_ADAPTER_META[item.key] || { label: item.key };
    const row = document.createElement("div");
    row.className = "adv-detect-row";
    const name = document.createElement("span");
    name.textContent = meta.label;
    const state = document.createElement("strong");
    state.textContent = item.status === "builtin" ? "✅ 内置" : item.status === "installed" ? "✅ 已安装" : "❌ 未安装";
    row.append(name, state);
    const hint = item.status === "missing" ? item.installHint : item.status === "builtin" ? item.detail : item.path ? `路径：${item.path}` : "";
    if (hint) {
      const note = document.createElement("span");
      note.className = "field-hint";
      note.textContent = hint;
      row.append(note);
    }
    // v3.48.0：检测到可用（内置/已安装）→ 行内「选它」自动切换 SSH 适配器并保存
    if (item.status === "builtin" || item.status === "installed") {
      const applyButton = document.createElement("button");
      applyButton.type = "button";
      applyButton.className = "detect-apply";
      applyButton.textContent = "选它";
      applyButton.title = `自动切换 SSH 适配器为 ${meta.label} 并保存`;
      applyButton.addEventListener("click", () => applySshAdapter(item.key, meta.label));
      row.append(applyButton);
    }
    rows.push(row);
  }
  box.replaceChildren(...rows);
  box.hidden = false;
}

// v3.48.0：SSH 适配器「选它」——检测出可用远端 CLI 后一键切换并保存（自动帮用户完成配置）
async function applySshAdapter(key, label) {
  const switchButton = document.querySelector(`#adv-panel-adapter [data-adapter-key="${key}"]`);
  if (switchButton) switchButton.click(); // 走既有切换选择逻辑（pendingAdapterKey+附加面板+renderAdapterCard）
  else pendingAdapterKey = key;
  const applyButton = document.querySelector("#adapter-apply");
  try { if (applyButton) applyButton.click(); } catch (error) { setStatus(error.message, true); }
  // 保存结果提示由 #adapter-apply 既有 handler 统一给出（含 saveAdvancedGroup 内部错误路径）——此处不再顶掉
}

function slotProfileLabel(slot) {
  if (!slot?.configured) return `${DEFAULT_SSH_PROFILE_NAMES[slot?.id] || slot?.id}：未配置`;
  const name = slot.name ? `「${slot.name}」` : "";
  return `${DEFAULT_SSH_PROFILE_NAMES[slot?.id] || slot?.id}${name}：${slot.host || "未填地址"}${slot.hasPassword ? " · 已存密码" : " · 无密码"}`;
}

function renderSshProfiles(settings) {
  const profiles = Array.isArray(settings.sshProfiles) ? settings.sshProfiles : [];
  if (!profiles.length) return;
  const active = settings.activeSshProfile || "ssh-1";
  document.querySelectorAll("#ssh-profile-switch [data-ssh-profile-id]").forEach((button) => {
    const id = button.dataset.sshProfileId;
    const slot = profiles.find((entry) => entry.id === id);
    button.classList.toggle("active", id === active);
    button.textContent = slot?.name || DEFAULT_SSH_PROFILE_NAMES[id] || id;
  });
  const nameInput = document.querySelector("#ssh-profile-name");
  const hidden = document.querySelector("#active-ssh-profile");
  const activeSlot = profiles.find((entry) => entry.id === active);
  if (nameInput && document.activeElement !== nameInput) nameInput.value = activeSlot?.name || "";
  if (hidden) hidden.value = active;
  for (const slot of profiles) {
    const info = document.querySelector(`#ssh-profile-slot-info-${slot.id === "ssh-2" ? "2" : "1"}`);
    if (info) info.textContent = slotProfileLabel(slot);
  }
}

document.querySelector("#ssh-profile-switch").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-ssh-profile-id]");
  if (!button || button.classList.contains("active")) return;
  if (currentConnectionMode !== "ssh") { setConnection("先切回 SSH 远程模式再切换卡槽。", "error"); return; }
  const previousLabel = button.textContent;
  button.disabled = true;
  button.textContent = "切换…";
  try {
    const next = await window.agentChatPro.switchSshProfile(button.dataset.sshProfileId);
    populateSettings(next);
    setConnection(`已切换到${DEFAULT_SSH_PROFILE_NAMES[next.activeSshProfile]}：${next.host ? next.host : "（未配置）"}`, next.host ? "connected" : "error");
    // 卡槽各自一套 Claude 会话——刷新当前对话的会话归属显示
    if (conversationId && conversationCache.some((item) => item.id === conversationId)) await loadConversation(conversationId);
  } catch (error) {
    setConnection("切换卡槽失败：" + error.message, "error");
  } finally {
    button.disabled = false;
    button.textContent = previousLabel;
  }
});

function updateConnectionModeUI() {
  const modeValue = elements.form.elements.namedItem("connectionMode").value;
  currentConnectionMode = modeValue === "local" ? "local" : modeValue === "cloud" ? "cloud" : "ssh";
  const isLocal = currentConnectionMode === "local";
  const isCloud = currentConnectionMode === "cloud";
  const localEngine = elements.form.elements.namedItem("localEngine")?.value || "claude";
  currentLocalEngine = isLocal ? localEngine : "claude";
  document.querySelector("#mode-ssh").classList.toggle("active", currentConnectionMode === "ssh");
  document.querySelector("#mode-cloud").classList.toggle("active", isCloud);
  document.querySelector("#mode-local").classList.toggle("active", isLocal);
  document.querySelector("#ssh-fields").hidden = isLocal || isCloud;
  document.querySelector("#cloud-fields").hidden = !isCloud;
  document.querySelector("#device-control-settings").hidden = isLocal || isCloud || editionState.gates.deviceLink === false;
  document.querySelector("#bridge-settings").hidden = isLocal || isCloud;
  // 本机引擎子面板（v3.13.0）
  const localFields = document.querySelector("#local-fields");
  if (localFields) {
    localFields.hidden = !isLocal;
    localFields.querySelectorAll("[data-local-engine]").forEach((button) => button.classList.toggle("active", button.dataset.localEngine === localEngine));
  }
  const atomcodeFields = document.querySelector("#atomcode-fields");
  if (atomcodeFields) atomcodeFields.hidden = !isLocal || localEngine !== "atomcode";
  const customFields = document.querySelector("#custom-fields");
  if (customFields) customFields.hidden = !isLocal || localEngine !== "custom";
  const claudeEngine = !isLocal || localEngine === "claude";
  const wakeField = document.querySelector("#wake-name-field");
  if (wakeField) wakeField.hidden = !claudeEngine;
  elements.form.elements.namedItem("wakeName").required = claudeEngine;
  const skipPermissionsField = document.querySelector("#skip-permissions-field");
  if (skipPermissionsField) skipPermissionsField.hidden = !claudeEngine;
  const permissionHint = document.querySelector("#permission-hint");
  if (permissionHint) permissionHint.hidden = !claudeEngine;
  elements.form.elements.namedItem("host").required = currentConnectionMode === "ssh";
  elements.form.elements.namedItem("username").required = currentConnectionMode === "ssh";
  document.querySelector("#working-directory").placeholder = isLocal ? "留空则使用本机默认目录" : "留空则使用 SSH 账号的主目录";
  document.querySelector("#permission-label").textContent = `允许 Agent 在${isLocal ? "本机" : isCloud ? "云端" : " NAS"}自动执行工具操作`;
  document.querySelector("#permission-hint").textContent = `开启后会传入 Claude Code 的 bypass permissions 参数。仅在你信任${isLocal ? "这台电脑" : isCloud ? "云端服务" : "该 NAS"}与当前工作目录时使用。`;
  document.querySelector("#settings-description").textContent = isCloud
    ? "直接使用云端 AI API 聊天，无需安装任何 CLI。"
    : isLocal
    ? (localEngine === "atomcode"
      ? "使用本机 AtomCode（通过 atomcode-daemon 本机接口）。"
      : localEngine === "custom"
      ? "通过自定义命令接入本机终端 AI。"
      : "直接使用这台 Windows 电脑上的 Claude Code。")
    : "通过 SSH 使用 NAS 或服务器上的 Agent CLI（当前适配 Claude Code）。";
  // v3.49.0 任务#6：头部副标题（"和 Agent 对话…"+#connection-subtitle）已删——守卫空转
  const connectionSubtitle = document.querySelector("#connection-subtitle");
  if (connectionSubtitle) connectionSubtitle.textContent = isCloud
    ? "使用云端 AI API 聊天（无需本地 CLI）"
    : isLocal
    ? (localEngine === "atomcode" ? "使用本机 AtomCode" : localEngine === "custom" ? "使用本机自定义命令" : "使用本机 Windows 上的 Agent CLI")
    : "通过 SSH 使用 NAS 上的 Agent CLI";
  document.querySelector("#empty-description").textContent = isCloud
    ? "选择云端 AI 模式，输入消息即可开始聊天，无需任何本地安装。"
    : isLocal
    ? "输入消息后，客户端会调用本机 Agent 并保留聊天上下文。"
    : "输入消息后，客户端会连接 NAS 并保留本次聊天的上下文。";
  document.querySelector("#security-note").textContent = isCloud
    ? (document.querySelector("#cloud-tools-enabled")?.checked
      ? "云端模式已开启工具执行：AI 可在您配置的工作目录内读写文件（命令执行需单独开启）。API 密钥仅保存在本地。"
      : "云端模式仅传输文本消息，不执行任何本地或远程命令。API 密钥仅保存在本地。")
    : isLocal
    ? (localEngine === "atomcode"
      ? "本机模式通过本机 daemon 接口通信；Token 仅保存在这台电脑的加密存储中。"
      : "本机模式不保存 SSH 密码；Agent 登录信息由对应 CLI 自己管理。")
    : "密码仅保存在这台 Windows 电脑的系统加密存储中。";
}

function renderDeviceControlStatus(status) {
  const title = document.querySelector("#device-control-title");
  const detail = document.querySelector("#device-control-detail");
  const badge = document.querySelector("#device-control-badge");
  const info = document.querySelector("#device-control-info");
  const install = document.querySelector("#install-device-control");
  const uninstall = document.querySelector("#uninstall-device-control");
  const source = document.querySelector("#device-control-source");
  const target = document.querySelector("#device-control-target");
  const targetPort = document.querySelector("#device-control-port");
  const permission = document.querySelector("#device-control-permission");
  renderDeviceControlCoexistence(status.coexistence);
  if (!status.supported) {
    title.textContent = "当前系统不支持";
    detail.textContent = status.reason || "仅支持 Windows 10/11";
    badge.textContent = "不可用";
    badge.classList.remove("installed");
    install.disabled = true;
    uninstall.hidden = true;
    return;
  }
  install.disabled = false;
  if (status.installed) {
    title.textContent = status.serviceRunning ? "联动控件已安装并运行" : "联动控件已安装，但 SSH 服务未运行";
    detail.textContent = `账号 ${status.account} · Windows ${status.windowsRelease}`;
    badge.textContent = status.serviceRunning ? "运行中" : "需修复";
    badge.classList.add("installed");
    source.value = status.sourceAddress || source.value;
    target.value = status.targetAddress || target.value;
    targetPort.value = status.targetPort || targetPort.value || 22;
    permission.value = status.permissionMode || "administrator";
    const addresses = (status.localAddresses || []).join("、") || "未识别";
    const warning = status.existingBroadFirewallWarning ? "；检测到安装前已有较宽的 OpenSSH 防火墙规则，请由管理员复核" : "";
    info.textContent = `本机地址：${addresses}；管理密钥保存在 NAS：${status.managementKeyPath || "已配置"}${warning}`;
    install.textContent = "更新联动配置";
    uninstall.hidden = false;
  } else {
    title.textContent = "未安装 Agent 联动控件";
    detail.textContent = "员工无需创建或提供 Windows 密码";
    badge.textContent = "未安装";
    badge.classList.remove("installed");
    info.textContent = "点击安装后，NAS 为本机生成独立密钥，Windows 弹出一次 UAC 授权；以后 Agent 使用公钥连接，不使用员工密码。";
    install.textContent = "安装联动控件";
    uninstall.hidden = true;
    if (!target.value && status.localAddresses?.length) {
      const prefix = source.value.match(/^(\d+\.\d+\.\d+)\./)?.[1];
      target.value = (prefix && status.localAddresses.find((address) => address.startsWith(prefix + "."))) || status.localAddresses[0];
    }
  }
}

// ── v3.17.0 IP 追踪状态卡（读 NAS 侧 ip-track.log，重定位记录可视化） ──
function renderDeviceControlIpTrack(result) {
  const box = document.querySelector("#device-control-ip-track");
  if (!box) return;
  if (!result || !Array.isArray(result.entries)) { box.hidden = true; box.textContent = ""; return; }
  const lines = [];
  if (!result.entries.length) {
    lines.push("IP 追踪已随 v3.17.0 部署：NAS 侧连接本机失败且错误属网络类时，会自动扫描网段并用 SSH 主机键指纹定位新 IP 后重连一次（公钥链路不变，只动「去哪找」）。尚未发生重定位，故无记录。");
  } else {
    lines.push("最近 IP 重定位（最多显示 5 条，公钥链路未变更）：");
    for (const entry of result.entries) {
      const time = String(entry.time || "").replace("T", " ").slice(0, 19);
      lines.push(`${time} · ${entry.from || "?"} → ${entry.to || "?"} · 指纹 ${String(entry.fingerprint || "").replace("SHA256:", "").slice(0, 16)}…`);
    }
  }
  box.textContent = lines.join("\n");
  box.hidden = false;
}

function refreshDeviceControlIpTrack(deviceId) {
  const box = document.querySelector("#device-control-ip-track");
  if (!box || !deviceId) return;
  window.agentChatPro.readDeviceControlIpTrack(deviceId)
    .then((result) => renderDeviceControlIpTrack(result))
    .catch(() => { box.hidden = true; box.textContent = ""; });
}

// ── v3.16.2 双控件共存扫描结果渲染（使用时扫描的可视面） ──
function renderDeviceControlCoexistence(coexistence) {
  const box = document.querySelector("#device-control-coexistence");
  if (!box) return;
  box.classList.remove("conflict");
  if (!coexistence || !coexistence.coexistence) { box.hidden = true; box.textContent = ""; return; }
  const lines = [];
  const other = (coexistence.families || []).find((family) => family.id === "claude-nas-line");
  if (coexistence.otherFamilyInUse && other) {
    lines.push(`检测到另一套联动控件在使用中：${other.label}（账号 ${other.account}${other.installedAt ? `，安装于 ${String(other.installedAt).slice(0, 10)}` : ""}）。双方已互相隔离：本应用的安装/卸载流程不会删改对方资源。`);
  } else if (coexistence.legacyOrphan && other) {
    lines.push(`检测到旧版联动控件遗留：${other.label}（无人认领）。下次卸载本应用控件时，Windows 弹窗里可选择是否连带清理。`);
  }
  for (const conflict of coexistence.conflicts || []) lines.push(`⚠ ${conflict.message}`);
  if (!lines.length) { box.hidden = true; box.textContent = ""; return; }
  box.textContent = lines.join("\n");
  box.hidden = false;
  if (coexistence.conflicts && coexistence.conflicts.length) box.classList.add("conflict");
}

async function refreshDeviceControlStatus() {
  let status = null;
  try { status = await window.agentChatPro.getDeviceControlStatus(); renderDeviceControlStatus(status); }
  catch (error) { document.querySelector("#device-control-info").textContent = "状态检查失败：" + error.message; return; }
  // v3.17.0 IP 追踪卡：异步加载不阻塞状态渲染（需读 NAS 远程日志，较慢；失败静默收起）
  if (status && status.supported && status.deviceId) refreshDeviceControlIpTrack(status.deviceId);
}

function renderBridgeStatus(status) {
  const title = document.querySelector("#bridge-title");
  const detail = document.querySelector("#bridge-detail");
  const badge = document.querySelector("#bridge-badge");
  const install = document.querySelector("#install-bridge");
  const uninstall = document.querySelector("#uninstall-bridge");
  title.textContent = status.ready ? "增强 Bridge 已就绪" : "基础直连聊天可用";
  detail.textContent = status.detail || "未检查";
  badge.textContent = status.ready ? "已就绪" : "可选";
  badge.classList.toggle("installed", Boolean(status.ready));
  install.textContent = status.ready ? "更新增强 Bridge" : "安装增强 Bridge";
  uninstall.hidden = !status.installed;
}

async function refreshBridgeStatus() {
  try { renderBridgeStatus(await window.agentChatPro.getBridgeStatus()); }
  catch (error) {
    document.querySelector("#bridge-title").textContent = "尚未连接目标 NAS";
    document.querySelector("#bridge-detail").textContent = error.message;
  }
}

function setToolModeAppearance(enabled) {
  automaticTools = enabled;
  // v3.24.0 修复退役（v3.54.3 兼注）：原先在此按全局 skipPermissions 覆写工作模式按钮图标/标题/样式
  // 的链路已随「⚡ 完全权限」按钮拆除下线——图标渲染权收归 updateModeDisplay（按 mode.icon，头部徽标）。
  // 背景：populateSettings（全局设置回填）在模式切换保存后调用此处，旧全局布尔值与 workModeId 解耦，
  // 用户切到 ⚡自动化/🌿ECO 也永远被改写回 🛡（全局 false）。本函数只保留工作态布尔+拒授工具刷新。
  refreshDeniedToolActions();
}

async function changeToolMode(enabled) {
  try {
    const settings = await window.agentChatPro.setToolMode(enabled);
    if (settings.cancelled) return false;
    setToolModeAppearance(settings.skipPermissions);
    elements.form.elements.namedItem("skipPermissions").checked = settings.skipPermissions;
    // 同步侧边栏模式选择器
    currentModeId = enabled ? "automatic" : "regular";
    const mode = await window.agentChatPro.getMode(currentModeId);
    if (mode) updateModeDisplay(mode);
    await refreshModeSelector();
    await window.agentChatPro.saveSettings({ ...(await window.agentChatPro.loadSettings()), workModeId: currentModeId }).then(populateSettings);
    setConnection(settings.skipPermissions ? `已允许 Claude 在${currentConnectionMode === "local" ? "本机" : " NAS"}自动执行工具` : "安全模式：需授权的工具会被拒绝", settings.skipPermissions ? "connected" : "");
    return true;
  } finally {
    // （v3.54.3）blur 原指 composerModeTrigger（工作模式按钮已拆除）——焦点回笼本体保留
    requestAnimationFrame(() => focusPrompt(true));
    setTimeout(() => focusPrompt(true), 80);
  }
}

function setStatus(text, isError = false) {
  elements.status.textContent = text;
  elements.status.classList.toggle("error", isError);
}

// ── Token 计数器更新 ──
// v3.21.3 修复①：单条消息 token 口径——云端消息带累计 usage（cumulative）时用服务商真实账目，
// 其余（含 SSH/local 与无 usage 旧消息）维持估算文本
function tokensForMessage(msg) {
  if (msg?.usage && msg.usage.cumulative === true) {
    return Number(msg.usage.totalTokens ?? msg.usage.total_tokens ?? 0) || 0;
  }
  return estimateTokens(msg.text || "");
}
function estimateTokens(text) {
  // 粗略估算：英文约 4 字符/token，中文约 1.5 字符/token，混合取约 2.5
  if (!text) return 0;
  let cjk = 0, latin = 0;
  for (const ch of text) {
    if (/[一-鿿㐀-䶿　-〿＀-￯]/.test(ch)) cjk++;
    else if (/\S/.test(ch)) latin++;
  }
  return Math.ceil(cjk / 1.5 + latin / 4 + 1);
}

function updateTokenDisplay() {
  const counter = document.querySelector("#token-counter");
  const countEl = document.querySelector("#token-count");
  if (!counter || !countEl) return;
  const total = conversationTokens + streamingTokens + confirmedTokens + groupUsageLedgerSum();
  countEl.textContent = total.toLocaleString();
  counter.hidden = total === 0 && !contextTokens && !contextLimit;
  // v3.15.1：streaming 态仅当进行中任务属于当前显示的对话（后台任务不点亮当前计数器）
  counter.classList.toggle("streaming", Boolean(activeId && streamingConversationId === conversationId));
  renderContextBar();
}

function addConversationTokens(count) {
  conversationTokens += count;
  updateTokenDisplay();
}

function resetStreamingTokens() {
  streamingTokens = 0;
  confirmedTokens = 0;
  groupUsageLedger.clear(); // v3.42.1：群轮流内桶清空（切会话/重载不留残留账）
}

// ── 上下文进度条（v3.10.0）──
// v3.56.0（bug4 用户疑问「什么叫做上下文能到 15M」）：M 档改两位小数——「1.5M」在进度条小字号下
// 小数点不可辨，曾被误读成「15M」；「1.50M」/「15.0M」两种形态一眼可分辨。K 档保持一位。
function formatCompactNumber(value) {
  const n = Number(value) || 0;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n % 1_000 === 0 ? 0 : 1)}K`;
  return String(n);
}

function renderContextBar() {
  const row = document.querySelector("#context-bar-row");
  const track = document.querySelector("#context-bar-track");
  const fill = document.querySelector("#context-bar-fill");
  const percentEl = document.querySelector("#context-percent");
  const detailEl = document.querySelector("#context-detail");
  if (!row || !track || !fill || !percentEl || !detailEl) return;
  const total = conversationTokens + streamingTokens + confirmedTokens;
  // 无数据时整行隐藏（cloud 模式没有上下文压缩概念）
  if (!contextTokens && !contextLimit && total === 0) {
    row.hidden = true;
    track.hidden = true;
    return;
  }
  row.hidden = false;
  // 窗口未知时用累计 token 显示，进度条隐藏
  const limit = contextLimit || 0;
  track.hidden = !limit;
  let percent = 0;
  if (limit) {
    percent = Math.min(100, (contextTokens / limit) * 100);
    fill.style.width = `${percent.toFixed(1)}%`;
    fill.classList.toggle("warn", percent >= 70 && percent < 90);
    fill.classList.toggle("danger", percent >= 90);
    percentEl.textContent = `${percent.toFixed(percent < 10 ? 1 : 0)}%`;
    percentEl.classList.toggle("warn", percent >= 70 && percent < 90);
    percentEl.classList.toggle("danger", percent >= 90);
  } else {
    fill.style.width = "0%";
    percentEl.textContent = "—";
    percentEl.classList.remove("warn", "danger");
  }
  const parts = [];
  // v3.56.0（bug4）：文案语义化——「上下文 / 模型窗口」两个量词点明含义，并加悬停解释
  if (contextTokens) parts.push(`上下文 ${formatCompactNumber(contextTokens)} tokens${limit ? ` / 模型窗口 ${formatCompactNumber(limit)}` : ""}`);
  if (!contextTokens && total) parts.push(`累计输出 ${formatCompactNumber(total)} tokens`);
  // v3.40.0（ChatGPT UX 方案）：≥85% 主动预警——90% 起危险色已是强信号，此处在其之前给出下一步（自动压缩/新开对话）
  if (percent >= 85 && percent < 90) parts.push("上下文接近上限——建议开启自动压缩或新开对话");
  detailEl.textContent = parts.join(" · ");
  // v3.56.0（bug4）：悬停完整解释——「上下文占用 X / 模型窗口 Y」各数什么口径，鼠标放上去一眼看懂
  detailEl.title = "上下文 = 本对话当前送入模型的 token 总量（AI 每轮实际能读到的全部内容，含历史消息与工具结果）；"
    + "模型窗口 = 该模型单轮接纳上限（云端由用量事件回报，SSH/本机由 CLI 回报）。「上下文 1.50M」读作一点五 M，不是十五 M。"
    + "占用过高时点「✂ 压缩」或开启自动压缩即可降回低位。";
}

function resetContextBar() {
  contextTokens = 0;
  contextLimit = 0;
  compactingNow = false;
  renderContextBar();
}

// ── v3.56.0（新功能①+②）：空态落地页收口（输入栏居中 + 欢迎语随机/时段）──
// 判定以 #empty-state 的 hidden 为准（loadConversation/setWorkspace/addMessage 的既有显隐逻辑全部复用）。
function updateEmptyLanding() {
  const empty = elements.empty || document.querySelector("#empty-state");
  const main = empty?.closest(".main");
  if (!empty || !main) return;
  const centered = !empty.hidden && !elements.composer?.classList?.contains("group-mode"); // 群聊布局（工具栏/成员牌）不启用居中形态，零回归面
  // v3.57.0（用户令「输入文字开启一轮新对话时输入栏下移要有移动动画」）：FLIP——形态翻转时
  // 先测 toggle 前 composer 位置，toggle 后测目标位置，反向 translateY 起步、transition 滑回 0；
  // 判定：仅 composer-centered 翻转沿生效（同值 toggle/群聊面板/减动效偏好不动画，零回归面）
  const composer = elements.composer || document.querySelector(".composer");
  const wasCentered = main.classList.contains("composer-centered");
  const animatable = Boolean(composer) && wasCentered !== centered && !window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  const firstRect = animatable ? composer.getBoundingClientRect() : null;
  main.classList.toggle("composer-centered", centered);
  if (animatable && firstRect) {
    const dy = firstRect.top - composer.getBoundingClientRect().top; // 退出居中=输入栏下移（dy 为负起步）
    if (Math.abs(dy) > 4) {
      composer.style.transition = "none";
      composer.style.transform = `translateY(${dy}px)`;
      requestAnimationFrame(() => {
        composer.style.transition = "transform 260ms cubic-bezier(.22, .8, .26, 1)";
        composer.style.transform = "";
        composer.addEventListener("transitionend", function clear() {
          composer.style.transition = "";
          composer.removeEventListener("transitionend", clear);
        }, { once: true });
      });
    } else {
      composer.style.transform = "";
      composer.style.transition = "";
    }
  }
  if (!centered) return;
  // 空态欢迎语：日常两选一；早上（5~11 时）合并早组四选一；深夜（22~5 时）合并夜组四选一（用户令）
  const greetingEl = empty.querySelector("h2");
  if (!greetingEl) return;
  const hour = new Date().getHours();
  const base = ["今天我们干什么？", "我们从哪开始？"];
  const morning = ["hi! 早起的鸟儿", "这么早？还是你吗？"];
  const night = ["hi！夜猫子", "还在挣？干完睡觉！"];
  const pool = hour >= 5 && hour < 11 ? base.concat(morning) : (hour >= 22 || hour < 5 ? base.concat(night) : base);
  greetingEl.textContent = pool[Math.floor(Math.random() * pool.length)];
}

function addMessage(kind, text = "", meta = {}) {
  elements.empty.hidden = true;
  updateEmptyLanding(); // v3.56.0：首条消息即刻退出居中形态
  const item = document.createElement("article");
  item.className = `message ${kind}`;
  // v3.35.6 群聊：成员名牌 header（assistant 消息带 meta.agent 时渲染 @成员名 + 类型徽章；
  // 模块二独立精神的界面体现——每个发言肉眼可辨归属，A 绝不冒充 B）
  if (meta.agent?.name) {
    item.classList.add("group-agent");
    const head = document.createElement("div");
    head.className = "agent-tag";
    const kindLabel = meta.agent.kind === "cloud" ? "云端" : meta.agent.kind === "ssh" ? "SSH" : meta.agent.kind === "ghost" ? "缺席" : "本机";
    head.textContent = `@${meta.agent.name} · ${kindLabel}`;
    // 成员配色（按名字哈希取色，亮暗主题均用主题内变量）
    item.dataset.agentName = meta.agent.name;
    head.classList.add(`agent-kind-${meta.agent.kind || "cloud"}`);
    item.append(head);
  }
  // v3.35.6 模块四：子 Agent 汇报=轻注记（样式弱化，可读但不当主角）
  if (meta.senderType === "subagent-result") {
    item.classList.add("subagent-note");
  }
  // 阉割版 Bridge Edition：云端AI 经 HTTP 桥注入的消息——气泡顶部强制徽章（文本本体另带
  // 「【云端AI消息 · 非用户本人】」前缀，双保险：前缀进 NAS Agent 上下文，徽章防人看走眼）
  if (meta.senderType === "cloud-ai") {
    const badge = document.createElement("div");
    badge.className = "cloudai-badge";
    badge.innerHTML = uiIcon("robot", 13) + " 云端AI发送 · 非用户本人"; // v3.58.0：emoji→内联 SVG（全常量文案）
    item.append(badge);
  }
  const content = document.createElement("div");
  content.className = "message-content";
  content.textContent = text;
  item.append(content);
  // v3.54.3（用户令「整个聊天气泡都可右键触发」）：右键触发改为 #messages 容器事件委托
  //（唯一挂点，见 addMessage 后委托段）——此处只落 kind 标记，供委托层还原菜单形态
  item.dataset.msgKind = kind;
  // v3.15.2 修复：v3.15.0 改智能滚动时误删了挂载行，消息从不进 DOM → 聊天区空白 + token 计数器上浮到 header（右上角假象）
  elements.messages.append(item);
  // v3.15.0 智能滚动：自己发的消息（user）始终滚底；其他（assistant/工具卡出现）仅当用户已在底部附近才跟随
  if (kind.startsWith("user") || isNearBottom()) elements.messages.scrollTop = elements.messages.scrollHeight;
  return item;
}

/** 用户是否停在聊天区底部附近（v3.15.0：Agent 输出时只有贴底才自动跟随，上滚看历史不再被拉回） */
function isNearBottom() {
  const el = elements.messages;
  return el.scrollHeight - el.scrollTop - el.clientHeight < 80;
}

// v3.54.3（用户令「在鼠标右键发送的聊天气泡时必须在左侧才可触发……整个聊天气泡都可右键触发」）：
// 右键菜单触发改造为 #messages 容器事件委托（唯一挂点，替代原 per-item 绑定）——
// ①closest(".message") 从实际点击目标向上找气泡：气泡内任何子元素（渲染块/代码块/表格/成员行）右键全命中；
// ②条带吸附：点在气泡外但同一水平行（消息条带左右空白）→吸附到该行消息弹出——气泡 fit-content
//   收缩后行内空白本不属于气泡事件区=真机「必须左侧/文字上才可弹」的实感来源，吸附根治；
// ③纯空白区（无消息行）不弹（保持原有无菜单行为）。
if (elements.messages) {
  elements.messages.addEventListener("contextmenu", (event) => {
    let item = event.target.closest?.(".message");
    if (!item) {
      for (const el of elements.messages.querySelectorAll(".message")) {
        const rect = el.getBoundingClientRect();
        if (event.clientY >= rect.top && event.clientY <= rect.bottom) { item = el; break; }
      }
    }
    if (!item) return;
    const kind = item.dataset.msgKind || (item.classList.contains("user") ? "user" : "assistant");
    event.preventDefault();
    showMessageContextMenu(event, item, kind);
  });
}

/**
 * v3.15.7 链接统一接管 — 防止主窗口被外链劫持（用户无返回键，被劫持后只能关掉应用重开）。
 * 背景：设置页 #cloud-key-hint 的服务商注册链接（deepseek/智谱等）没接拦截，Electron 默认行为
 * 是主窗口内部导航 → 整个聊天 UI 被替换成外部网站。此容器内所有 <a href> 一律 preventDefault
 * + openLink（IPC → shell.openExternal 走系统浏览器）；href 为空或 "#" 只拦不放。
 */
function bindExternalLinks(container, onError) {
  container?.querySelectorAll?.("a[href]").forEach((link) => {
    const href = (link.getAttribute("href") || "").trim();
    if (href === "" || href === "#") return; // 静态占位死链：拦截交给主进程兜底，不弹浏览器
    link.addEventListener("click", (event) => {
      event.preventDefault();
      window.agentChatPro.openLink(link.getAttribute("href")).catch((error) => { if (onError) onError(error); });
    });
  });
}

async function renderAssistant(item, text, renderOptions = {}) {
  const content = item.querySelector(".message-content");
  // v3.20.0 F5：```plan 约定块抽离渲染 Agent plan 面板（正文剥离该块不再重复显示；
  // 同消息内多个块只取最后一块=最新全局进度；AI 没输出 plan 块则零渲染）
  const plan = extractPlanBlocks(text);
  if (plan.hasPlan) renderPlanPanel(item, plan.last.map((line, i) => ({ index: i + 1, text: line, status: "" })), false);
  // v3.25.0：```ask_user 约定块抽离渲染选择卡（本函数是全部模式 assistant 正文唯一汇聚点
  // —— 云端真悬等工具卡之外，SSH/本机 claude/atomcode/custom 只要模型输出块即渲染；
  // 历史重放 static 定格禁点，本轮流式可点点选=发新消息）
  const asks = extractAskBlocks(plan.rest);
  asks.blocks.forEach((block) => renderAskBlockCard(item, block, Boolean(renderOptions.static)));
  // v3.50.0：```save_skill 约定块抽离渲染沉淀卡（同 ask 约定块路；确认后 IPC 落技能库）
  const skillBlocks = extractSkillBlocks(asks.rest);
  skillBlocks.blocks.forEach((block) => renderSkillBlockCard(item, block, Boolean(renderOptions.static)));
  content.innerHTML = await window.agentChatPro.renderMarkdown(skillBlocks.rest);
  content.classList.add("rendered");
  /* v3.53.0 可视化渲染位：完成态（含历史重放）扫 ```mermaid / ```echarts 块出图——流式半块不渲染 */
  window.AgentChatVisual?.scanVisualBlocks(content)?.catch?.(() => {});
  bindExternalLinks(content, (error) => alert(error.message));
  content.querySelectorAll("pre").forEach((pre) => {
    const copy = document.createElement("button");
    copy.className = "copy-code";
    copy.type = "button";
    copy.textContent = "复制";
    copy.addEventListener("click", async () => {
      await navigator.clipboard.writeText(pre.querySelector("code")?.textContent || pre.textContent);
      copy.textContent = "已复制";
      setTimeout(() => { copy.textContent = "复制"; }, 1200);
    });
    pre.append(copy);
  });
}

// v3.21.3 修复②：跨轮徽标（历史不做轮次重建——工具牌连排天然分组；本轮流式实时插入）
function appendRoundMark(answer, round, mark) {
  if (!answer) return;
  const node = document.createElement("div");
  node.className = "round-mark" + (mark ? " round-mark--notice" : "");
  // v3.24.9：可选自定义文案（截断自动续写提示）；缺省仍是轮次徽标
  node.textContent = mark ? String(mark) : `— 第 ${Number(round) || 1} 轮工具 —`;
  answer.append(node);
  if (isNearBottom()) elements.messages.scrollTop = elements.messages.scrollHeight;
}

// v3.21.3 修复②：v3.15.5~v3.21.2 期间注入正文的独立 `---` 分隔行剥除（只对带工具牌的云端消息调用）
function stripSeparatorLines(text) {
  return String(text || "").replace(/^[ \t]*-{3,}[ \t]*\n/gm, "\n").replace(/^[ \t]*-{3,}[ \t]*$/gm, "");
}

/* ── v3.24.0 思考过程折叠块 + AI 选择题提问卡片 ── */

/** v3.24.5 思考程度标签（豆包同款五档、不自创）：模型原生思考流无程度元数据，按思考字数启发式映射 */
const THINK_DEPTH_TIERS = [
  { min: 15000, label: "thinking continuously" },
  { min: 5000, label: "thinking most" },
  { min: 2000, label: "thinking more" },
  { min: 500, label: "thinking" },
  { min: 0, label: "little thinking" }
];

function thinkDepthLabel(words) {
  const n = Number(words) || 0;
  return (THINK_DEPTH_TIERS.find((tier) => n >= tier.min) || THINK_DEPTH_TIERS[THINK_DEPTH_TIERS.length - 1]).label;
}

/** 确保 assistant 气泡有思考折叠块（挂正文正上方；工具牌区仍在最上、plan 面板位置不变） */
function ensureThinkingBlock(item) {
  const content = item.querySelector(".message-content");
  let block = item.querySelector(".thinking-block");
  if (!block) {
    block = document.createElement("details");
    block.className = "thinking-block";
    const summary = document.createElement("summary");
    summary.textContent = "";
    appendLabeledIcon(summary, "think", "思考过程"); // v3.58.0：💭→内联 SVG
    const body = document.createElement("div");
    body.className = "thinking-body";
    block.append(summary, body);
    if (content) content.before(block); else item.append(block);
  }
  return block;
}

/** 流式思考增量（chat:event type:"thinking"）：折叠块正文追加 + 计数标题刷新；v3.24.5 记思考流起止时刻（真耗时测思考时窗，不含正文输出） */
function appendThinkingDelta(item, text) {
  if (!item || !text) return;
  const block = ensureThinkingBlock(item);
  const body = block.querySelector(".thinking-body");
  body.textContent += String(text);
  const now = performance.now();
  if (!block.dataset.thinkT0) block.dataset.thinkT0 = String(now);
  block.dataset.thinkT1 = String(now);
  const deltaSummary = block.querySelector("summary");
  deltaSummary.textContent = "";
  appendLabeledIcon(deltaSummary, "think", `思考过程（${body.textContent.length} 字 · 进行中…）`); // v3.58.0：💭→内联 SVG
  if (isNearBottom()) elements.messages.scrollTop = elements.messages.scrollHeight;
}

/** 静态思考块渲染（历史重放 msg.thinking；落库无耗时 → 标题只带字数+程度） */
function renderStaticThinking(item, thinking) {
  const value = String(thinking || "");
  if (!value.trim()) return;
  const block = ensureThinkingBlock(item);
  const body = block.querySelector(".thinking-body");
  body.textContent = value;
  const staticSummary = block.querySelector("summary");
  staticSummary.textContent = "";
  // v3.58.0：💭🧠→内联 SVG + 纯文字（深度词去图标不丢语义）
  appendLabeledIcon(staticSummary, "think", `思考过程（${value.length} 字 · ${thinkDepthLabel(value.length)}）`);
}

/** turn 终态：把「进行中…」字样收敛为定稿计数 + v3.24.5 元信息（⏱ 耗时=首末思考增量时窗差，一位小数；无时间数据时省略耗时段） */
function finalizeThinkingSummary(item) {
  if (!item) return;
  const block = item.querySelector(".thinking-block");
  if (!block) return;
  const body = block.querySelector(".thinking-body");
  if (!body || !body.textContent) return;
  const words = body.textContent.length;
  const t0 = Number(block.dataset.thinkT0);
  const t1 = Number(block.dataset.thinkT1);
  const secs = Number.isFinite(t0) && Number.isFinite(t1) && t1 >= t0 ? Number(((t1 - t0) / 1000).toFixed(1)) : null;
  const elapsed = secs !== null ? ` · ⏱ ${secs}s` : "";
  const finalSummary = block.querySelector("summary");
  finalSummary.textContent = "";
  appendLabeledIcon(finalSummary, "think", `思考过程（${words} 字${elapsed} · ${thinkDepthLabel(words)}）`); // v3.58.0：💭🧠→SVG（⏱ 属状态符号，本轮边界外）
}

/* ── v3.24.6 开发面板（右侧实时观察 AI 编辑中的文件；三模式共用工具事件流） ── */

const DEV_PANEL_WRITE_TOOLS = new Set(["Write", "Edit", "NotebookEdit", "write_file", "edit_file", "append_file"]);
const DEV_PANEL_READ_TOOLS = new Set(["Read", "read_file", "list_directory", "Glob", "Grep"]);
const DEV_PANEL_PATH_KEYS = ["file_path", "path", "notebook_path", "filePath", "notebookPath"];
const DEV_PANEL_ROLE_DESC = {
  assist: "人主机辅：AI 只是帮忙检查漏洞，和回答问题",
  lead: "机主人辅：AI 干活，用户用来监督和观察"
};
const DEV_PANEL_FEED_LIMIT = 30;

/** 工作区文件活动账本（key=文件路径；不随会话切换清空——面板是工作区视角） */
const devPanelItems = new Map();

function devPanelToolPath(tool) {
  const input = tool?.input && typeof tool.input === "object" ? tool.input : {};
  for (const key of DEV_PANEL_PATH_KEYS) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function devPanelBasename(p) {
  const raw = String(p || "");
  const idx = Math.max(raw.lastIndexOf("/"), raw.lastIndexOf("\\"));
  return idx >= 0 ? raw.slice(idx + 1) : raw;
}

/** 工具事件→账本记账（纯逻辑；返回 true=已入账本，调用方决定是否刷新 DOM） */
function devPanelAccount(tool) {
  if (!tool || typeof tool !== "object") return false;
  const name = String(tool.name || "");
  const write = DEV_PANEL_WRITE_TOOLS.has(name);
  const read = !write && DEV_PANEL_READ_TOOLS.has(name);
  if (!write && !read) return false;
  const filePath = devPanelToolPath(tool);
  if (!filePath) return false;
  const status = String(tool.status || "running");
  const entry = devPanelItems.get(filePath) || { path: filePath, name: devPanelBasename(filePath), op: write ? "edit" : "read", lastStatus: "idle", lastTs: 0, running: new Set() };
  if (status === "running") {
    if (write) entry.op = "edit";
    entry.running.add(String(tool.id || ""));
    entry.lastStatus = "queued";
  } else {
    entry.running.delete(String(tool.id || ""));
    entry.lastStatus = status === "failed" || status === "denied" ? "failed" : status === "completed" ? "ok" : "idle";
  }
  entry.lastTs = Date.now();
  entry.lastTool = name;
  devPanelItems.set(filePath, entry);
  return true;
}

function devPanelClock(ts) {
  const d = new Date(Number(ts) || Date.now());
  const two = (v) => String(v).padStart(2, "0");
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** 面板 DOM 渲染：空态/正在编辑/最近活动 + 折叠窄条小进度同步 */
function renderDevPanel() {
  const empty = document.querySelector("#dev-empty");
  const active = document.querySelector("#dev-active");
  const activeFile = document.querySelector("#dev-active-file");
  const feed = document.querySelector("#dev-feed");
  const railDot = document.querySelector("#dev-rail-dot");
  const railLabel = document.querySelector("#dev-rail-label");
  if (!empty || !active || !activeFile || !feed) return;
  const items = [...devPanelItems.values()].sort((a, b) => b.lastTs - a.lastTs);
  if (!items.length) {
    empty.hidden = false;
    active.hidden = true;
    feed.replaceChildren();
    if (railDot) railDot.classList.remove("busy");
    if (railLabel) railLabel.textContent = "开发";
    return;
  }
  empty.hidden = true;
  const editing = items.find((it) => it.op === "edit" && it.running.size > 0);
  active.hidden = !editing;
  if (editing) {
    activeFile.textContent = editing.path;
    activeFile.title = editing.path;
  }
  if (railDot) railDot.classList.toggle("busy", Boolean(editing));
  if (railLabel) railLabel.textContent = editing ? devPanelBasename(editing.path) : "开发";
  feed.replaceChildren();
  // v3.60.0（DSH「本轮 AI 改动」视角的开发面板式落地，克制不引 diff/提交面）：
  // feed 分两组——「本轮改动」（AI 写过的文件）置顶在前，「只读查看」在后；总条数上限不变
  const changed = items.filter((it) => it.op === "edit");
  const viewedOnly = items.filter((it) => it.op !== "edit");
  const groups = [
    { label: "本轮改动", list: changed },
    { label: "只读查看", list: viewedOnly }
  ];
  let rowCount = 0;
  for (const group of groups) {
    if (!group.list.length) continue;
    const head = document.createElement("div");
    head.className = "dev-feed-group";
    head.textContent = group.label;
    feed.append(head);
    for (const it of group.list) {
      if (rowCount >= DEV_PANEL_FEED_LIMIT) break;
      rowCount += 1;
      const row = document.createElement("div");
      row.className = "dev-feed-row";
      const dot = document.createElement("span");
      dot.className = "dev-feed-dot " + (it.running.size > 0 ? "queued" : it.lastStatus === "failed" ? "failed" : it.op === "edit" ? "edit" : "read");
      const name = document.createElement("span");
      name.className = "dev-feed-name";
      name.textContent = it.name;
      name.title = it.path;
      const op = document.createElement("span");
      op.className = "dev-feed-op";
      op.textContent = it.op === "edit" ? (it.running.size > 0 ? "编辑中" : "已编辑") : (it.running.size > 0 ? "查看中" : "已查看");
      const time = document.createElement("span");
      time.className = "dev-feed-time";
      time.textContent = devPanelClock(it.lastTs);
      row.append(dot, name, op, time);
      feed.append(row);
    }
  }
}

/** 主备模式 pill 渲染与记忆 */
function renderDevPanelRole(role) {
  const norm = role === "lead" ? "lead" : "assist";
  const on = document.querySelector(norm === "lead" ? "#dev-role-lead" : "#dev-role-assist");
  const off = document.querySelector(norm === "lead" ? "#dev-role-assist" : "#dev-role-lead");
  if (on) on.classList.add("active");
  if (off) off.classList.remove("active");
  const desc = document.querySelector("#dev-role-desc");
  if (desc) desc.textContent = DEV_PANEL_ROLE_DESC[norm];
  localStorage.setItem("acp-dev-panel-role", norm);
}

// ══════════ v3.47.0 开发面板 IDE 编辑（文件树 + VS Code 式编辑弹窗） ══════════
// 面板加「📁 文件」页签=工作目录文件树（SSH=远端 SFTP 原位；本机/云端=本机工作目录——与 AI
// 执行空间同一目录世界）；点文件弹 <dialog> 编辑器：左侧已开文件页签（脏 ●）+ 右侧行号编辑区
// + Ctrl+S 保存 + 顶部新建文件。路径安全/模式路由/大小与二进制把关全在主进程 dev-ide.cjs。
const ideState = {
  tab: "activity",
  expanded: new Set([""]),       // 已展开目录（rel；"" = 工作目录根）
  entries: new Map(),            // rel → [{name, type, size, hidden}]
  truncated: new Map(),          // rel → 目录超限截断标记
  tabs: [],                      // 已开文件 [{rel, content, initial, dirty, size, mode, lines}]
  active: -1,
  spaceMode: "",                 // 当前工作空间（主进程裁定 ssh/cloud/local；v3.48.1 空间守卫）
  gitStatus: null                // v3.60.0 工作目录 git 状态（rel → 状态码；null=无仓库/SSH 面）
};

function ideModeLabel(mode) {
  return mode === "ssh" ? "SSH 远端" : mode === "cloud" ? "云·本机目录" : "本机工作目录";
}

function ideFormatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)}M`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)}K`;
  return `${n}B`;
}

async function ideLoadDir(rel) {
  try {
    const result = await window.agentChatPro.devIdeList({ rel: String(rel || "") });
    // v3.48.1 空间守卫：连接模式切换后主进程裁定的工作空间变了——旧树缓存/已开页签属于旧
    // 空间，保留会视图欺骗（树上显旧空间目录而读写落新空间）且陈旧页签内容可能覆盖新空间
    // 同名文件。检测到换空间即清树缓存+展开态+收掉全部编辑页签（弹窗开着也一并关）重建。
    if (ideState.spaceMode && ideState.spaceMode !== result.mode) {
      ideState.entries.clear();
      ideState.truncated.clear();
      ideState.expanded = new Set([""]);
      ideState.tabs = [];
      ideState.active = -1;
      ideCloseDialogForced();
    }
    ideState.spaceMode = result.mode;
    ideState.entries.set(rel, result.entries || []);
    ideState.truncated.set(rel, Boolean(result.truncated));
    // v3.60.0：仅根目录响应携带 gitStatus（子目录 undefined=保留旧值；null=无仓库/SSH 面清空）
    if (rel === "" && Object.prototype.hasOwnProperty.call(result, "gitStatus")) {
      ideState.gitStatus = result.gitStatus || null;
    }
    const head = document.querySelector("#dev-files-space");
    if (head) head.textContent = `${ideModeLabel(result.mode)} · ${result.abs || ""}`;
    if (Number(ideState.truncated.get(rel)) === 0) ideState.truncated.delete(rel);
    renderDevTree();
  } catch (error) {
    renderDevTreeMessage(`文件树加载失败：${error?.message || error}`);
  }
}

/** 空间切换收口：不经确认静默关编辑弹窗（旧空间页签已随守卫清空，无可失） */
function ideCloseDialogForced() {
  const dialog = document.querySelector("#ide-dialog");
  if (dialog?.open) dialog.close();
}

function renderDevTreeMessage(text) {
  const tree = document.querySelector("#dev-tree");
  if (tree) {
    tree.replaceChildren();
    const row = document.createElement("div");
    row.className = "dev-tree-note";
    row.textContent = text;
    tree.append(row);
  }
}

function ideRelOf(entry, parentRel) {
  return parentRel ? `${parentRel}/${entry.name}` : entry.name;
}

function renderDevTree() {
  const tree = document.querySelector("#dev-tree");
  if (!tree) return;
  if (!ideState.entries.has("")) {
    void ideLoadDir("");
    return;
  }
  tree.replaceChildren();
  const rows = ideBuildRows("", 0);
  for (const row of rows) tree.append(row);
}

function ideBuildRows(rel, depth) {
  const rows = [];
  const entries = ideState.entries.get(rel) || [];
  for (const entry of entries) {
    const childRel = ideRelOf(entry, rel);
    const expandedDir = entry.type === "dir" && ideState.expanded.has(childRel);
    const row = document.createElement("div");
    row.className = `dev-tree-row${entry.hidden ? " hidden-file" : ""}`;
    row.style.paddingLeft = `${8 + depth * 14}px`;
    row.title = childRel;
    const icon = document.createElement("span");
    icon.className = "tree-icon";
    icon.textContent = entry.type === "dir" ? (expandedDir ? "📂" : "📁") : "📄";
    const labelName = document.createElement("span");
    labelName.className = "tree-name";
    labelName.textContent = entry.name;
    row.append(icon, labelName);
    // v3.60.0：git 状态着色（DSH 文件树形态参照）——M=已修改 / ??=未跟踪；徽标点跟随行
    if (entry.type === "file" && ideState.gitStatus && ideState.gitStatus[childRel]) {
      const code = ideState.gitStatus[childRel];
      row.classList.add(code === "??" ? "dev-tree-untracked" : "dev-tree-git-modified");
      const badge = document.createElement("span");
      badge.className = "tree-git-badge";
      badge.textContent = code === "??" ? "U" : code.replace(/\s/g, "") === "A" ? "A" : "M";
      badge.title = code === "??" ? "未跟踪（新文件）" : `git 状态：${code}`;
      row.append(badge);
    }
    if (entry.type === "file" && entry.size) {
      const size = document.createElement("span");
      size.className = "size";
      size.textContent = ideFormatSize(entry.size);
      row.append(size);
    }
    // v3.50.3（IDE 补账）：文件行操作钮（hover 显形）——目录不产钮（删除/改名只对文件开放）
    if (entry.type === "file") {
      const renameBtn = document.createElement("button");
      renameBtn.type = "button";
      renameBtn.className = "tree-act";
      renameBtn.innerHTML = uiIcon("pencil", 13); // v3.58.0：emoji→内联 SVG
      renameBtn.title = "重命名/移动文件";
      if (!entry.size) renameBtn.style.marginLeft = "auto"; // 无 size 时承担推右
      renameBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        ideStartInlineRename(row, labelName, childRel);
      });
      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "tree-act";
      deleteBtn.textContent = "🗑";
      deleteBtn.title = "删除文件";
      deleteBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        void ideDeleteFile(childRel);
      });
      row.append(renameBtn, deleteBtn);
    }
    row.addEventListener("click", async () => {
      if (entry.type === "dir") {
        if (ideState.expanded.has(childRel)) {
          ideState.expanded.delete(childRel);
          renderDevTree();
        } else {
          ideState.expanded.add(childRel);
          if (!ideState.entries.has(childRel)) await ideLoadDir(childRel);
          else renderDevTree();
        }
      } else {
        void ideOpenFile(childRel);
      }
    });
    rows.push(row);
    if (entry.type === "dir" && expandedDir) rows.push(...ideBuildRows(childRel, depth + 1));
  }
  if (ideState.truncated.get(rel)) {
    const note = document.createElement("div");
    note.className = "dev-tree-note";
    note.textContent = `…仅显示前 ${entries.length} 条（目录超限）`;
    rows.push(note);
  }
  return rows;
}

// ── 编辑弹窗 ──
function ideTitleOf(tab) {
  return `${ideModeLabel(tab?.mode)} · ${tab?.rel || ""}${tab?.dirty ? " ●" : ""}`;
}

function ideRenderStatus(tab, note) {
  const lines = String(tab?.content || "").split("\n").length;
  const bytes = String(tab?.content || "").length;
  const bar = document.querySelector("#ide-status");
  if (bar) bar.textContent = `${note ? `${note} · ` : ""}${lines} 行 · ${bytes} 字符${tab?.dirty ? " · 未保存" : " · 已保存"}`;
}

function ideRenderGutter(content, editor) {
  const gutter = document.querySelector("#ide-gutter");
  if (!gutter) return;
  const lines = Math.max(1, Math.min(String(content || "").split("\n").length, 99999));
  const seq = [];
  for (let i = 1; i <= lines; i++) seq.push(String(i));
  gutter.textContent = seq.join("\n");
  if (editor) gutter.scrollTop = editor.scrollTop;
}

// ── v3.50.3（IDE 补账）：pre 覆盖层语法高亮 ──
// pre#ide-hl 铺底 + textarea 文字透明/光标可见；每次内容或 rel 变化重漆。
// innerHTML 的内容全部来自 ideHighlightToHtml（token 文本先 escapeHtml，标签只产自
// 固定白名单 span 模板）——无任何未转义原文本进入 DOM 的向量。
// 滚动同步与 gutter 同型：textarea 是滚动主（scroll 事件把 scrollTop/Left 复制给 pre）。
function idePaintHighlight(tab, force) {
  const pre = document.querySelector("#ide-hl");
  const editor = document.querySelector("#ide-editor");
  if (!pre || !tab) return;
  const content = String(tab.content || "");
  const hl = window.IdeHighlight;
  if (!force && tab.hlSource === content && tab.hlRel === tab.rel) return; // 未变跳过（防抖兜底）
  tab.hlSource = content;
  tab.hlRel = tab.rel;
  if (hl && typeof hl.ideHighlightToHtml === "function") {
    pre.innerHTML = hl.ideHighlightToHtml(tab.rel, content);
  } else {
    pre.textContent = content; // 高亮器缺席（异常场景）降级为纯文本铺底，编辑不受影响
  }
  if (editor) {
    pre.scrollTop = editor.scrollTop;
    pre.scrollLeft = editor.scrollLeft;
  }
}

let ideHlTimer = 0;
function ideQueueHighlight(tab) {
  clearTimeout(ideHlTimer);
  ideHlTimer = setTimeout(() => idePaintHighlight(tab), 60); // 连续输入 60ms 防抖重漆
}

function ideRenderTabs() {
  const side = document.querySelector("#ide-tabs");
  if (!side) return;
  side.replaceChildren();
  ideState.tabs.forEach((tab, index) => {
    const row = document.createElement("div");
    row.className = `ide-tab-row${index === ideState.active ? " active" : ""}`;
    row.title = tab.rel;
    row.addEventListener("click", () => ideActivate(index));
    const name = document.createElement("span");
    name.className = "ide-tab-name";
    name.textContent = tab.rel;
    row.append(name);
    if (tab.dirty) {
      const dot = document.createElement("span");
      dot.className = "ide-tab-dirty";
      dot.textContent = "●";
      row.append(dot);
    }
    const close = document.createElement("button");
    close.type = "button";
    close.className = "ide-tab-close";
    close.textContent = "✕";
    close.title = "关闭此文件";
    close.addEventListener("click", (event) => {
      event.stopPropagation();
      ideCloseTab(index);
    });
    row.append(close);
    side.append(row);
  });
}

function ideActivate(index) {
  if (index < 0 || index >= ideState.tabs.length) return;
  ideState.active = index;
  const tab = ideState.tabs[index];
  const editor = document.querySelector("#ide-editor");
  editor.value = tab.content;
  editor.scrollTop = 0;
  editor.scrollLeft = 0;
  ideRenderGutter(tab.content, editor);
  idePaintHighlight(tab, true); // v3.50.3：切页签即时重漆（rel 变了必须 force 跳过缓存短路的空窗）
  const title = document.querySelector("#ide-title");
  if (title) title.textContent = ideTitleOf(tab);
  const meta = document.querySelector("#ide-meta");
  if (meta) meta.textContent = `${String(tab.content).split("\n").length} 行`;
  ideRenderTabs();
  ideRenderStatus(tab, "");
}

async function ideOpenFile(rel) {
  const dialog = document.querySelector("#ide-dialog");
  const existing = ideState.tabs.findIndex((tab) => tab.rel === rel);
  if (existing > -1) {
    ideActivate(existing);
    if (dialog && !dialog.open) dialog.showModal();
    return;
  }
  try {
    const result = await window.agentChatPro.devIdeRead({ rel });
    const content = String(result?.content ?? "");
    ideState.tabs.push({ rel, content, initial: content, dirty: false, size: Number(result?.size || 0), mode: result?.mode || "", lines: content.split("\n").length });
    ideActivate(ideState.tabs.length - 1);
    if (dialog && !dialog.open) dialog.showModal();
  } catch (error) {
    setConnection(`打开文件失败：${error?.message || error}`, "error");
  }
}

async function ideSave() {
  const tab = ideState.tabs[ideState.active];
  if (!tab) return;
  try {
    const result = await window.agentChatPro.devIdeWrite({ rel: tab.rel, content: tab.content });
    tab.initial = tab.content;
    tab.dirty = false;
    tab.size = Number(result?.size ?? tab.content.length);
    const title = document.querySelector("#ide-title");
    if (title) title.textContent = ideTitleOf(tab);
    ideRenderStatus(tab, `已保存 · ${tab.size} 字节`);
    ideRenderTabs();
  } catch (error) {
    ideRenderStatus(tab, `保存失败：${error?.message || error}`);
  }
}

function ideCloseTab(index) {
  const tab = ideState.tabs[index];
  if (!tab) return;
  if (tab.dirty && !window.confirm(`「${tab.rel}」有未保存的修改，关闭将放弃这些修改。确定关闭？`)) return;
  ideState.tabs.splice(index, 1);
  const next = Math.min(index, ideState.tabs.length - 1);
  if (next > -1) {
    ideActivate(next);
  } else {
    ideState.active = -1;
    ideRenderTabs();
    const dialog = document.querySelector("#ide-dialog");
    if (dialog?.open) dialog.close();
  }
}

function ideCloseDialog() {
  const dirty = ideState.tabs.some((tab) => tab.dirty);
  if (dirty && !window.confirm("有未保存的修改（修改会留在编辑器页签里，下次打开继续），确认离开？")) return;
  const dialog = document.querySelector("#ide-dialog");
  if (dialog?.open) dialog.close();
}

// ── 面板页签切换 + 树操作接线（一次性挂点） ──
function ideSwitchPanelTab(which) {
  ideState.tab = which;
  document.querySelector("#dev-tab-activity-toggle")?.classList.toggle("active", which === "activity");
  document.querySelector("#dev-tab-files-toggle")?.classList.toggle("active", which === "files");
  document.querySelector("#dev-tab-activity")?.toggleAttribute("hidden", which !== "activity");
  document.querySelector("#dev-tab-files")?.toggleAttribute("hidden", which !== "files");
  if (which === "files" && !ideState.entries.has("")) void ideLoadDir("");
}

async function ideCreateFile() {
  const input = document.querySelector("#dev-files-newinput");
  const rel = String(input?.value || "").trim().replace(/\\/g, "/");
  if (!rel) {
    renderDevTreeMessage("请输入文件路径（如 src/new.js）");
    return;
  }
  if (rel.startsWith("/")) {
    renderDevTreeMessage("请输入工作目录内的相对路径");
    return;
  }
  try {
    await window.agentChatPro.devIdeCreate({ rel });
    const parent = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
    ideState.expanded.add(parent);
    // v3.48.1：刷新统一走 ideLoadDir（空间守卫+截断态+空间标签全部在同一处口径，分叉面归零）
    await ideLoadDir(parent);
    document.querySelector("#dev-files-newbox").hidden = true;
    if (input) input.value = "";
    void ideOpenFile(rel);
  } catch (error) {
    renderDevTreeMessage(`新建失败：${error?.message || error}`);
  }
}

// ── v3.50.3（IDE 补账）：文件删除 / 重命名·移动（树上文件行操作钮发起）──
// 目录只在树上开放删除/改名（主进程 dev-ide 双面目录一律拒）；页签联动：
// 删除=同名页签静默收掉（文件已不存在，脏内容无可留）；改名=页签 rel 同步。

/** 树头提示（复用 renderDevTreeMessage，2.5s 恢复正常树视图） */
function ideTreeToast(text) {
  renderDevTreeMessage(text);
  clearTimeout(ideTreeToast.timer);
  ideTreeToast.timer = setTimeout(() => renderDevTree(), 2500);
}

function ideParentRelOf(rel) {
  return rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
}

async function ideDeleteFile(rel) {
  if (!window.confirm(`删除文件「${rel}」？此操作不可撤销。`)) return;
  try {
    await window.agentChatPro.devIdeDelete({ rel });
    // 同名已开页签静默收掉（不弹 dirty 确认——磁盘上已无该文件，脏内容没有保存去向）
    const idx = ideState.tabs.findIndex((tab) => tab.rel === rel);
    if (idx > -1) {
      ideState.tabs.splice(idx, 1);
      if (ideState.active === idx) {
        const next = Math.min(idx, ideState.tabs.length - 1);
        ideState.active = -1; // 先归位，让 ideActivate 走全量重置
        if (next > -1) ideActivate(next);
        else ideCloseDialogForced();
      } else if (ideState.active > idx) {
        ideState.active -= 1;
      }
      ideRenderTabs();
    }
    await ideLoadDir(ideParentRelOf(rel));
    ideTreeToast(`已删除 ${rel}`);
  } catch (error) {
    ideTreeToast(`删除失败：${error?.message || error}`);
  }
}

function ideStartInlineRename(row, labelName, rel) {
  if (row.querySelector(".tree-rename")) return; // 已在改名中
  const parentRel = ideParentRelOf(rel);
  const oldName = rel.slice(rel.lastIndexOf("/") + 1);
  const input = document.createElement("input");
  input.className = "tree-rename";
  input.value = oldName;
  input.spellcheck = false;
  input.title = "Enter 确认 · Esc 取消（可直接输 a/b.txt 移动到子目录）";
  labelName.replaceWith(input);
  input.focus();
  input.select();
  let settled = false;
  const finish = () => { // 回滚：重画树（label 还原）
    if (settled) return;
    settled = true;
    renderDevTree();
  };
  input.addEventListener("click", (event) => event.stopPropagation()); // 防触发行 click（打开文件）
  input.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      finish();
      return;
    }
    if (event.key !== "Enter") return;
    event.preventDefault();
    const newName = String(input.value || "").trim().replace(/\\/g, "/");
    if (!newName || newName === oldName) {
      finish();
      return;
    }
    const to = parentRel ? `${parentRel}/${newName}` : newName;
    settled = true; // 走确认流程：不再由 blur/Escape 回滚
    void ideConfirmRename(rel, to, parentRel);
  });
  input.addEventListener("blur", () => finish());
}

async function ideConfirmRename(rel, to, parentRel) {
  try {
    await window.agentChatPro.devIdeRename({ rel, to });
    // 已开页签 rel 同步（改名后脏页签继续有效；active 标题随 ideTitleOf 即时更新）
    ideState.tabs.forEach((tab) => {
      if (tab.rel === rel) tab.rel = to;
    });
    const active = ideState.tabs[ideState.active];
    if (active) {
      const title = document.querySelector("#ide-title");
      if (title) title.textContent = ideTitleOf(active);
    }
    ideRenderTabs();
    await ideLoadDir(parentRel);
    // 移动到子目录：目标父目录也刷新并顺手展开
    const toParent = ideParentRelOf(to);
    if (toParent && toParent !== parentRel) {
      ideState.expanded.add(toParent);
      await ideLoadDir(toParent);
    }
    // 目标文件若有已开页签同名（理论上主进程已拒，防御性再清一次缓存短路即可）
    const tab = ideState.tabs[ideState.active];
    if (tab) tab.hlRel = ""; // 强制下次重漆（rel 变了）
  } catch (error) {
    renderDevTree();
    ideTreeToast(`重命名失败：${error?.message || error}`);
  }
}

document.querySelector("#dev-tab-activity-toggle")?.addEventListener("click", () => ideSwitchPanelTab("activity"));
document.querySelector("#dev-tab-files-toggle")?.addEventListener("click", () => ideSwitchPanelTab("files"));
document.querySelector("#dev-files-refresh")?.addEventListener("click", async () => {
  ideState.entries.clear();
  ideState.truncated.clear();
  ideState.expanded = new Set([""]);
  await ideLoadDir("");
});
document.querySelector("#dev-files-new")?.addEventListener("click", () => {
  const box = document.querySelector("#dev-files-newbox");
  if (box) box.hidden = !box.hidden;
  document.querySelector("#dev-files-newinput")?.focus();
});
document.querySelector("#dev-files-newcancel")?.addEventListener("click", () => {
  const box = document.querySelector("#dev-files-newbox");
  const input = document.querySelector("#dev-files-newinput");
  if (box) box.hidden = true;
  if (input) input.value = "";
});
document.querySelector("#dev-files-newconfirm")?.addEventListener("click", () => void ideCreateFile());
document.querySelector("#dev-files-newinput")?.addEventListener("keydown", (event) => {
  if (event.key === "Enter") void ideCreateFile();
});
document.querySelector("#ide-save")?.addEventListener("click", () => void ideSave());
document.querySelector("#ide-close")?.addEventListener("click", () => ideCloseDialog());
document.querySelector("#ide-dialog")?.addEventListener("cancel", (event) => {
  event.preventDefault();
  ideCloseDialog();
});
const ideEditorEl = document.querySelector("#ide-editor");
ideEditorEl?.addEventListener("scroll", () => {
  const gutter = document.querySelector("#ide-gutter");
  if (gutter) gutter.scrollTop = ideEditorEl.scrollTop;
  // v3.50.3：pre 覆盖层随 textarea 滚动（textarea 是滚动主，pre 指针穿透零事件）
  const hl = document.querySelector("#ide-hl");
  if (hl) {
    hl.scrollTop = ideEditorEl.scrollTop;
    hl.scrollLeft = ideEditorEl.scrollLeft;
  }
});
ideEditorEl?.addEventListener("input", () => {
  const tab = ideState.tabs[ideState.active];
  if (!tab) return;
  tab.content = ideEditorEl.value;
  tab.dirty = tab.content !== tab.initial;
  const newLines = String(tab.content).split("\n").length;
  if (newLines !== tab.lines) {
    tab.lines = newLines;
    ideRenderGutter(tab.content, ideEditorEl);
    const meta = document.querySelector("#ide-meta");
    if (meta) meta.textContent = `${newLines} 行`;
  }
  const title = document.querySelector("#ide-title");
  if (title) title.textContent = ideTitleOf(tab);
  ideRenderStatus(tab, "");
  ideQueueHighlight(tab); // v3.50.3：60ms 防抖重漆（内容变了缓存失效）
});
ideEditorEl?.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && String(event.key).toLowerCase() === "s") {
    event.preventDefault();
    void ideSave();
  }
});

/** v3.52.1 ask 选项渲染归一化（防御纵深，与主进程 cloud-tools.normalizeAskOption 同语义）：
 *  事件 options 理论上已是主进程清洗后的字符串（v3.52.1 单聊/群聊两处工具路已归一），
 *  但历史消息重放/桥旧数据/未来协议面若带对象（{label:"…"}）也不再渲染 [object Object]；
 *  完全不可读的选项（无任何常见名称字段）返回 ""，调用方跳过该按钮。 */
function normalizeRendererAskOption(option) {
  if (typeof option === "string") return option.trim();
  if (typeof option === "number" || typeof option === "boolean") return String(option);
  if (option && typeof option === "object") {
    for (const key of ["label", "text", "option", "name", "title", "value", "answer", "content", "desc", "description"]) {
      const value = option[key];
      if (typeof value === "string" && value.trim()) return value.trim();
      if (typeof value === "number" || typeof value === "boolean") return String(value);
    }
  }
  return "";
}

/** 选择题卡片构建（云端 ipc 应答 / SSH 近似回发两个通道共用骨架；disabled=历史定格）；
 *  v3.59.0：卡内自带小输入栏（onFreeText=自由回答提交回调）——出题后不必滚回主输入栏，
 *  就近打字回车直接发；主输入栏回车经 firstActiveAskCard 路由转移到这里再发送 */
function buildAskUserCard(payload, disabled, onPick, onFreeText) {
  const card = document.createElement("div");
  card.className = "ask-card";
  const label = document.createElement("div");
  label.className = "ask-label";
  label.textContent = "❓ AI 向你提问（单选）";
  const question = document.createElement("div");
  question.className = "ask-question";
  question.textContent = payload.question || "";
  const row = document.createElement("div");
  row.className = "ask-options";
  card.append(label, question, row);
  for (const rawOption of payload.options || []) {
    const optionText = normalizeRendererAskOption(rawOption);
    if (!optionText) continue; // v3.52.1：完全不可读的选项不渲染按钮（宁少一个按钮不出 [object Object]）
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ask-option";
    button.textContent = optionText;
    button.disabled = Boolean(disabled);
    if (disabled) button.classList.add("dim");
    button.addEventListener("click", () => onPick(card, button, optionText));
    row.append(button);
  }
  if (typeof onFreeText === "function") {
    const typedRow = document.createElement("div");
    typedRow.className = "ask-typed-row";
    const typed = document.createElement("input");
    typed.type = "text";
    typed.className = "ask-typed";
    typed.placeholder = "或直接输入你的回答，回车发送…";
    typed.disabled = Boolean(disabled);
    typed.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.isComposing || event.shiftKey) return;
      const text = String(typed.value || "").trim();
      if (!text || card.classList.contains("answered")) return;
      onFreeText(card, text);
    });
    typedRow.append(typed);
    card.append(typedRow);
    if (!disabled) activeAskCards.add(card);
  }
  return card;
}

/** 点选后的视觉定格（选中高亮 + 其余压暗 + 「已选择」注记） */
function markAskCardAnswered(card, button, optionText) {
  activeAskCards.delete(card); // v3.59.0：已作答卡退出活跃集（主输入栏回车恢复正常发送）
  card.classList.add("answered");
  card.querySelectorAll(".ask-option").forEach((other) => {
    other.disabled = true;
    if (other !== button) other.classList.add("dim");
  });
  button.classList.add("picked");
  const note = document.createElement("div");
  note.className = "ask-picked-note";
  note.textContent = `已选择：${optionText}`;
  card.append(note);
  return note;
}

/** v3.59.0 自由回答的视觉定格（输入栏禁用+「已回答：N」注记；note 可传=云端 stale 后续改写） */
function markAskCardTyped(card, text, note) {
  activeAskCards.delete(card);
  card.classList.add("answered");
  card.querySelectorAll(".ask-option").forEach((other) => { other.disabled = true; other.classList.add("dim"); });
  const typed = card.querySelector(".ask-typed");
  if (typed) typed.disabled = true;
  if (!note) {
    note = document.createElement("div");
    note.className = "ask-picked-note";
    card.append(note);
  }
  note.textContent = `已回答：${text}`;
  return note;
}

/** v3.59.0 活跃 ask 卡（未作答且在档）——主输入栏回车路由的判定源 */
const activeAskCards = new Set();

function firstActiveAskCard() {
  for (const card of activeAskCards) {
    if (!document.contains(card)) { activeAskCards.delete(card); continue; } // 切对话后的死引用清理
    return card;
  }
  return null;
}

/** v3.59.0 主输入栏草稿转移到 ask 卡小输入栏（第一下回车=转移，第二下回车=小栏发送）
 *  ——用户守则：出题期间想打别的字也会被引到就近回答位，防错发成普通消息 */
function routeDraftToAskCard(card, draft) {
  const typed = card.querySelector(".ask-typed");
  if (!typed || typed.disabled) return false;
  typed.value = draft;
  elements.prompt.value = "";
  typed.focus();
  return true;
}

/** 云端选择卡：点选 → IPC ask-user:answer → 工具循环悬等 resolve，AI 拿到选择继续 */
function renderCloudAskUserCard(item, event) {
  if (!item || item.querySelector(".ask-card")) return;
  const card = buildAskUserCard(event, false, async (cardEl, button, optionText) => {
    if (cardEl.classList.contains("answered")) return;
    const note = markAskCardAnswered(cardEl, button, optionText);
    try {
      const result = await window.agentChatPro.answerAskUser({ callId: event.callId, label: optionText });
      if (result && result.ok === false) {
        note.textContent = "该提问已失效（已超时或任务已停止），请直接输入回复。";
        note.classList.add("stale");
      }
    } catch (error) {
      note.textContent = `应答失败：${error.message}，请直接输入回复。`;
      note.classList.add("stale");
    }
  }, async (cardEl, text) => {
    // v3.59.0：自由回答走同一条悬等 IPC——AI 收到的是你打的原文（自定义回答形态）
    const note = markAskCardTyped(cardEl, text);
    try {
      const result = await window.agentChatPro.answerAskUser({ callId: event.callId, label: text });
      if (result && result.ok === false) {
        note.textContent = "该提问已失效（已超时或任务已停止），请直接输入回复。";
        note.classList.add("stale");
      }
    } catch (error) {
      note.textContent = `应答失败：${error.message}，请直接输入回复。`;
      note.classList.add("stale");
    }
  });
  item.append(card);
  if (isNearBottom()) elements.messages.scrollTop = elements.messages.scrollHeight;
}

/** SSH 特化选择卡（claude AskUserQuestion 工具事件）：点选=把选择作为新消息发出（体验一致近似） */
function renderSshAskUserCard(item, tool) {
  if (!item || item.querySelector(".ask-card")) return;
  const input = tool?.input && typeof tool.input === "object" ? tool.input : {};
  const first = Array.isArray(input.questions) && input.questions.length ? input.questions[0] : {};
  const rawOptions = Array.isArray(input.options) && input.options.length ? input.options : Array.isArray(first.options) ? first.options : [];
  const options = rawOptions
    .map((option) => (typeof option === "string" ? option : option && option.label ? String(option.label) : ""))
    .filter(Boolean)
    .slice(0, 4);
  const done = tool?.status === "completed";
  const card = buildAskUserCard(
    { question: String(input.question || first.question || ""), options },
    Boolean(done), // 历史消息定格禁用；进行中可点（点选时 busy 兜底回滚+提示）
    (cardEl, button, optionText) => {
      if (cardEl.classList.contains("answered")) return;
      if (activeId) {
        // 任务仍在处理：回滚视觉，提示手动发送（SSH print 链路没有悬等回传通道）
        cardEl.classList.remove("answered");
        cardEl.querySelectorAll(".ask-option").forEach((other) => { other.disabled = false; });
        cardEl.querySelector(".ask-picked-note")?.remove();
        setConnection("任务仍在处理中；请等待结束或直接在输入栏发送你的选择。", "connected");
        return;
      }
      markAskCardAnswered(cardEl, button, optionText);
      sendMessage(`我选择：${optionText}`);
    },
    (cardEl, text) => {
      if (activeId) {
        setConnection("任务仍在处理中；请等待结束后再输入回答。", "connected");
        return;
      }
      markAskCardTyped(cardEl, text);
      sendMessage(text); // v3.59.0：SSH 自由回答同款原文回发
    }
  );
  // 历史消息（定格）一律禁用；进行中任务先禁用防止误点（busy 检查兜底仍保留）
  if (done) card.querySelectorAll(".ask-option").forEach((other) => { other.disabled = true; other.classList.add("dim"); });
  item.append(card);
  if (isNearBottom()) elements.messages.scrollTop = elements.messages.scrollHeight;
}

/** SSH AskUserQuestion 工具识别（本机 claude 引擎同款工具名） */
function isAskUserTool(tool) {
  return String(tool?.name || "") === "AskUserQuestion";
}

// ══════════ v3.47.0 折叠带：工具流执行中收纳 + 类型统计 ══════════
// 用户痛点：AI 连跑成千上万条命令时消息流无限拉长，切回来要滑半天才能看全。
// 改造：每个回复气泡的工具列表**执行中即折叠**（复用 finalized:not(.expanded) 藏明细），
// 折叠头实时统计「已执行 N 条 + 类型计数（只读/写入/删除/命令/网络/其它）+ 正在执行哪一条」，
// 点开才建明细卡；明细按到达序只建最近 TOOL_DETAIL_MAX 张，更早的省略（计数仍在统计里）。
// 账本（per 气泡 WeakMap）是权威：卡片 DOM 只是账本的一个可丢弃视图（收起即清、展开重建）。
const TOOL_DETAIL_MAX = 200;
const TOOL_KIND_ORDER = ["read", "write", "delete", "cmd", "net", "other"];
const TOOL_KIND_LABELS = { read: "只读", write: "写入", delete: "删除", cmd: "命令", net: "网络", other: "其它" };

function toolKindOf(name) {
  const n = String(name || "").trim().toLowerCase();
  if (DEV_PANEL_READ_TOOLS.has(n)) return "read";
  if (DEV_PANEL_WRITE_TOOLS.has(n)) return "write";
  if (n.includes("delete") || n.includes("remove")) return "delete";
  if (["bash", "run_command", "execute_command", "exec", "shell", "terminal"].includes(n)) return "cmd";
  if (["webfetch", "websearch", "web_fetch", "web_search", "fetch", "network_fetch"].includes(n)) return "net";
  return "other";
}

const toolLedgers = new WeakMap();

function getToolLedger(list, create = false) {
  let ledger = toolLedgers.get(list);
  if (!ledger && create) {
    ledger = { events: new Map(), summary: null };
    toolLedgers.set(list, ledger);
  }
  return ledger || null;
}

function listToolEvents(list) {
  const ledger = getToolLedger(list);
  if (!ledger) return [];
  return [...ledger.events.values()].filter((tool) => !isPlanTool(tool));
}

function recentToolIds(list) {
  return new Set(listToolEvents(list).slice(-TOOL_DETAIL_MAX).map((tool) => String(tool?.id || "")));
}

function clearToolCards(list) {
  list.querySelectorAll(".tool-card, .tool-omitted").forEach((card) => card.remove());
}

function buildOutstandingCards(list) {
  clearToolCards(list);
  const events = listToolEvents(list);
  const overflow = Math.max(0, events.length - TOOL_DETAIL_MAX);
  if (overflow > 0) {
    const omitted = document.createElement("div");
    omitted.className = "tool-omitted";
    omitted.textContent = `… 更早 ${overflow} 条已省略（计数仍包含在上方统计中）`;
    list.append(omitted);
  }
  for (const tool of events.slice(-TOOL_DETAIL_MAX)) upsertToolCard(list, tool);
}

/** 折叠头实时统计：执行中/已完成 + 条数 + 类型计数（+ 需授权警示 + 正在执行的一条） */
function refreshToolSummary(list) {
  const shown = listToolEvents(list);
  if (!shown.length) return;
  const ledgers = { };
  for (const tool of shown) {
    const kind = toolKindOf(tool?.name);
    ledgers[kind] = (ledgers[kind] || 0) + 1;
  }
  const running = [...shown].reverse().find((tool) => String(tool?.status || "running") === "running");
  const denied = shown.filter((tool) => normalizedToolStatus(tool) === "denied").length;
  const expanded = list.classList.contains("expanded");
  const parts = [];
  if (denied) parts.push(`⚠ ${denied} 项需授权`);
  parts.push(running ? `⚙ 执行中 · ${shown.length} 条` : `✓ 已完成 · ${shown.length} 条`);
  for (const key of TOOL_KIND_ORDER) {
    if (ledgers[key]) parts.push(`${TOOL_KIND_LABELS[key]} ${ledgers[key]}`);
  }
  parts.push(expanded ? "收起详情" : "查看详情");
  const ledger = getToolLedger(list, true);
  if (ledger.summary) ledger.summary.remove();
  const summary = document.createElement("button");
  summary.type = "button";
  // v3.49.0 任务#7：折叠卡状态色——执行中=黄、需授权=红（denied）、完成=绿（默认）；可叠加
  summary.className = `tool-summary${running ? " running" : ""}${denied ? " needs-permission" : ""}`;
  summary.textContent = parts.join(" · ");
  summary.title = "点击展开/收起命令明细";
  summary.addEventListener("click", () => toggleToolList(list));
  // 正在执行的一条（实时滚动）：统计头下方浮现最新工具名+目标，用户扫一眼即知 AI 此刻在干嘛
  if (running) {
    const live = document.createElement("span");
    live.className = "tool-live-line";
    const target = toolDisplayDetail(running);
    live.textContent = `● 正在执行：${friendlyToolName(running.name || "")}${target ? ` · ${String(target).slice(0, 70)}` : ""}`;
    summary.append(live);
  }
  list.prepend(summary);
  ledger.summary = summary;
}

function toggleToolList(list) {
  const expanded = list.classList.toggle("expanded");
  if (expanded) buildOutstandingCards(list);
  else clearToolCards(list); // 收起即清明细 DOM——账本是权威，重建零成本，9000 卡不再压 DOM
  refreshToolSummary(list);
}

function upsertToolCard(list, tool) {
  const labels = { running: "执行中", completed: "已完成", failed: "执行未成功", denied: "未获得权限" };
  const status = normalizedToolStatus(tool);
  const id = String(tool.id || "");
  let card = [...list.children].find((child) => child.classList.contains("tool-card") && child.dataset.toolId === id);
  if (!card) {
    card = document.createElement("div");
    card.className = "tool-card";
    card.dataset.toolId = id;
    list.append(card);
  }
  card.className = `tool-card ${status}`;
  card.replaceChildren();
  const icon = document.createElement("span");
  icon.className = "tool-icon";
  icon.textContent = status === "completed" ? "✓" : ["failed", "denied"].includes(status) ? "!" : "⋯";
  const description = document.createElement("div");
  const title = document.createElement("strong");
  title.textContent = friendlyToolName(tool.name);
  const state = document.createElement("small");
  state.textContent = labels[status] || "处理中";
  description.append(title, state);
  const detail = toolDisplayDetail(tool);
  if (detail) {
    const detailBox = document.createElement("pre");
    detailBox.className = "tool-detail";
    detailBox.textContent = detail;
    detailBox.title = detail;
    description.append(detailBox);
  }
  card.append(icon, description);
  if (status === "denied") {
    const action = document.createElement("button");
    action.type = "button";
    action.textContent = automaticTools ? "权限已开启，请重试" : "允许工具";
    action.addEventListener("click", async () => {
      if (automaticTools) {
        setConnection("自动执行权限已经开启，请重新发送刚才的要求", "connected");
        focusPrompt(true);
        return;
      }
      if (await changeToolMode(true)) {
        action.textContent = "权限已开启，请重试";
        setConnection("已允许自动执行工具，请重新发送刚才的要求", "connected");
      }
    });
    card.append(action);
  }
}

function renderTool(item, tool) {
  // v3.20.0 F5：TodoWrite 走 Agent plan 面板特化渲染（结构化路=SSH 远程+本机 claude 引擎），
  // 不进通用工具卡列表、不计入折叠带统计
  if (isPlanTool(tool)) {
    renderPlanPanel(item, planTodosFromTool(tool), true);
    return;
  }
  // v3.24.0 功能B：AskUserQuestion 工具 → 气泡内嵌选择题卡片（不进通用工具牌列表）
  if (isAskUserTool(tool)) {
    renderSshAskUserCard(item, tool);
    return;
  }
  let list = item.querySelector(".tool-list");
  if (!list) {
    list = document.createElement("div");
    // v3.47.0 折叠带：列表从首张卡起就是折叠态（finalized 不展开即藏明细），统计头实时跟账
    list.className = "tool-list finalized";
    item.prepend(list);
  }
  const ledger = getToolLedger(list, true);
  ledger.events.set(String(tool.id || ""), tool);
  refreshToolSummary(list);
  // 折叠态只记账（不建卡）；用户已点开时：最近 TOOL_DETAIL_MAX 內的卡实时建/更新
  if (list.classList.contains("expanded") && recentToolIds(list).has(String(tool.id || ""))) {
    upsertToolCard(list, tool);
  }
}

function normalizedToolStatus(tool) {
  if (tool?.status !== "denied") return tool?.status || "running";
  return tool.result === "未获得执行权限" ? "denied" : "failed";
}

// ══════════ v3.20.0 F5 Agent plan 面板（三模式共用一套组件） ══════════
// 结构化路（SSH 远程 + 本机 claude 引擎）：工具管线 TodoWrite 的 input.todos
//   [{content, status: pending|in_progress|completed, activeForm}] → 特化渲染
// 约定路（云端 AI + 本机 atomcode/custom 引擎）：assistant 文本中的 ```plan 块
//   （云端由 plan-convention.cjs 注入约定；atomcode/custom 无 system prompt 通道，
//   模型若按约定输出 plan 块即被渲染层检测渲染——严格「AI 列了才显示」）

const PLAN_ITEM_ICONS = { pending: "○", in_progress: "●", completed: "✓" };

function isPlanTool(tool) {
  return String(tool?.name || "").trim().toLowerCase() === "todowrite";
}

function normalizePlanItemStatus(status) {
  const value = String(status || "").trim().toLowerCase();
  return PLAN_ITEM_ICONS[value] ? value : "pending";
}

/** TodoWrite input 形状容错：input 为对象或 JSON 字符串（不同 adapter 事件流形状不一），
 *  空条目剔除后连续重编号（显示序号 = 面板序号） */
function planTodosFromTool(tool) {
  let input = tool?.input;
  if (typeof input === "string") { try { input = JSON.parse(input); } catch { input = null; } }
  const todos = Array.isArray(input?.todos) ? input.todos : [];
  return todos
    .map((todo) => {
      const source = typeof todo === "string" ? { content: todo } : (todo && typeof todo === "object" ? todo : {});
      const content = String(source.content ?? source.text ?? source.description ?? "").trim();
      const activeForm = String(source.activeForm ?? "").trim();
      if (!content && !activeForm) return null;
      return { text: content || activeForm, activeForm, status: normalizePlanItemStatus(source.status), source };
    })
    .filter(Boolean)
    .map((entry, i) => ({ ...entry, index: i + 1 }));
}

/** 约定路：抽离 assistant 文本中的 ```plan 块。同消息内多个块 → 全部剥出正文、
 *  内容只取最后一块（= 最新全局进度，「新一轮覆盖上一轮，不做历史堆积」） */
function extractPlanBlocks(text) {
  const value = typeof text === "string" ? text : "";
  const blocks = [];
  const rest = value.replace(/```[ \t]*plan[ \t]*\r?\n([\s\S]*?)```/g, (_match, body) => {
    const items = String(body).split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      .map((line) => line.replace(/^\d+\s*[.)、:：]\s*/, "").trim())
      .filter(Boolean);
    if (items.length) blocks.push(items);
    return "";
  });
  return { rest: rest.trim(), blocks, hasPlan: blocks.length > 0, last: blocks.length ? blocks[blocks.length - 1] : null };
}

/** 约定路：抽离 assistant 文本中的 ```ask_user 块（v3.25.0 AI 选择题三模式补全）。
 *  全部块剥出正文（不重复显示原始代码块）；解析形态：首行「问题：」一句话 +
 *  随后编号选项行（1. 2. 3. / - 列表均可，行内「——」说明保留显示，最多取 4 项）；
 *  容错：AI 省略「问题：」前缀时首行即问题。返回 {blocks:[{question,options}], rest} */
function extractAskBlocks(text) {
  const value = typeof text === "string" ? text : "";
  const blocks = [];
  const rest = value.replace(/```[ \t]*ask_user[ \t]*\r?\n([\s\S]*?)```/g, (_match, body) => {
    const lines = String(body).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const isQuestionLine = (line) => /^(?:问题|question)\s*[:：]/i.test(line);
    const questionLine = lines.find(isQuestionLine);
    const question = questionLine
      ? questionLine.replace(/^(?:问题|question)\s*[:：]\s*/i, "").trim()
      : (lines[0] || "").replace(/^(?:问题|question)\s*[:：]\s*/i, "").trim();
    // 选项行来源：有「问题：」行时取其余行；无前缀形态时首行是问题、其余是选项
    const optionSource = (questionLine ? lines.filter((line) => line !== questionLine) : lines.slice(1))
      .filter((line) => !isQuestionLine(line)); // 容错：块内混入第二个「问题：」行不当选项
    const options = optionSource
      .map((line) => line.replace(/^(?:\d+\s*[.)、:：]|[-•*])\s*/, "").trim())
      .filter(Boolean)
      .slice(0, 4);
    if (question && options.length) blocks.push({ question, options });
    return "";
  });
  return { blocks, rest: rest.trim(), hasAsk: blocks.length > 0 };
}

/** ask 约定块选择卡渲染：与 SSH 特化卡同款交互（busy 时回滚提示等待/闲时点选=发新消息）；
 *  块卡带 ask-conv-card 附加类做幂等（同气泡一张），与云端工具卡/SSH 工具事件卡共用骨架互不冲突 */
function renderAskBlockCard(item, block, disabled) {
  if (!item || item.querySelector(".ask-conv-card")) return;
  const card = buildAskUserCard(
    { question: String(block?.question || ""), options: Array.isArray(block?.options) ? block.options : [] },
    Boolean(disabled), // 历史消息定格禁点；本轮流式可点（busy 兜底回滚+提示）
    (cardEl, button, optionText) => {
      if (cardEl.classList.contains("answered")) return;
      if (activeId) {
        // 任务仍在处理：回滚视觉，提示手动发送（约定块路没有悬等回传通道）
        cardEl.classList.remove("answered");
        cardEl.querySelectorAll(".ask-option").forEach((other) => { other.disabled = false; });
        cardEl.querySelector(".ask-picked-note")?.remove();
        setConnection("任务仍在处理中；请等待结束或直接在输入栏发送你的选择。", "connected");
        return;
      }
      markAskCardAnswered(cardEl, button, optionText);
      sendMessage(`我选择：${optionText}`);
    },
    (cardEl, text) => {
      if (activeId) {
        setConnection("任务仍在处理中；请等待结束后再输入回答。", "connected");
        return;
      }
      markAskCardTyped(cardEl, text);
      sendMessage(text); // v3.59.0：自由回答不包装，原文进话（小输入栏就近发送）
    }
  );
  card.classList.add("ask-conv-card");
  item.append(card);
  if (isNearBottom()) elements.messages.scrollTop = elements.messages.scrollHeight;
}

/* ── v3.50.0 技能自生长：```save_skill 约定块抽离 + 沉淀确认卡 ─────────────────
 * 与 ask_user 约定块同款路子（零协议改动）：AI 按主进程 SAVE_SKILL_HINT 输出块 →
 * 本处抽离渲染确认卡 → 用户点「保存到技能库」→ IPC skills:save → 三层落库。
 * 容错：块体首选 JSON（{kind,name,content}），失败退 key: value 行式。 */

const SKILL_KIND_META = {
  // v3.58.0：emoji→uiIcon key（渲染层 appendLabeledIcon 出 SVG）
  skill: { label: "技能", iconKey: "skill" },
  shortcut: { label: "口令", iconKey: "bolt" },
  preference: { label: "判断词汇", iconKey: "pin" }
};

function extractSkillBlocks(text) {
  const value = typeof text === "string" ? text : "";
  const blocks = [];
  // v3.62.0 容错加固①：围栏长度捕获（3~N 反引号等长闭合）+ 大小写不敏感（SAVE_SKILL 同收）——
  // save_skill 块体里嵌常规 ``` 代码块（技能=一段命令/脚本）时，AI 用四反引号包裹本块即可正确定界，
  // 不再被块内三反引号提前截断吃掉半个块
  const rest = value.replace(/(`{3,})[ \t]*save_skill[ \t]*\r?\n([\s\S]*?)\1/gi, (_match, _fence, body) => {
    const bodyText = String(body).trim();
    let payload = null;
    // v3.62.0 容错加固②：JSON 三步解析（贪婪 → 最小段 → 修尾逗号再试；AI 常见尾逗号/嵌套花括号容错；全败退 key: value 行式）
    const greedy = /\{[\s\S]*\}/.exec(bodyText);
    const lazy = /\{[\s\S]*?\}/.exec(bodyText);
    const candidates = [];
    if (greedy) candidates.push(greedy[0]);
    if (lazy && (!greedy || lazy[0] !== greedy[0])) candidates.push(lazy[0]);
    if (greedy) candidates.push(greedy[0].replace(/,(\s*[}\]])/g, "$1"));
    for (const candidate of candidates) {
      try { payload = JSON.parse(candidate); break; } catch { payload = null; }
    }
    if (!payload || typeof payload !== "object") {
      const lines = bodyText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      // v3.62.0 容错加固④：行式 kind/name 允许 **加粗** / `行内码` 修饰（剥首尾 Markdown 装饰只留值）
      const pick = (key) => {
        const line = lines.find((item) => new RegExp(`^${key}\\s*[:：]`, "i").test(item)) || "";
        return stripMarkdownMarks(line.replace(new RegExp(`^${key}\\s*[:：]\\s*`, "i"), ""));
      };
      const contentKeyed = (lines.find((line) => /^content\s*[:：]/i.test(line)) || "").replace(/^content\s*[:：]\s*/i, "");
      payload = {
        kind: pick("kind"),
        name: pick("name"),
        content: contentKeyed ? stripMarkdownMarks(contentKeyed)
          : lines.filter((line) => !/^(kind|name|content)\s*[:：]/i.test(line)).join("\n")
      };
    }
    const kind = String(payload?.kind || "").trim().toLowerCase();
    const name = String(payload?.name || "").trim().slice(0, 40);
    // v3.62.0 容错加固③：content 为对象/数组（AI 输出结构化步骤字段）→ JSON 序列化保留全文，不再 "[object Object]"
    let content = payload?.content;
    if (content && typeof content === "object") {
      try { content = JSON.stringify(content, null, 2); } catch { content = String(content); }
    }
    content = String(content || "").trim().slice(0, 8000);
    if (SKILL_KIND_META[kind] && name && content) blocks.push({ kind, name, content });
    return "";
  });
  return { blocks, rest: rest.trim() };
}

/** v3.62.0：剥行式值的首尾 Markdown 装饰（**加粗** / `行内码`）——只去成对包裹标记，值内文本不动 */
function stripMarkdownMarks(raw) {
  return String(raw || "").replace(/^\*\*(.*)\*\*$/s, "$1").replace(/^`(.*)`$/s, "$1").trim();
}

/** 沉淀确认卡：借 ask-card 骨架（label=类型徽标+说明；确认按钮 IPC 落库；历史消息定格禁点） */
function renderSkillBlockCard(item, block, disabled) {
  if (!item || item.querySelector(".skill-conv-card")) return;
  const meta = SKILL_KIND_META[block.kind] || SKILL_KIND_META.skill;
  const card = document.createElement("div");
  card.className = "ask-card skill-conv-card";
  const label = document.createElement("div");
  label.className = "ask-label";
  label.textContent = "";
  appendLabeledIcon(label, meta.iconKey, `AI 建议沉淀为「${meta.label}」（确认后存入技能库）`); // v3.58.0：emoji→SVG
  const nameEl = document.createElement("div");
  nameEl.className = "ask-question";
  nameEl.textContent = block.name;
  const preview = document.createElement("div");
  preview.className = "ask-picked-note";
  preview.textContent = block.content.length > 260 ? `${block.content.slice(0, 260)}…` : block.content;
  const row = document.createElement("div");
  row.className = "ask-options";
  const save = document.createElement("button");
  save.type = "button"; save.className = "ask-option"; save.textContent = "保存到技能库"; save.disabled = Boolean(disabled);
  const skip = document.createElement("button");
  skip.type = "button"; skip.className = "ask-option dim"; skip.textContent = "这轮不用了"; skip.disabled = Boolean(disabled);
  save.addEventListener("click", async () => {
    if (card.classList.contains("answered")) return;
    save.disabled = true;
    try {
      const result = await window.agentChatPro.saveSkillEntry({ kind: block.kind, name: block.name, content: block.content });
      card.classList.add("answered");
      save.classList.add("picked");
      skip.disabled = true;
      const counts = (result && result.counts) || {};
      const note = document.createElement("div");
      note.className = "ask-picked-note";
      note.textContent = `已保存${meta.label}「${block.name}」（技能库：技能 ${counts.skill || 0} · 口令 ${counts.shortcut || 0} · 判断词汇 ${counts.preference || 0}）`;
      card.append(note);
    } catch (error) {
      save.disabled = false;
      setConnection(`保存失败：${error.message}`, "connected");
    }
  });
  skip.addEventListener("click", () => {
    card.classList.add("answered");
    save.disabled = true;
    skip.disabled = true;
  });
  row.append(save, skip);
  card.append(label, nameEl, preview, row);
  item.append(card);
  if (isNearBottom()) elements.messages.scrollTop = elements.messages.scrollHeight;
}

/** 新一轮 plan 面板出现时，把会话内其他消息上的旧面板收成紧凑态（用户点开仍可回看历史） */
function supersedeOtherPlanPanels(currentItem) {
  document.querySelectorAll(".plan-panel").forEach((panel) => {
    if (panel.closest?.("article.message") === currentItem) return;
    panel.classList.add("superseded", "collapsed");
  });
}

/**
 * Agent plan 面板渲染（原位更新：同一条消息只保留一个面板，多条 TodoWrite/多块 plan
 * 数据覆盖到同一面板上；面板插在工具区之下、正文之上）
 * @param {HTMLElement} item 消息 article 元素
 * @param {Array<{text,activeForm,status,index}>} entries 已归一条目（status "" = 约定块路）
 * @param {boolean} structured true=TodoWrite 结构化路（有状态徽标）；false=```plan 约定路（标「计划」）
 */
function renderPlanPanel(item, entries, structured) {
  if (!item || !Array.isArray(entries) || !entries.length) return;
  const content = item.querySelector(".message-content");
  let panel = item.__planPanel || null;
  if (!panel) {
    panel = document.createElement("div");
    panel.className = "plan-panel";
    item.__planPanel = panel;
    if (content) item.insertBefore(panel, content); else item.append(panel);
    supersedeOtherPlanPanels(item);
  }
  const total = entries.length;
  const done = entries.filter((entry) => entry.status === "completed").length;
  const header = document.createElement("div");
  header.className = "plan-header";
  const title = document.createElement("span");
  title.className = "plan-title";
  title.textContent = "📋 Agent plan";
  const meta = document.createElement("span");
  meta.className = structured ? "plan-meta" : "plan-meta plan-meta-draft";
  meta.textContent = structured ? `${done}/${total}` : `计划 · ${total} 项`;
  const toggle = document.createElement("span");
  toggle.className = "plan-toggle";
  header.append(title, meta, toggle);
  header.addEventListener("click", () => {
    toggle.textContent = panel.classList.toggle("collapsed") ? "▸" : "▾";
  });
  if (panel.classList.contains("collapsed")) toggle.textContent = "▸"; else toggle.textContent = "▾";
  const list = document.createElement("div");
  list.className = "plan-items";
  entries.forEach((entry) => {
    const row = document.createElement("div");
    row.className = `plan-item${entry.status ? ` ${entry.status}` : " convention"}`;
    const arrow = document.createElement("span");
    arrow.className = "plan-arrow";
    arrow.textContent = "|→";
    const index = document.createElement("span");
    index.className = "plan-index";
    index.textContent = `${entry.index}.`;
    const text = document.createElement("span");
    text.className = "plan-text";
    // 结构化路进行中的条目优先显示 activeForm（Claude Code 语义：现进行时描述），历史值放 title
    text.textContent = entry.status === "in_progress" && entry.activeForm ? entry.activeForm : entry.text;
    const tip = entry.status === "in_progress" && entry.activeForm && entry.activeForm !== entry.text ? `${entry.text}（进行中：${entry.activeForm}）` : entry.text;
    text.title = tip;
    const state = document.createElement("span");
    state.className = "plan-state";
    const icon = PLAN_ITEM_ICONS[entry.status] || (entry.status ? "○" : "·");
    state.textContent = icon || "·";
    row.append(arrow, index, text, state);
    list.append(row);
  });
  panel.replaceChildren(header, list);
}

function refreshDeniedToolActions() {
  document.querySelectorAll(".tool-card.denied button").forEach((button) => {
    button.textContent = automaticTools ? "权限已开启，请重试" : "允许工具";
  });
}

function finalizeToolList(item, tools) {
  const list = item.querySelector(".tool-list");
  if (!list) return;
  const ledger = getToolLedger(list, true);
  // v3.47.0 折叠带：账本是权威——tools 参数兜底补账（历史恢复/流式终结两路调用逐条
  // renderTool 已记齐，此处只兜漏网）。TodoWrite 仍是 plan 面板，不入账不计入。
  for (const tool of tools || []) {
    const key = String(tool?.id || "");
    if (key && !ledger.events.has(key)) ledger.events.set(key, tool);
  }
  const shown = listToolEvents(list);
  if (!shown.length) return;
  list.classList.add("finalized");
  if (!list.classList.contains("expanded")) clearToolCards(list);
  refreshToolSummary(list);
}

function friendlyToolName(name) {
  return ({ Read: "读取文件", Write: "创建文件", Edit: "编辑文件", Bash: "运行命令", WebFetch: "读取网页", WebSearch: "搜索网页", Glob: "查找文件", Grep: "搜索内容" })[name] || `使用工具：${name || "未知"}`;
}

function toolDisplayDetail(tool) {
  const input = tool?.input || {};
  const value = ({
    Bash: input.command,
    Read: input.file_path,
    Write: input.file_path,
    Edit: input.file_path,
    NotebookEdit: input.notebook_path,
    WebFetch: input.url,
    WebSearch: input.query,
    Glob: [input.path, input.pattern].filter(Boolean).join("  →  "),
    Grep: [input.path, input.pattern].filter(Boolean).join("  →  ")
  })[tool?.name] || input.description || input.prompt || input.path || "";
  return String(value || "").trim();
}

function renderReturnedFiles(item, files = []) {
  item.querySelector(".returned-files")?.remove();
  if (!files.length) return;
  const list = document.createElement("div");
  list.className = "returned-files";
  files.forEach((file) => {
    const card = document.createElement("div");
    card.className = "returned-file";
    if (file.isImage) {
      const preview = document.createElement("img");
      preview.alt = file.name;
      preview.className = "remote-image loading";
      window.agentChatPro.previewRemoteFile(file).then((source) => {
        preview.src = source;
        preview.classList.remove("loading");
      }).catch(() => { preview.classList.add("failed"); preview.alt = "图片预览加载失败，可保存后查看"; });
      card.append(preview);
    }
    const details = document.createElement("div");
    details.className = "file-details";
    const name = document.createElement("strong");
    name.textContent = file.name;
    const size = document.createElement("small");
    size.textContent = formatBytes(file.size);
    details.append(name, size);
    const actions = document.createElement("div");
    actions.className = "file-actions";
    const save = document.createElement("button");
    save.type = "button";
    save.textContent = "另存为";
    save.addEventListener("click", () => runFileAction(save, () => window.agentChatPro.saveRemoteFile(file)));
    const open = document.createElement("button");
    open.type = "button";
    open.textContent = "打开";
    open.addEventListener("click", () => runFileAction(open, () => window.agentChatPro.openRemoteFile(file)));
    actions.append(save, open);
    // v3.16.1 打印联动：AI 产物图片下方出现「打印」按钮（检测到本机 Agent print 打印终端时才显示）
    // 阉割版 Bridge Edition：printLink 门控关闭 → 按钮不再出现（主进程 print:* IPC 也已注册拦截）
    if (file.isImage && editionState.gates.printLink !== false) {
      window.agentChatPro.printDetect().then((present) => {
        if (!present || actions.querySelector(".print-btn")) return;
        const print = document.createElement("button");
        print.type = "button";
        print.className = "print-btn";
        print.textContent = "打印";
        print.title = "经 Agent print 送 HP-DJ1200-XiaoBaiBox 打印";
        print.addEventListener("click", () => runFileAction(print, async () => {
          // 点击时二次确认在场（应用可能刚被卸载/关闭协议失效）
          const ok = await window.agentChatPro.printDetect();
          if (!ok) throw new Error("未检测到 Agent print 打印终端——请先安装/打开 Agent print（共享盘 软件开发/Agent print/）。");
          await window.agentChatPro.printSend(file);
        }));
        actions.append(print);
      }).catch(() => { /* 检测异常 = 按钮不出现，不影响卡片其它动作 */ });
    }
    card.append(details, actions);
    list.append(card);
  });
  item.append(list);
}

function renderSentAttachments(item, files = [], names = []) {
  if (!files.length && !names.length) return;
  const list = document.createElement("div");
  list.className = "sent-files";
  if (files.length) {
    files.forEach((file) => {
      if (file.type.startsWith("image/")) {
        const image = document.createElement("img");
        image.alt = file.name;
        image.className = "sent-image";
        const source = URL.createObjectURL(file);
        image.src = source;
        image.addEventListener("load", () => URL.revokeObjectURL(source), { once: true });
        list.append(image);
      }
      const chip = document.createElement("span");
      appendLabeledIcon(chip, "attach", file.name); // v3.58.0：📎→SVG（文件名走 textNode 不进 innerHTML）
      list.append(chip);
    });
  } else {
    names.forEach((name) => {
      const chip = document.createElement("span");
      appendLabeledIcon(chip, "attach", name); // v3.58.0：📎→SVG
      list.append(chip);
    });
  }
  item.append(list);
}

async function runFileAction(button, action) {
  const original = button.textContent;
  button.disabled = true;
  button.textContent = "处理中…";
  try { await action(); }
  catch (error) { alert(error.message); }
  finally { button.disabled = false; button.textContent = original; }
}

function formatBytes(size) {
  if (!Number.isFinite(size)) return "未知大小";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

async function refreshConversationList() {
  const query = elements.conversationSearch.value.trim();
  if (query) {
    // 全文搜索：搜索标题和消息内容
    const results = await window.agentChatPro.searchConversations(query, currentWorkspace);
    elements.historyCount.textContent = `${results.length} 条结果`;
    elements.conversationList.replaceChildren();
    results.forEach((conv) => {
      if (conv.id === conversationId) conversationTitle = conv.title; // v3.41.0：当前会话改名/标题随列表刷新同步
      const row = document.createElement("div");
      row.className = "conversation-row" + (conv.id === conversationId ? " active" : "");
      const button = document.createElement("button");
      button.className = "conversation-item";
      const titleSpan = document.createElement("span");
      titleSpan.className = "conversation-title";
      titleSpan.textContent = conv.title;
      button.append(titleSpan);
      const modeIcon = CONVERSATION_MODE_ICONS[conv.lastConnectionMode];
      if (modeIcon) {
        const badge = document.createElement("span");
        badge.className = "conversation-mode-icon";
        badge.innerHTML = uiIcon(modeIcon, 13); // v3.58.0：emoji→内联 SVG（常量描边图标，无用户数据）
        badge.title = `此对话使用${CONVERSATION_MODE_LABELS[conv.lastConnectionMode]}模式`;
        button.append(badge);
      }
      button.title = conv.title;
      button.addEventListener("click", () => loadConversation(conv.id));
      const menu = document.createElement("button");
      menu.className = "conversation-menu";
      menu.type = "button";
      menu.title = "对话操作";
      menu.textContent = "⋯";
      menu.addEventListener("click", (event) => showConversationMenu(event, conv));
      row.append(button, menu);
      if (conv.snippet) {
        const snippetEl = document.createElement("p");
        snippetEl.className = "conversation-snippet";
        snippetEl.textContent = conv.snippet;
        row.append(snippetEl);
      }
      elements.conversationList.append(row);
    });
    if (!results.length) {
      const empty = document.createElement("p");
      empty.className = "history-empty";
      empty.textContent = "没有匹配的对话";
      elements.conversationList.append(empty);
    }
  } else {
    // v3.35.6：列表按当前工作区物理过滤（历史记录不串台）
    conversationCache = await window.agentChatPro.listConversations(currentWorkspace);
    elements.historyCount.textContent = String(conversationCache.length);
    elements.conversationList.replaceChildren();
    // v3.57.0 对话级归档：主列表只列未归档对话（置顶优先排序在主进程已做）；
    // 归档对话折进「已归档」details 折叠区，展开可打开/取消归档（菜单里），消息档案不动
    const activeConversations = conversationCache.filter((item) => !item.archived);
    const archivedConversations = conversationCache.filter((item) => item.archived);
    const appendRow = (parent, conversation, isArchived = false) => {
      if (conversation.id === conversationId) conversationTitle = conversation.title; // v3.41.0：同上（改名后无需切出重进）
      const row = document.createElement("div");
      row.className = "conversation-row" + (conversation.id === conversationId ? " active" : "") + (isArchived ? " archived" : "");
      const button = document.createElement("button");
      button.className = "conversation-item";
      const titleSpan = document.createElement("span");
      titleSpan.className = "conversation-title";
      titleSpan.textContent = conversation.title;
      // v3.58.0：📦 前缀→archive SVG 徽标（前置标题；抽屉标题已示「已归档」，行内只留图标不重复词）
      if (isArchived) { const archMark = document.createElement("span"); archMark.className = "conversation-mode-icon"; archMark.innerHTML = uiIcon("archive", 13); archMark.title = "已归档对话"; button.prepend(archMark); }
      button.append(titleSpan);
      const modeIcon = CONVERSATION_MODE_ICONS[conversation.lastConnectionMode];
      if (modeIcon) {
        const badge = document.createElement("span");
        badge.className = "conversation-mode-icon";
        badge.innerHTML = uiIcon(modeIcon, 13); // v3.58.0：emoji→内联 SVG（常量描边图标，无用户数据）
        badge.title = `此对话使用${CONVERSATION_MODE_LABELS[conversation.lastConnectionMode]}模式`;
        button.append(badge);
      }
      button.title = conversation.title;
      button.addEventListener("click", () => loadConversation(conversation.id));
      const menu = document.createElement("button");
      menu.className = "conversation-menu";
      menu.type = "button";
      menu.title = "对话操作";
      menu.textContent = "⋯";
      menu.addEventListener("click", (event) => showConversationMenu(event, conversation));
      row.append(button, menu);
      if (!isArchived && conversation.snippet) {
        const snippetEl = document.createElement("p");
        snippetEl.className = "conversation-snippet";
        snippetEl.textContent = conversation.snippet;
        row.append(snippetEl);
      }
      parent.append(row);
    };
    activeConversations.forEach((conversation) => appendRow(elements.conversationList, conversation));
    if (archivedConversations.length) {
      const archiveBlock = document.createElement("details");
      archiveBlock.className = "conversation-archive-block";
      const summary = document.createElement("summary");
      summary.textContent = "";
      appendLabeledIcon(summary, "archive", `已归档（${archivedConversations.length}）`); // v3.58.0：🗂→SVG
      archiveBlock.append(summary);
      archivedConversations.forEach((conversation) => appendRow(archiveBlock, conversation, true));
      elements.conversationList.append(archiveBlock);
    }
    if (!conversationCache.length) {
      const empty = document.createElement("p");
      empty.className = "history-empty";
      empty.textContent = "还没有历史对话";
      elements.conversationList.append(empty);
    }
  }
}

function showConversationMenu(event, conversation) {
  document.querySelector(".conversation-popover")?.remove();
  const popover = document.createElement("div");
  popover.className = "conversation-popover";
  const rename = document.createElement("button");
  rename.textContent = "重命名";
  rename.addEventListener("click", async () => {
    const title = prompt("输入新的对话名称", conversation.title);
    if (title === null) return;
    try { await window.agentChatPro.renameConversation(conversation.id, title); await refreshConversationList(); }
    catch (error) { alert(error.message); }
    finally { popover.remove(); }
  });
  // v3.57.0（用户令「历史对话选项可置顶、归档」）：置顶——主进程管线（pinned 字段 +
  // listConversations 置顶优先排序）v3.53.0 起已在通，本轮只补菜单按钮出口
  const pin = document.createElement("button");
  pin.textContent = "";
  appendLabeledIcon(pin, "pin", conversation.pinned ? "取消置顶" : "置顶"); // v3.58.0：📌→SVG
  pin.addEventListener("click", async () => {
    try { await window.agentChatPro.setConversationPinned(conversation.id, !conversation.pinned); await refreshConversationList(); }
    catch (error) { alert(error.message); }
    finally { popover.remove(); }
  });
  const archive = document.createElement("button");
  archive.textContent = "打开存档";
  archive.addEventListener("click", async () => {
    try { await window.agentChatPro.showConversationArchive(conversation.id); popover.remove(); }
    catch (error) { alert(error.message); }
  });
  // v3.57.0 对话级归档（archived 管线）——与「打开存档」（archiveFile 压缩历史档案）是两回事：
  // 归档只影响历史面板呈现（折进「已归档」折叠区），不动任何消息与档案文件
  const archiveToggle = document.createElement("button");
  archiveToggle.textContent = "";
  appendLabeledIcon(archiveToggle, "archive", conversation.archived ? "取消归档" : "归档"); // v3.58.0：📦→SVG
  archiveToggle.addEventListener("click", async () => {
    try { await window.agentChatPro.setConversationArchived(conversation.id, !conversation.archived); await refreshConversationList(); }
    catch (error) { alert(error.message); }
    finally { popover.remove(); }
  });
  const remove = document.createElement("button");
  remove.className = "danger";
  remove.textContent = "删除";
  remove.addEventListener("click", async () => {
    // v3.57.0 bug④（用户实锤「无论什么模式下永远只提示 ssh 的警告」）：删除警告按本对话
    // 真实模式三分支——lastConnectionMode（该对话最后用过的模式，新对话没发过消息时回退当前模式）
    const mode = conversation.lastConnectionMode || currentConnectionMode || "ssh";
    const hint = mode === "ssh"
      ? "此操作只删除本机聊天记录，NAS 上的会话文件不会删除。"
      : mode === "cloud"
        ? "此操作只删除本机聊天记录，云端服务商侧不受影响。"
        : "此操作只删除本机聊天记录。";
    if (!confirm(`确定删除“${conversation.title}”吗？\n${hint}`)) return;
    await window.agentChatPro.deleteConversation(conversation.id);
    popover.remove();
    if (conversation.id === conversationId) {
      const remaining = (await window.agentChatPro.listConversations(currentWorkspace)).filter((item) => !item.archived);
      if (remaining.length) await loadConversation(remaining[0].id);
      else await createNewConversation();
    } else await refreshConversationList();
  });
  popover.append(rename, pin, archive, archiveToggle, remove);
  event.currentTarget.closest(".conversation-row").append(popover);
  const close = (click) => {
    if (!popover.contains(click.target) && click.target !== event.currentTarget) {
      popover.remove();
      document.removeEventListener("click", close, true);
    }
  };
  setTimeout(() => document.addEventListener("click", close, true));
}

async function loadConversation(id) {
  // v3.15.6：切走前先保存当前对话的输入框草稿（文本+附件），下方进入时恢复目标对话草稿
  if (conversationId) composerDrafts.set(conversationId, { text: elements.prompt.value, attachments });
  // v3.15.0 bug1：Agent 工作中允许切换对话——进行中的任务在后台继续，切回无缝衔接
  const conversation = await window.agentChatPro.getConversation(id);
  if (!conversation) return;
  // v3.35.6 红线（规格 UI 重构需求 2）：loadConversation workspace 入参校验——
  // 非 A/B 模式互不可见，跨工作区对话一律拒绝打开并按当前工作区刷新列表（防历史记录串台）
  if (normalizeWorkspace(conversation.workspaceType) !== currentWorkspace) {
    await refreshConversationList();
    setConnection("该对话属于另一工作区，未打开", "connected");
    return;
  }
  // v3.15.0 功能2：切到另一模式的对话时，聊天界面模式跟着切换（同步持久化——main 侧 chat:send 读已保存设置）
  // 阉割版 Bridge：本机模式被形态门控关闭——lastMode=local 一律不跟随，保持 SSH
  const allowedLastModes = editionState.gates.localEngines === false ? ["ssh", "cloud"] : ["ssh", "cloud", "local"];
  const lastMode = conversation.lastConnectionMode || "";
  if (lastMode && allowedLastModes.includes(lastMode) && lastMode !== currentConnectionMode) {
    elements.form.elements.namedItem("connectionMode").value = lastMode;
    updateConnectionModeUI();
    try {
      await window.agentChatPro.saveSettings({ ...(await window.agentChatPro.loadSettings()), connectionMode: lastMode });
    } catch {}
  }
  conversationId = conversation.id;
  conversationTitle = conversation.title || ""; // v3.41.0：通知标题用会话名
  sessionId = conversation.sessionId || "";
  // v3.35.6 群聊：该对话绑定工作组 → 群聊布局（成员名牌条 + 群工具栏：自主讨论开关 / 大红停止）
  applyGroupLayout(conversation);
  // v3.15.6：恢复该对话的输入框草稿（文本+附件）——不再粗暴清空丢字/丢附件，切换互不串扰
  const composerDraft = composerDrafts.get(conversation.id) || { text: "", attachments: [] };
  attachments = [...(composerDraft.attachments || [])];
  elements.prompt.value = composerDraft.text || "";
  adjustTextarea();
  onPromptInputChanged(); // v3.40.0：草稿回填不触发 input 事件——镜像层/浮层按新草稿刷新
  resetContextBar(); // 切换对话时重置上下文进度条（新对话还没有 usage 数据）
  // 回填 main 侧记录的该对话上下文状态（v3.12.1：切回旧对话进度条不再归零）
  try {
    const known = await window.agentChatPro.getConversationContext?.(conversationId);
    if (known) {
      contextTokens = Number(known.tokens) || 0;
      contextLimit = Number(known.limit) || 0;
      renderContextBar();
    }
  } catch {}
  renderAttachments();
  elements.messages.replaceChildren();
  // v3.15.0 bug1：此对话正在后台处理中——最后一条 draft 是流式元素本体，跳过渲染，随后重新挂载流式元素
  const streamingOngoing = Boolean(activeId && streamingConversationId === conversation.id);
  // v3.42.3：群聊后台轮切回（v3.42.0 启动即返后群轮可后台推进）——本对话仍有进行中群轮时，
  // 其 draft 不重复渲染（live 气泡重新挂载接管，后续 delta 无缝续写同一引用）；未进行中的 draft 照常渲染
  const groupLiveForConversation = [...groupTurnsLive.values()].filter(
    (live) => String(live.conversationId) === String(conversation.id)
  );
  conversation.messages.forEach((message) => {
    if (message.draft && streamingOngoing) return;
    if (message.draft && groupLiveForConversation.length && groupTurnsLive.has(String(message.requestId || ""))) return;
    const item = addMessage(message.role, message.text, { senderType: message.senderType || "", agent: message.agent || null });
    // v3.15.5 修复2：写入落库锚点（mid/at/role）——右键「删除此条及下方所有消息」据此同步落库删除
    item.dataset.msgId = message.mid || "";
    item.dataset.msgAt = message.at || "";
    item.dataset.msgRole = message.role;
    if (message.role === "user") renderSentAttachments(item, [], message.attachmentNames || []);
    if (message.role === "assistant") {
      if (message.draft) {
        item.classList.add("interrupted");
        const note = document.createElement("div");
        note.className = "draft-note";
        note.textContent = "未完成的回复 · 已自动保存";
        item.prepend(note);
      }
      // v3.24.0 功能C：历史消息重放思考折叠块（msg.thinking 随消息落库）
      renderStaticThinking(item, message.thinking);
      (message.tools || []).forEach((tool) => renderTool(item, tool));
      finalizeToolList(item, message.tools || []);
      renderReturnedFiles(item, message.files || []);
      // v3.21.3 修复②：带工具牌的云端历史消息——剥掉 v3.15.5 起注入正文的孤立 `---` 分隔行（不再堆横线）
      // v3.25.0：第三参 {static:true}=历史重放——ask 约定块卡定格禁点（本轮流式才可点选）
      renderAssistant(item, (message.tools || []).length ? stripSeparatorLines(message.text) : message.text, { static: true });
    }
  });
  // v3.15.0 bug1：切回正在处理的对话——把后台流式元素重新挂载（同一引用，后续 delta 无缝衔接）
  if (streamingOngoing) {
    const answer = messages.get(activeId);
    if (answer && !answer.isConnected) elements.messages.append(answer);
  }
  // v3.42.3：群聊后台轮切回——重挂进行中群轮气泡（同一引用，thinking/delta/工具卡无缝续写；
  // live 项挂载顺序=登记序）；后台成员的最终消息落库照常，finalize 时该气泡原位转正
  for (const live of groupLiveForConversation) {
    if (live.item && !live.item.isConnected) elements.messages.append(live.item);
  }
  if (groupLiveForConversation.length) {
    setConnection(`群聊仍在后台处理中（${groupLiveForConversation.length} 位成员），输出结束后自动完成`, "connected");
  }
  elements.empty.hidden = conversation.messages.length > 0 || streamingOngoing;
  updateEmptyLanding(); // v3.56.0（新功能①+②）：空对话=输入栏居中+欢迎语刷新
  if (streamingOngoing) {
    setConnection(`${streamingConnectionMode === "cloud" ? "云端 AI" : streamingConnectionMode === "local" ? `本机 ${localEngineLabel()}` : " SSH"}仍在处理此对话，输出结束后自动完成`, "connected");
  } else {
    setConnection(sessionId ? `已恢复${currentConnectionMode === "cloud" ? "云端 AI" : currentConnectionMode === "local" ? `本机 ${localEngineLabel()}` : " SSH"} 会话` : "新对话，等待发送", "connected");
  }
  // v3.15.6：发送区忙碌样态跟随任务归属——进行中任务只属于本对话才显示忙碌/停止视觉，
  // 切到无任务的对话恢复正常"待发送"样态（点发送与 Esc 同样按归属分派，见 sendMessage/submit/Esc）
  elements.composer.classList.toggle("busy", streamingOngoing);
  elements.composer.setAttribute("aria-busy", String(streamingOngoing));
  elements.send.classList.toggle("busy", streamingOngoing);
  elements.send.title = streamingOngoing ? "停止生成（Esc）" : "发送";
  // 从历史消息估算累计 token（v3.21.3 修复①：云端消息优先用落库的真实累计账目）
  // v3.43.2 切回双计防线：进行中轮的中间草稿不计入重算——「轮进行中切走→切回」场景下，草稿中间态
  // 若再入 conversationTokens，该轮后续的流账/真账（单聊轮末 confirmedTokens 为 absolute 真账替换；
  // 群轮桶 + finalize 并账）会把同一段文本重复计入，且固化到重开会话才被矫正。计账跳过与上方渲染
  // 跳过（draft && streamingOngoing / draft && groupTurnsLive.has(requestId)）同口径——只有无 live
  // 接管的 draft（中断遗留）才照常计入重算。
  conversationTokens = 0;
  for (const msg of conversation.messages) {
    if (msg.draft
      && (streamingOngoing
        || (groupLiveForConversation.length && groupTurnsLive.has(String(msg.requestId || ""))))) continue;
    conversationTokens += tokensForMessage(msg);
  }
  resetStreamingTokens();
  updateTokenDisplay();
  refreshConversationList();
}

// ── v3.35.6 多 AI 对话（工作）：群聊引擎（模块三）+ Sub-Agent 树气泡（模块四）──────
// 群聊对话 = 绑定工作组的 team 对话；发送走专用 chat:group-send（单聊闸门不适用——
// 红线①：多流渲染由此模块的串行队列收口，DOM 每 ≤24ms 合帧写一次，防 OOM）。

let groupActiveConversationId = ""; // 当前处于群聊布局的对话 id
let groupActiveWorkgroupId = ""; // 该对话绑定的工作组
let groupMemberNames = []; // 成员名（@解析白名单——非成员提及忽略，广播兜底在主进程）
let groupRosterAgents = []; // 成员完整信息（名牌条渲染）
let groupAutoDiscussOn = false; // 自主讨论开关（按序接力，发言上限=工作组 maxTurns）
let groupTurnsLive = new Map(); // requestId → { item, name, kind, conversationId }（渲染层群轮登记）
const groupDeltaBuffer = new Map(); // 红线①：delta 合帧缓冲
let groupDeltaTimer = null;
// v3.42.1 群聊真账桶（对齐单聊 confirmedTokens 口径）：requestId（云成员轮）/ `requestId:subId`（子 Agent 轮）
// → 该轮流内累计真账（cumulative 绝对值）。updateTokenDisplay 的 total 把全桶求和并入——
// 「所有 AI 加起来一条计数」（用户点名：不按成员拆条，太长难看）。轮收尾（finalizeGroupTurn）清桶并账。
const groupUsageLedger = new Map();
function groupUsageLedgerSum() {
  let sum = 0;
  for (const value of groupUsageLedger.values()) sum += Number(value) || 0;
  return sum;
}
// v3.42.0 修复①：群发收口状态（chat:group-send 改「启动即返」后，结束判定从「await sendGroupMessage
// resolve」移到「主进程 group-turn-settled 事件 + 全部轮 finalize」双保险）：{conversationId, title, armed, total, failed}
let groupSendState = null;

/** 群布局切换（loadConversation 进入时调用）：建群对话挂成员名牌条 + 群工具栏 */
async function applyGroupLayout(conversation) {
  const isGroup = normalizeWorkspace(conversation.workspaceType) === "team" && Boolean(conversation.workgroupId);
  groupActiveConversationId = isGroup ? conversation.id : "";
  groupActiveWorkgroupId = isGroup ? (conversation.workgroupId || "") : "";
  const composer = elements.composer;
  composer?.classList?.toggle("group-mode", isGroup);
  document.getElementById("group-toolbar")?.remove();
  document.getElementById("group-roster")?.remove();
  if (!isGroup) { groupMemberNames = []; groupRosterAgents = []; onPromptInputChanged(); return; } // v3.40.0：转单聊即关镜像层
  // 成员名解析（工作组配置 → 池节点名）
  try {
    const workgroups = await window.agentChatPro.listWorkgroups();
    const group = (workgroups || []).find((item) => item.id === groupActiveWorkgroupId);
    const pool = await window.agentChatPro.listAgentPool();
    groupRosterAgents = (group?.members || [])
      .map((member) => pool.find((node) => node.id === member.agentId))
      .filter(Boolean);
    groupMemberNames = groupRosterAgents.map((node) => node.name);
  } catch { groupMemberNames = []; groupRosterAgents = []; }
  // 群工具栏（composer 上方）：成员 @ 快捷点选 + 自主讨论开关 + 大红停止
  if (composer) {
    const toolbar = document.createElement("div");
    toolbar.id = "group-toolbar";
    toolbar.className = "group-toolbar";
    const roster = groupRosterAgents.map((node) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "group-chip";
      chip.textContent = `@${node.name}`;
      chip.title = "点此把该成员点名进下一条消息（@路由）";
      chip.addEventListener("click", () => {
        const prompt = elements.prompt;
        const value = prompt.value;
        prompt.value = value && !value.endsWith(" ") ? `${value} @${node.name} ` : `${value}@${node.name} `;
        prompt.focus();
      });
      return chip;
    });
    const autodiscuss = document.createElement("label");
    autodiscuss.className = "group-autodiscuss";
    autodiscuss.title = "自主讨论（Auto-Discuss）：全员按工作组顺序自动接力，最多 " + (groupRosterAgents.length ? "按工作组轮数上限" : "maxTurns") + " 发言。也可在输入中直接写「自主讨论/自主聊天/自主对话」关键词触发（字面词按指令消费，不进成员消息）";
    const discussCheck = document.createElement("input");
    discussCheck.type = "checkbox";
    discussCheck.id = "group-autodiscuss-toggle";
    discussCheck.checked = groupAutoDiscussOn;
    discussCheck.addEventListener("change", () => { groupAutoDiscussOn = discussCheck.checked; });
    autodiscuss.append(discussCheck, document.createTextNode(" 自主讨论"));
    const stopBtn = document.createElement("button");
    stopBtn.type = "button";
    stopBtn.id = "group-stop-button";
    stopBtn.className = "group-stop-button";
    stopBtn.textContent = "🛑 紧急停止";
    stopBtn.title = "立即中断所有正在发言的成员（含子 Agent）；自主讨论接力一并掐断";
    stopBtn.addEventListener("click", emergencyStopGroup);
    toolbar.append(...roster, autodiscuss, stopBtn);
    composer.prepend(toolbar);
    // 成员名牌条（聊天区顶）
    const rosterBar = document.createElement("div");
    rosterBar.id = "group-roster";
    rosterBar.className = "group-roster";
    const label = document.createElement("span");
    label.className = "group-roster-label";
    label.textContent = "群成员";
    rosterBar.append(label);
    groupRosterAgents.forEach((node) => {
      const tag = document.createElement("span");
      tag.className = `group-roster-tag agent-kind-${node.kind || "cloud"}`;
      const kindLabel = node.kind === "cloud" ? `云端·${node.cloud?.model || ""}` : node.kind === "ssh" ? `SSH·${node.ssh?.profileId || ""}` : `本机·${node.local?.engine || ""}`;
      tag.textContent = `@${node.name}`;
      tag.title = `${node.name}（${kindLabel}${node.thinkingLevel ? ` · 思考:${node.thinkingLevel}` : ""}）`;
      rosterBar.append(tag);
    });
    elements.messages.parentElement?.prepend(rosterBar) || elements.messages.prepend(rosterBar);
    onPromptInputChanged(); // v3.40.0：群布局就位后按当前草稿刷新镜像层，并关掉可能残留的 @ 浮层
  }
}

function appendMentionsToIds(message) {
  const wanted = new Set();
  for (const name of groupMemberNames) if (message.includes(`@${name}`)) wanted.add(name);
  return [...wanted];
}

/** 红线①：群流渲染队列——delta 只入缓冲，≤24ms 合帧一次 DOM 写（多成员并行不炸） */
function enqueueGroupDelta(requestId, text) {
  const entry = groupTurnsLive.get(requestId);
  if (!entry) return;
  groupDeltaBuffer.set(requestId, (groupDeltaBuffer.get(requestId) || "") + String(text || ""));
  const flush = () => {
    groupDeltaTimer = null;
    let touchedCurrentView = false; // v3.42.3：仅本轮 flush 有当前视图的轮才允许跟随滚动（后台轮写 detached 引用照常积累，不拉扯他会话）
    for (const [rid, chunkText] of groupDeltaBuffer.entries()) {
      groupDeltaBuffer.delete(rid);
      const live = groupTurnsLive.get(rid);
      if (!live || !chunkText) continue;
      const content = live.item.querySelector(".message-content");
      if (content) content.textContent += chunkText;
      live.text += chunkText;
      if (String(live.conversationId) === String(conversationId)) touchedCurrentView = true;
      // v3.42.1：群轮流内估算入账（SSH/本地成员轮没有 usage 真账事件——账不能空转）。
      // absolute 口径 = estimateTokens(整段累计文本)，与 loadConversation 重算（tokensForMessage）同口径
      // ——收尾并账值与重开会话重算值一致。云端轮真账到达置 usageSeen 旗，估算永不再覆盖真账；
      // 会话路由：后台群轮的估算不挪用当前对话计数（v3.15.1 红线对偶）
      if (!live.usageSeen && String(live.conversationId) === String(conversationId)) {
        groupUsageLedger.set(String(rid), estimateTokens(live.text));
        updateTokenDisplay();
      }
      // v3.37.0 状态可视化：首段正文到达 →「正在回复…」（思考阶段已过；note 不再长期停在「正在处理…」的哑态）
      if (live.text && live.item.classList.contains("group-streaming")) {
        const note = live.item.querySelector(".draft-note");
        if (note && note.textContent !== `@${live.name} 正在回复…`) note.textContent = `@${live.name} 正在回复…`;
      }
    }
    if (touchedCurrentView && isNearBottom()) elements.messages.scrollTop = elements.messages.scrollHeight;
  };
  if (!groupDeltaTimer) groupDeltaTimer = setTimeout(flush, 24);
}

function renderGroupTurnBubble(turn) {
  const item = addMessage("assistant", "", { agent: { id: turn.agentId, name: turn.name, kind: turn.kind } });
  item.classList.add("group-streaming");
  const note = document.createElement("div");
  note.className = "draft-note";
  // v3.37.0 状态可视化（用户实锤「无法判断他们到底在思考还是干嘛」）：初始=思考中，收到首段 delta 后由 enqueueGroupDelta 切为回复中
  note.textContent = `@${turn.name} 正在思考…`;
  item.prepend(note);
  item.dataset.groupTurn = turn.requestId;
  messages.set(turn.requestId, item); // 群轮也入单流 Map：通用 onChatEvent（thinking/ask-user/round）按 id 找气泡
  elements.messages.append(item);
  if (isNearBottom()) elements.messages.scrollTop = elements.messages.scrollHeight;
  groupTurnsLive.set(turn.requestId, { item, name: turn.name, kind: turn.kind, conversationId: turn.conversationId || groupActiveConversationId, text: "" });
  return item;
}

/** v3.42.0 修复①：群轮气泡统一入口（幂等）——事件先到即建「正在思考」气泡并注册悬等，
 * sendGroupMessage resolve 后快照建轮同样走这里（has 防重）。幽灵轮分流灰态缺席气泡。
 * v3.42.3 会话归属守卫：后台群轮（启动即返+背景推进）不再把「正在思考」气泡建进当前看到的
 * 其他会话视图（用户切走后启动的成员轮/幽灵轮此前直接建进错误视图并接流=视图污染）；
 * 后台轮输出照常落库，切回时 loadConversation 重挂 live 项无缝衔接（v3.15.0 单聊同款语义）。 */
function ensureGroupTurnBubble(turn) {
  const requestId = String(turn?.requestId || "");
  if (!requestId) return null;
  if (String(turn?.conversationId || "") !== String(groupActiveConversationId)) return null;
  if (turn.ghost) return renderGhostTurnBubble(turn);
  if (groupTurnsLive.has(requestId)) return groupTurnsLive.get(requestId).item;
  renderGroupTurnBubble(turn);
  window.agentChatPro.awaitGroupTurn(requestId)
    .then((turnResult) => finalizeGroupTurn(requestId, turnResult))
    .catch(() => finalizeGroupTurn(requestId, { failed: true, error: { code: "IPC", message: "该轮无返回" } }));
  return groupTurnsLive.get(requestId)?.item || null;
}

/** v3.42.0 幽灵成员轮：群成员指向已删 Agent 池节点——灰态缺席气泡（不再静默出局无人知晓）。
 * 不入 groupTurnsLive（不占群发忙闸、不计成员统计），直接终态呈现。 */
function renderGhostTurnBubble(turn) {
  const item = addMessage("assistant", "", { agent: { id: turn.agentId, name: turn.name, kind: "ghost" } });
  item.classList.add("group-failed");
  const note = document.createElement("div");
  note.className = "draft-note";
  note.textContent = `@${turn.name} 已不在 Agent 池，本轮缺席`;
  item.prepend(note);
  const content = item.querySelector(".message-content");
  if (content) content.textContent = "（该成员的 Agent 节点已被删除——请到侧边栏「Agent 池」更新工作组成员）";
  elements.messages.append(item);
  if (isNearBottom()) elements.messages.scrollTop = elements.messages.scrollHeight;
  return item;
}

/** v3.42.0 群发收口：主进程 group-turn-settled（全组终局）+ finalize 逐轮即时判定双保险。
 * 条件 = 状态已布防 && 本对话已无任何进行中轮 → 状态条收口 + v3.41.0 任务完成通知（total/failed 实测计数）。 */
function checkGroupSendSettle(conversationId) {
  const state = groupSendState;
  if (!state || !state.armed || String(state.conversationId) !== String(conversationId)) return;
  for (const live of groupTurnsLive.values()) {
    if (String(live.conversationId) === String(conversationId)) return; // 仍有成员在跑，不收口
  }
  state.armed = false;
  setConnection("群聊已结束本轮，等待下一次发言", "connected");
  reportTaskNotify({
    kind: "group",
    id: state.conversationId,
    title: state.title,
    force: state.conversationId !== conversationId,
    summary: "",
    totalMembers: state.total,
    failedCount: state.failed
  });
}

/** 群轮终态转正：markdown 渲染 + 去占位 + 失败态样式（v3.42.0：失败轮显示真实失败原因，不再一律「本轮无输出」） */
async function finalizeGroupTurn(requestId, turnResult) {
  const live = groupTurnsLive.get(requestId);
  if (!live) return;
  groupTurnsLive.delete(requestId);
  messages.delete(requestId);
  const item = live.item;
  item.classList.remove("group-streaming");
  const note = item.querySelector(".draft-note");
  if (note) note.remove();
  const state = groupSendState;
  if (state && state.armed && String(state.conversationId) === String(live.conversationId)) {
    state.total += 1;
    if (turnResult?.failed) state.failed += 1;
  }
  // v3.42.1：群轮真账收尾——本轮（含子 Agent 派生轮）流内真账并入会话累计账并清桶。
  // 落库侧消息已带 cumulative 真账（子轮账经 addUsageToMessage 追加），重开会话由 loadConversation 重算兜底。
  let settledUsage = 0;
  for (const key of [...groupUsageLedger.keys()]) {
    if (key === String(requestId) || key.startsWith(`${requestId}:`)) {
      settledUsage += Number(groupUsageLedger.get(key)) || 0;
      groupUsageLedger.delete(key);
    }
  }
  if (settledUsage) {
    conversationTokens += settledUsage;
    updateTokenDisplay();
  }
  if (turnResult?.failed) item.classList.add("group-failed");
  else if (turnResult?.cancelled) item.classList.add("interrupted");
  const finalText = String(turnResult?.text ?? live.text ?? "");
  const content = item.querySelector(".message-content");
  if (content) {
    if (finalText) await renderAssistant(item, finalText, { static: true });
    else if (turnResult?.failed) {
      const err = turnResult.error || {};
      content.textContent = `本轮失败：${err.code || "ERROR"} ${String(err.message || "未知错误").slice(0, 220)}`;
    } else if (turnResult?.missing) {
      content.textContent = "（该轮未启动——大概率已被紧急停止）";
    } else {
      content.textContent = "（本轮无输出）";
    }
  }
  if (isNearBottom()) elements.messages.scrollTop = elements.messages.scrollHeight;
  checkGroupSendSettle(live.conversationId);
}

/** 群发送（主入口）：@ 路由解析 → sendGroupMessage → 轮气泡建挂 → 每轮 awaitGroupTurn 悬等转正 */
async function sendGroupTurn() {
  const prompt = elements.prompt;
  let text = prompt.value.trim();
  if (!groupActiveConversationId) return false;
  // v3.40.0：指令关键词（自主讨论/自主聊天/自主对话）——输入即触发，不再必须点「自主讨论」开关；
  // 关键词=本次强制开启（勾选开关仍可用，二者叠加取或）；发送时从成员消息文本中剥离（指令已消费）
  const keywordHit = AUTODISCUSS_HAS_RE.test(text);
  if (keywordHit) {
    text = text.replace(AUTODISCUSS_STRIP_RE, "").replace(/\s{2,}/g, " ").trim();
    if (!text) {
      setConnection("已识别自主讨论指令，但内容为空——请补一段要讨论的话题再发", "connected");
      return true; // 群已接管本次提交（指令被识别，不留单聊路）
    }
  }
  const effectiveAutoDiscuss = keywordHit || groupAutoDiscussOn;
  if (!text) return false;
  // v3.37.2 群发忙闸：本对话仍有群轮进行中时拦截（双群轮并发=云成员上下文互踩/SSH 卡槽互踩）
  for (const live of groupTurnsLive.values()) {
    if (live.conversationId === groupActiveConversationId) {
      setConnection("群聊正在进行中，请点红色停止按钮或等本轮结束后再发", "connected");
      return true; // 群已接管本次提交（不再落入单聊路）
    }
  }
  prompt.value = "";
  adjustTextarea();
  renderPromptMirror();
  closeAtPopover();
  renderAttachments(); // 清空当前输入附件（群发送暂不支持附件——CLI 成员暂不接附件）
  attachments = [];
  const message = addMessage("user", text);
  message.dataset.msgRole = "user";
  conversationTokens += estimateTokens(text);
  updateTokenDisplay();
  const mentioned = appendMentionsToIds(text);
  if (!mentioned.length && groupMemberNames.length) { /* 非成员提及/无提及=广播（主进程兜底） */ }
  setConnection(`${effectiveAutoDiscuss ? "自主讨论接力中" : "群聊进行中"}`, "connected");
  try {
    const result = await window.agentChatPro.sendGroupMessage({
      conversationId: groupActiveConversationId,
      workgroupId: groupActiveWorkgroupId,
      message: text,
      mentionedAgentIds: mentioned,
      autoDiscuss: effectiveAutoDiscuss,
      // v3.37.0 群成员不再默认纯聊天：工作模式随群发（成员系统提示/工具行为与该模式语义一致）
      workModeId: currentModeId
    });
    // v3.42.0 修复①（chat:group-send 启动即返）：群轮状态布防 + 快照建轮（幂等——事件先到的轮已建）。
    // 结束判定不再依赖本 await（它现在=启动确认而非全程），收口走 group-turn-settled 事件 + finalize 双保险。
    const groupNotifyConversationId = result.conversationId || groupActiveConversationId;
    groupSendState = { conversationId: groupNotifyConversationId, title: conversationTitle, armed: true, total: 0, failed: 0 };
    (result.turns || []).forEach((turn) => ensureGroupTurnBubble({ ...turn, conversationId: groupNotifyConversationId }));
    checkGroupSendSettle(groupNotifyConversationId); // 快轮兜底：主进程先发 settle 事件也不会漏收口（armed 事件侧等待）
    return true;
  } catch (error) {
    setConnection(error.message || "群聊发送失败", "error");
    return true; // 群已接管本次提交（不再落入单聊路）
  }
}

/** 紧急停止大红按钮（模块三④）：全员 stop（activeRequests cancel + 停止旗 + 子 Agent 悬等收口） */
async function emergencyStopGroup() {
  if (!groupActiveConversationId) return;
  try {
    await window.agentChatPro.stopGroupTurns(groupActiveConversationId);
    for (const [requestId, live] of groupTurnsLive.entries()) {
      live.item.classList.remove("group-streaming");
      live.item.classList.add("interrupted");
      const note = live.item.querySelector(".draft-note");
      if (note) note.textContent = "已紧急停止";
      else {
        const note2 = document.createElement("div");
        note2.className = "draft-note";
        note2.textContent = "已紧急停止";
        live.item.prepend(note2);
      }
      groupTurnsLive.delete(requestId);
      messages.delete(requestId); // v3.42.3：messages Map 同步清（finalize 此前因 live 缺席早退不删，残留 detached 引用）
    }
    // v3.42.0：停止=取消分支——收口状态立即解除布防（不再等 settle 事件；任务完成通知不上报，对齐 v3.41.0 取消语义）
    if (groupSendState && groupSendState.armed) groupSendState = { ...groupSendState, armed: false };
    setConnection("已紧急停止全部群聊成员", "connected");
  } catch (error) {
    setConnection(error.message || "停止失败", "error");
  }
}

/** Sub-Agent 树状折叠气泡（模块四）：└─ 子 Agent [名] 正在处理…（挂到父轮气泡内） */
function renderSubagentTreeLine(payload) {
  const parentId = String(payload?.parentId || "");
  const live = groupTurnsLive.get(parentId);
  if (!live) return;
  const item = live.item;
  if (!payload || payload.type !== "subagent") return;
  let list = item.querySelector(".subagent-tree");
  if (!list) {
    list = document.createElement("details");
    list.className = "subagent-tree";
    const summary = document.createElement("summary");
    summary.textContent = "└─ 子 Agent 工作树";
    list.append(summary);
    item.querySelector(".message-content")?.before(list);
  }
  const agentName = payload.agent?.name ? `[${payload.agent.name}]` : "";
  const stateLabels = {
    "processing": `└─ 子 Agent [${payload.agent?.name || ""}] 正在处理…`,
    "brain-swap-wait": `└─ 子 Agent ${agentName} 请求换脑 → ${JSON.stringify(payload.payload || {})}`,
    "done": `└─ 子 Agent ${agentName} 完成：${payload.text || ""}`,
    "rejected": `└─ 子 Agent ${agentName} 已拒绝：${payload.text || ""}`,
    "failed": `└─ 子 Agent ${agentName} 失败：${payload.payload?.message || payload.text || ""}`,
    "reported": `└─ 子 Agent ${agentName} 结果已注入群聊上下文`
  };
  const line = document.createElement("div");
  line.className = `subagent-line subagent-${payload.state || "processing"}`;
  line.textContent = stateLabels[payload.state] || `└─ 子 Agent ${agentName}（${payload.state || ""}）`;
  list.append(line);
  if (isNearBottom()) elements.messages.scrollTop = elements.messages.scrollHeight;
}

// ── v3.60.0 任务树三态面板（设计案 s2 方向④，DSH-better-sidebar 任务面板形态参照）──
// 计划态（planned 行前圈可点=勾选跳过/恢复）/ 执行态（当前节点高亮+尝试轮次）/ 验收态
// （AI 自检结论+认可/打回两键；policy=ask 节点=「待批准」卡，同两键）。快照全推全量重渲染；
// 挂靠父轮气泡（messages Map 按 requestId 取消息根，单聊/群轮都入该 Map）。
// 克制口径（设计案风险条「只多两态不塞全文」）：工具卡不入节点行（照旧在气泡工具区渲染）。
const taskTreePanels = new Map(); // requestId → panel root（后台任务切走时随死引用清理）

function renderTaskTreePanel(payload) {
  const requestId = String(payload?.requestId || "");
  const tree = payload?.tree;
  if (!requestId || !tree || !Array.isArray(tree.nodes)) return;
  const host = messages.get(requestId);
  if (!host || !document.contains(host)) {
    taskTreePanels.delete(requestId); // 切对话后的死引用：后台任务快照暂不入画（回切重放挂账）
    return;
  }
  let panel = taskTreePanels.get(requestId);
  if (!panel || !document.contains(panel)) {
    panel = document.createElement("details");
    panel.className = "task-tree";
    const summary = document.createElement("summary");
    panel.append(summary);
    const body = document.createElement("div");
    body.className = "task-tree-body";
    panel.append(body);
    const content = host.querySelector(".message-content");
    if (content) content.before(panel); else host.append(panel);
    taskTreePanels.set(requestId, panel);
  }
  const summary = panel.querySelector("summary");
  const body = panel.querySelector(".task-tree-body");
  const dg = tree.digest || { done: 0, active: 0, failed: 0, skipped: 0, total: 0 };
  const digestLabel = dg.failed > 0
    ? `${dg.done}/${dg.total} 完成 · ${dg.failed} 失败`
    : dg.active > 0 ? `${dg.done}/${dg.total} 完成 · 进行中` : `${dg.done}/${dg.total} 完成`;
  summary.textContent = `└─ 任务树 · ${String(tree.objective || "").slice(0, 40)} · ${digestLabel}`;
  body.replaceChildren();
  for (const item of tree.nodes) {
    const node = item; // 快照为平铺节点（treeSnapshot：{index,depth,id,title,state,...}）
    const row = document.createElement("div");
    const depthCls = item.depth > 1 ? ` task-tree-depth-${Math.min(item.depth, 4)}` : "";
    row.className = `task-tree-node task-tree-${node.state}${depthCls}`;
    const dot = document.createElement("span");
    dot.className = "task-tree-dot";
    dot.textContent = {
      planned: node.pendingApproval ? "!" : "○",
      executing: "▶",
      verifying: "?",
      done: "✓",
      failed: "✗",
      retrying: "↻",
      paused: "‖",
      skipped: "◌"
    }[node.state] || "○";
    if (node.state === "planned" || node.state === "skipped") {
      dot.classList.add("task-tree-toggle");
      dot.title = node.state === "skipped" ? "恢复该节点" : "勾选跳过该节点";
      dot.addEventListener("click", () => {
        window.agentChatPro.taskTreeToggle?.({ requestId, nodeId: node.id, skip: node.state !== "skipped" });
      });
    }
    const title = document.createElement("span");
    title.className = "task-tree-title";
    title.textContent = `${item.index ? `${item.index}. ` : ""}${node.title}`;
    const meta = document.createElement("span");
    meta.className = "task-tree-meta";
    const pieces = [];
    if (node.state === "executing") pieces.push(`第 ${node.attempts}/${node.retryBudget} 次尝试`);
    if (node.state === "failed") pieces.push(`重试 ${node.attempts}/${node.retryBudget}`);
    if (node.state === "skipped") pieces.push("已勾选跳过");
    if (node.policy === "ask") pieces.push("高危节点");
    meta.textContent = pieces.join(" · ");
    const note = document.createElement("div");
    note.className = "task-tree-note";
    if (node.state === "planned" && node.pendingApproval) note.textContent = "该节点为高危节点，等待你批准后才开始执行";
    else if (node.state === "verifying" && node.note) note.textContent = `AI 自检：${node.note}`;
    else if (node.state === "failed" && node.note) note.textContent = node.note;
    else if (node.state === "done" && node.note) note.textContent = node.note;
    else if (node.detail && node.state === "planned" && !node.pendingApproval) note.textContent = node.detail;
    row.append(dot, title);
    if (meta.textContent) row.append(meta);
    if (note.textContent) row.append(note);
    if (node.state === "verifying" || (node.state === "planned" && node.pendingApproval)) {
      const btns = document.createElement("div");
      btns.className = "task-tree-actions";
      const accept = document.createElement("button");
      accept.className = "task-tree-btn";
      accept.textContent = node.pendingApproval ? "批准执行" : "认可 ✓";
      accept.addEventListener("click", () => {
        window.agentChatPro.taskTreeAccept?.({ requestId, nodeId: node.id });
      });
      const reject = document.createElement("button");
      reject.className = "task-tree-btn task-tree-btn-reject";
      reject.textContent = node.pendingApproval ? "不批准" : "打回 ↺";
      reject.addEventListener("click", () => {
        window.agentChatPro.taskTreeReject?.({ requestId, nodeId: node.id });
      });
      btns.append(accept, reject);
      row.append(btns);
    }
    body.append(row);
  }
  const open = panel.querySelector(".task-tree-actions") || panel.querySelector(".task-tree-executing");
  panel.open = Boolean(open) || Boolean(tree.nodes?.some?.((n) => ["executing", "verifying"].includes(n.state)));
  if (isNearBottom()) elements.messages.scrollTop = elements.messages.scrollHeight;
}

async function createNewConversation() {
  // v3.15.0 bug1：Agent 工作中允许新建/切换对话——进行中的任务在后台继续
  const conversation = await window.agentChatPro.createConversation(currentWorkspace);
  // v3.37.0 一键延续上次群聊（用户实锤「设置个群聊，新开个对话还得特地新建群聊工作站，选择确认超级麻烦」）：
  // 多人工作区新建对话 → 自动沿用最近一次工作组（成员配置照旧，上下文全新）；要换群仍走「建群」入口
  if (currentWorkspace === "team") {
    try {
      const workgroups = await window.agentChatPro.listWorkgroups();
      // 建档顺序而非最近序——按 createdAt 取最后一次建的组（「上次群聊」语义）
      const latest = (workgroups || []).slice().sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))[0] || null;
      if (latest && Array.isArray(latest.members) && latest.members.length) {
        await window.agentChatPro.setConversationWorkgroup(conversation.id, latest.id);
      }
    } catch { /* 沿用失败不拦新建——回落无组对话（可与建群对话框重走） */ }
  }
  await loadConversation(conversation.id);
  // 新对话重置 token 计数
  conversationTokens = 0;
  resetStreamingTokens();
  updateTokenDisplay();
  elements.prompt.focus();
}

// ── v3.35.6 工作区切换器 ──────────────────────────────
// 规格（UI 重构需求）：侧边栏顶部下拉；主标题/副标题两行；选中右侧 ✔ 未选中不显示；
// 切换即「数据强隔离」——历史列表物理刷新过滤 + 当前对话界面清空回默认首页（状态重置）。
function setWorkspaceDisplay() {
  const ws = WORKSPACES.find((item) => item.id === currentWorkspace) || WORKSPACES[0];
  const name = document.querySelector("#sidebar-brand-name");
  const desc = document.querySelector("#workspace-desc");
  if (desc) desc.textContent = ws.desc;
  // 多人工作区为主标题固定产品面「Agents Chat Pro」；单人工作区跟随品牌配置（阉割版品牌名可覆盖）
  if (name) name.textContent = currentWorkspace === "team" ? WORKSPACE_TEAM_NAME : (brandConfig?.appName || "Agent Chat Pro");
}

function renderWorkspaceList() {
  const list = document.querySelector("#workspace-dropdown");
  if (!list) return;
  list.replaceChildren();
  for (const ws of WORKSPACES) {
    const item = document.createElement("div");
    item.className = "workspace-item" + (ws.id === currentWorkspace ? " active" : "");
    const icon = document.createElement("span");
    icon.className = "workspace-item-icon";
    icon.textContent = ws.id === "team" ? "👥" : "✦";
    const info = document.createElement("span");
    info.className = "workspace-item-info";
    const name = document.createElement("span");
    name.className = "workspace-item-name";
    name.textContent = ws.name;
    const desc = document.createElement("span");
    desc.className = "workspace-item-desc";
    desc.textContent = ws.desc;
    info.append(name, desc);
    const check = document.createElement("span");
    check.className = "workspace-check";
    check.textContent = "✔";
    check.hidden = ws.id !== currentWorkspace; // 规格：选中显示 ✔，未选中不显示
    item.append(icon, info, check);
    item.addEventListener("click", () => setWorkspace(ws.id));
    list.append(item);
  }
}

function closeWorkspaceDropdown() {
  workspaceDropdownOpen = false;
  document.querySelector("#workspace-dropdown").hidden = true;
}

// 切换工作区：当前打开的对话界面清空——回到该工作区的默认首页（#empty-state）
async function setWorkspace(workspaceId) {
  closeWorkspaceDropdown();
  const next = normalizeWorkspace(workspaceId);
  if (next === currentWorkspace) return;
  // v3.35.6 群聊状态重置：群布局/成员/群轮登记全部清回默认（规格 UI 需求 3）
  groupActiveConversationId = "";
  groupActiveWorkgroupId = "";
  groupMemberNames = [];
  groupRosterAgents = [];
  elements.composer?.classList?.remove("group-mode");
  document.getElementById("group-toolbar")?.remove();
  document.getElementById("group-roster")?.remove();
  onPromptInputChanged(); // v3.40.0：退群布局即收镜像层与 @ 浮层
  // 切走前保存当前对话草稿（与 loadConversation 同约定——切回不丢字）
  if (conversationId) composerDrafts.set(conversationId, { text: elements.prompt.value, attachments });
  const hadOpenConversation = Boolean(conversationId);
  conversationId = "";
  conversationTitle = ""; // v3.41.0：回首页即无当前会话——清标题防通知标错会话名
  sessionId = "";
  attachments = [];
  renderAttachments();
  resetContextBar();
  conversationTokens = 0;
  resetStreamingTokens();
  updateTokenDisplay();
  elements.prompt.value = "";
  adjustTextarea();
  onPromptInputChanged();
  elements.messages.replaceChildren();
  elements.empty.hidden = false;
  updateEmptyLanding(); // v3.56.0（新功能①+②）：工作区首页=居中形态+欢迎语
  const label = `${streamingConnectionMode === "cloud" ? "云端 AI" : streamingConnectionMode === "local" ? "本机" : "SSH"}任务仍在后台处理 · 已切换工作区`;
  setConnection(activeId && hadOpenConversation && streamingConversationId ? label : "新对话，等待发送", "connected");
  currentWorkspace = next;
  try { localStorage.setItem("acp-workspace", next); } catch { /* 存储不可写不阻断 */ }
  setWorkspaceDisplay();
  renderWorkspaceList();
  ensureEmptyStateGroupEntry();
  await refreshConversationList(); // 历史列表按新工作区物理刷新
}

function initWorkspaceSelector() {
  // 恢复上次选择（localStorage 跨启动记忆；非法/缺失值一律落回 single）
  currentWorkspace = normalizeWorkspace(localStorage.getItem("acp-workspace") || "single");
  setWorkspaceDisplay();
  renderWorkspaceList();
}

document.querySelector("#workspace-trigger").addEventListener("click", (event) => {
  event.stopPropagation();
  workspaceDropdownOpen = !workspaceDropdownOpen;
  document.querySelector("#workspace-dropdown").hidden = !workspaceDropdownOpen;
});

document.addEventListener("click", (event) => {
  if (!event.target.closest(".workspace-selector")) closeWorkspaceDropdown();
});

function setConnection(text, state) {
  elements.stateText.textContent = text;
  elements.stateDot.className = state || "";
}

async function retryFromMessage(assistantItem) {
  if (activeId) return;
  // 从该助手消息往前找最近的用户消息
  const allMessages = Array.from(elements.messages.querySelectorAll(".message"));
  const idx = allMessages.indexOf(assistantItem);
  let userText = "";
  for (let i = idx - 1; i >= 0; i--) {
    if (allMessages[i].classList.contains("user")) {
      userText = allMessages[i].querySelector(".message-content").textContent;
      break;
    }
  }
  if (!userText) return;
  elements.prompt.value = userText;
  adjustTextarea();
  onPromptInputChanged();
  sendMessage();
}

function focusPrompt(force = false) {
  if (elements.dialog.open || elements.prompt.disabled || !document.hasFocus()) return;
  const active = document.activeElement;
  const hasNeutralFocus = !active || active === document.body || active === document.documentElement || active === elements.composer;
  if (force || hasNeutralFocus || active === elements.prompt) {
    elements.prompt.focus({ preventScroll: true });
  }
}

function setBusy(busy) {
  elements.send.disabled = false;
  elements.send.classList.toggle("busy", busy);
  elements.send.classList.remove("stopping");
  elements.send.title = busy ? "停止生成（Esc）" : "发送";
  elements.send.setAttribute("aria-label", busy ? "停止生成，或按 Escape" : "发送消息");
  elements.composer.classList.toggle("busy", busy);
  elements.composer.setAttribute("aria-busy", String(busy));
}

function stopActiveMessage() {
  // v3.35.6 群聊：群对话的停止=紧急停止大红按钮同一语义（全员 stop，含子 Agent 悬等收口）
  if (groupActiveConversationId === conversationId && groupActiveConversationId && groupTurnsLive.size) {
    emergencyStopGroup();
    return;
  }
  if (!activeId) return;
  if (elements.send.classList.contains("stopping")) {
    // 第二次按 ESC：强制清除状态（防止 Promise 永不 settle 导致界面卡死）
    forceClearActiveState("用户再次按 ESC 强制停止");
    return;
  }
  elements.send.classList.add("stopping");
  elements.send.disabled = true;
  elements.send.title = "正在停止…";
  window.agentChatPro.cancelMessage(activeId);
  // 安全网：10 秒后如果 Promise 还没 settle，强制清除状态
  const stopId = activeId;
  setTimeout(() => {
    if (activeId === stopId) {
      forceClearActiveState("取消操作超时，强制停止");
    }
  }, 10000);
}

/**
 * 强制清除活跃状态 — 当 cancel Promise 永远不 settle 时的兜底
 */
function forceClearActiveState(reason) {
  if (!activeId) return;
  const answer = messages.get(activeId);
  if (answer) {
    answer.classList.remove("generating", "stopping");
    answer.classList.add("interrupted");
    const content = answer.querySelector(".message-content");
    if (content && !content.textContent.trim()) {
      content.textContent = "（已强制停止）";
    }
  }
  messages.delete(activeId);
  activeId = "";
  streamingConversationId = "";
  streamingConnectionMode = "";
  setBusy(false);
  elements.send.classList.remove("stopping");
  requestAnimationFrame(() => focusPrompt());
  setConnection(`已停止 · ${reason}`, "connected");
}

function renderAttachments() {
  elements.attachmentList.replaceChildren();
  elements.attachmentList.hidden = attachments.length === 0;
  attachments.forEach((file, index) => {
    const chip = document.createElement("div");
    chip.className = "attachment-chip";
    const name = document.createElement("span");
    appendLabeledIcon(name, "attach", file.name); // v3.58.0：📎→SVG（文件名走 textNode）
    name.title = file.name;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.title = "移除此附件";
    remove.textContent = "×";
    remove.addEventListener("click", () => { attachments.splice(index, 1); renderAttachments(); });
    chip.append(name, remove);
    elements.attachmentList.append(chip);
  });
}

function addFiles(files) {
  const permitted = [...files].filter((file) => {
    if (file.size > 30 * 1024 * 1024) { alert(`${file.name} 超过 30 MB，未添加。`); return false; }
    return true;
  });
  attachments = attachments.concat(permitted).slice(0, 10);
  renderAttachments();
  requestAnimationFrame(() => focusPrompt(true));
}

function adjustTextarea() {
  elements.prompt.style.height = "auto";
  elements.prompt.style.height = Math.min(elements.prompt.scrollHeight, 180) + "px";
}

async function openSettings() {
  setStatus("");
  populateSettings(await window.agentChatPro.loadSettings());
  if (currentConnectionMode === "ssh") await refreshDeviceControlStatus();
  elements.dialog.showModal();
}

// v3.40.0（ChatGPT UX 方案）：聊天失败三段式——发生了什么 / 可能原因 / 建议操作。
// 原始 error.message 保留在「发生了什么」段（不丢排查信息）；原因由关键词判定出可读结论，不展开堆栈。
function connectionFailureBrief(error) {
  const message = String((error && error.message) || error || "");
  let reason = "执行过程中抛出异常";
  let action = streamingConnectionMode === "cloud"
    ? "检查服务商密钥与模型名；或到设置 → 诊断查看详细网络错误"
    : "检查连接配置；或到设置 → 诊断查看详细错误";
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(message)) {
    reason = "主机地址无法解析（地址拼写或 DNS 问题）";
    action = "到配置设置核对主机地址拼写，确认本机网络可达";
  } else if (/ECONNREFUSED/i.test(message)) {
    reason = "目标端口拒绝连接（端口未开放或远端服务未启动）";
    action = "确认地址端口与远端 SSH/AI 服务已在运行，防火墙未拦截该端口";
  } else if (/ETIMEDOUT|ECONNRESET|ESOCKETTIMEDOUT|timed?\s?out/i.test(message)) {
    reason = "连接超时或中途断开（网络抖动、防火墙或代理问题）";
    action = "重试一次；若经外网隧道访问，确认隧道存活，或检查代理设置";
  } else if (/认证|auth|password|密码|denied|permission/i.test(message)) {
    reason = "认证未通过（用户名、密码或密钥不正确 / 权限不足）";
    action = "重新填写用户名与密码（或密钥），确认账号具备远程访问权限";
  }
  return `发生了什么：${message}\n可能原因：${reason}\n建议操作：${action}`;
}

/** v3.41.0 任务完成系统通知：渲染层上报 → 主进程结合设置开关/窗口焦点统一判定弹与不弹；
 *  点击通知回跳会话并聚焦输入框（对话继续说）。上报失败静默——通知不打断主聊天链路。 */
async function reportTaskNotify(input = {}) {
  try {
    await window.agentChatPro.notifyTaskComplete({
      kind: input.kind || "done",
      conversationId: input.id || "",
      conversationTitle: input.title || "",
      summary: String(input.summary || "").slice(0, 400),
      force: Boolean(input.force)
    });
  } catch { /* 通知失败不影响聊天主链路 */ }
}

async function sendMessage(composerText = elements.prompt.value, opts = {}) {
  // v3.35.6 群聊分流：绑了工作组的对话走群聊引擎（chat:group-send）——单聊闸门（activeId）不适用
  if (groupActiveConversationId === conversationId && groupActiveConversationId) {
    const result = await sendGroupTurn();
    if (result) return;
  }
  // 阉割版 Bridge Edition：云端AI 经 HTTP 桥放的轮（opts.bridge.msgId 在场）——终态必须回报给桥
  //（云端AI 轮询 /api/message 拿回复），busy/取消/失败/成功四态都回报，不让云端AI 悬等
  const viaBridge = Boolean(opts.bridge && opts.bridge.msgId);
  const reportBridgeResult = (state, extra = {}) => {
    if (!viaBridge) return;
    try { window.agentChatPro.reportAgentBridgeResult({ msgId: opts.bridge.msgId, state, ...extra }); } catch { /* 回报失败不阻断 UI */ }
  };
  const message = String(composerText ?? "").trim();
  if (!message && !attachments.length) return;
  // v3.15.6：全局同一时间仅一个任务——被占用时不再静默拦截，按任务归属给出明确提示
  if (activeId) {
    reportBridgeResult("failed", { error: "应用正忙：另一轮对话正在进行中，稍后可重发。" });
    if (streamingConversationId === conversationId) return; // 本对话已在处理中
    setConnection(`正在处理其他对话的任务，完成后即可发送（同一时间仅支持一个任务）`, "connected");
    return;
  }
  activeId = crypto.randomUUID();
  // v3.15.0 bug1：记录进行中任务归属（对话+模式）——切走后后台继续，完成回调防串话
  streamingConversationId = conversationId;
  streamingConnectionMode = currentConnectionMode;
  // v3.41.0：发出时快照会话身份——切走后收尾按「发起会话」上报通知（标题不再随当前显示会话漂移）
  const turnConversationId = streamingConversationId;
  const turnTitle = conversationTitle;
  // 桥回合的附件恒为空——全局 attachments 是用户输入框草稿，桥回合不得顺手把它带进对话
  const turnAttachments = viaBridge ? [] : attachments;
  const userItem = addMessage("user", message, { senderType: viaBridge ? "cloud-ai" : "" });
  renderSentAttachments(userItem, turnAttachments);
  const answer = addMessage("assistant generating");
  messages.set(activeId, answer);
  if (!viaBridge) { elements.prompt.value = ""; adjustTextarea(); onPromptInputChanged(); } // 桥回合不清用户输入框草稿
  setBusy(true);
  setConnection(currentConnectionMode === "cloud" ? "正在连接云端 AI…" : currentConnectionMode === "local" ? `正在启动本机 ${localEngineLabel()}…` : "正在连接 NAS…", "");
  // 重置流式 token 计数，估算用户消息 token
  resetStreamingTokens();
  addConversationTokens(estimateTokens(message));

  try {
    const preparedAttachments = await Promise.all(turnAttachments.map(async (file) => ({
      name: file.name,
      mimeType: file.type,
      data: await file.arrayBuffer()
    })));
    if (!viaBridge) { attachments = []; renderAttachments(); }
    // 客户端超时兜底：35 分钟（略大于 ssh.cjs 的 MAX_REQUEST_MS 30 分钟）
    const SEND_TIMEOUT_MS = 35 * 60 * 1000;
    const sendPromise = window.agentChatPro.sendMessage({
      id: activeId,
      message,
      sessionId,
      conversationId,
      attachments: preparedAttachments,
      workModeId: currentModeId,
      // 阉割版 Bridge：云端AI 桥回合——主进程据此强制追加标记前缀 + 落库 senderType
      senderType: viaBridge ? "cloud-ai" : ""
    });
    // 超时兜底赢走 race 后，IPC 才报错/返回时避免 unhandled rejection
    sendPromise.catch(() => {});
    let sendTimeoutTimer;
    const result = await Promise.race([
      sendPromise,
      new Promise((_, reject) => {
        sendTimeoutTimer = setTimeout(() => reject(new Error("请求超时（超过 35 分钟未响应，已停止等待）。")), SEND_TIMEOUT_MS);
      })
    ]).finally(() => clearTimeout(sendTimeoutTimer));
    if (result.cancelled) {
      discardSingleDeltaResidue(activeId); // v3.56.1 Bug#3：先断合帧缓冲再覆写终稿（差量 token 在下方归账前已补）
      answer.classList.remove("generating", "error");
      answer.classList.add("interrupted");
      const partial = result.text || answer.querySelector(".message-content").textContent;
      answer.querySelector(".message-content").textContent = partial
        ? `${partial}\n\n（已停止）`
        : "已停止。";
      reportBridgeResult("cancelled", { reply: partial || "" });
      // 停止时合并已产生的流式 token
      addConversationTokens(streamingTokens + confirmedTokens);
      resetStreamingTokens();
      setConnection(`${streamingConnectionMode === "cloud" ? "云端 AI" : streamingConnectionMode === "local" ? "本机 Agent" : "NAS"}已停止当前任务 · 连接正常`, "connected");
      return;
    }
    // v3.15.0 bug1：仅当用户仍看着该对话才更新全局会话状态（切走后完成后防串到别的对话）
    if (streamingConversationId === conversationId) sessionId = result.sessionId || sessionId;
    const content = answer.querySelector(".message-content");
    if (!content.textContent && result.text) content.textContent = result.text;
    // v3.56.1 修复（装机前自查 Bug#3）：覆写终稿前先弃置合帧残余。竞态=flush 定时器恰落在
    // 「renderAssistant 已覆写 innerHTML、generating 类未移除、messages 未 delete」窗口，
    // 迟到 delta textContent += 把富渲染打回纯文本+尾部重复（对齐群聊 finalizeGroupTurn 先删
    // map 条目的先例）。flush 内 answer 非 generating 即跳过的守卫只覆盖类已移除的后半段，
    // renderAssistant 前段必须靠此处断缓冲拦截。
    discardSingleDeltaResidue(activeId);
    await renderAssistant(answer, result.text || content.textContent);
    (result.tools || []).forEach((tool) => renderTool(answer, tool));
    finalizeToolList(answer, result.tools || []);
    renderReturnedFiles(answer, result.files || []);
    reportBridgeResult("done", { reply: result.text || "" });
    answer.classList.remove("generating");
    // v3.41.0：任务完成系统通知——用户切走（发起会话≠当前显示会话）或失焦时主进程弹系统提醒；
    // 正盯着本对话看时不打扰（窗口聚焦状态由主进程判定）
    reportTaskNotify({
      kind: "done",
      id: turnConversationId,
      title: turnTitle,
      force: turnConversationId !== conversationId,
      summary: result.text || content.textContent
    });
    // 合并流式 token 到对话累计（v3.15.0：切走后完成时不再累进当前对话的计数，切回时按消息重算）
    if (streamingConversationId === conversationId) addConversationTokens(streamingTokens + confirmedTokens);
    resetStreamingTokens();
    // 如果 result.stats 包含对话统计，更新 token 显示（仅当用户仍看着该对话）
    if (result.stats && result.stats.totalTokens && streamingConversationId === conversationId) {
      conversationTokens = result.stats.totalTokens;
      updateTokenDisplay();
    }
    // v3.15.5 修复2：补落库锚点（mid）——本轮完成后回查落库记录补写 dataset，右键删除不再依赖「重新进入对话」
    if (streamingConversationId === conversationId) {
      try {
        const stored = await window.agentChatPro.getConversation(conversationId);
        const reversed = (stored?.messages || []).slice().reverse();
        const lastUser = reversed.find((msg) => msg.role === "user");
        const lastAssistant = reversed.find((msg) => msg.role === "assistant" && !msg.draft);
        if (lastUser?.mid) userItem.dataset.msgId = lastUser.mid;
        if (lastUser?.at) userItem.dataset.msgAt = lastUser.at;
        if (lastAssistant?.mid) answer.dataset.msgId = lastAssistant.mid;
        if (lastAssistant?.at) answer.dataset.msgAt = lastAssistant.at;
      } catch {}
    }
    setConnection(`${streamingConnectionMode === "cloud" ? "云端 AI" : streamingConnectionMode === "local" ? `本机 ${localEngineLabel()}` : "NAS"}已完成本轮任务 · 连接正常`, "connected");
    refreshConversationList();
  } catch (error) {
    discardSingleDeltaResidue(activeId); // v3.56.1 Bug#3：错误终稿覆写前断合帧缓冲（flush 的 generating 守卫兜底 DOM，此处补差量 token 归账时机）
    answer.classList.remove("generating");
    answer.classList.add("error");
    // v3.15.3：错误前缀按本轮连接模式动态显示（cloud→云端 AI / local→本机引擎 / ssh→NAS Agent），不再硬编码 Claude
    const localEngineName = currentLocalEngine === "atomcode" ? "AtomCode" : currentLocalEngine === "custom" ? "自定义命令" : "Claude";
    const failureLabel =
      streamingConnectionMode === "cloud" ? "连接或云端 AI 执行失败"
      : streamingConnectionMode === "local" ? `连接或本机 ${localEngineName} 执行失败`
      : "连接或 NAS Agent 执行失败";
    // v3.40.0（ChatGPT UX 方案）：错误三段式（发生了什么/可能原因/建议操作），替代原先裸 error 单行
    answer.querySelector(".message-content").textContent = failureLabel + "：\n" + connectionFailureBrief(error);
    reportBridgeResult("failed", { error: error.message });
    // v3.41.0：失败同样系统通知——贴长任务单切走后 AI 中途出事，不能等回来才发现（v3.24.9「莫名停止无提示」同病根）
    reportTaskNotify({
      kind: "error",
      id: turnConversationId,
      title: turnTitle,
      force: turnConversationId !== conversationId,
      summary: String(error?.message || error || "")
    });
    setConnection("连接失败", "error");
    // 失败时也合并已估算的 token
    addConversationTokens(streamingTokens + confirmedTokens);
    resetStreamingTokens();
  } finally {
    // v3.24.0：轮终态——把思考折叠块「进行中…」字样收敛为定稿计数
    try { finalizeThinkingSummary(messages.get(activeId)); } catch {}
    messages.delete(activeId);
    activeId = "";
    streamingConversationId = "";
    streamingConnectionMode = "";
    setBusy(false);
    elements.send.classList.remove("stopping");
    requestAnimationFrame(() => focusPrompt());
  }
}

// ── 侧边栏收缩（v3.15.0 功能1：豆包样式——完全收起、主区占满；localStorage 记忆跨启动）──
const sidebarToggle = document.querySelector("#sidebar-toggle");
function syncSidebarToggle() {
  const collapsed = document.body.classList.contains("sidebar-collapsed");
  // v3.15.1：图标改箭头语义——展开时显示「←」（点击收起），收起时显示「→」（点击展开）
  sidebarToggle.textContent = collapsed ? "→" : "←";
  sidebarToggle.title = collapsed ? "展开侧边栏" : "收起侧边栏";
}
if (localStorage.getItem("acp-sidebar-collapsed") === "1") document.body.classList.add("sidebar-collapsed");
syncSidebarToggle();
sidebarToggle.addEventListener("click", () => {
  document.body.classList.toggle("sidebar-collapsed");
  localStorage.setItem("acp-sidebar-collapsed", document.body.classList.contains("sidebar-collapsed") ? "1" : "0");
  syncSidebarToggle();
});

// ── v3.24.7 开发面板插件化：设置中心「插件」页安装/移除，默认未安装，即时生效；折叠仅会话内有效（v3.24.6 真机「隐藏后展不开」教训——折叠状态不再跨重启记忆，重启一律回展开态） ──
const devPanelInstallKey = "acp-plugin-devpanel";
function renderDevPanelPluginCard(installed) {
  const badge = document.querySelector("#devpanel-badge");
  const install = document.querySelector("#install-devpanel");
  const uninstall = document.querySelector("#uninstall-devpanel");
  if (!badge || !install || !uninstall) return;
  badge.textContent = installed ? "已启用" : "未安装";
  badge.classList.toggle("installed", installed);
  install.hidden = installed;
  uninstall.hidden = !installed;
}
function devPanelApply(installed) {
  document.body.classList.toggle("devpanel-absent", !installed);
  if (installed) document.body.classList.remove("dev-collapsed");  // 安装/重启一律展开态
  renderDevPanelPluginCard(installed);
}
devPanelApply(localStorage.getItem(devPanelInstallKey) === "1");
document.querySelector("#install-devpanel")?.addEventListener("click", () => { localStorage.setItem(devPanelInstallKey, "1"); devPanelApply(true); });
document.querySelector("#uninstall-devpanel")?.addEventListener("click", () => { localStorage.setItem(devPanelInstallKey, "0"); devPanelApply(false); });
// 折叠开合（会话内有效，不落盘）
document.querySelector("#dev-collapse")?.addEventListener("click", () => document.body.classList.add("dev-collapsed"));
document.querySelector("#dev-rail")?.addEventListener("click", () => document.body.classList.remove("dev-collapsed"));
const devPanelRoleSaved = localStorage.getItem("acp-dev-panel-role") === "lead" ? "lead" : "assist";
renderDevPanelRole(devPanelRoleSaved);
document.querySelector("#dev-role-assist")?.addEventListener("click", () => renderDevPanelRole("assist"));
document.querySelector("#dev-role-lead")?.addEventListener("click", () => renderDevPanelRole("lead"));

document.querySelector("#show-settings").addEventListener("click", openSettings);
document.querySelector("#header-appearance").addEventListener("click", openAppearanceDialog);
document.querySelector("#close-settings").addEventListener("click", () => elements.dialog.close());
document.querySelector("#close-appearance").addEventListener("click", () => document.querySelector("#appearance-dialog").close());

// ── 设置中心导航（v3.12.2：配置设置 / 插件 / 关于）──
function switchSettingsTab(tab) {
  document.querySelectorAll("[data-settings-tab]").forEach((item) => item.classList.toggle("active", item.dataset.settingsTab === tab));
  // hidden 与 .active 同步切换（v3.12.4 修复：两套 CSS 显示模型——
  // [hidden]{display:none!important} 与 .settings-panel.active{display:block}——都必须正确，
  // 否则面板 hidden 移除后因缺少 .active 仍被 .settings-panel{display:none} 隐藏 → 空白页）
  document.querySelectorAll("[data-settings-panel]").forEach((panel) => {
    const active = panel.dataset.settingsPanel === tab;
    panel.classList.toggle("active", active);
    panel.hidden = !active;
  });
  // v3.16.2 使用时扫描：切到设备联动页即刷新状态（status 内含双控件共存扫描结果）
  if (tab === "device" && currentConnectionMode === "ssh") refreshDeviceControlStatus();
  // v3.18.0 F2：切到模型页即按当前模式装载（ssh/local-claude 读五项表，cloud/其他引擎出状态卡）
  if (tab === "models") refreshModelsPage();
}
document.querySelectorAll("[data-settings-tab]").forEach((item) => {
  item.addEventListener("click", () => switchSettingsTab(item.dataset.settingsTab));
});
async function fillAboutVersion() {
  try { document.querySelector("#about-version").textContent = await window.agentChatPro.getAppVersion(); }
  catch { /* 版本通道不可用时保持占位符 */ }
}
fillAboutVersion();

// ── v3.44.0 应用内更新（关于页「检测更新」）：双线路双判据 → 下载校验 → 静默安装 ──
// 版本铁则（主进程 updater.cjs 钉死）：远端 > 本地才算新版；相等/更低一律「已是最新版」。
const aboutUpdateStatus = document.querySelector("#about-update-status");
const aboutCheckUpdateButton = document.querySelector("#about-check-update");
let aboutUpdateCheckResult = null;   // 最近一次检测的完整结果（update 态下载用）
let aboutUpdateProgressHandler = null; // 下载进行中的进度回调（onUpdateEvent 分发）
let aboutUpdateDownloadInFlight = false; // 双击闸：下载进行中再点直接忽略（防并发双写同一安装包文件）

window.agentChatPro.onUpdateEvent?.((payload) => {
  if (payload && payload.type === "progress" && aboutUpdateProgressHandler) aboutUpdateProgressHandler(payload);
});

function describeUpdateAttempts(result) {
  const lines = [];
  for (const attempt of (result && result.attempts) || []) lines.push(`· ${attempt}`);
  if (!lines.length) {
    for (const item of (result && result.sources) || []) {
      if (item.error) lines.push(`· ${item.label || item.sourceId}：${item.error}`);
    }
  }
  if (!lines.length) lines.push("· 未取得任何线路的版本信息（网络或远端仓库不可达）");
  return lines.join("\n");
}

/** v3.45.1 修复（自查出品）：借线来源文案三线路态——v3.44.0 的两线路三元硬编码在 v3.45.0 官网
 *  线路（priority 0 主位）借线时落 else 错报「线路一 GitCode」（核心验收点②显示错报）。
 *  三态显式映射 + 未知来源兜底「线路 ?」，与 updater.cjs UPDATE_SOURCES id 同源。 */
function updateSourceLabel(sourceId) {
  if (sourceId === "web") return "线路三 Agent chat Pro 官网";
  if (sourceId === "gitcode") return "线路一 GitCode";
  if (sourceId === "github") return "线路二 GitHub";
  return `来源 ${String(sourceId || "未知")}`;
}

function renderUpdateReadyState(result) {
  // 「稍后自行安装」路径：下载+校验已过，给「立即安装」入口（弹窗被关掉后的兜底）
  aboutUpdateStatus.innerHTML = "";
  const readyLine = document.createElement("div");
  readyLine.textContent = `✅ 安装包已就绪（已通过校验：${result.verifiedWith}）`;
  const installNowButton = document.createElement("button");
  installNowButton.type = "button";
  installNowButton.className = "secondary";
  installNowButton.textContent = "";
  appendLabeledIcon(installNowButton, "install", "立即安装"); // v3.58.0：🚀→SVG
  installNowButton.addEventListener("click", async () => {
    installNowButton.disabled = true;
    aboutUpdateStatus.textContent = "🚀 正在退出并静默安装，完成后将自动启动新版本…";
    try { await window.agentChatPro.installUpdate({ file: result.file }); }
    catch (error) {
      aboutUpdateStatus.textContent = `❌ 安装失败：${String(error?.message || error)}`;
      installNowButton.disabled = false;
    }
  });
  aboutUpdateStatus.append(readyLine, installNowButton);
}

async function runAboutUpdateDownload() {
  const check = aboutUpdateCheckResult;
  if (!check || check.status !== "update" || !check.asset) return;
  if (aboutUpdateDownloadInFlight) return; // 主进程只挂一条下载流，双击并发会双写同一文件
  aboutUpdateDownloadInFlight = true;
  aboutCheckUpdateButton.disabled = true;
  aboutUpdateStatus.innerHTML = "";
  const progressLine = document.createElement("div");
  progressLine.textContent = "⬇️ 正在下载安装包…";
  aboutUpdateStatus.append(progressLine);
  aboutUpdateProgressHandler = (payload) => {
    const total = Number(payload.total) || 0;
    const received = Number(payload.received) || 0;
    progressLine.textContent = total > 0
      ? `⬇️ 正在下载安装包… ${total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0}%（${received} / ${total} 字节）`
      : `⬇️ 正在下载安装包… ${received} 字节`;
  };
  const resetProgressHandler = () => { aboutUpdateProgressHandler = null; aboutCheckUpdateButton.disabled = false; aboutUpdateDownloadInFlight = false; };
  try {
    const result = await window.agentChatPro.downloadUpdate({
      asset: check.asset,
      sumsAsset: check.sumsAsset || null,
      remoteVersion: check.remoteVersion
    });
    resetProgressHandler();
    if (result.installChoice === "install") {
      aboutUpdateStatus.textContent = "🚀 安装已开始：Agent Chat Pro 即将退出并静默安装，完成后自动启动新版本。";
    } else {
      renderUpdateReadyState(result);
    }
  } catch (error) {
    resetProgressHandler();
    aboutUpdateStatus.textContent = `❌ 下载或校验失败：${String(error?.message || error)}\n为安全起见已放弃安装。`;
  }
}

if (aboutCheckUpdateButton && aboutUpdateStatus) {
  aboutCheckUpdateButton.addEventListener("click", async () => {
    // Bridge Edition 版本线 1.x 与主版 3.x 不同源，双线比对必误报「永远有新版」——点击时即收口
    if (editionState.edition === "bridge") {
      aboutUpdateCheckResult = null;
      aboutUpdateStatus.hidden = false;
      aboutUpdateStatus.textContent = "ℹ️ Bridge Edition 无应用内更新（版本线与主版不同源），请到发布页手动下载。";
      return;
    }
    aboutUpdateCheckResult = null;
    aboutUpdateStatus.hidden = false;
    aboutUpdateStatus.innerHTML = "";
    // v3.45.1 修复（自查出品）：检测中文案随 mode 动态——单线路 mode 说「三线路并查」与真实
    // 行为不符（v3.44.2 曾订正过同款文案与真实行为不符的问题），auto 才是三线路全查。
    const updateChannelNow = (() => {
      const select = document.querySelector("#update-channel");
      const value = select ? String(select.value || "auto") : "auto";
      return ["auto", "web", "gitcode", "github"].includes(value) ? value : "auto";
    })();
    const detectHint = updateChannelNow === "auto"
      ? "三线路（Agent chat Pro 官网 / GitCode / GitHub）并查，按优先级自动选择可用线路"
      : `仅查单线路 ${updateSourceLabel(updateChannelNow)}（设置中心「更新线路」当前所选）`;
    aboutUpdateStatus.textContent = `⏳ 正在检测更新（${detectHint}）…`;
    aboutCheckUpdateButton.disabled = true;
    try {
      const result = await window.agentChatPro.checkUpdate();
      aboutUpdateCheckResult = result;
      if (result.status === "latest") {
        aboutUpdateStatus.textContent = `✅ 已是最新版（当前 ${result.currentVersion}）`;
      } else if (result.status === "update") {
        aboutUpdateStatus.innerHTML = "";
        const foundLine = document.createElement("div");
        foundLine.textContent = `🆕 发现新版本 ${result.remoteVersion}（当前 ${result.currentVersion} · ${updateSourceLabel(result.sourceId)}）`;
        const downloadButton = document.createElement("button");
        downloadButton.type = "button";
        downloadButton.className = "secondary";
        downloadButton.textContent = "";
        appendLabeledIcon(downloadButton, "install", "下载并安装"); // v3.58.0：⬇️按钮→SVG
        downloadButton.addEventListener("click", () => { downloadButton.disabled = true; runAboutUpdateDownload(); });
        aboutUpdateStatus.append(foundLine, downloadButton);
      } else if (result.status === "asset-missing") {
        aboutUpdateStatus.textContent = `⚠️ 新版本 ${result.remoteVersion} 正在上架，安装包尚未上传，请稍后再检测。`;
      } else {
        // unreachable：失败原因逐行列出（自动模式报双线，单线路模式报该线路）
        const attempted = (result.sources || []).length;
        aboutUpdateStatus.textContent = `❌ 更新线路不可达（检测了 ${attempted} 条线路），失败原因：\n${describeUpdateAttempts(result)}`;
      }
    } catch (error) {
      aboutUpdateStatus.textContent = `❌ 检测更新失败：${String(error?.message || error)}`;
    } finally {
      aboutCheckUpdateButton.disabled = false;
    }
  });
}

// ── v3.49.0 任务#10 启动自动检测新版 + 侧栏底部红条提醒 ──────────
// 每次打开应用静默检测一次（延时 4s 等 boot/edition 门控就位；Bridge Edition 版本线
// 1.x 与主版 3.x 不同源，检测必误报——点击流程同款收口）；检到 update 态才亮红条，
// 失败/latest 全静默不弹。红条点击 → 跳设置中心关于页 → 复用「检测更新」按钮同一实现
// 跑检测 → 轮询检测结果，检到新版即自动开始下载安装（用户原话「检测完更新就开始做更新的东西」）。
const updateToast = document.querySelector("#update-toast");
let startupUpdateFlowActive = false;

if (updateToast) {
  updateToast.addEventListener("click", async () => {
    if (startupUpdateFlowActive) return;
    startupUpdateFlowActive = true;
    updateToast.hidden = true;
    await openSettings();
    switchSettingsTab("about");
    if (!aboutCheckUpdateButton) { startupUpdateFlowActive = false; return; }
    aboutCheckUpdateButton.click(); // 复用关于页检测体（文案/线路选择/disabled 态同源）
    const updateFlowTimer = setInterval(() => {
      if (aboutUpdateCheckResult && aboutUpdateCheckResult.status === "update") {
        clearInterval(updateFlowTimer);
        startupUpdateFlowActive = false;
        runAboutUpdateDownload(); // 检测完自动开始更新（下载校验安装全链复用）
      } else if (!aboutCheckUpdateButton.disabled) {
        // 检测已结束但非 update 态（latest/失败/缺失）——停在关于页给用户看详情，不自动更新
        clearInterval(updateFlowTimer);
        startupUpdateFlowActive = false;
      }
    }, 400);
  });
}

setTimeout(async () => {
  if (editionState.edition === "bridge") return; // 应用内更新仅主版（applyEdition 门控同语义）
  try {
    const result = await window.agentChatPro.checkUpdate();
    if (result && result.status === "update" && updateToast) {
      // v3.49.1 自查修复：remoteVersion 由主进程 maxVersion 取原始串（官网 manifest=`v${版本}`、
      // GitCode/GitHub tag=`v3.49.0`）恒带 v 前缀——文案再拼 `v${remoteVersion}` 会显示「vv3.49.0」。
      // 与关于页同形态（remoteVersion 已带 v，不再二次加前缀）。
      updateToast.textContent = `🆕 发现新版本 ${result.remoteVersion} · 点击立即更新`;
      updateToast.hidden = false;
    }
  } catch { /* 静默：启动检测失败不惊扰用户，关于页手动检测仍可用 */ }
}, 4000);

// ── v3.15.8 关于页彩蛋：点击「Agent Chat Pro」标题弹出跳跳龙小游戏 ──
// 阉割版 Bridge Edition：easterEgg 门控关闭 → 不注册点击（主进程 app:open-dino-game 也不注册）
if (editionState.gates.easterEgg !== false) {
  document.querySelector(".about-title")?.addEventListener("click", () => {
    window.agentChatPro.openDinoGame().catch(() => {});
  });
}

// ── 阉割版 Bridge Edition：Agent HTTP 桥（云端AI ↔ NAS Agent 对话链） ──────────
// 云端AI 用 curl POST /api/send → 进入放行队列（浮层卡片）→ 用户点「放行」→
// 主进程推 agentBridge:turn-start → runBridgeTurn 切到桥目标对话并以 SSH 模式走既有 chat:send。
// 所有云端AI消息：文本强制带【云端AI消息 · 非用户本人】前缀（主进程侧）+ 气泡徽章（渲染层）。

/** 门控应用：按 edition gates 隐藏阉割项、放行桥设置卡；boot IIFE 在 populateSettings 后调用 */
async function applyEdition() {
  try { editionState = (await window.agentChatPro.getEdition?.()) || editionState; } catch { return editionState; }
  const gates = editionState.gates || {};
  const isBridge = editionState.edition === "bridge";
  document.body.classList.toggle("edition-bridge", isBridge);
  const hide = (selector) => { const el = document.querySelector(selector); if (el) el.hidden = true; };
  if (gates.localEngines === false) {
    hide("#mode-local");
    hide("#local-fields");
    hide("#atomcode-fields");
    hide("#custom-fields");
    // 存量设置若停在 local 模式：强制回 SSH（本机引擎链路在 Bridge 版不存在）
    if (currentConnectionMode === "local") {
      elements.form.elements.namedItem("connectionMode").value = "ssh";
      currentConnectionMode = "ssh";
      updateConnectionModeUI();
      try { await window.agentChatPro.saveSettings({ ...(await window.agentChatPro.loadSettings()), connectionMode: "ssh" }); } catch {}
    }
  }
  if (gates.deviceLink === false) document.querySelectorAll('[data-settings-tab="device"]').forEach((tab) => { tab.hidden = true; });
  // v3.44.0 应用内更新仅主版提供：Bridge 版本线 1.x 与主版 3.x 不同源（比对必误报新版）
  if (isBridge) {
    hide("#update-channel-settings");
    hide("#about-check-update");
  }
  if (gates.agentBridge) {
    const section = document.querySelector("#agentbridge-settings");
    if (section) section.hidden = false;
    await refreshAgentBridgeInfo();
  }
  return editionState;
}

/** 放行队列渲染：每条云端AI待放行消息一张卡（文本全文 + 放行/拒绝按钮） */
function renderBridgeQueue(queue = []) {
  if (!elements.bridgeQueue) return;
  const items = editionState.gates.agentBridge && Array.isArray(queue) ? queue : [];
  elements.bridgeQueue.hidden = items.length === 0;
  elements.bridgeQueue.replaceChildren();
  if (!items.length) return;
  for (const item of items) {
    const card = document.createElement("div");
    card.className = "bridge-queue-card";
    const head = document.createElement("div");
    head.className = "bridge-queue-head";
    const tag = document.createElement("span");
    tag.className = "bridge-queue-tag";
    tag.innerHTML = uiIcon("robot", 13) + " 云端AI请求 · 等待放行"; // v3.58.0：emoji→内联 SVG（全常量文案）
    head.append(tag);
    const body = document.createElement("div");
    body.className = "bridge-queue-text";
    body.textContent = String(item.text == null ? "" : item.text);
    const meta = document.createElement("div");
    meta.className = "bridge-queue-meta";
    meta.textContent = `${item.at || ""} · ${String(item.text == null ? "" : item.text).length} 字`;
    const actions = document.createElement("div");
    actions.className = "bridge-queue-actions";
    const approve = document.createElement("button");
    approve.type = "button";
    approve.className = "bridge-approve";
    approve.textContent = "放行";
    approve.addEventListener("click", async () => {
      approve.disabled = true;
      try {
        const result = await window.agentChatPro.approveAgentBridgeMessage(item.msgId);
        if (result?.ok === false) setStatus(result.error || "放行失败。", true);
      } catch (error) { setStatus(error.message, true); }
      finally { approve.disabled = false; }
    });
    const reject = document.createElement("button");
    reject.type = "button";
    reject.className = "bridge-reject";
    reject.textContent = "拒绝";
    reject.addEventListener("click", async () => {
      reject.disabled = true;
      try { await window.agentChatPro.rejectAgentBridgeMessage(item.msgId); }
      catch (error) { setStatus(error.message, true); }
      finally { reject.disabled = false; }
    });
    actions.append(approve, reject);
    card.append(head, body, meta, actions);
    elements.bridgeQueue.append(card);
  }
}

/** 桥回合：切到桥目标对话、切回 SSH 模式，然后走既有 sendMessage（opts.bridge 携 msgId 回报终态） */
async function runBridgeTurn(turn) {
  if (!turn?.msgId || !turn.text) return;
  try {
    // ① 目标对话在场：不在场（应用刚启动/用户切走）则加载
    if (turn.conversationId && conversationId !== turn.conversationId) {
      await loadConversation(turn.conversationId);
    } else if (!turn.conversationId && !conversationId) {
      const conversation = await window.agentChatPro.createConversation();
      await loadConversation(conversation.id);
    }
  } catch (error) {
    try { window.agentChatPro.reportAgentBridgeResult({ msgId: turn.msgId, state: "failed", error: `无法进入目标对话：${error.message}` }); } catch {}
    return;
  }
  // ② 桥对话链固定 SSH 模式（云端AI 的对面是 NAS Agent，不是云端AI 自己）
  if (currentConnectionMode !== "ssh") {
    elements.form.elements.namedItem("connectionMode").value = "ssh";
    currentConnectionMode = "ssh";
    updateConnectionModeUI();
    try { await window.agentChatPro.saveSettings({ ...(await window.agentChatPro.loadSettings()), connectionMode: "ssh" }); } catch {}
  }
  sendMessage(turn.text, { bridge: { msgId: turn.msgId } });
}

/** 桥设置卡回填（端口/闸门/Token/目标对话）；token 明文只走本机 IPC 展示 */
async function refreshAgentBridgeInfo() {
  try {
    const info = await window.agentChatPro.getAgentBridgeInfo();
    if (!info) return;
    renderBridgeQueue(info.queue || []);
    const portInput = document.querySelector("#agentbridge-port");
    if (portInput && document.activeElement !== portInput) portInput.value = info.port || "";
    const gateBox = document.querySelector("#agentbridge-gate");
    if (gateBox) gateBox.checked = Boolean(info.gate);
    const tokenInput = document.querySelector("#agentbridge-token");
    if (tokenInput) tokenInput.value = info.token || "";
    const urlText = document.querySelector("#agentbridge-url");
    // ⚠ #agentbridge-url 是 <input>（index.html 431 行）——input 显示靠 value 属性，textContent 赋值不渲染（v1.0.0 装机实锤空白）；
    // listening 才有 port（stop 后 boundPort 残留旧值，别用 port 判断服务在不在）
    if (urlText) urlText.value = info.listening ? `http://127.0.0.1:${info.port}/api/send` : "（HTTP 服务未启动）";
    const targetName = document.querySelector("#agentbridge-target-name");
    if (targetName) {
      const settings = await window.agentChatPro.loadSettings();
      const targetId = String(settings.agentBridgeConversationId || "");
      targetName.textContent = targetId
        ? (conversationCache.find((item) => item.id === targetId)?.title || `对话 ${targetId.slice(0, 8)}…`)
        : "跟随最新对话（未指定时自动用最新一条）";
    }
  } catch { /* 桥未就绪时忽略（设置卡保留占位） */ }
}

document.querySelector("#agentbridge-save")?.addEventListener("click", async (event) => {
  const button = event.currentTarget;
  const port = Number(document.querySelector("#agentbridge-port")?.value) || 0;
  const gate = Boolean(document.querySelector("#agentbridge-gate")?.checked);
  button.disabled = true;
  try {
    const info = await window.agentChatPro.setAgentBridgeConfig({ port, gate });
    await refreshAgentBridgeInfo();
    setConnection(info?.listening ? `Agent 桥已运行：127.0.0.1:${info.port}（放行${info.gate ? "开启" : "关闭"}）` : "Agent 桥配置已保存，但 HTTP 服务启动失败（端口被占用？）", info?.listening ? "connected" : "error");
  } catch (error) { setConnection("Agent 桥配置保存失败：" + error.message, "error"); }
  finally { button.disabled = false; }
});
document.querySelector("#agentbridge-copy-token")?.addEventListener("click", async (event) => {
  const button = event.currentTarget;
  const token = document.querySelector("#agentbridge-token")?.value || "";
  try { await navigator.clipboard.writeText(token); button.textContent = "已复制"; }
  catch { button.textContent = "复制失败"; }
  setTimeout(() => { button.textContent = "复制 Token"; }, 1500);
});
document.querySelector("#agentbridge-reset-target")?.addEventListener("click", async () => {
  try {
    await window.agentChatPro.setAgentBridgeTarget("");
    await refreshAgentBridgeInfo();
    setConnection("桥目标已重置：下一条放行消息将转发到最新对话。", "connected");
  } catch (error) { setConnection("重置失败：" + error.message, "error"); }
});
window.agentChatPro?.onAgentBridgeQueue?.((queue) => renderBridgeQueue(Array.isArray(queue) ? queue : []));
window.agentChatPro?.onAgentBridgeTurn?.((turn) => runBridgeTurn(turn));

elements.dialog.addEventListener("close", async () => {
  try { populateSettings(await window.agentChatPro.loadSettings()); }
  catch (error) { setConnection("重新读取设置失败：" + error.message, "error"); }
});
document.querySelector("#new-chat").addEventListener("click", createNewConversation);
elements.conversationSearch.addEventListener("input", refreshConversationList);
elements.form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const saveButton = document.querySelector("#save-settings");
  const originalText = saveButton.textContent;
  saveButton.disabled = true;
  saveButton.textContent = "正在保存和迁移…";
  try {
    const formData = settingsFromForm();
    const settings = await window.agentChatPro.saveSettings(formData);
    populateSettings(settings);
    // v3.54.3（用户令）：保存落盘后显性补一拍思考常显按钮重算——populateSettings 内的触发面
    // 是 fire-and-forget 异步，这里再同步补一拍保证「改模型→保存→按钮立刻跟新模型名」（幂等无害）
    requestThinkButtonSync();
    await refreshConversationList();
    if (conversationId && conversationCache.some((item) => item.id === conversationId)) await loadConversation(conversationId);
    else if (conversationCache.length) await loadConversation(conversationCache[0].id);
    else await createNewConversation();
    elements.dialog.close();
    setConnection("设置已保存", "connected");
    // 外网模式下保存设置后触发网络连接
    if (formData.networkType === "external") {
      try {
        await window.agentChatPro.networkConnect(formData);
        setConnection("外网连接已建立", "connected");
      } catch (error) {
        setConnection("外网连接失败：" + error.message, "error");
      }
    }
  } catch (error) {
    setStatus(error.message, true);
  } finally {
    saveButton.disabled = false;
    saveButton.textContent = originalText;
  }
});
// ── v3.19.0 F3：高级设置事件绑定 ──
document.querySelector("#adv-network-manual").addEventListener("click", async () => {
  // v3.21.3 修复③：以输入框当前值为准落底。旧实现用 effective（落盘实值）覆盖提交——
  // 用户改了 40 还没点保存就点「切换为手动」时，40 被旧实值 25 覆盖回输入框（实报「改 40 点保存回 25」现场）
  await saveAdvancedGroup(advNetworkPatch(), "网络设置已切换为手动（按当前输入框值落底）。");
});
document.querySelector("#adv-network-auto").addEventListener("click", () => saveAdvancedGroup({ ssh: null, external: null }, "网络设置已恢复自动识别。"));
document.querySelector("#adv-network-save").addEventListener("click", () => saveAdvancedGroup(advNetworkPatch(), "网络设置已保存，下一次请求/建隧道生效。"));
document.querySelector("#adv-cloud-manual").addEventListener("click", async () => {
  // v3.21.3 修复③：同上——以输入框当前值为准，不再吞用户已改未存的值
  await saveAdvancedGroup(advCloudPatch(), "云端模型设置已切换为手动（按当前输入框值落底）。");
});
document.querySelector("#adv-cloud-auto").addEventListener("click", () => saveAdvancedGroup({ cloud: null }, "云端模型设置已恢复自动识别。"));
document.querySelector("#adv-cloud-save").addEventListener("click", () => saveAdvancedGroup(advCloudPatch(), "云端模型设置已保存。"));

document.querySelectorAll("#adv-panel-adapter [data-adapter-key]").forEach((button) => {
  button.addEventListener("click", () => {
    pendingAdapterKey = button.dataset.adapterKey;
    // 切换选择时保留已填的附加参数值（回读输入框构造展示态）
    const adapterOptions = {
      model: document.querySelector("#adapter-opt-model").value.trim(),
      sandbox: document.querySelector("#adapter-opt-sandbox").value,
      provider: document.querySelector("#adapter-opt-provider").value.trim()
    };
    renderAdapterCard(adapterOptions);
  });
});
document.querySelector("#adapter-apply").addEventListener("click", async () => {
  const adapterOptions = {
    model: document.querySelector("#adapter-opt-model").value.trim(),
    sandbox: document.querySelector("#adapter-opt-sandbox").value,
    provider: document.querySelector("#adapter-opt-provider").value.trim()
  };
  const label = (ADV_ADAPTER_META[pendingAdapterKey] || { label: pendingAdapterKey }).label;
  await saveAdvancedGroup({ adapter: pendingAdapterKey, adapterOptions },
    pendingAdapterKey === "claude"
      ? "SSH 连接适配器已切回 Claude（内置），下一次发消息生效。"
      : `SSH 连接适配器已切到 ${label}，下一次发消息生效（各适配器会话已隔离）。`);
});
document.querySelector("#adapter-detect").addEventListener("click", async () => {
  const button = document.querySelector("#adapter-detect");
  button.disabled = true;
  setStatus("正在通过 SSH 检测 NAS 上的远端 CLI…");
  try {
    const result = await window.agentChatPro.detectSshAdapter({});
    renderAdapterDetect(result.results || []);
    setStatus("远端适配器检测完成。");
  } catch (error) {
    setStatus(error.message, true);
  } finally {
    button.disabled = false;
  }
});

document.querySelector("#test-connection").addEventListener("click", async () => {
  const mode = elements.form.elements.namedItem("connectionMode").value;
  const engine = mode === "local" ? (elements.form.elements.namedItem("localEngine")?.value || "claude") : "claude";
  const engineLabel = engine === "atomcode" ? "AtomCode daemon" : engine === "custom" ? "自定义命令" : "Claude CLI";
  const modeLabel = mode === "cloud" ? "云端 AI" : mode === "local" ? `本机 ${engineLabel}` : "SSH";
  setStatus(mode === "cloud" ? "正在测试云端 AI 连接…" : mode === "local" ? `正在检查本机 ${engineLabel}…` : "正在连接并检查 Claude 命令…");
  try {
    const version = await window.agentChatPro.testConnection(settingsFromForm());
    setStatus(`${modeLabel}连接成功${mode === "cloud" || engine !== "claude" ? `：${version}` : "：Claude Code " + version}`);
  } catch (error) {
    setStatus(error.message, true);
  }
});
document.querySelector("#open-diagnostics").addEventListener("click", async () => {
  const path = await window.agentChatPro.openDiagnostics();
  setStatus(`已打开日志位置：${path}`);
});
document.querySelector("#refresh-device-control").addEventListener("click", refreshDeviceControlStatus);
document.querySelector("#refresh-bridge").addEventListener("click", refreshBridgeStatus);
document.querySelector("#install-bridge").addEventListener("click", async () => {
  const button = document.querySelector("#install-bridge");
  button.disabled = true;
  setStatus("正在部署增强 Bridge 并安装其依赖…");
  try {
    const result = await window.agentChatPro.installBridge();
    if (result.cancelled) setStatus("已取消部署。基础直连聊天不受影响。");
    else { renderBridgeStatus(result); setStatus("增强 Bridge 已安装并校验完成。"); }
  } catch (error) { setStatus(error.message, true); await refreshBridgeStatus(); }
  finally { button.disabled = false; }
});
document.querySelector("#uninstall-bridge").addEventListener("click", async () => {
  const button = document.querySelector("#uninstall-bridge");
  button.disabled = true;
  setStatus("正在移除增强 Bridge…");
  try {
    const result = await window.agentChatPro.uninstallBridge();
    if (result.cancelled) setStatus("已取消移除。");
    else { renderBridgeStatus(result); setStatus("增强 Bridge 已移除；基础直连聊天仍可使用。"); }
  } catch (error) { setStatus(error.message, true); await refreshBridgeStatus(); }
  finally { button.disabled = false; }
});
document.querySelector("#install-device-control").addEventListener("click", async () => {
  const button = document.querySelector("#install-device-control");
  button.disabled = true;
  setStatus("正在准备联动密钥。确认 Windows 管理员授权后，安装会在后台继续，通常需要几十秒；请留在软件窗口等待结果。");
  try {
    const settings = await window.agentChatPro.saveSettings(settingsFromForm());
    populateSettings(settings);
    const status = await window.agentChatPro.installDeviceControl({
      sourceAddress: document.querySelector("#device-control-source").value,
      targetAddress: document.querySelector("#device-control-target").value,
      targetPort: document.querySelector("#device-control-port").value,
      permissionMode: document.querySelector("#device-control-permission").value
    });
    if (status.cancelled) setStatus("已取消安装，电脑没有被启用远程控制。", true);
    else {
      renderDeviceControlStatus(status);
      refreshDeviceControlIpTrack(status.deviceId);
      setStatus(status.probe?.ok
        ? "联动控件已安装，NAS 已使用专属密钥回连成功；员工不需要设置 Windows 密码。"
        : `联动控件已安装，但 NAS 回连测试失败：${status.probe?.error || "未知原因"}`, !status.probe?.ok);
    }
  } catch (error) {
    setStatus(error.message, true);
    await refreshDeviceControlStatus();
  } finally { button.disabled = false; }
});
document.querySelector("#uninstall-device-control").addEventListener("click", async () => {
  const button = document.querySelector("#uninstall-device-control");
  button.disabled = true;
  setStatus("正在卸载联动控件…");
  try {
    const status = await window.agentChatPro.uninstallDeviceControl();
    if (status.cancelled) setStatus("已取消卸载。", true);
    else {
      renderDeviceControlStatus(status);
      setStatus("联动控件已卸载，Agent 已不能再通过该密钥连接本机。");
    }
  } catch (error) {
    setStatus(error.message, true);
    await refreshDeviceControlStatus();
  } finally { button.disabled = false; }
});
const passwordInput = elements.form.elements.namedItem("password");
document.querySelectorAll("[data-connection-mode]").forEach((button) => {
  button.addEventListener("click", () => {
    elements.form.elements.namedItem("connectionMode").value = button.dataset.connectionMode;
    updateConnectionModeUI();
  });
});
// ── 本机引擎选择（v3.13.0） ──
document.querySelectorAll("[data-local-engine]").forEach((button) => {
  button.addEventListener("click", () => {
    elements.form.elements.namedItem("localEngine").value = button.dataset.localEngine;
    updateConnectionModeUI();
  });
});

// ── v3.48.0 本机 Agent 一键检测（选它即自动切引擎+填配置） ──
document.querySelector("#local-agent-detect-button")?.addEventListener("click", async () => {
  const button = document.querySelector("#local-agent-detect-button");
  button.disabled = true;
  button.textContent = "正在检测本机 Agent…";
  setStatus("正在探测本机已装的 Claude Code / AtomCode / Aider 等…");
  try {
    const result = await window.agentChatPro.detectLocalAgents();
    renderLocalAgentDetect(result?.agents || []);
    const ready = (result?.agents || []).filter((agent) => agent.status === "ready").length;
    setStatus(ready ? `检测到 ${ready} 个可用 Agent——点行内「选它」即可自动配置。` : "未检测到可用 Agent（或都还差一步，见行内提示）。", ready ? false : true);
  } catch (error) {
    setStatus(error.message, true);
  } finally {
    button.disabled = false;
    button.textContent = "🔍 重新检测";
  }
});

function renderLocalAgentDetect(agents) {
  const box = document.querySelector("#local-agent-result");
  if (!Array.isArray(agents)) { box.hidden = true; box.replaceChildren(); return; }
  const rows = [];
  for (const agent of agents) {
    const row = document.createElement("div");
    row.className = "adv-detect-row";
    const name = document.createElement("span");
    name.textContent = String(agent.name || agent.key || "Agent");
    const state = document.createElement("strong");
    state.textContent = agent.status === "ready" ? "✅ 可用" : agent.status === "partial" ? "⚠ 差一步" : "❌ 未检测到";
    row.append(name, state);
    const hint = String(agent.detail || agent.version || "");
    if (hint) {
      const note = document.createElement("span");
      note.className = "field-hint";
      note.textContent = [agent.version, agent.detail].filter(Boolean).filter((part, index) => index === 0 ? !part.startsWith("（") : true).join(" · ");
      row.append(note);
    }
    if (agent.status !== "missing" && agent.apply) {
      const applyButton = document.createElement("button");
      applyButton.type = "button";
      applyButton.className = "detect-apply";
      applyButton.textContent = "选它";
      applyButton.addEventListener("click", () => applyLocalAgent(agent));
      row.append(applyButton);
    }
    rows.push(row);
  }
  box.replaceChildren(...rows);
  box.hidden = false;
}

function applyLocalAgent(agent) {
  const apply = agent?.apply || {};
  if (!apply.localEngine) return;
  const engineButton = document.querySelector(`[data-local-engine="${apply.localEngine}"]`);
  if (engineButton) {
    elements.form.elements.namedItem("localEngine").value = String(apply.localEngine);
    updateConnectionModeUI();
  }
  if (apply.atomcodeHost) document.querySelector("#atomcode-host").value = String(apply.atomcodeHost);
  if (apply.atomcodePort) document.querySelector("#atomcode-port").value = String(apply.atomcodePort);
  if (apply.customCliCommand) document.querySelector("#custom-cli-command").value = String(apply.customCliCommand);
  // token 留空 = daemon-端口.json 自动读取（daemon-chat.cjs 既有兜底）；不回填不回显
  const isAtomcode = apply.localEngine === "atomcode";
  setStatus(`已切换到 ${agent.name || "该 Agent"} 并自动填好配置${isAtomcode ? "（token 留空走 daemon 文件自动读取）" : ""}——点「保存连接」即用。`);
}
document.querySelector("#toggle-atomcode-token")?.addEventListener("click", () => {
  const input = document.querySelector("#atomcode-token");
  const showing = input.type === "text";
  input.type = showing ? "password" : "text";
  document.querySelector("#toggle-atomcode-token").textContent = showing ? "显示" : "隐藏";
});

// ── 云端 AI 设置事件（通用适配器） ──
// v3.21.0：内置清单全量重写（2026-10-05 各官方一手实锤，见 资料库/调研存档/云端AI模型清单全量-2026-10-05.md）。
// 每家全量收录当前在役模型；「拉取模型列表」按钮可实时刷新该密钥可用清单，两边互补永不落后。
// pullModels: 是否支持官方 GET /models 实拉（豆包无列表端点故为 false）。
const CLOUD_PROVIDERS = {
  zhipu: {
    name: "智谱 AI",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4/",
    pullModels: true,
    models: [
      { value: "glm-5.3", label: "GLM-5.3（新旗舰）" },
      { value: "glm-5.2", label: "GLM-5.2（旗舰）" },
      { value: "glm-5.1", label: "GLM-5.1" },
      { value: "glm-5-turbo", label: "GLM-5-Turbo（高速）" },
      { value: "glm-5", label: "GLM-5" },
      { value: "glm-4.7", label: "GLM-4.7" },
      { value: "glm-4.7-flash", label: "GLM-4.7-Flash（免费）" },
      { value: "glm-4.7-flashx", label: "GLM-4.7-FlashX（免费·极速）" },
      { value: "glm-4.6", label: "GLM-4.6" },
      { value: "glm-4.5-air", label: "GLM-4.5-Air" },
      { value: "glm-4.5-airx", label: "GLM-4.5-AirX（极速）" },
      { value: "glm-4.5-flash", label: "GLM-4.5-Flash（26-01-30 下线→4.7-Flash）" },
      { value: "glm-4-flash-250414", label: "GLM-4-Flash-250414（免费）" },
      { value: "glm-4-flashx-250414", label: "GLM-4-FlashX-250414（免费·极速）" },
      { value: "glm-5v-turbo", label: "GLM-5V-Turbo（视觉）" },
      { value: "glm-4.6v", label: "GLM-4.6V（视觉）" },
      { value: "glm-4.6v-flash", label: "GLM-4.6V-Flash（视觉·免费）" },
      { value: "glm-4.6v-flashx", label: "GLM-4.6V-FlashX（视觉·免费）" },
      { value: "glm-4.5v", label: "GLM-4.5V（视觉）" },
      { value: "glm-4.1v-thinking-flashx", label: "GLM-4.1V-Thinking-FlashX（视觉）" },
      { value: "glm-4.1v-thinking-flash", label: "GLM-4.1V-Thinking-Flash（视觉）" },
      { value: "glm-4v-flash", label: "GLM-4V-Flash（视觉·免费）" }
    ],
    registerUrl: "https://open.bigmodel.cn/user/apikey",
    hint: '还没有密钥？<a href="https://open.bigmodel.cn/user/apikey" id="cloud-register-link">点击免费注册智谱 AI</a>，Flash 系免费。'
  },
  deepseek: {
    name: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1/",
    pullModels: true,
    models: [
      { value: "deepseek-flash", label: "DeepSeek V4.1-Flash（1M·支持视觉）" },
      { value: "deepseek-v4-pro", label: "DeepSeek V4-Pro（旗舰）" }
    ],
    registerUrl: "https://platform.deepseek.com/api_keys",
    hint: '还没有密钥？<a href="https://platform.deepseek.com/" id="cloud-register-link">点击注册 DeepSeek</a>。（deepseek-chat/reasoner 已于 26-07-24 退役）'
  },
  kimi: {
    name: "Kimi（月之暗面）",
    baseUrl: "https://api.moonshot.cn/v1/",
    pullModels: true,
    models: [
      { value: "kimi-k3", label: "Kimi-K3（旗舰·1M）" },
      { value: "kimi-k2.7-code", label: "Kimi-K2.7-Code（编程）" },
      { value: "kimi-k2.7-code-highspeed", label: "Kimi-K2.7-Code-Highspeed（编程·高速）" },
      { value: "kimi-k2.6", label: "Kimi-K2.6" }
    ],
    registerUrl: "https://platform.moonshot.cn/console/api-keys",
    hint: '还没有密钥？<a href="https://platform.moonshot.cn/" id="cloud-register-link">点击注册 Kimi</a>。（moonshot-v1/k2.5 系已 26-08-31 下线）'
  },
  doubao: {
    name: "豆包（字节跳动）",
    baseUrl: "https://ark.cn-beijing.volces.com/api/v3/",
    pullModels: false,
    models: [
      { value: "doubao-seed-evolving", label: "Doubao Seed-Evolving（统一 ID·自动升级）" },
      { value: "doubao-seed-2-1-pro-260915", label: "Doubao Seed 2.1-Pro（1M·旗舰）" },
      { value: "doubao-seed-2-1-lite-260915", label: "Doubao Seed 2.1-Lite（1M）" },
      { value: "doubao-seed-2-1-turbo-260628", label: "Doubao Seed 2.1-Turbo" },
      { value: "doubao-seed-2-0-lite-260428", label: "Doubao Seed 2.0-Lite" },
      { value: "doubao-seed-2-0-mini-260428", label: "Doubao Seed 2.0-Mini" },
      { value: "doubao-seed-2-0-pro-260215", label: "Doubao Seed 2.0-Pro（即将下线）" },
      { value: "doubao-seed-2-0-lite-260215", label: "Doubao Seed 2.0-Lite-260215（即将下线）" },
      { value: "doubao-seed-2-0-code-preview-260215", label: "Doubao Seed 2.0-Code（编程）" },
      { value: "doubao-seed-character-251128", label: "Doubao Seed Character（角色扮演）" }
    ],
    registerUrl: "https://console.volcengine.com/ark",
    hint: '还没有密钥？<a href="https://console.volcengine.com/ark" id="cloud-register-link">点击注册豆包</a>，在火山引擎控制台创建 API Key（无需接入点也可直接用 Model ID）。'
  },
  openai: {
    name: "OpenAI（ChatGPT）",
    baseUrl: "https://api.openai.com/v1/",
    pullModels: true,
    models: [
      { value: "gpt-5.4", label: "GPT-5.4（新旗舰）" },
      { value: "gpt-5.4-mini", label: "GPT-5.4-Mini" },
      { value: "gpt-5.4-nano", label: "GPT-5.4-Nano（最低价）" },
      { value: "gpt-5-pro", label: "GPT-5-Pro（深度推理）" },
      { value: "gpt-5.1", label: "GPT-5.1（上一代）" },
      { value: "gpt-5", label: "GPT-5（上一代）" },
      { value: "gpt-5-codex", label: "GPT-5-Codex（编程，Responses API）" },
      { value: "gpt-5-codex-max", label: "GPT-5-Codex-Max（编程）" },
      { value: "gpt-5-codex-mini", label: "GPT-5-Codex-Mini（编程）" },
      { value: "o3-pro", label: "o3-Pro" },
      { value: "o3", label: "o3" },
      { value: "o4-mini", label: "o4-Mini" },
      { value: "gpt-oss-120b", label: "GPT-OSS-120B（开源权重）" },
      { value: "gpt-oss-20b", label: "GPT-OSS-20B（开源权重）" },
      { value: "gpt-4o", label: "GPT-4o（旧款，ChatGPT 已退役·API 在役）" },
      { value: "gpt-4.1", label: "GPT-4.1（旧款，API 在役）" },
      { value: "gpt-4.1-mini", label: "GPT-4.1-Mini（旧款）" }
    ],
    registerUrl: "https://platform.openai.com/api-keys",
    hint: '需要 OpenAI API Key。<a href="https://platform.openai.com/api-keys" id="cloud-register-link">点击管理密钥</a>。'
  },
  gemini: {
    name: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
    pullModels: true,
    models: [
      { value: "gemini-3.8-flash", label: "Gemini 3.8 Flash（最新）" },
      { value: "gemini-3.7-flash", label: "Gemini 3.7 Flash" },
      { value: "gemini-3.6-flash", label: "Gemini 3.6 Flash" },
      { value: "gemini-3.5-flash", label: "Gemini 3.5 Flash" },
      { value: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite（高吞吐）" },
      { value: "gemini-3.1-pro-preview", label: "Gemini 3.1 Pro（Preview）" },
      { value: "gemini-3.1-flash-lite", label: "Gemini 3.1 Flash-Lite" },
      { value: "gemini-3-flash-preview", label: "Gemini 3 Flash（Preview）" },
      { value: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
      { value: "gemini-2.5-flash", label: "Gemini 2.5 Flash" },
      { value: "gemini-2.5-flash-lite", label: "Gemini 2.5 Flash-Lite" },
      { value: "gemma-4-31b-it", label: "Gemma 4 31B（开源）" },
      { value: "gemma-4-26b-a4b-it", label: "Gemma 4 26B MoE（开源）" }
    ],
    registerUrl: "https://aistudio.google.com/apikey",
    hint: '需要 Google AI API Key。<a href="https://aistudio.google.com/apikey" id="cloud-register-link">点击获取密钥</a>，Flash-Lite 有免费额度。'
  },
  anthropic: {
    name: "Anthropic（Claude）",
    baseUrl: "https://api.anthropic.com/v1/",
    pullModels: true,
    models: [
      { value: "claude-fable-5-1", label: "Claude Fable 5.1（顶配·1M）" },
      { value: "claude-opus-5-5", label: "Claude Opus 5.5（1M）" },
      { value: "claude-sonnet-5-5", label: "Claude Sonnet 5.5（1M）" },
      { value: "claude-haiku-4-5", label: "Claude Haiku 4.5（最快·10-15 起退休窗口）" },
      { value: "claude-fable-5", label: "Claude Fable 5" },
      { value: "claude-opus-5", label: "Claude Opus 5" },
      { value: "claude-sonnet-5", label: "Claude Sonnet 5" },
      { value: "claude-opus-4-8", label: "Claude Opus 4.8" },
      { value: "claude-opus-4-7", label: "Claude Opus 4.7" },
      { value: "claude-opus-4-6", label: "Claude Opus 4.6" },
      { value: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
      { value: "claude-opus-4-5", label: "Claude Opus 4.5" },
      { value: "claude-sonnet-4-5", label: "Claude Sonnet 4.5" }
    ],
    registerUrl: "https://console.anthropic.com/settings/keys",
    hint: '需要 Anthropic API Key。<a href="https://console.anthropic.com/settings/keys" id="cloud-register-link">点击管理密钥</a>。'
  },
  xai: {
    name: "Grok（xAI）",
    baseUrl: "https://api.x.ai/v1/",
    pullModels: true,
    models: [
      { value: "grok-4", label: "Grok-4（旗舰）" },
      { value: "grok-4-fast", label: "Grok-4-Fast（高性价比）" },
      { value: "grok-code-fast-1", label: "Grok-Code-Fast-1（编程）" },
      { value: "grok-3", label: "Grok-3" },
      { value: "grok-3-mini", label: "Grok-3-Mini（可调 reasoning_effort）" }
    ],
    registerUrl: "https://console.x.ai/",
    hint: '还没有密钥？<a href="https://console.x.ai/" id="cloud-register-link">点击注册 xAI（Grok）</a>，OpenAI 兼容接口。'
  },
  siliconflow: {
    name: "硅基流动",
    baseUrl: "https://api.siliconflow.cn/v1/",
    pullModels: true,
    models: [
      { value: "zai-org/GLM-5.3", label: "GLM-5.3（旗舰）" },
      { value: "zai-org/GLM-5.2", label: "GLM-5.2" },
      { value: "Pro/zai-org/GLM-5.1", label: "GLM-5.1（Pro 加速版）" },
      { value: "zai-org/GLM-4.5V", label: "GLM-4.5V（视觉）" },
      { value: "zai-org/GLM-4.5-Air", label: "GLM-4.5-Air" },
      { value: "deepseek-ai/DeepSeek-V4-Flash", label: "DeepSeek V4-Flash（夜间时段半价）" },
      { value: "deepseek-ai/DeepSeek-V4-Pro", label: "DeepSeek V4-Pro（旗舰）" },
      { value: "deepseek-ai/DeepSeek-V3.2", label: "DeepSeek V3.2" },
      { value: "deepseek-ai/DeepSeek-V3.1-Terminus", label: "DeepSeek V3.1-Terminus" },
      { value: "moonshotai/Kimi-K2.7-Code", label: "Kimi K2.7-Code（编程）" },
      { value: "Pro/moonshotai/Kimi-K2.6", label: "Kimi K2.6（Pro 加速版）" },
      { value: "Qwen/Qwen3.8-27B", label: "Qwen3.8-27B" },
      { value: "Qwen/Qwen3.6-35B-A3B", label: "Qwen3.6-35B-A3B" },
      { value: "Qwen/Qwen3.6-27B", label: "Qwen3.6-27B" },
      { value: "Qwen/Qwen3.5-122B-A10B", label: "Qwen3.5-122B-A10B（MoE 大杯）" },
      { value: "Qwen/Qwen3.5-35B-A3B", label: "Qwen3.5-35B-A3B" },
      { value: "Qwen/Qwen3.5-27B", label: "Qwen3.5-27B" },
      { value: "meituan-longcat/LongCat-2.0", label: "LongCat-2.0（美团）" },
      { value: "stepfun-ai/Step-3.5-Flash", label: "Step-3.5-Flash（阶跃）" },
      { value: "tencent/Hunyuan-A13B-Instruct", label: "Hunyuan-A13B（混元·免费）" },
      { value: "XingChenAGI/Xing4.0-29B", label: "Xing4.0-29B（星尘·免费）" }
    ],
    registerUrl: "https://cloud.siliconflow.cn/",
    hint: '还没有密钥？<a href="https://cloud.siliconflow.cn/" id="cloud-register-link">点击免费注册硅基流动</a>。「🔄 拉取」可拿全量模型（内置只列主力）。'
  },
  custom: {
    name: "自定义",
    baseUrl: "",
    pullModels: true,
    models: [],
    registerUrl: "",
    hint: '填写任意 OpenAI 兼容的 API 地址和密钥。支持 one-api、new-api 等中转站。模型名手填，或填好后点「🔄 拉取」从列表选。'
  }
};

// v3.21.0：切服务商重建模型下拉，支持恢复已存档模型（savedModel 不在清单里时追加选中项，杜绝回填漂移）；
// custom 走模型名手填框；豆包无拉取端点故隐藏「🔄 拉取」按钮。

// ── v3.55.0「官方自动」：云端模式跨厂商模型选项 ──
// sentinel 值由程序注入（非用户自由文本，与主进程 official-auto.cjs 对齐）；任意服务商的
// 模型下拉/快捷浮层置顶常显。选中后 channel 覆写由主进程 resolveOfficialAuto 承担。
const OFFICIAL_AUTO_SENTINEL = "__official_auto__";
const OFFICIAL_AUTO_LABEL = "官方自动（OpenAI 旗舰）";
const officialAutoDisplayName = (model) => {
  const raw = String(model || "");
  return raw === OFFICIAL_AUTO_SENTINEL ? OFFICIAL_AUTO_LABEL : raw;
};
/** 官方自动 option 工厂（DOM API 渲染——铁律 v3.40.0：外部清单不进 innerHTML） */
const buildOfficialAutoOption = () => {
  const option = document.createElement("option");
  option.value = OFFICIAL_AUTO_SENTINEL;
  option.textContent = OFFICIAL_AUTO_LABEL;
  return option;
};
function applyCloudProviderChange(savedModel) {
  const provider = document.querySelector("#cloud-provider").value;
  const modelSelect = document.querySelector("#cloud-model");
  const customFields = document.querySelector("#cloud-custom-fields");
  const keyHint = document.querySelector("#cloud-key-hint");
  const providerHint = document.querySelector("#cloud-provider-hint");
  const fetchResult = document.querySelector("#cloud-fetch-result");
  const fetchButton = document.querySelector("#cloud-fetch-models");
  const config = CLOUD_PROVIDERS[provider];
  if (!config) return;
  // 更新模型下拉
  // v3.40.0（atomcode 审计#4）：模型名/值一律 DOM API 渲染——模型名是不可信外部数据（custom 中转站可返回任意值），模板串入 innerHTML 存在 HTML/事件属性注入面
  // v3.55.0「官方自动」：跨厂商置顶常显（切换服务商不丢此选项）
  const officialOption = buildOfficialAutoOption();
  modelSelect.replaceChildren(officialOption, ...config.models.map((entry) => {
    const option = document.createElement("option");
    option.value = String(entry.value ?? "");
    option.textContent = String(entry.label ?? entry.value ?? "");
    return option;
  }));
  // 已存档模型保底：清单里有就选中；没有（例如服务商刚退役该款）就追加一条标注存档的 option 选中，保存时不漂移
  if (savedModel) {
    if (savedModel === OFFICIAL_AUTO_SENTINEL) {
      modelSelect.value = OFFICIAL_AUTO_SENTINEL; // v3.55.0：置顶官方 option 已在场，直接选中（不进存档追加分支）
    } else if (config.models.some((m) => m.value === savedModel)) {
      modelSelect.value = savedModel;
    } else if (savedModel !== "custom") {
      const archived = document.createElement("option");
      archived.value = savedModel;
      archived.textContent = `${savedModel}（已存档·清单暂无）`;
      modelSelect.appendChild(archived);
      modelSelect.value = savedModel;
    }
  }
  // 更新服务商提示
  const blurbs = {
    zhipu: "智谱 AI — GLM-4.7/GLM-4.6V Flash 系免费。",
    anthropic: "Anthropic — Claude 5.x 系按量计费，Sonnet 最均衡。"
  };
  if (providerHint) providerHint.textContent = blurbs[provider] || `${config.name} — 在下方输入 API 密钥后即可使用。`;
  // 显示/隐藏自定义字段与模型控件（custom：模型手填框 + datalist；其它：下拉）
  customFields.hidden = provider !== "custom";
  const modelLabel = document.querySelector("#cloud-model-label");
  if (modelLabel) modelLabel.hidden = provider === "custom";
  // 拉取按钮：豆包不支持官方模型列表端点，隐藏
  if (fetchButton) fetchButton.hidden = config.pullModels === false;
  if (fetchResult) {
    fetchResult.textContent = config.pullModels === false ? "该服务商无模型列表接口，从以上清单选择即可。" : "";
  }
  if (config.baseUrl) document.querySelector("#cloud-base-url").value = config.baseUrl;
  else document.querySelector("#cloud-base-url").value = "";
  // 更新密钥提示
  if (keyHint) keyHint.innerHTML = config.hint;
  // v3.15.7 注册链接接管——切服务商重写 hint 后重新绑定（否则点「点击注册 DeepSeek」等会把主窗口导航走）
  bindExternalLinks(keyHint);
}

document.querySelector("#cloud-provider")?.addEventListener("change", () => applyCloudProviderChange());

// ── v3.21.0「🔄 拉取」：走官方 GET /models 实时拉取该密钥可用的全部模型 ──
document.querySelector("#cloud-fetch-models")?.addEventListener("click", async () => {
  const button = document.querySelector("#cloud-fetch-models");
  const resultEl = document.querySelector("#cloud-fetch-result");
  if (!button || !resultEl || button.disabled) return;
  const provider = document.querySelector("#cloud-provider")?.value || "zhipu";
  const config = CLOUD_PROVIDERS[provider];
  // v3.55.0 自查修复③②（旗舰清单拉取接线）：模型下拉选中官方自动（sentinel）时切独立通道——
  // provider 传 "officialAuto"、apiKey 传空串防厂商密钥现值抢先（否则厂商 key 打 OpenAI 端点必
  // 401），留空由主进程兜底 officialAuto 独立密钥。旧版永远传原厂商 provider+密钥：想拉旗舰清单
  // 拉到的却是当前厂商清单，主进程 officialAuto 兜底分支死代码。原厂商 pullModels=false（豆包）
  // 也放行：官方自动清单走主进程内置官方端点，不依赖原厂商；
  const modelSelected = String(document.querySelector("#cloud-model")?.value || "");
  const isOfficialAutoFetch = modelSelected === OFFICIAL_AUTO_SENTINEL;
  if (!config || (!isOfficialAutoFetch && config.pullModels === false)) return;
  const apiKey = isOfficialAutoFetch ? "" : (document.querySelector("#cloud-api-key")?.value || ""); // 留空时主进程用已保存密钥兜底
  const baseUrl = isOfficialAutoFetch ? "" : (document.querySelector("#cloud-base-url")?.value || config.baseUrl || "");
  button.disabled = true;
  button.textContent = "拉取中…";
  resultEl.textContent = "正在请求官方模型列表…";
  try {
    const fetchProvider = isOfficialAutoFetch ? "officialAuto" : provider;
    const result = await window.agentChatPro.fetchCloudModels({ provider: fetchProvider, apiKey, baseUrl });
    if (!result?.ok) {
      resultEl.textContent = `⚠️ ${result?.reason || "拉取失败，请检查密钥和网络"}`;
      return;
    }
    // custom：填 datalist（手填框照用）；其它：全量替换下拉并保持当前选中
    // v3.40.0（atomcode 审计#4）：模型清单来自服务商 API 返回（custom 中转站=任意第三方 URL），
    // 属不可信外部输入——一律 DOM API 渲染，杜绝 <img onerror> 之类事件属性注入（CSP 只是兜底不是消毒）
    if (provider === "custom") {
      const datalist = document.querySelector("#cloud-custom-model-list");
      if (datalist) {
        datalist.replaceChildren(...result.models.map((m) => {
          const option = document.createElement("option");
          option.value = String(m.value ?? "");
          option.textContent = String(m.label === m.value ? "" : (m.label ?? m.value ?? ""));
          return option;
        }));
      }
      resultEl.textContent = `✅ 已拉取 ${result.count} 个模型，点模型输入框可从列表选择`;
    } else {
      const modelSelect = document.querySelector("#cloud-model");
      const current = modelSelect?.value || "";
      // v3.55.0「官方自动」：拉取刷新重建后仍置顶常显，原选中官方自动不漂移
      modelSelect.replaceChildren(buildOfficialAutoOption(), ...result.models.map((m) => {
        const option = document.createElement("option");
        option.value = String(m.value ?? "");
        option.textContent = String(m.label ?? m.value ?? "");
        return option;
      }));
      if (current === OFFICIAL_AUTO_SENTINEL || (current && result.models.some((m) => m.value === current))) modelSelect.value = current;
      resultEl.textContent = `✅ 已拉取 ${result.count} 个该密钥可用的模型`;
    }
  } catch (error) {
    resultEl.textContent = `⚠️ 拉取失败：${error?.message || error}`;
  } finally {
    button.disabled = false;
    setButtonIconLabel(button, "refresh", "拉取", 13); // v3.56.0（UI②）
  }
});

// v3.15.7 静态初始提示（页面加载时的智谱注册链接）同样接管
bindExternalLinks(document.querySelector("#cloud-key-hint"));
// v3.45.3 关于页容器接管：官网直链（.about-info 内所有 <a> 一致走拦截 → 系统浏览器）
bindExternalLinks(document.querySelector(".about-info"));

document.querySelector("#toggle-cloud-key")?.addEventListener("click", () => {
  const input = document.querySelector("#cloud-api-key");
  const visible = input.type === "text";
  input.type = visible ? "password" : "text";
  document.querySelector("#toggle-cloud-key").textContent = visible ? "显示" : "隐藏";
  input.focus();
});
// v3.55.0「官方自动」密钥显示/隐藏切换（与云端密钥同款交互）
document.querySelector("#toggle-cloud-official-key")?.addEventListener("click", () => {
  const input = document.querySelector("#cloud-official-key");
  const visible = input.type === "text";
  input.type = visible ? "password" : "text";
  document.querySelector("#toggle-cloud-official-key").textContent = visible ? "显示" : "隐藏";
  input.focus();
});

// ── 代理设置交互 ──
function updateProxyFieldsVisibility() {
  const enabled = document.querySelector("#proxy-enabled")?.checked || false;
  const fields = document.querySelector("#proxy-fields");
  if (fields) fields.hidden = !enabled;
}
document.querySelector("#proxy-enabled")?.addEventListener("change", updateProxyFieldsVisibility);
document.querySelector("#toggle-proxy-password")?.addEventListener("click", () => {
  const input = document.querySelector("#proxy-password");
  const visible = input.type === "text";
  input.type = visible ? "password" : "text";
  document.querySelector("#toggle-proxy-password").textContent = visible ? "显示" : "隐藏";
  input.focus();
});
// ── 代理连通性测试 ──
document.querySelector("#proxy-test")?.addEventListener("click", async () => {
  const button = document.querySelector("#proxy-test");
  const resultEl = document.querySelector("#proxy-test-result");
  if (!button || !resultEl || button.disabled) return;
  button.disabled = true;
  button.textContent = "测试中…";
  resultEl.hidden = false;
  resultEl.classList.remove("ok", "fail");
  resultEl.textContent = "正在通过代理发起测试请求…";
  try {
    const result = await window.agentChatPro.testProxy({
      enabled: document.querySelector("#proxy-enabled")?.checked || false,
      type: document.querySelector("#proxy-type")?.value || "http",
      host: document.querySelector("#proxy-host")?.value || "",
      port: Number(document.querySelector("#proxy-port")?.value) || 0,
      username: document.querySelector("#proxy-username")?.value || "",
      password: document.querySelector("#proxy-password")?.value || "", // 留空时主进程用已保存密码兜底
    });
    if (result?.ok) {
      resultEl.textContent = `✅ ${result.message} · ${result.latencyMs}ms`;
      resultEl.classList.add("ok");
    } else {
      resultEl.textContent = `❌ ${result?.error || "测试失败"}`;
      resultEl.classList.add("fail");
    }
  } catch (error) {
    resultEl.hidden = false;
    resultEl.textContent = `❌ 测试失败：${error?.message || error}`;
    resultEl.classList.add("fail");
  } finally {
    button.disabled = false;
    button.textContent = "测试代理连接";
  }
});

// ── v3.61.0 MCP 服务管理（设置中心「MCP 服务」段——生态入场券；列表/表单/测试/保存四链） ──
async function refreshMcpList() {
  const root = document.querySelector("#mcp-list");
  if (!root) return;
  let items = [];
  try { items = await window.agentChatPro.mcpList() || []; } catch { return; }
  root.textContent = "";
  root.hidden = !items.length;
  if (!items.length) return;
  for (const item of items) {
    const row = document.createElement("div");
    row.className = "mcp-row";
    const title = document.createElement("div");
    title.className = "mcp-row-title";
    title.textContent = `${item.displayName || item.name}（${item.transport === "http" ? "http" : "stdio"}）`;
    const status = document.createElement("span");
    status.className = `mcp-row-status ${item.status === "connected" ? "ok" : item.status === "error" ? "fail" : ""}`;
    status.textContent = item.status === "connected"
      ? `已连接 · ${item.toolCount} 件工具`
      : item.status === "error" ? `连接失败：${String(item.error || "").slice(0, 80)}` : item.status === "disabled" ? "已停用" : "未连接";
    title.appendChild(status);
    row.appendChild(title);
    if (item.status === "error" && item.error) {
      const errLine = document.createElement("p");
      errLine.className = "mcp-row-error";
      errLine.textContent = String(item.error).slice(0, 220);
      row.appendChild(errLine);
    }
    const actions = document.createElement("div");
    actions.className = "mcp-row-actions";
    const confirmLabel = document.createElement("label");
    confirmLabel.className = "checkbox";
    const confirmCheck = document.createElement("input");
    confirmCheck.type = "checkbox";
    confirmCheck.checked = item.confirm !== false;
    confirmCheck.addEventListener("change", async () => {
      await window.agentChatPro.mcpSave({ id: item.id, confirm: confirmCheck.checked });
      refreshMcpList();
    });
    const confirmText = document.createElement("span");
    confirmText.textContent = "调用前确认";
    confirmLabel.appendChild(confirmCheck);
    confirmLabel.appendChild(confirmText);
    actions.appendChild(confirmLabel);
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "secondary";
    toggle.textContent = item.enabled ? "停用" : "启用";
    toggle.addEventListener("click", async () => {
      await window.agentChatPro.mcpSetEnabled({ id: item.id, enabled: !item.enabled });
      refreshMcpList();
    });
    actions.appendChild(toggle);
    const del = document.createElement("button");
    del.type = "button";
    del.className = "secondary mcp-row-del";
    del.textContent = "删除";
    del.addEventListener("click", async () => {
      await window.agentChatPro.mcpDelete({ id: item.id });
      refreshMcpList();
    });
    actions.appendChild(del);
    row.appendChild(actions);
    root.appendChild(row);
  }
}

function mcpReadForm() {
  const transport = document.querySelector("#mcp-transport")?.value === "http" ? "http" : "stdio";
  const parsePairs = (text, separator) => String(text || "").split(/\r?\n/)
    .map((line) => line.trim()).filter(Boolean)
    .map((line) => {
      const cut = line.indexOf(separator);
      return cut > 0 ? [line.slice(0, cut).trim(), line.slice(cut + separator.length).trim()] : null;
    }).filter(Boolean);
  const toMap = (pairs) => { const map = {}; for (const [key, value] of pairs) { if (key) map[key] = value; } return map; };
  const base = {
    name: document.querySelector("#mcp-name")?.value.trim() || "",
    transport,
    confirm: Boolean(document.querySelector("#mcp-confirm")?.checked)
  };
  if (transport === "stdio") {
    base.command = document.querySelector("#mcp-command")?.value.trim() || "";
    base.args = String(document.querySelector("#mcp-args")?.value || "").split(/\r?\n/).map((piece) => piece.trim()).filter(Boolean);
    base.env = toMap(parsePairs(document.querySelector("#mcp-env")?.value, "="));
  } else {
    base.url = document.querySelector("#mcp-url")?.value.trim() || "";
    base.headers = toMap(parsePairs(document.querySelector("#mcp-headers")?.value, ":"));
  }
  return base;
}

const MCP_RESULT = () => document.querySelector("#mcp-test-result");

document.querySelector("#mcp-transport")?.addEventListener("change", () => {
  const isHttp = document.querySelector("#mcp-transport")?.value === "http";
  const stdioFields = document.querySelector("#mcp-stdio-fields");
  const httpFields = document.querySelector("#mcp-http-fields");
  if (stdioFields) stdioFields.hidden = isHttp;
  if (httpFields) httpFields.hidden = !isHttp;
});

document.querySelector("#mcp-test")?.addEventListener("click", async () => {
  const button = document.querySelector("#mcp-test");
  const result = MCP_RESULT();
  if (!button || button.disabled) return;
  button.disabled = true;
  button.textContent = "测试中…";
  if (result) result.textContent = "正在连接并拉取工具清单…";
  try {
    const outcome = await window.agentChatPro.mcpTest(mcpReadForm());
    if (outcome?.ok) {
      const names = (outcome.tools || []).map((tool) => tool.label).join("、");
      const toolText = names ? `：${names}` : "（该服务未声明任何工具）";
      if (result) result.textContent = `✅ 连接成功（协议 ${outcome.protocolVersion}，发现 ${outcome.toolCount} 件工具）${toolText}`;
    } else if (result) {
      result.textContent = `❌ 连接失败：${outcome?.error || "未知错误"}`;
    }
  } catch (error) {
    if (result) result.textContent = `❌ 测试失败：${error?.message || error}`;
  } finally {
    button.disabled = false;
    button.textContent = "连接测试";
  }
});

document.querySelector("#mcp-save")?.addEventListener("click", async () => {
  const button = document.querySelector("#mcp-save");
  const result = MCP_RESULT();
  if (!button || button.disabled) return;
  button.disabled = true;
  if (result) result.textContent = "正在保存并接入…";
  try {
    const outcome = await window.agentChatPro.mcpSave(mcpReadForm());
    if (outcome?.ok) {
      if (result) result.textContent = outcome.status === "connected"
        ? `✅ 已接入并连接（${outcome.toolCount} 件工具进入云端 AI 工具清单）`
        : "✅ 已保存（服务当前停用，启用后生效）";
      document.querySelector("#mcp-name").value = "";
      document.querySelector("#mcp-command").value = "";
      document.querySelector("#mcp-args").value = "";
      document.querySelector("#mcp-env").value = "";
      document.querySelector("#mcp-url").value = "";
      document.querySelector("#mcp-headers").value = "";
      refreshMcpList();
    } else if (result) {
      result.textContent = `⚠️ 已保存但连接失败：${outcome?.error || "未知错误"}（工具未进入清单，修复后点列表启用或重试）`;
    }
  } catch (error) {
    if (result) result.textContent = `❌ 保存失败：${error?.message || error}`;
  } finally {
    button.disabled = false;
  }
});

document.querySelector("#mcp-settings")?.addEventListener("toggle", () => {
  if (document.querySelector("#mcp-settings")?.open) refreshMcpList();
});

// ── v3.62.0 知识库设置段（embed/模型/目录补 UI——状态/选目录/打开/拉模型/重建五链） ──
async function refreshKnowledgeStatus() {
  const hint = document.querySelector("#kb-status");
  if (!hint) return;
  let st = null;
  try { st = await window.agentChatPro.knowledgeStats(); } catch { /* IPC 失败按不可用展示 */ }
  if (!hint) return;
  if (!st || !st.ready) {
    hint.textContent = `知识库不可用${st?.error ? `：${st.error}` : "（本地 SQLite 初始化失败）"}。`;
    return;
  }
  const vecPart = st.vecChunks ? `向量 ${st.vecChunks}` : "向量路未嵌（embed 服务缺位时自动降级纯关键词）";
  hint.textContent = `目录 ${st.dir} · 文档 ${st.docs} · 块 ${st.chunks} · ${vecPart} · embed ${st.embedUrl}（${st.embedModel}）`;
}
document.querySelector("#knowledge-settings")?.addEventListener("toggle", () => {
  if (document.querySelector("#knowledge-settings")?.open) refreshKnowledgeStatus();
});
document.querySelector("#kb-refresh")?.addEventListener("click", () => refreshKnowledgeStatus());
document.querySelector("#kb-dir-pick")?.addEventListener("click", async () => {
  const input = document.querySelector("#kb-dir");
  try {
    const picked = await window.agentChatPro.knowledgePickDir(input?.value || "");
    if (picked && input) input.value = picked;
  } catch { /* 取消/失败静默（dialog canceled 不算错） */ }
});
document.querySelector("#kb-dir-open")?.addEventListener("click", async () => {
  const input = document.querySelector("#kb-dir");
  const result = await window.agentChatPro.knowledgeOpenDir(input?.value || "");
  const hint = document.querySelector("#kb-embed-result");
  if (result?.ok) { if (hint) hint.textContent = `已打开目录：${result.dir}`; }
  else if (hint) hint.textContent = `打开目录失败：${result?.error || "目录不可用"}`;
});
document.querySelector("#kb-embed-fetch")?.addEventListener("click", async () => {
  const button = document.querySelector("#kb-embed-fetch");
  const hint = document.querySelector("#kb-embed-result");
  if (!button) return;
  button.disabled = true;
  if (hint) hint.textContent = "正在拉取模型清单与探测维度…";
  try {
    const outcome = await window.agentChatPro.knowledgeTestEmbed({
      url: document.querySelector("#kb-embed-url")?.value || "",
      model: document.querySelector("#kb-embed-model")?.value || ""
    });
    if (!outcome.ok) {
      if (hint) hint.textContent = `❌ 服务不可达：${outcome.error}（embed 失败时知识库自动降级纯关键词检索，不阻断）`;
    } else {
      const list = document.querySelector("#kb-embed-model-list");
      if (list) {
        list.textContent = "";
        for (const name of outcome.models) {
          const opt = document.createElement("option");
          opt.value = name;
          list.appendChild(opt);
        }
      }
      const dimText = outcome.dim ? `· ${outcome.model} 维度 ${outcome.dim}` : `· ${outcome.model} 维度未探测到（模型不在服务端时属正常）`;
      if (hint) hint.textContent = `✅ 服务可达 · ${outcome.models.length} 个模型${dimText}`;
    }
  } catch (error) {
    if (hint) hint.textContent = `❌ 测试失败：${error?.message || error}`;
  } finally {
    button.disabled = false;
  }
});
document.querySelector("#kb-reindex-full")?.addEventListener("click", async () => {
  const button = document.querySelector("#kb-reindex-full");
  const hint = document.querySelector("#kb-status");
  if (!button || button.disabled) return;
  if (!window.confirm("全量重建：清空现有索引后按目录文档全量重扫重嵌（换目录/换模型后想立即全部刷新时用，正常增量会自动进行）。继续？")) return;
  button.disabled = true;
  if (hint) hint.textContent = "正在全量重建（文档多时需数分钟，embed 批量推理为主）…";
  try {
    const st = await window.agentChatPro.knowledgeReindex({ full: true });
    if (st?.ready) {
      hint.textContent = `重建完成：文档 ${st.docs} · 块 ${st.chunks} · 向量 ${st.vecChunks}（embed ${st.embedModel}）`;
    } else {
      hint.textContent = "重建失败：知识库不可用（本地 SQLite 初始化失败）。";
    }
  } catch (error) {
    if (hint) hint.textContent = `重建失败：${error?.message || error}`;
  } finally {
    button.disabled = false;
  }
  refreshKnowledgeStatus();
});

// ── v3.62.0 定时任务离线兜底（NAS 代跑——同步/回捞两按钮，状态行即时回显） ──
document.querySelector("#nas-schedule-sync")?.addEventListener("click", async () => {
  const button = document.querySelector("#nas-schedule-sync");
  const hint = document.querySelector("#nas-schedule-status");
  if (!button || button.disabled) return;
  if (!window.confirm("把当前定时任务快照与云端凭据同步到 NAS（凭据在 NAS 侧为明文 0600、仅 NAS 登录用户可读），并装载 crontab 每分钟执行器。继续？")) return;
  button.disabled = true;
  if (hint) hint.textContent = "正在同步（任务快照 + 凭据 + 执行器 + crontab）…";
  try {
    const result = await window.agentChatPro.scheduleSyncNas();
    if (result?.ok) {
      hint.textContent = `✅ 已同步 ${result.tasks} 个任务，NAS 侧将按点代跑（电脑关机不中断）。`;
    } else {
      hint.textContent = `❌ 同步失败：${result?.error || "未知错误"}`;
    }
  } catch (error) {
    if (hint) hint.textContent = `❌ 同步失败：${error?.message || error}`;
  } finally {
    button.disabled = false;
  }
});
document.querySelector("#nas-schedule-pull")?.addEventListener("click", async () => {
  const button = document.querySelector("#nas-schedule-pull");
  const hint = document.querySelector("#nas-schedule-status");
  if (!button || button.disabled) return;
  button.disabled = true;
  if (hint) hint.textContent = "正在回捞 NAS 离线执行结果…";
  try {
    const result = await window.agentChatPro.schedulePullNas();
    if (!result?.ok) {
      hint.textContent = `❌ 回捞失败：${result?.error || "未知错误"}`;
    } else if (result.pulled) {
      hint.textContent = `✅ 已回捞 ${result.pulled} 条执行记录进原会话${result.message ? `（${result.message}）` : ""}。`;
    } else {
      hint.textContent = result.message || "NAS 暂无离线执行结果。";
    }
  } catch (error) {
    if (hint) hint.textContent = `❌ 回捞失败：${error?.message || error}`;
  } finally {
    button.disabled = false;
  }
});

// ── 云办公二期 v3.22.0：沙箱状态检测 + 临时联网切换（立即生效，非表单保存） ──
document.querySelector("#cloud-sandbox-network-enabled")?.addEventListener("change", async () => {
  const toggle = document.querySelector("#cloud-sandbox-network-enabled");
  const hint = document.querySelector("#cloud-sandbox-status-text");
  if (!toggle) return;
  const wanted = toggle.checked;
  toggle.disabled = true;
  try {
    const result = await window.agentChatPro.setSandboxNetwork(wanted);
    if (!result.ok) {
      toggle.checked = !wanted; // 切换失败回拨勾选态与实际网络一致
      if (hint) hint.textContent = `联网切换失败：${result.error}`;
    } else if (hint) {
      hint.textContent = wanted ? "沙箱已临时连网（用完记得取消勾选恢复断网）。" : "沙箱已恢复断网（外网数据泄出通道已关闭）。";
    }
  } catch (error) {
    toggle.checked = !wanted;
    if (hint) hint.textContent = `联网切换失败：${error.message || error}`;
  } finally {
    toggle.disabled = false;
  }
});
document.querySelector("#cloud-sandbox-status")?.addEventListener("click", async () => {
  const hint = document.querySelector("#cloud-sandbox-status-text");
  if (!hint) return;
  hint.textContent = "检测中…";
  try {
    const status = await window.agentChatPro.getSandboxStatus();
    if (!status.ok) {
      hint.textContent = `沙箱状态检测失败：${status.error}`;
      return;
    }
    const stateText = status.container === "running" ? "运行中" : status.container === "stopped" ? "已停止" : "未安装（容器不存在）";
    const networkText = status.container === "missing" ? "" : status.networkOn ? " · 已临时连网" : " · 断网隔离中";
    hint.textContent = `沙箱容器：${stateText}${networkText}`;
  } catch (error) {
    hint.textContent = `沙箱状态检测失败：${error.message || error}`;
  }
});

// ── 上下文压缩按钮（v3.10.0；v3.56.0 云端放行——无 CLI 会话改走主进程摘要压缩路）──
document.querySelector("#context-compact")?.addEventListener("click", async () => {
  const button = document.querySelector("#context-compact");
  if (!button || button.disabled) return;
  const cloudMode = currentConnectionMode === "cloud";
  if (!sessionId && !cloudMode) {
    setConnection("当前对话还没有会话记录（先发一条消息），无法压缩。", "error");
    return;
  }
  button.disabled = true;
  button.classList.add("compacting");
  setButtonIconLabel(button, "scissors", "压缩中…", 13); // v3.56.0（UI②）
  try {
    const result = await window.agentChatPro.compactContext({ sessionId: cloudMode ? "" : sessionId, conversationId, instruction: "" });
    // v3.47.0 Bug①修复：同一轮压缩的终态文案最多弹一遍——先到者定案。
    // 事件流（push 线）天然更早，若已弹过终态（compactPromptSettled=true）此处一律静默，
    // 不再由 IPC 返回值弹第二遍（原形态弹完「完成」又被「未完成」覆盖的双文案根因之一）。
    const resultFinished = result?.event && result.event.phase === "finished" ? result.event : null;
    if (result?.ok) {
      if (!compactPromptSettled) {
        const post = result.event?.postTokens ? `，当前 ${formatCompactNumber(result.event.postTokens)} tokens` : "";
        setConnection(`上下文压缩完成${post} · 会话已保留`, "connected");
      }
    } else if (resultFinished && resultFinished.success) {
      // 主进程判定失败但 finished 成功事件已到（收尾时序）：以终态事件为准，不弹失败文案。
      if (!compactPromptSettled) setConnection("上下文压缩完成 · 会话已保留", "connected");
    } else if (!compactPromptSettled) {
      setConnection(`上下文压缩未完成${result?.error ? `：${result.error}` : ""}，请稍后重试。`, "error");
    }
  } catch (error) {
    if (!compactPromptSettled) setConnection(`上下文压缩失败：${error?.message || error}`, "error");
  } finally {
    button.disabled = false;
    button.classList.remove("compacting");
    setButtonIconLabel(button, "scissors", "压缩", 13); // v3.56.0（UI②）
  }
});

// ── 系统缓存清理（v3.10.0，仅 Windows 有效）──
const CACHE_RISK_LABELS = { safe: "安全", advanced: "进阶", admin: "管理员" };

function formatCacheSize(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1_073_741_824) return `${(n / 1_073_741_824).toFixed(2)} GB`;
  if (n >= 1_048_576) return `${(n / 1_048_576).toFixed(1)} MB`;
  if (n >= 1_024) return `${(n / 1_024).toFixed(1)} KB`;
  return `${n} B`;
}

function renderCacheTargets(targets) {
  const list = document.querySelector("#cache-target-list");
  const cleanRow = document.querySelector("#cache-clean-row");
  if (!list || !cleanRow) return;
  list.replaceChildren();
  let hasAvailable = false;
  for (const target of targets || []) {
    const item = document.createElement("div");
    item.className = "cache-target-item";
    const main = document.createElement("div");
    main.className = "cache-target-main";
    const name = document.createElement("div");
    name.className = "cache-target-name";
    name.textContent = target.name || target.id;
    const desc = document.createElement("div");
    desc.className = "cache-target-desc";
    desc.textContent = `${target.description || ""}${target.location && target.location !== "（内存缓存）" ? `（${target.location}）` : ""}`;
    main.append(name, desc);
    const risk = document.createElement("span");
    risk.className = `cache-risk-badge ${target.risk || "safe"}`;
    risk.textContent = CACHE_RISK_LABELS[target.risk] || target.risk;
    const size = document.createElement("span");
    size.className = "cache-target-size";
    size.textContent = target.available === false ? "不可用" : `${formatCacheSize(target.size)} · ${target.fileCount || 0} 项`;
    if (target.available === false) size.classList.add("pending");
    item.append(risk, main, size);
    if (target.available !== false) {
      hasAvailable = true;
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = target.risk === "safe"; // 安全级默认勾选
      checkbox.dataset.targetId = target.id;
      item.prepend(checkbox);
    }
    list.append(item);
  }
  list.hidden = !(targets || []).length;
  cleanRow.hidden = !hasAvailable;
}

document.querySelector("#cache-scan")?.addEventListener("click", async () => {
  const button = document.querySelector("#cache-scan");
  const resultEl = document.querySelector("#cache-scan-result");
  if (!button || button.disabled) return;
  button.disabled = true;
  button.textContent = "扫描中…";
  if (resultEl) { resultEl.hidden = false; resultEl.textContent = "正在扫描缓存目录…"; }
  try {
    const result = await window.agentChatPro.scanSystemCaches();
    if (!result?.supported) {
      if (resultEl) resultEl.textContent = `当前系统（${result?.platform || "未知"}）不支持缓存清理，此功能仅限 Windows。`;
      renderCacheTargets([]);
      return;
    }
    const total = (result.targets || []).reduce((sum, t) => sum + (t.size || 0), 0);
    if (resultEl) resultEl.textContent = `扫描完成：${result.targets.length} 项，共 ${formatCacheSize(total)}`;
    renderCacheTargets(result.targets);
  } catch (error) {
    if (resultEl) { resultEl.hidden = false; resultEl.textContent = `扫描失败：${error?.message || error}`; }
  } finally {
    button.disabled = false;
    button.textContent = "扫描缓存";
  }
});

document.querySelector("#cache-clean")?.addEventListener("click", async () => {
  const button = document.querySelector("#cache-clean");
  const resultEl = document.querySelector("#cache-clean-result");
  if (!button || button.disabled) return;
  const checked = [...document.querySelectorAll("#cache-target-list input[type=checkbox]:checked")].map((el) => el.dataset.targetId);
  if (!checked.length) {
    if (resultEl) { resultEl.hidden = false; resultEl.className = "field-hint fail"; resultEl.textContent = "请先勾选要清理的缓存项。"; }
    return;
  }
  button.disabled = true;
  button.textContent = "清理中…";
  if (resultEl) { resultEl.hidden = false; resultEl.className = "field-hint"; resultEl.textContent = "正在清理…（管理员权限项会弹出 UAC 窗口）"; }
  try {
    const result = await window.agentChatPro.cleanSystemCaches(checked);
    const results = result?.results || [];
    const okList = results.filter((r) => r.ok);
    const failList = results.filter((r) => !r.ok);
    const freed = results.reduce((sum, r) => sum + (r.freed || 0), 0);
    const hasUnknown = results.some((r) => r.freedUnknown);
    const text = [
      `完成 ${okList.length}/${results.length}`,
      freed ? `释放 ${formatCacheSize(freed)}` : hasUnknown ? "部分项无法统计大小" : "",
      ...failList.map((r) => `${r.name}：${r.message}`)
    ].filter(Boolean).join(" · ");
    if (resultEl) {
      resultEl.hidden = false;
      resultEl.className = `field-hint ${failList.length ? "fail" : "ok"}`;
      resultEl.textContent = text;
    }
  } catch (error) {
    if (resultEl) { resultEl.hidden = false; resultEl.className = "field-hint fail"; resultEl.textContent = `清理失败：${error?.message || error}`; }
  } finally {
    button.disabled = false;
    button.textContent = "清理勾选项";
  }
});

// ── v3.45.3 百宝箱：内存优化 + 今日幸运值（缓存清理面板 HTML 迁入百宝箱，ID 全保留逻辑零改）──

// 内存优化（IPC → 主进程 v8 GC + 前后堆快照 + app.getAppMetrics() 体检聚合）
document.querySelector("#memory-optimize")?.addEventListener("click", async () => {
  const button = document.querySelector("#memory-optimize");
  const resultEl = document.querySelector("#memory-optimize-result");
  if (button) button.disabled = true;
  if (resultEl) { resultEl.hidden = false; resultEl.className = "field-hint"; resultEl.textContent = "正在回收内存……"; }
  try {
    const result = await window.agentChatPro.optimizeMemory();
    if (!result || result.ok !== true) throw new Error(result?.reason || "内存优化不可用");
    // v3.45.4 自查修复（Bug#3）：!gcRan 时首句不再断言「垃圾回收 X→Y」（与「未执行」自相矛盾）——
    // 未执行就如实只说体检；gcRan=true（resolveGc 正常取得）才有前后快照差值可讲。
    const parts = result.gcRan
      ? [`主进程垃圾回收：${result.beforeMb} MB → ${result.afterMb} MB（释放 ${result.freedMb} MB）`]
      : ["主进程垃圾回收：未执行（环境不支持，仅体检）"];
    if (Array.isArray(result.memoryParts) && result.memoryParts.length) {
      parts.push(`内存体检：${result.memoryParts.join(" / ")}（共 ${result.totalMb} MB）`);
    }
    if (resultEl) { resultEl.hidden = false; resultEl.className = "field-hint ok"; resultEl.textContent = parts.join(" · "); }
  } catch (error) {
    if (resultEl) { resultEl.hidden = false; resultEl.className = "field-hint fail"; resultEl.textContent = `内存优化失败：${error?.message || error}`; }
  } finally {
    if (button) button.disabled = false;
  }
});

// 今日幸运值（v3.45.3 用户定制玩法）：0 或 100 随机抽一个；每个数值各藏 10 种台词，
// 样样不一样；一天只能抽一次（localStorage 按本地日期记录，抽过=按钮锁死+原句重放）。
const LUCK_LINES = {
  0: [
    "本系统查无幸运，只有限定版倒霉。",
    "水逆看了你的结果都摇头，说这次不背锅。",
    "不是你不努力，是玄学今天集体放假。",
    "别慌，唯一的好运是没抽到负数。",
    "低谷反弹理论来贺喜：你已经到底了，明天只能向上。",
    "连抽卡都替你把期望值管理做完了，省心。",
    "建议把重要决定留给明天，今天只负责活着。",
    "出门记得看路，今天的万事都带一点卡壳。",
    "幸运值今天根本没进站，你只是路过站台。",
    "恭喜获得「今日限定倒霉」体验卡，不可转赠。",
  ],
  100: [
    "满抽！今天你就是欧皇本皇。",
    "天道酬勤，今天顺便也专酬你。",
    "本系统今日最高认证：满值含金量，仅此一位。",
    "挺胸出门，全世界都要给你让路。",
    "说出口的愿望都灵，兑现自负。",
    "别浪费这份运气，把拖了很久的事一口气干完。",
    "连天气预报都会偏爱你，晒不黑淋不着。",
    "你的脸白到本系统直冒红光。",
    "玄学今天为你加班，事事顺到离谱。",
    "今天说啥都顺，麻烦替我们普通人低调一点。",
  ],
};
const LUCK_STORAGE_KEY = "acp-luck-daily";

/** 本地时区当天日期键（yyyy-mm-dd）：跨天自动解锁 */
function luckLocalYmd() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** 读已存记录：字段/数值/台词全量校验，损坏兜底视为未抽 */
function luckReadRecord() {
  try {
    const saved = JSON.parse(localStorage.getItem(LUCK_STORAGE_KEY) || "null");
    if (saved && typeof saved.ymd === "string" && (saved.value === 0 || saved.value === 100)
      && typeof saved.line === "string" && LUCK_LINES[saved.value]?.includes(saved.line)) return saved;
  } catch { /* 存储不可读 = 未抽 */ }
  return null;
}

function luckShow(record, drawn) {
  const resultEl = document.querySelector("#luck-result");
  if (!resultEl) return;
  resultEl.hidden = false;
  resultEl.className = drawn ? "field-hint ok" : "field-hint";
  resultEl.textContent = drawn
    ? `今日幸运值 ${record.value}——${record.line}`
    : `今天已抽过（${record.value}）：${record.line}（一天一次，明天再来）`;
}

(function initLuckPanel() {
  const button = document.querySelector("#luck-draw");
  if (!button) return;
  const saved = luckReadRecord();
  if (saved && saved.ymd === luckLocalYmd()) {
    button.disabled = true;
    luckShow(saved, false);
  }
})();

document.querySelector("#luck-draw")?.addEventListener("click", () => {
  const button = document.querySelector("#luck-draw");
  const saved = luckReadRecord();
  if (saved && saved.ymd === luckLocalYmd()) {
    // 一天一次铁规矩：已抽不重抽、不换台词，把记录原话再亮出来
    if (button) button.disabled = true;
    luckShow(saved, false);
    return;
  }
  const value = Math.random() < 0.5 ? 0 : 100;
  const pool = LUCK_LINES[value];
  const line = pool[Math.floor(Math.random() * pool.length)] || pool[0];
  const record = { ymd: luckLocalYmd(), value, line };
  try { localStorage.setItem(LUCK_STORAGE_KEY, JSON.stringify(record)); } catch { /* 存储不可写不影响发牌 */ }
  if (button) button.disabled = true;
  luckShow(record, true);
});

passwordInput.addEventListener("input", () => {
  document.querySelector("#password-hint").textContent = passwordInput.value
    ? `本次输入 ${[...passwordInput.value].length} 个字符，请确认没有重复`
    : "留空则保留已保存的密码";
});
document.querySelector("#toggle-password").addEventListener("click", () => {
  const visible = passwordInput.type === "text";
  passwordInput.type = visible ? "password" : "text";
  document.querySelector("#toggle-password").textContent = visible ? "显示" : "隐藏";
  passwordInput.focus();
});
document.querySelector("#choose-directory").addEventListener("click", async () => {
  const selected = await window.agentChatPro.chooseStorageDirectory();
  if (selected) elements.form.elements.namedItem("dataDirectory").value = selected;
});
document.querySelector("#open-directory").addEventListener("click", async () => {
  try {
    await window.agentChatPro.openStorageDirectory(elements.form.elements.namedItem("dataDirectory").value);
  } catch (error) {
    setStatus(error.message, true);
  }
});
document.querySelector("#open-archive").addEventListener("click", async () => {
  try {
    const path = await window.agentChatPro.openArchiveDirectory();
    setStatus(`已打开会话存档：${path}`);
  } catch (error) {
    setStatus(error.message, true);
  }
});
elements.composer.addEventListener("submit", (event) => {
  event.preventDefault();
  if (activeId) {
    // v3.15.6：忙碌按钮语义按任务归属分派——进行中任务属于本对话才触发停止，
    // 任务属于其他对话时走发送路径（sendMessage 内部给出明确提示，不再误停别人的任务）
    if (streamingConversationId === conversationId) stopActiveMessage();
    else sendMessage();
  } else sendMessage();
});
elements.composer.addEventListener("click", (event) => {
  if (event.target === elements.composer) focusPrompt(true);
});
// ── v3.40.0：输入栏镜像层（指令关键词橙标）+ @ 成员浮层（群聊）─────────────────
// 镜像层：textarea 文字透明，镜像 div 渲染同一文本（转义+橙色指令词 span）——textarea 不支持局部着色的成熟绕法
const AUTODISCUSS_PATTERN = "自主讨论|自主聊天|自主对话";
const AUTODISCUSS_HAS_RE = new RegExp(AUTODISCUSS_PATTERN); // test 用（无 g 标志无 lastIndex 状态坑）
const AUTODISCUSS_STRIP_RE = new RegExp(AUTODISCUSS_PATTERN, "g"); // replace 用（g 标志；与 HAS_RE 分开正是为了避开 /g 的 lastIndex 状态坑）
const atPopoverState = { open: false, items: [], index: 0, atStart: -1, query: "" };
let atPopoverEl = null;

function escapeHTMLForMirror(text) {
  return String(text).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

/** 群聊布局时以镜像层渲染输入文本；单聊/空值=关闭镜像（textarea 直显，placeholder 正常可见） */
function renderPromptMirror() {
  const prompt = elements.prompt;
  const mirror = document.querySelector("#prompt-mirror");
  if (!prompt || !mirror) return;
  const isGroupMode = Boolean(document.querySelector("#group-toolbar"));
  const text = prompt.value;
  if (!isGroupMode || !text) {
    mirror.hidden = true;
    mirror.textContent = "";
    prompt.classList.remove("mirror-on");
    return;
  }
  mirror.hidden = false;
  prompt.classList.add("mirror-on");
  const safe = escapeHTMLForMirror(text).replace(new RegExp(AUTODISCUSS_PATTERN, "g"), '<span class="autodiscuss-token">$1</span>');
  mirror.innerHTML = `${safe}\n`; // 尾随空行让镜像内容高度 ≥ textarea 滚动总高（末行不裁切）
  mirror.scrollTop = prompt.scrollTop;
  mirror.scrollLeft = prompt.scrollLeft;
}

function closeAtPopover() {
  atPopoverState.open = false;
  atPopoverState.items = [];
  atPopoverState.atStart = -1;
  if (atPopoverEl) { atPopoverEl.remove(); atPopoverEl = null; }
}

/** 光标前 @词检测：@ 需在行头/空白之后，词内不含空白/@；命中返回 { start, query } */
function detectAtContext(el) {
  const pos = el.selectionStart ?? el.value.length;
  const before = el.value.slice(0, pos);
  const at = before.lastIndexOf("@");
  if (at < 0) return null;
  // @ 前置边界：行头/空白/中文字符之后都可触发（「帮我@小助手」这类中文连打是主场景）；
  // 仅当 @ 紧贴在英数字/符号词内（如邮箱前缀）才视为普通文本不弹层
  if (at > 0 && !/\s/.test(before[at - 1]) && !/[一-龥　-〿＀-￯]/.test(before[at - 1])) return null;
  const query = before.slice(at + 1);
  if (/[\s@]/.test(query)) return null;
  return { start: at, query };
}

function paintAtActive() {
  if (!atPopoverEl) return;
  Array.from(atPopoverEl.children).forEach((node) => {
    if (node.dataset && node.dataset.atIndex) node.classList.toggle("active", node.dataset.atIndex === String(atPopoverState.index));
  });
}

/** @ 浮层渲染（仅群聊）：群成员按已输入片段过滤；无匹配即关闭 */
function renderAtPopover() {
  const prompt = elements.prompt;
  if (!document.querySelector("#group-toolbar") || !groupRosterAgents.length) { closeAtPopover(); return; }
  const ctx = detectAtContext(prompt);
  if (!ctx) { closeAtPopover(); return; }
  const roster = groupRosterAgents.filter((agent) => !ctx.query || String(agent.name || "").toLowerCase().includes(ctx.query.toLowerCase()));
  if (!roster.length) { closeAtPopover(); return; }
  const wrap = prompt.closest(".prompt-wrap");
  if (!wrap) return;
  if (!atPopoverEl) {
    atPopoverEl = document.createElement("div");
    atPopoverEl.id = "at-popover";
    const hint = document.createElement("div");
    hint.className = "at-hint";
    hint.textContent = "↑↓ 选择成员 · Enter/Tab 确认 · Esc 关闭";
    atPopoverEl.appendChild(hint);
    wrap.appendChild(atPopoverEl);
  }
  atPopoverState.open = true;
  atPopoverState.atStart = ctx.start;
  atPopoverState.items = roster;
  if (ctx.query !== atPopoverState.query) atPopoverState.index = 0;
  atPopoverState.query = ctx.query;
  if (atPopoverState.index >= roster.length) atPopoverState.index = 0;
  atPopoverEl.querySelectorAll(".at-item").forEach((node) => node.remove());
  roster.forEach((agent, i) => {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "at-item" + (i === atPopoverState.index ? " active" : "");
    item.dataset.atIndex = String(i);
    item.textContent = `@${agent.name}`;
    item.addEventListener("mousedown", (event) => { event.preventDefault(); atPopoverState.index = i; acceptAt(agent); });
    atPopoverEl.appendChild(item);
  });
}

/** 浮层确认：替换 @片段 → @名字+空格，光标回位并刷新镜像层 */
function acceptAt(agent) {
  const prompt = elements.prompt;
  const start = atPopoverState.atStart;
  closeAtPopover();
  if (start < 0 || !agent) return;
  const pos = prompt.selectionStart ?? prompt.value.length;
  prompt.value = `${prompt.value.slice(0, start)}@${agent.name} ${prompt.value.slice(pos)}`;
  const caret = start + String(agent.name || "").length + 2;
  prompt.focus();
  try { prompt.setSelectionRange(caret, caret); } catch { /* 光标不可设则忽略 */ }
  renderPromptMirror();
}

function onPromptInputChanged() {
  renderPromptMirror();
  renderAtPopover();
}

elements.prompt.addEventListener("input", () => { adjustTextarea(); onPromptInputChanged(); });
elements.prompt.addEventListener("scroll", () => {
  const mirror = document.querySelector("#prompt-mirror");
  if (!mirror || mirror.hidden) return;
  mirror.scrollTop = elements.prompt.scrollTop;
  mirror.scrollLeft = elements.prompt.scrollLeft;
});
// ── v3.57.0（用户令「+号按钮功能改成向GPT那样：上传文件+续接对话」）──
// GPT 同款上弹双项菜单：📎 上传文件（原 filePicker 直开链路不变）/ ↩ 续接对话（弹出最近
// 未归档对话选择列表，用户拍板语义=选中后直接打开那个对话继续聊）。fixed 定位挂 body
// （不依赖父级 position 形态，任何布局/滚动状态不跑位）。
const openFloatingMenu = (element, rect, offset = 6) => {
  if (!element) return;
  element.style.position = "fixed";
  element.style.left = `${Math.max(8, rect.left)}px`;
  element.style.bottom = `${Math.max(8, window.innerHeight - rect.top + offset)}px`;
  element.style.right = "auto";
  document.body.append(element);
};

document.querySelector("#attach").addEventListener("click", (event) => {
  const anchor = event.currentTarget;
  const anchorRect = anchor.getBoundingClientRect();
  const existing = document.querySelector(".attach-menu");
  if (existing) { existing.remove(); return; } // 二次点击=收起
  document.querySelector(".resume-conversation-menu")?.remove();
  const menu = document.createElement("div");
  menu.className = "attach-menu";
  const upload = document.createElement("button");
  upload.type = "button";
  upload.textContent = "";
  appendLabeledIcon(upload, "attach", "上传文件"); // v3.58.0：📎→SVG
  upload.addEventListener("click", () => { menu.remove(); elements.filePicker.click(); });
  const resume = document.createElement("button");
  resume.type = "button";
  resume.textContent = "";
  appendLabeledIcon(resume, "resume", "续接对话"); // v3.58.0：↩→SVG
  resume.addEventListener("click", () => {
    menu.remove();
    openResumeConversationMenu(anchorRect);
  });
  menu.append(upload, resume);
  openFloatingMenu(menu, anchorRect);
  event.stopPropagation();
  const close = (click) => {
    if (!menu.contains(click.target) && click.target !== anchor) { menu.remove(); document.removeEventListener("click", close, true); }
  };
  setTimeout(() => document.addEventListener("click", close, true));
});

/** v3.57.0 续接对话选择列表：最近 12 条未归档对话（当前工作区，置顶标📌/模式徽章/相对时间），
 *  选中=直接 loadConversation 打开那个对话继续聊（用户拍板语义），不在当前对话里拼接上下文 */
const openResumeConversationMenu = async (anchorRect) => {
  document.querySelector(".resume-conversation-menu")?.remove();
  const all = await window.agentChatPro.listConversations(currentWorkspace);
  const pool = all.filter((item) => !item.archived).slice(0, 12);
  const picker = document.createElement("div");
  picker.className = "resume-conversation-menu";
  if (!pool.length) {
    const empty = document.createElement("div");
    empty.className = "resume-empty";
    empty.textContent = "这个工作区还没有历史对话，先发一条消息再续接。";
    picker.append(empty);
    openFloatingMenu(picker, anchorRect);
    setTimeout(() => document.addEventListener("click", () => picker.remove(), { once: true }));
    return;
  }
  picker.append(Object.assign(document.createElement("div"), { className: "resume-menu-title", textContent: "选择要续接的对话" }));
  pool.forEach((conv) => {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "resume-item" + (conv.id === conversationId ? " active" : "");
    const nameSpan = document.createElement("span");
    nameSpan.className = "resume-title";
    nameSpan.textContent = conv.title;
    if (conv.pinned) { const pinMark = document.createElement("span"); pinMark.className = "lini-hold"; pinMark.innerHTML = uiIcon("pin", 12); nameSpan.prepend(pinMark); } // v3.58.0：📌 前缀→SVG（标题纯文本）
    item.append(nameSpan);
    const modeIcon = CONVERSATION_MODE_ICONS[conv.lastConnectionMode];
    if (modeIcon) {
      const badge = document.createElement("span");
      badge.className = "conversation-mode-icon";
      badge.innerHTML = uiIcon(modeIcon, 13); // v3.58.0：emoji→内联 SVG（常量描边图标，无用户数据）
      badge.title = `${CONVERSATION_MODE_LABELS[conv.lastConnectionMode]}模式`;
      item.append(badge);
    }
    const when = document.createElement("span");
    when.className = "resume-time";
    when.textContent = formatResumeTime(conv.updatedAt);
    item.append(when);
    item.title = conv.preview || conv.title;
    item.addEventListener("click", () => { picker.remove(); void loadConversation(conv.id); });
    picker.append(item);
  });
  openFloatingMenu(picker, anchorRect);
  const close = (click) => {
    if (!picker.contains(click.target)) { picker.remove(); document.removeEventListener("click", close, true); }
  };
  setTimeout(() => document.addEventListener("click", close, true));
};

/** v3.57.0 续接列表相对时间（今天/昨天/今年内/跨年） */
const formatResumeTime = (iso) => {
  const at = new Date(iso || "");
  if (Number.isNaN(at.getTime())) return "";
  const now = new Date();
  const sameDay = at.toDateString() === now.toDateString();
  if (sameDay) return at.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const options = { month: "numeric", day: "numeric" };
  if (at.getFullYear() !== now.getFullYear()) options.year = "numeric";
  if (at.toDateString() === yesterday.toDateString()) return `昨天 ${at.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`;
  return at.toLocaleDateString("zh-CN", options);
};

// ── v3.36.0 输入栏「听说」：麦克风语音输入（点击开始录音，说完再点一次，云端转录把文字插进输入框）──
// Electron 内置 webkitSpeechRecognition 在 Electron 里从未真正可用（electron#46143 维护者确认依赖
// Chrome 专属云服务），故录音走渲染层 WebAudio 采 16kHz 单声道 WAV → voice:transcribe IPC →
// 云端转录端点（智谱/硅基流动/OpenAI，密钥用配置设置已保存的云配置，零新增配置）。
const voiceButton = document.querySelector("#voice");
const VOICE_DEFAULT_PLACEHOLDER = elements.prompt?.placeholder || "给 Agent 发消息…（Enter 发送，Shift + Enter 换行）";
let voiceSession = null; // { stream, audioContext, source, processor, chunks, sampleRate, startedAt, timer, maxSeconds, levels }

// ── v3.56.0（bug1）：录音可视化条驱动（波形+时长）──
// 原形态录音只有按钮文字变化（■ 停止），说话零反馈（用户实锤「无法显示录影内容」）。
// 波形条 = ScriptProcessor 帧音量（RMS）滚动缓冲驱动；时长随录音检查定时器刷新。
const voiceVisualizer = document.querySelector("#voice-visualizer");
const voiceWaveBox = document.querySelector("#voice-wave");
const voiceTimeLabel = document.querySelector("#voice-time");
const VOICE_VISUALIZER_BARS = 28; // 波形条根数（levels 滚动窗口等长，新值靠右生长）
let voiceVisualizeRaf = 0;

function voiceVisualizerShow() {
  if (!voiceVisualizer || !voiceWaveBox) return;
  if (!voiceWaveBox.childElementCount) {
    for (let i = 0; i < VOICE_VISUALIZER_BARS; i++) voiceWaveBox.appendChild(document.createElement("i"));
  }
  voiceVisualizer.hidden = false;
}

function voiceVisualizerHide() {
  if (voiceVisualizeRaf) { cancelAnimationFrame(voiceVisualizeRaf); voiceVisualizeRaf = 0; }
  if (voiceVisualizer) voiceVisualizer.hidden = true;
}

function renderVoiceWave() {
  if (!voiceSession || !voiceWaveBox) return;
  const bars = voiceWaveBox.children;
  const levels = voiceSession.levels;
  const windowStart = Math.max(0, (levels?.length || 0) - bars.length);
  for (let i = 0; i < bars.length; i++) {
    // 新采样靠右：右对齐窗口，右侧=实时音量，左侧=历史拖尾（不足窗口时左侧保持底噪形态）
    const level = levels[windowStart + i] || 0;
    // RMS 实际说话多在 0.01~0.3，×6 增益后钳到 9%~100% 显示区间
    const percent = Math.min(100, Math.max(9, (level * 6 + 0.04) * 100));
    bars[i].style.height = `${percent.toFixed(0)}%`;
  }
  voiceVisualizeRaf = requestAnimationFrame(renderVoiceWave);
}

function voiceIdle() {
  if (!voiceButton) return;
  voiceButton.classList.remove("recording", "working");
  voiceButton.disabled = false;
  setButtonIconLabel(voiceButton, "mic", "听说"); // v3.56.0（UI②）
}
// 失败提示短暂写进输入栏 placeholder（10 秒后还原，或用户重新点「听说」前一直可见）
let voiceTipTimer = null;
function voiceShowTip(reason) {
  if (!elements.prompt) return;
  elements.prompt.placeholder = reason;
  clearTimeout(voiceTipTimer);
  voiceTipTimer = setTimeout(() => { elements.prompt.placeholder = VOICE_DEFAULT_PLACEHOLDER; }, 10000);
}

function voiceResampleMerge(chunks, sourceRate) {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const merged = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.length; }
  if (sourceRate === 16000 || total === 0) return { samples: merged, rate: 16000 };
  const outLength = Math.round((total * 16000) / sourceRate);
  const out = new Float32Array(outLength);
  const step = sourceRate / 16000;
  for (let i = 0; i < outLength; i++) {
    const pos = i * step;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = merged[idx] || 0;
    const b = merged[idx + 1] || a;
    out[i] = a + (b - a) * frac;
  }
  return { samples: out, rate: 16000 };
}

function voiceEncodeWav(samples, sampleRate) {
  const count = samples.length;
  const buffer = new ArrayBuffer(44 + count * 2);
  const view = new DataView(buffer);
  const writeString = (offset, text) => { for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i)); };
  writeString(0, "RIFF");
  view.setUint32(4, 36 + count * 2, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);   // PCM
  view.setUint16(22, 1, true);   // 单声道
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(36, "data");
  view.setUint32(40, count * 2, true);
  for (let i = 0; i < count; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Uint8Array(buffer);
}

function voiceTeardown() {
  if (!voiceSession) return;
  try { clearInterval(voiceSession.timer); } catch { /* 忽略 */ }
  try { voiceSession.processor?.disconnect(); } catch { /* 忽略 */ }
  try { voiceSession.source?.disconnect(); } catch { /* 忽略 */ }
  try { voiceSession.stream?.getTracks().forEach((track) => track.stop()); } catch { /* 忽略 */ }
  try { voiceSession.audioContext?.close(); } catch { /* 忽略 */ }
  voiceSession = null;
}

function voiceBytesToBase64(bytes) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function voiceInsertText(text) {
  const el = elements.prompt;
  if (!el) return;
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? start;
  const before = el.value.slice(0, start);
  const after = el.value.slice(end);
  const glue = before && !/\s$/.test(before) ? " " : "";
  el.value = `${before}${glue}${text}${after}`;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.focus();
  const caret = (before + glue + text).length;
  el.setSelectionRange(caret, caret);
}

let voiceStarting = false; // v3.45.2 重入闸：voiceInfo IPC + getUserMedia 授权弹窗可达数秒，二连点=双会话（前会话引用被覆盖丢失：麦克风常热不松手、processor 每秒 ~190KB 吃内存、旧 interval 永挂不清）
async function startVoiceInput() {
  if (voiceSession || voiceStarting) return;
  voiceStarting = true;
  if (voiceButton) voiceButton.disabled = true; // 起始 await 窗口按钮不可点（真实 DOM 语义，双保险）
  try {
    const info = await window.agentChatPro.voiceInfo().catch(() => null);
    if (!info?.ok || !info.supported || !info.hasKey) {
      voiceShowTip(info?.reason || (!info?.hasKey ? "尚未在配置设置保存云端 API Key，先去「配置设置 → 云端 AI」保存再用听说。" : "语音输入暂不支持当前云端服务商。"));
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      voiceShowTip("当前环境不支持麦克风录音（mediaDevices 不可用）。");
      return;
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
    } catch (error) {
      const reasonBy = {
        NotAllowedError: "麦克风权限被拒绝：允许本 App 使用麦克风，或检查 Windows 设置 → 隐私 → 麦克风。",
        PermissionDeniedError: "麦克风权限被拒绝：允许本 App 使用麦克风，或检查 Windows 设置 → 隐私 → 麦克风。",
        NotFoundError: "没有找到可用的麦克风设备。",
        NotReadableError: "麦克风被其他程序占用，关闭占用它的应用后重试。",
      };
      voiceShowTip(reasonBy[error?.name] || `无法打开麦克风：${error?.message || error}`);
      return;
    }
    let audioContext;
    try {
      audioContext = new (window.AudioContext || window.webkitAudioContext)();
      const source = audioContext.createMediaStreamSource(stream);
      const processor = audioContext.createScriptProcessor(4096, 1, 1);
      const chunks = [];
      processor.onaudioprocess = (event) => {
        // 直接持有拷贝，onaudioprocess 的复用缓冲会被内部回收写穿
        const channel = new Float32Array(event.inputBuffer.getChannelData(0));
        chunks.push(channel);
        // v3.56.0（bug1）：帧 RMS 滚动入可视化缓冲（波形条驱动数据；voiceSession 析构前恒存在）
        let sum = 0;
        for (const v of channel) sum += v * v;
        if (voiceSession) {
          voiceSession.levels.push(Math.sqrt(sum / channel.length));
          if (voiceSession.levels.length > VOICE_VISUALIZER_BARS) voiceSession.levels.shift();
        }
      };
      source.connect(processor);
      processor.connect(audioContext.destination); // ScriptProcessor 不连 destination 不出回调
      const sampleRate = audioContext.sampleRate;
      const maxSeconds = Math.max(5, Math.min(Number(info.maxSeconds) || 60, 300));
      voiceSession = { stream, audioContext, source, processor, chunks, sampleRate, startedAt: Date.now(), timer: 0, maxSeconds, levels: [] };
      voiceButton.classList.add("recording");
      voiceButton.textContent = "■ 停止"; /* v3.56.0：■ 停止符号态（非功能图标，保持文字） */
      // v3.56.0（bug1）：可视化条显示 + 波形动画启动（说话时波形实时起伏、时长每 250ms 前进）
      voiceVisualizerShow();
      if (voiceVisualizeRaf) cancelAnimationFrame(voiceVisualizeRaf);
      voiceVisualizeRaf = requestAnimationFrame(renderVoiceWave);
      clearTimeout(voiceTipTimer); // 录音提示接管：上一条失败提示的 10s 定时器不能再把「正在听说…」清回默认（v3.45.2）
      if (elements.prompt) elements.prompt.placeholder = `正在听说…说完点「停止」结束（最长 ${maxSeconds} 秒，Esc 取消）`;
      voiceSession.timer = setInterval(() => {
        if (!voiceSession) return;
        const elapsed = (Date.now() - voiceSession.startedAt) / 1000;
        if (voiceTimeLabel) voiceTimeLabel.textContent = `${elapsed.toFixed(1)}s`;
        if (elapsed >= voiceSession.maxSeconds) stopVoiceInput(true);
      }, 250);
    } catch (error) {
      // AudioContext/连接器构造失败：麦克风流必须收掉，否则录音灯常亮 + 流泄漏（v3.45.2）
      try { stream.getTracks().forEach((track) => track.stop()); } catch { /* 忽略 */ }
      try { audioContext?.close(); } catch { /* 忽略 */ }
      voiceShowTip(`无法启动录音：${error?.message || error}`);
    }
  } finally {
    voiceStarting = false;
    if (voiceButton) voiceButton.disabled = false;
  }
}

async function stopVoiceInput(commit) {
  const session = voiceSession;
  if (!session) return;
  const elapsedSeconds = (Date.now() - session.startedAt) / 1000;
  voiceTeardown();
  voiceVisualizerHide(); // v3.56.0（bug1）：录音结束/取消/进入识别态都收起可视化条
  voiceButton.classList.remove("recording");
  if (!commit) {
    if (elements.prompt) elements.prompt.placeholder = VOICE_DEFAULT_PLACEHOLDER;
    voiceIdle();
    return;
  }
  const { samples, rate } = voiceResampleMerge(session.chunks, session.sampleRate);
  if (elapsedSeconds < 0.6 || samples.length < 1600) {
    voiceIdle();
    voiceShowTip("录音太短（不足 0.6 秒），请按住节奏说完再点「停止」。");
    return;
  }
  const wavBytes = voiceEncodeWav(samples, rate);
  const audioBase64 = voiceBytesToBase64(wavBytes);
  voiceButton.classList.add("working");
  voiceButton.disabled = true;
  setButtonIconLabel(voiceButton, "mic", "识别中"); // v3.56.0（UI②）
  if (elements.prompt) elements.prompt.placeholder = "正在识别语音…";
  try {
    const result = await window.agentChatPro.voiceTranscribe({ audioBase64, seconds: elapsedSeconds });
    if (!result?.ok) {
      voiceShowTip(result?.reason || "语音识别失败，请稍后再试。");
      return; // 失败提示交给 voiceShowTip（10s 还原）——finally 不得再清 placeholder，否则提示被同 tick 吞掉、用户永远看不到失败原因（v3.45.2）
    }
    voiceInsertText(String(result.text || ""));
    if (elements.prompt) elements.prompt.placeholder = VOICE_DEFAULT_PLACEHOLDER;
  } catch (error) {
    voiceShowTip(`语音识别失败：${error?.message || error}`);
  } finally {
    voiceIdle();
  }
}

if (voiceButton) {
  voiceButton.addEventListener("click", () => {
    if (voiceSession) stopVoiceInput(true);
    else startVoiceInput();
  });
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && voiceSession && !event.defaultPrevented) {
      event.stopPropagation();
      stopVoiceInput(false);
    }
  });
  window.addEventListener("beforeunload", () => voiceTeardown());
}
// ── 输入栏模式弹出菜单 ──────────────────────────────────

let composerModePopupOpen = false;

// v3.49.1 自查修复（Bug#3 定案=事件重复绑定）：模型快捷切换三态必须模块顶层持有——原先声明在
// refreshComposerModePopup 体内，每次面板重建（开面板/切模式/挡位变化后的刷新）都重置 bound=false，
// 「事件只绑一次」的门从未生效：cloud 态每次重建都给 #think-model 与 #think-model-arrow 各重复绑 1 个
// click 监听器——长时间会话监听器泄漏 + 点击顶行 toggle 连翻 N 次=浮层点击闪断/点不开。
// 拔到顶层后 bound 跨 refresh 持久=事件真只绑一次；provider/model/bound 由每次 bind 调用刷新。
// 声明位置在 closeComposerModePopup/refreshComposerModePopup 两者之前（closeComposerModePopup
// 的面板收起收口要写 Open——TDZ 扫描器先例：声明必须先于全部使用点）。
let thinkModelSwitcherOpen = false;
let renderThinkModelPopoverSeq = 0; // 浮层拉取竞态序号（独立于面板 thinkModelStamp，防相互作废）
const thinkModelSwitcherCtx = { provider: "", model: "", bound: false };
// v3.54.2 思考程度弹层开关（#think-level-selector：think-panel 由工作模式弹层迁入本弹层——
// 模式列表与思考滑条分家；开关/互斥/点外关闭照 skill-popup 同款三态模式）
let thinkLevelPopupOpen = false;
const thinkLevelPopupPress = { inside: false };

function closeComposerModePopup() {
  composerModePopupOpen = false;
  if (elements.composerModePopup) elements.composerModePopup.hidden = true;
  // v3.54.2：思考弹层同收（模式/思考/技能三弹层互斥体系——连接切换、Esc 收口统一走此函数）
  thinkLevelPopupOpen = false;
  const thinkPopupCloseEl = document.querySelector("#think-level-popup");
  if (thinkPopupCloseEl) thinkPopupCloseEl.hidden = true;
  // v3.49.1 自查修复收口：模型快捷浮层三态已拔至模块顶层（thinkModelSwitcherOpen 跨面板持久）——
  // 面板收起时必须同步收起浮层，否则下次重开面板时 buildSlider 见 open=true 会自动重新拉取+弹出
  // （v3.49.0 原版 Open 在 refresh 体内随面板重开重置 false，此处不需要收口；拔顶层后语义补全）。
  thinkModelSwitcherOpen = false;
  const arrowCloseEl = document.querySelector("#think-model-arrow");
  const switchCloseEl = document.querySelector("#think-model-switch");
  const popoverCloseEl = document.querySelector("#think-model-popover");
  if (arrowCloseEl) { arrowCloseEl.hidden = true; arrowCloseEl.textContent = "∨"; }
  if (switchCloseEl) switchCloseEl.hidden = true; // v3.54.3：入口胶囊与箭头同批收（面板重开时 cloud 分支统一复显）
  if (popoverCloseEl) { popoverCloseEl.hidden = true; popoverCloseEl.replaceChildren(); }
}

// v3.24.0 输入栏模式选择 → 思考调节（Codex 风格面板：上=模型名，下滑条按模型原生挡位；底部=工作模式快捷 chips）。
// 挡位表主进程 thinking-levels.cjs 维护（provider+model 匹配，四字段族映射注入）；SSH/本机 claude 走工作模式 thinkingLevel。
// v3.24.2：挡位序 eco 最前（用户拍板）→ 默认 → 强度递增；文案统一 轻度/中等/最高
// v3.49.0：ECO 改真实省（原「零注入」被用户实测证伪：默认档 vs eco 档同发一个问号 token 仅差 15
// ——零注入=服务商用默认高挡思考）。云端映射该模型最低挡（开关族 off/effort 族 minimal|low），
// SSH/本机 claude 强制 --effort low（v3.49.3：官方 claude CLI 无 --thinking-level
// ——2.1.288/2.1.309 doctor 实测均 unknown option——主进程 THINKING_MAP 已换 --effort）。
const THINK_SSH_LEVELS = [
  { id: "eco", label: "ECO", hint: "真实省 token：强制浅思考（--effort low）" },
  { id: "off", label: "默认", hint: "不传 --effort（CLI 默认）" },
  { id: "low", label: "轻度", hint: "较浅思考，省 token 且更快" },
  { id: "medium", label: "中等", hint: "常规深度（Claude 默认档位）" },
  { id: "high", label: "最高", hint: "最深思考，适合复杂任务" }
];
const THINK_CLAUDE_LEVEL_IDS = { eco: "eco", off: "none", low: "low", medium: "medium", high: "high" };
// v3.24.1：落库值域（eco/none/low/medium/high，与 mode.thinkingLevel 同域）→ UI 挡位 id
const THINK_CLAUDE_LEVEL_REVERSE = { eco: "eco", none: "off", low: "low", medium: "medium", high: "high" };
// v3.24.2：最高挡彩蛋（随机三选一，2s 后消失）
const THINK_EGG_LINES = ["更高的工作质量", "燃烧你的钱包吧！", "更快的消耗额度"];

// v3.25.1 轨道刻度+文案同几何对齐（DeepSeek UI 建议落地；纯渲染层，thinking-levels.cjs 零触碰）。
// 几何实锤：input range 的 thumb 中心可动区是 [半径R, 轨道宽-R]（首尾挡 thumb 不出轨）——
// 第 i 挡中心 = 7px + (100% - 14px)·i/(N-1)。刻度点、挡位文案、thumb 落位三层同用此函数 → 绝对居中对齐。
// key fix（装机自查 2026-10-24）：left 用 CSS calc 表达式（%+px 混合）而非「读 clientWidth 再算百分数」——
// 挡位浮层首次打开时 refresh 在 hidden（display:none）态执行，此时 clientWidth=0，百分数几何会疯狅乱飞；
// calc 形态由浏览器在元素显示后按真实宽度解析，与时序/隐藏态完全解耦。挡位数动态（各家 2~7 档）。
// v3.25.3（用户令 2026-10-27 批注图）：thumb=白色正圆、轨道同径同收口（胶囊 26×14 撤销——
// 用户翻旧账：几个版本始终没给到圆的）；刻度点/文案几何随 R=8 与 thumb 中心三点重合。
// v3.25.6（用户令 2026-10-29「我说了是拉宽，是将半圆边的直径变大」）：半圆直径 16→24px——
// 轨道加粗至 24px 高（端部半圆直径=24），thumb 白圆按「半径相同」铁令同步 24px（半径 12）同径嵌合。
const THINK_THUMB_RADIUS = 12; // 与 styles.css thumb 白圆 24px（=轨道半圆直径 24）同步改（半径）
// v3.25.4（用户令 2026-10-29「两端的定位点：最左的往右点，最右的往左点」）：刻度带内收——
// 定位点不再贴轨道端部半圆弧，全表在 [R+INSET, 宽-R-INSET] 区间等分重排（中间诸点同步内缩）。
// 端点挡 thumb 白圆（v3.25.6 起直径 24，中心 R12+偏移）覆盖 [0,24] 仍罩住内收后的端点刻度（17∈[0,24]），选中不露点。
const THINK_TRACK_INSET = 5; // 刻度带两端各内收 5px（首尾点离轨道端部弧线 5px）
const thinkMarkLefts = (count) => {
  const n = Math.max(1, Math.floor(Number(count) || 0));
  if (n === 1) return ["50%"];
  const pad = THINK_THUMB_RADIUS + THINK_TRACK_INSET;
  return Array.from({ length: n }, (_, i) => `calc(${pad}px + (100% - ${pad * 2}px)*${i}/${n - 1})`);
};

// v3.24.3：SSH/本机挡位浮层顶行补模型型号（装机反馈「没显示模型型号」）——
// 型号来源优先级：模式显式 modelConfig.model（构建命令同款 sanitize 去 [后缀]）> 远程/本机 Claude 实际生效模型
// （getModelStatus 读 ~/.claude/settings.json——SSH 走远端 cat、本机走 fs，main.cjs 按连接方式分派）；
// 5 分钟 TTL 缓存防面板开合反复建 SSH 连接；拿不到/未连接静默不追加（只显模式名）。
// stamp 防竞态：面板任何重建（切模式/切连接方式/换挡渲染）都作废旧异步结果，过期回包不写 modelEl。
let thinkModelCache = null; // { model: string, at: number }
// v3.25.1 顶行体系（用户令 2026-10-24）：（连接模式）•（模型 工作模式英文标 思考挡英文标）——例 ssh•GLM 5.3 flash auto eco；
// 「当前挡位」行删除（挡位名由下方 active 文案+顶行英文标承担）。工作模式三改 id 保留（完全权限 auto/高危审批 High-Risk Approval/按需审批 On-Demand Approval）；
// 思考挡英标：默认(off)不加字/eco/low/middle/high；ultra/Max 仅云端挡位表存在；kimi/qwen 的 on（开=默认态）同 off 无标；GLM5「超高」(xhigh) 用户表未列，补字面 xhigh。
// v3.49.0（用户令「解决大小写问题」）：顶行英标统一小写（high-risk approval / on-demand approval / max）。
const WORK_MODE_EN = { automatic: "auto", regular: "high-risk approval", eco: "on-demand approval" };
const THINK_LEVEL_EN = { eco: "eco", off: "", low: "low", medium: "middle", high: "high", xhigh: "xhigh", ultra: "ultra", max: "max", on: "" };
// v3.54.1（用户令 2026-12-19 思考程度格式「模型名-思考程度，例 GLM 5.3-low」）：
// 模型 id → 显示名转换 formatThinkModelName——
// ①按 -/_/空格/冒号 分段（小数点版本号留在段内不拆）②只保留到最后一个「含数字」的段为止，
// 数字段之后的尾巴（flash:cloud 等）不显示 ③段内转写=数字之前的字母大写、数字原样、
// 数字之后的字母保持原样（qwen2.5-72b 的 b）；纯字母段全大写 ④段间连接=空格（glm-5.3 → GLM 5.3）。
// 无任何数字段的纯名（deepseek-chat）→ 全保留全大写；已转写形态输入幂等收敛。
// v3.54.2（用户令 2026-12-19 返工「『模型名-思考程度』是按钮常显，而不是弹窗里面」）：
// v3.54.1 误把该格式写进弹层顶行+群成员行（=「万物皆可强绑 GLM 5.3-low」缺陷）——顶行与群成员行
// 恢复原形态（v3.25.1 连接•模型 英标体系），该格式**只**保留在思考程度常显按钮上（composeThinkButton）。
// v3.54.4（用户令 2026-12-20 装机复验「kimi 3.1 Pro→kimi 3.1 尾档词被吃」）：数字段之后的截断规则
// 补档位词白名单——pro/plus/ultra/max/mini/air/lite/nano/turbo/chat/thinking 保留（kimi-3.1-pro →
// Kimi 3.1 Pro、gpt-5.4-mini → GPT 5.4 Mini）；
// v3.56.0（用户令 2027-01-01「我怀疑你跟 flash 这个单词有仇——GLM 5.3 flash → GLM 5.3，其余后缀都没问题」）：
// flash/fast 从「载体词丢弃」移入白名单（glm-5.3-flash:cloud → GLM 5.3 Flash、grok-4-fast → GROK 4 Fast）。
// 同批修正 v3.54.4 的注释与实现不符：白名单续接词按官方品牌形态转 **title case**（Pro/Mini/Flash——
// 注释本就写「Kimi 3.1 Pro」「GPT 5.4 Mini」，实现却走了纯字母段全大写 renderSeg →「KIMI 3.1 PRO」）；
// 仅数字段之后续接的白名单词走 title case，段内含数字形态（qwen2.5 等）与无数字纯名（deepseek-chat
// 全大写）路径不受影响。
// v3.57.0（用户令 2027-01-01「后缀单词 flash,air,Pro,life,mini,max,flashx,airx,turbo,luna,sol 这些词
// 能不能正常显示」）：白名单补 life/flashx/airx/luna/sol（其余词已在册）；flashx/airx 官方品牌形态
// X 为大写（MiniMax AirX/FlashX），走 THINK_TAIL_BRAND 特殊映射不走通用 title case 首字大写余小写。
const THINK_NAME_TAIL_KEEP = new Set(["pro", "plus", "ultra", "max", "mini", "air", "lite", "nano", "turbo", "chat", "thinking", "flash", "fast", "life", "flashx", "airx", "luna", "sol"]);
const THINK_TAIL_BRAND = { flashx: "FlashX", airx: "AirX" };
const formatThinkModelName = (raw) => {
  const s = String(raw || "").trim();
  if (!s) return "";
  const segments = s.split(/[-_\s:]+/).filter(Boolean);
  const lastNumberIdx = segments.reduce((acc, seg, i) => (/\d/.test(seg) ? i : acc), -1);
  const kept = lastNumberIdx >= 0 ? segments.slice(0, lastNumberIdx + 1) : segments;
  const tailTitleCase = new Set();
  if (lastNumberIdx >= 0) {
    for (let i = lastNumberIdx + 1; i < segments.length; i++) {
      if (THINK_NAME_TAIL_KEEP.has(segments[i].toLowerCase())) {
        // 白名单续接词：转写阶段走 title case（官方品牌形态），不再回全大写
        tailTitleCase.add(segments[i].toLowerCase());
        kept.push(segments[i]);
      } else break; // 未列词（载体尾巴）→ 首遇即断，维持 v3.54.1 截断语义
    }
  }
  const renderSeg = (seg) => {
    const idx = seg.search(/\d/);
    if (idx < 0) {
      if (tailTitleCase.has(seg.toLowerCase())) {
        const brand = THINK_TAIL_BRAND[seg.toLowerCase()];
        if (brand) return brand; // v3.57.0：官方品牌形态特殊映射（FlashX/AirX）
        return seg.charAt(0).toUpperCase() + seg.slice(1).toLowerCase(); // 白名单档位词 → Title Case（Pro/Mini/Flash）
      }
      return seg.toUpperCase(); // 纯字母段 → 全大写
    }
    const numMatch = seg.slice(idx).match(/^[\d.]+/);
    const head = seg.slice(0, idx).toUpperCase(); // 数字之前的字母 → 大写
    const tail = seg.slice(idx + numMatch[0].length); // 数字之后的字母 → 保持原样
    return head + numMatch[0] + tail;
  };
  return kept.map(renderSeg).join(" ");
};
// v3.54.4（用户令 2026-12-20 装机复验「在选择权限时思考程度也会被篡改——换权限从'爱因斯坦'变'流口水的傻子'」）：
// SSH/本机挡位统一键化——v3.24.1 按「工作模式」分档存（ssh.regular / ssh.eco / ssh.automatic 各一档 +
// 模式默认挡 regular=medium / eco=none / automatic=none 回退），切权限=换键=解出另一档 → 挡位随权限跳
// （renderer 按钮链与主进程执行链 mode-params.applyThinkingChoice 同构实锤）。改为统一键 ssh.default
// （会话级常量，与权限彻底解耦）；读侧兼容链 default → [modeKey] → regular（旧偏好不丢，拖过滑条即
// 永久单键化），启动链跑一次 normalizeSshThinkingChoices 迁移清旧键。
const readSshThinkingLevel = (thinkingChoices, modeKey, modeDefault) => {
  const ssh = (thinkingChoices || {}).ssh || {};
  const value = String(ssh.default ?? ssh[modeKey] ?? ssh.regular ?? "").trim();
  if (["eco", "high", "medium", "low", "none"].includes(value)) return value;
  return ["eco", "high", "low", "none"].includes(modeDefault) ? modeDefault : "medium";
};
const normalizeSshThinkingChoices = async () => {
  try {
    const snapshot = await window.agentChatPro.loadSettings();
    const raw = (snapshot.thinkingChoices || {}).ssh || {};
    const legacyKeys = ["regular", "eco", "automatic"];
    const isLevel = (value) => ["eco", "high", "medium", "low", "none"].includes(value);
    const hasDefault = isLevel(String(raw.default || "").trim());
    const hasLegacy = legacyKeys.some((key) => isLevel(String(raw[key] || "").trim()));
    if (!hasDefault && !hasLegacy) return; // 空表不写（防启动盲写）
    if (hasDefault && !hasLegacy) return;  // 已单键化幂等跳过
    const next = { ...raw };
    for (const key of legacyKeys) delete next[key];
    next.default = hasDefault
      ? String(raw.default).trim()
      : (String(raw.regular || "").trim() || String(raw.eco || "").trim() || String(raw.automatic || "").trim());
    await window.agentChatPro.saveSettings({ ...snapshot, thinkingChoices: { ...(snapshot.thinkingChoices || {}), ssh: next } });
  } catch { /* 迁移失败静默（读侧兼容链兜底，不炸启动） */ }
};
const composeThinkTop = (conn, model, modeId, levelId) => {
  const connLabel = conn === "cloud" ? "cloud" : conn === "local" ? "local" : "ssh";
  const modeEn = WORK_MODE_EN[modeId] || ""; // 自定义模式无英标：省略，模型名原样
  const levelEn = THINK_LEVEL_EN[levelId] ?? "";
  // v3.55.0「官方自动」：sentinel 值转友好显示名（顶行/气泡/通知面统一）
  const tail = [officialAutoDisplayName(model), modeEn, levelEn].filter(Boolean).join(" ");
  return `${connLabel}•${tail || "未设置模型"}`;
};
// v3.54.2 思考程度常显按钮文案（用户例 GLM 5.3-low，位置=发送按钮左侧、去胶囊边）：模型名按
// formatThinkModelName 转写+思考挡英文标以 - 连接；默认挡（off/on）不加字=纯模型名；空模型域=
// 「未设置模型」。conn/modeId 入参保留（调用点闭包与守门锚形态统一），不出文案。
const composeThinkButton = (conn, model, modeId, levelId) => {
  const levelEn = THINK_LEVEL_EN[levelId] ?? "";
  // v3.55.0「官方自动」：sentinel 先转显示名再走模型名转写（防 sentinel 原文露出）
  // v3.55.0 自查修复④（标签形态错转）：官方自动显示名是中文标签，sentinel 时短路直接取标签，
  // 不经 formatThinkModelName 转写——旧版对其做「长串字母段全大写」产出「官方自动（OPENAI 旗舰）」，
  // 与下拉选项标签「官方自动（OpenAI 旗舰）」形态不一致；其余厂商模型保持原转写不变。
  const name = String(model || "") === OFFICIAL_AUTO_SENTINEL ? OFFICIAL_AUTO_LABEL : formatThinkModelName(model);
  if (!name) return "未设置模型";
  return levelEn ? `${name}-${levelEn}` : name;
};
// v3.54.2 按钮文案轻量同步：不依赖弹层渲染链（弹层未开时，启动/切模式/切连接也要常显真实模型-挡位）。
// 挡位解算与 buildSlider 同源（cloud=thinkingChoices.cloud[provider/model]；SSH/本机=ssh[工作模式]
// 或模式默认挡）；群聊态不显示单模型文案=「群聊」。seq 防过期帧覆盖（弹层渲染点写的是最新值）。
let thinkButtonSeq = 0;
const requestThinkButtonSync = async () => {
  const seq = ++thinkButtonSeq;
  let button = "未设置模型";
  try {
    const groupMode = Boolean(groupActiveConversationId) && Array.isArray(groupRosterAgents) && groupRosterAgents.length > 0;
    if (groupMode) {
      button = "群聊";
    } else if (currentConnectionMode === "cloud") {
      const snapshot = await window.agentChatPro.loadSettings();
      const provider = snapshot.cloudAiProvider || "zhipu";
      const model = snapshot.cloudAiModel || "";
      const choice = String(((snapshot.thinkingChoices || {}).cloud || {})[`${provider}/${model}`] || "");
      button = composeThinkButton("cloud", model, currentModeId, choice);
    } else {
      const snapshot = await window.agentChatPro.loadSettings();
      const modesRaw = window._cachedModes && window._cachedModes.length ? window._cachedModes : await window.agentChatPro.listModes();
      const mode = (Array.isArray(modesRaw) ? modesRaw : []).find((m) => m.id === currentModeId);
      const modeKey = currentModeId || "regular";
      // v3.54.4 统一键：ssh.default → ssh[modeKey] → ssh.regular 兼容链（切权限不再跳挡）
      const levelValue = readSshThinkingLevel(snapshot.thinkingChoices, modeKey, mode && mode.thinkingLevel);
      const levelId = THINK_CLAUDE_LEVEL_REVERSE[levelValue] || "medium";
      const modeModel = thinkModeModelText(mode);
      button = composeThinkButton(currentConnectionMode, modeModel || (thinkModelCache ? thinkModelCache.model : "") || "", modeKey, levelId);
    }
  } catch { button = "未设置模型"; } // 拉取失败回退：不闪空串
  if (seq !== thinkButtonSeq) return;
  const buttonEl = document.querySelector("#think-level-trigger");
  if (buttonEl) buttonEl.textContent = button;
};
let thinkModelStamp = 0;
const THINK_MODEL_TTL = 5 * 60 * 1000;
const thinkModeModelText = (mode) => {
  const raw = String(mode?.modelConfig?.model || "").trim();
  return raw.replace(/\[[^\]]*\]$/g, "").trim();
};
const fetchThinkRemoteModel = async () => {
  const cached = thinkModelCache;
  if (cached && Date.now() - cached.at < THINK_MODEL_TTL) return cached.model;
  try {
    const status = await window.agentChatPro.getModelStatus();
    const model = String(status?.model || "").trim();
    thinkModelCache = { model, at: Date.now() };
    return model;
  } catch {
    return cached ? cached.model : ""; // 拉取失败：有过期缓存沿用旧值，否则空
  }
};

async function refreshComposerModePopup() {
  const modelEl = document.querySelector("#think-model");
  const slider = document.querySelector("#think-slider");
  const levelsRow = document.querySelector("#think-levels");
  const ticksRow = document.querySelector("#think-ticks");
  const meta = document.querySelector("#think-meta");
  const modesRow = document.querySelector("#think-modes");
  // 面板骨架不存在（HTML 未升级/桥版）→ 静默退出
  if (!slider || !modesRow || !ticksRow) return;

  const applyChoice = async (choiceId) => {
    try {
      if (currentConnectionMode === "cloud") {
        const snapshot = await window.agentChatPro.loadSettings();
        const provider = snapshot.cloudAiProvider || "zhipu";
        const model = snapshot.cloudAiModel || "";
        const cloudChoices = { ...((snapshot.thinkingChoices || {}).cloud || {}), [`${provider}/${model}`]: choiceId };
        await window.agentChatPro.saveSettings({ ...snapshot, thinkingChoices: { ...(snapshot.thinkingChoices || {}), cloud: cloudChoices } });
      } else {
        // v3.24.1：SSH/本机挡位=会话偏好（不写模式定义——内置守卫拒改，v3.24.0 报「内置模式不可修改」实锤）。
        // v3.54.4：存键从「工作模式分档」（ssh.regular/eco/automatic，切权限换挡=装机复验实锤）改统一键
        // ssh.default——挡位为会话级常量与权限解耦；主进程执行链（mode-params.applyThinkingChoice）同链。
        const snapshot = await window.agentChatPro.loadSettings();
        const sshChoices = { ...((snapshot.thinkingChoices || {}).ssh || {}), default: THINK_CLAUDE_LEVEL_IDS[choiceId] || "none" };
        await window.agentChatPro.saveSettings({ ...snapshot, thinkingChoices: { ...(snapshot.thinkingChoices || {}), ssh: sshChoices } });
      }
      await refreshComposerModePopup();
    } catch (error) { setConnection("思考挡位保存失败：" + error.message, "error"); }
  };

  // ↻ 重置按钮可见性（v3.24.1 机制保留；v3.25.1 简洁化删除挡位名大字行）
  const renderMeta = (_active, hasMemory) => {
    meta.innerHTML = ""; // 简洁化（用户令 2026-10-24）：「当前挡位」行删除，挡位名由下方 active 文案+顶行英文标承担；容器保留（id 锚/桥版兼容）
    const resetBtn = document.querySelector("#think-reset");
    if (resetBtn) resetBtn.hidden = !hasMemory;
  };
  // ↻ 重置 = 清除当前模型/工作模式的挡位偏好记忆，回默认挡位（云端=服务商默认；SSH/本机=模式默认挡位）
  const resetChoice = async () => {
    try {
      const snapshot = await window.agentChatPro.loadSettings();
      const thinkingChoices = { ...(snapshot.thinkingChoices || {}) };
      if (currentConnectionMode === "cloud") {
        const provider = snapshot.cloudAiProvider || "zhipu";
        const model = snapshot.cloudAiModel || "";
        const cloud = { ...((thinkingChoices || {}).cloud || {}) };
        delete cloud[`${provider}/${model}`];
        thinkingChoices.cloud = cloud;
      } else {
        const ssh = { ...((thinkingChoices || {}).ssh || {}) };
        // v3.54.4：统一键 ssh.default + 旧三键（regular/eco/automatic 分档残留）一并清（回模式默认挡）
        delete ssh.default;
        for (const key of Object.keys(ssh)) if (["regular", "eco", "automatic"].includes(key)) delete ssh[key];
        thinkingChoices.ssh = ssh;
      }
      await window.agentChatPro.saveSettings({ ...snapshot, thinkingChoices });
      await refreshComposerModePopup();
    } catch (error) { setConnection("挡位重置失败：" + error.message, "error"); }
  };
  const resetBtn = document.querySelector("#think-reset");
  if (resetBtn) resetBtn.onclick = resetChoice;

  // ── v3.24.2 挡位条主题（用户拍板细节）──
  // eco=绿系整轨渐变（深绿→绿→浅绿→白，白段浅绿颗粒）；其他挡（默认除外）=蓝系按滑距填充（白→浅蓝→蓝→深蓝）；默认=素灰。
  // 填充长度走 CSS background-size 变量 + transition（Electron Chromium 原生平滑动画）。
  const renderSliderTheme = (slider, levels) => {
    const index = Number(slider.value);
    const active = levels[index] || levels[0];
    // v3.25.2 层序修复：轨道渐变背景挪 .think-track-wrap::before——--fill/--eco 改设 wrap（伪元素 var() 继承父级）；
    // eco/blue class 仍留在 slider（thumb 描边/光环选择器 .think-slider.blue|.eco 依赖）
    const wrap = slider.parentElement || slider;
    if (!active || active.id === "off") {
      slider.classList.remove("eco", "blue");
      wrap.style.setProperty("--fill", "0%");
      wrap.style.setProperty("--eco", "0%");
      return;
    }
    if (active.id === "eco") {
      slider.classList.add("eco");
      slider.classList.remove("blue");
      wrap.style.setProperty("--fill", "0%");
      wrap.style.setProperty("--eco", "100%");
      return;
    }
    const ratio = levels.length > 1 ? index / (levels.length - 1) : 1;
    slider.classList.add("blue");
    slider.classList.remove("eco");
    wrap.style.setProperty("--fill", `${(ratio * 100).toFixed(1)}%`);
    wrap.style.setProperty("--eco", "0%");
  };
  // 挡位 chips 颜色与轨道色系统一：eco=深绿；默认=灰白；其余按 index 蓝系四阶插值（白→浅蓝→蓝→深蓝）
  // v3.25.1 配色追改：蓝系渐进基色齐步换 Codex 图提取纯蓝 #3878f0 族（浅蓝 #9db4f7/深蓝 #1e3a8a）
  const THINK_CHIP_RAMP = [[203, 213, 225], [157, 180, 247], [56, 120, 240], [30, 58, 138]];
  const chipColor = (index, count) => {
    if (index === 1 || count <= 2) return "rgb(203, 213, 225)";
    const t = Math.max(0, Math.min(1, (index - 1) / Math.max(1, count - 2)));
    const s = t * 3;
    const seg = Math.min(2, Math.floor(s));
    const frac = s - seg;
    const c = THINK_CHIP_RAMP[seg];
    const n = THINK_CHIP_RAMP[seg + 1];
    const mix = (a, b, t2) => Math.round(a + (b - a) * t2);
    return `rgb(${mix(c[0], n[0], frac)}, ${mix(c[1], n[1], frac)}, ${mix(c[2], n[2], frac)})`;
  };
  // v3.25.1：挡位渲染改为「轨道内刻度点 + 下方文案」双层，同一几何函数定位（thinkMarkLefts）——
  // 原 renderChips 的 flex space-between 文字中心与 thumb 中心有系统性偏差，本版三点重合；
  // chips 渐进色语义保留（文字沿用 chipColor 插值，eco=深绿/默认=灰白/其余蓝系四阶）。
  // 不读 clientWidth（hidden 态渲染时 clientWidth=0 会让几何疯狅——calc 表达式免疫时序，见 thinkMarkLefts 注）
  const renderTrackMarks = (ticksRow, labelsRow, levels, activeIndex) => {
    const lefts = thinkMarkLefts(levels.length);
    ticksRow.replaceChildren();
    labelsRow.replaceChildren();
    levels.forEach((level, index) => {
      const left = lefts[index] ?? "50%";
      const tick = document.createElement("span");
      tick.className = `think-tick${index === activeIndex ? " active" : ""}${level.id === "eco" ? " eco" : ""}`;
      tick.style.left = left;
      ticksRow.append(tick);
      const label = document.createElement("span");
      label.className = `think-level${index === activeIndex ? " active" : ""}`;
      label.textContent = level.label;
      label.title = level.hint || "";
      label.style.color = level.id === "eco" ? "rgb(22, 101, 52)" : chipColor(index, levels.length);
      label.style.left = left;
      // 挡位文案全表中心锚（v3.25.2 装机位移修复，用户拍板 A）：文字中心=刻度中心=胶囊中心三点重合——
      // v3.25.1 终版首尾「贴端对齐」（07e6c2e 吸收 DeepSeek 令）实锤位移：首挡文字左缘压在胶囊中心线上
      // → ECO 文字中心偏右半字（11.5px）、末挡「最高」中心偏左半字（12.5px），真机截图（ECO/最高两端端点挡）实锤；
      // 中心锚八挡 GLM5 首尾出血 ±6px 由浮层 6px 内边距兜住（68188c5 时代形态，装机无位移报告）
      label.style.transform = "translateX(-50%)";
      labelsRow.append(label);
    });
  };
  // v3.25.1：拖动/选挡时轻量同步 active（不重建 DOM 防闪烁）
  const syncMarkActive = (ticksRow, labelsRow, activeIndex) => {
    Array.from(ticksRow.children).forEach((el, i) => el.classList.toggle("active", i === activeIndex));
    Array.from(labelsRow.children).forEach((el, i) => el.classList.toggle("active", i === activeIndex));
  };
  // 最高挡彩蛋：拉到最高挡瞬间，面板下方随机文案显示 2s 后淡出
  let thinkEggTimer = null;
  const showThinkEgg = () => {
    const egg = document.querySelector("#think-egg");
    if (!egg) return;
    egg.textContent = THINK_EGG_LINES[Math.floor(Math.random() * THINK_EGG_LINES.length)];
    egg.hidden = false;
    requestAnimationFrame(() => egg.classList.add("show"));
    if (thinkEggTimer) clearTimeout(thinkEggTimer);
    thinkEggTimer = setTimeout(() => {
      egg.classList.remove("show");
      setTimeout(() => { egg.hidden = true; }, 260);
    }, 2000);
  };
  const maybeShowThinkEgg = (levels, index) => {
    const active = levels[index];
    if (active && index === levels.length - 1 && active.id !== "eco") showThinkEgg();
  };

  // ── v3.35.7 群聊思考面板：群里多少个 AI，就按各自模型支持的档位一节一节往上叠（每成员独立滑条+预计消耗倍数）──
  // 独立精神延续：每成员一节独立滑条绝不共用；云端成员挡位落 agent-pool 节点 thinkingLevel（runCloudMemberTurn 注入链同源）；
  // SSH/本机成员挡位由引擎/工作模式决定，群内不单独注入（面板只说明，不给可控滑条）。
  const buildGroupMemberThinkRow = async (node) => {
    const section = document.createElement("div");
    section.className = "think-group-member agent-kind-" + (node.kind || "cloud");
    const head = document.createElement("div");
    head.className = "think-member-head";
    const nameTag = document.createElement("span");
    nameTag.className = "think-member-name";
    nameTag.textContent = "@" + node.name;
    const kindTag = document.createElement("span");
    const kindLabel = node.kind === "cloud" ? "云端" : node.kind === "ssh" ? "SSH" : "本机";
    kindTag.className = "think-member-kind";
    kindTag.textContent = kindLabel;
    head.append(nameTag, kindTag);
    section.append(head);
    // v3.45.5 SSH/本机成员滑条（用户实锤「单模式能调群聊为啥不能调」）：claude 系引擎独立五挡，
    // 存池节点 thinkingLevel（agent-pool 落档）→ runRunnerMemberTurn 随行 thinkingLevelOverride。
    // atomcode/custom/qwen/codex/hermes 引擎 CLI 无思考参数，如实说明不放假滑条。
    if (node.kind !== "cloud") {
      const engine = node.kind === "ssh" ? (node.ssh?.adapter || "claude") : (node.local?.engine || "claude");
      if (engine !== "claude") {
        const note = document.createElement("div");
        note.className = "think-member-note";
        note.textContent = `该引擎（${engine}）暂不支持思考挡位调节`;
        section.append(note);
        return section;
      }
      const levels = THINK_SSH_LEVELS;
      const slider = document.createElement("input");
      slider.type = "range";
      slider.className = "think-slider think-group-slider";
      slider.min = "0"; slider.max = String(levels.length - 1); slider.step = "1"; slider.value = "0";
      const wrap = document.createElement("div");
      wrap.className = "think-track-wrap";
      const ticksRow = document.createElement("div");
      ticksRow.className = "think-ticks";
      const labelsRow = document.createElement("div");
      labelsRow.className = "think-levels";
      const backId = THINK_CLAUDE_LEVEL_REVERSE[String(node.thinkingLevel || "").trim()] || "off";
      const defaultIdx = Math.max(0, levels.findIndex((level) => level.id === backId));
      slider.value = String(defaultIdx);
      renderSliderTheme(slider, levels);
      renderTrackMarks(ticksRow, labelsRow, levels, Number(slider.value));
      slider.addEventListener("input", () => { renderSliderTheme(slider, levels); syncMarkActive(ticksRow, labelsRow, Number(slider.value)); });
      slider.addEventListener("change", async () => {
        const level = levels[Number(slider.value)] || levels[0];
        const stored = THINK_CLAUDE_LEVEL_IDS[level?.id] || "none";
        try {
          await window.agentChatPro.updateAgentPoolNode(node.id, { thinkingLevel: stored });
          node.thinkingLevel = stored; // 快照就地同步：面板收展不重拉也能回显真值
        } catch { /* 存档失败静默（挡位重读=池存档） */ }
      });
      wrap.append(slider, ticksRow);
      section.append(labelsRow, wrap); // v3.49.0 任务#3：挡位文案移到轨道上方（与单聊一致）
      return section;
    }
    const model = node.cloud?.model || "";
    const modelTag = document.createElement("div");
    modelTag.className = "think-member-model";
    modelTag.textContent = model || "（未设置模型）"; // v3.54.2 返工（用户令「万物皆可强绑 GLM 5.3-low」修了）：成员行回归原串显示，不做模型名转写——该格式只保留在思考常显按钮上
    section.append(modelTag);
    let profile = null;
    try { profile = (await window.agentChatPro.getThinkingProfile({ provider: node.cloud?.provider, model })).profile; } catch {}
    if (!profile || !Array.isArray(profile.levels) || !profile.levels.length) {
      const note = document.createElement("div");
      note.className = "think-member-note";
      note.textContent = "该模型不支持思考调节";
      section.append(note);
      return section;
    }
    const levels = profile.levels;
    const slider = document.createElement("input");
    slider.type = "range";
    slider.className = "think-slider think-group-slider";
    slider.min = "0"; slider.max = String(levels.length - 1); slider.step = "1"; slider.value = "0";
    const wrap = document.createElement("div"); // 轨道渐变变量的消费者（renderSliderTheme 写 slider.parentElement 的 --fill/--eco）
    wrap.className = "think-track-wrap";
    const ticksRow = document.createElement("div");
    ticksRow.className = "think-ticks";
    const labelsRow = document.createElement("div");
    labelsRow.className = "think-levels";
    const costRow = document.createElement("div");
    costRow.className = "think-member-cost";
    const applyIndex = (index) => {
      const active = levels[index] || levels[0];
      costRow.textContent = active?.cost != null ? `预计消耗倍数 ×${active.cost}` : "预计消耗倍数 ×1";
      costRow.title = "估算值：该挡位相对「无思考注入」请求的 token 消耗倍率（真实计费依服务商账单）";
    };
    const defaultIdx = Math.max(0, levels.findIndex((level) => level.id === node.thinkingLevel));
    slider.value = String(defaultIdx < 0 ? 0 : defaultIdx);
    renderSliderTheme(slider, levels);
    renderTrackMarks(ticksRow, labelsRow, levels, Number(slider.value));
    applyIndex(Number(slider.value));
    slider.addEventListener("input", () => { renderSliderTheme(slider, levels); syncMarkActive(ticksRow, labelsRow, Number(slider.value)); applyIndex(Number(slider.value)); });
    slider.addEventListener("change", async () => {
      const level = levels[Number(slider.value)] || levels[0];
      try {
        await window.agentChatPro.updateAgentPoolNode(node.id, { thinkingLevel: level.id || "" });
        node.thinkingLevel = level.id || ""; // v3.45.5 快照就地同步：面板收展不重拉也能回显真值
      } catch { /* 存档失败静默（挡位重读=池存档） */ }
    });
    wrap.append(slider, ticksRow);
    section.append(labelsRow, wrap, costRow); // v3.49.0 任务#3：挡位文案移到轨道上方（与单聊一致）
    return section;
  };
  const renderGroupThinkPanel = async (stamp) => {
    const trackWrap = document.querySelector(".think-track-wrap");
    const resetBtn = document.querySelector("#think-reset");
    const groupRows = document.querySelector("#think-group-rows");
    // v3.49.0：群聊态模型快捷切换让位给逐成员挡位（modelEl 点击=展开成员堆叠）——
    // 收起模型浮层+隐藏箭头+去除顶行可点态（v3.54.3：「切换模型 ▾」胶囊同批隐藏）
    const arrowGroupEl = document.querySelector("#think-model-arrow");
    const popoverGroupEl = document.querySelector("#think-model-popover");
    const switchGroupEl = document.querySelector("#think-model-switch");
    if (arrowGroupEl) arrowGroupEl.hidden = true;
    if (switchGroupEl) switchGroupEl.hidden = true;
    if (popoverGroupEl) { popoverGroupEl.hidden = true; popoverGroupEl.replaceChildren(); }
    modelEl.classList.remove("think-selectable");
    thinkModelSwitcherOpen = false;
    levelsRow.replaceChildren();
    meta.innerHTML = "";
    if (trackWrap) trackWrap.hidden = true;
    levelsRow.hidden = true;
    meta.hidden = true;
    if (resetBtn) resetBtn.hidden = true;
    if (!groupRows) { modelEl.textContent = "群聊"; return; }
    // v3.37.0 群面板默认收起（用户实锤「自主讨论那一节占了整个对话框的二分之一」）：只留一行摘要，点击才展开逐成员挡位
    groupRows.hidden = true;
    groupRows.replaceChildren();
    modelEl.textContent = `群聊 · ${groupRosterAgents.length} 位成员 ▸ 点开逐成员挡位`;
    modelEl.style.cursor = "pointer";
    modelEl.title = "点开/收起逐成员思考挡位（每成员独立记忆）";
    if (stamp !== thinkModelStamp) return; // 面板已重建 → 作废（非群切换竞态）
    const fillRows = async () => {
      const stampLocal = ++thinkModelStamp;
      groupRows.replaceChildren();
      // v3.45.5：展开即拉池现值回显——拖动存档（agent-pool 落档）后重开面板，
      // 不再被旧 groupRosterAgents 快照拉回默认（存档真实值=面板回显值的唯一真源）
      let nodes = groupRosterAgents;
      try {
        const pool = await window.agentChatPro.listAgentPool();
        if (Array.isArray(pool) && pool.length) {
          nodes = groupRosterAgents.map((node) => pool.find((item) => item.id === node.id) || node);
        }
      } catch { /* 拉取失败沿用已有快照，回显不低于现状 */ }
      for (const node of nodes) {
        const section = await buildGroupMemberThinkRow(node);
        if (stampLocal !== thinkModelStamp) return;
        groupRows.append(section);
      }
    };
    if (!modelEl.dataset.groupToggle) {
      modelEl.dataset.groupToggle = "1";
      modelEl.addEventListener("click", () => {
        groupRows.hidden = !groupRows.hidden;
        modelEl.textContent = groupRows.hidden ? `群聊 · ${groupRosterAgents.length} 位成员 ▸ 点开逐成员挡位` : "群聊 · 逐成员挡位（点此收起）";
        if (!groupRows.hidden) fillRows();
      });
    }
  };

  // ── v3.49.0 模型快捷选择（任务#4，用户令）：云端的单聊态点「思考程度框文案」弹出选择框 ──
  // 数据=官方 GET /models 实拉（与设置中心「拉取」同链 fetchCloudModels，密钥留空主进程兜底已存）；
  // 分类分「视觉 / 文本」两组按返回序排（命中视觉命名词根→视觉组）；顶行右侧展开「∧」收起「∨」。
  // 豆包无列表端点→回退内置在役清单；拉取其他失败→同样回退内置清单并如实标注。
  // v3.49.1：三态（Open/Seq/Ctx）已拔至模块顶层（thinkModelStamp 旁）——见顶层修复注记。

  /** 视觉模型词根表（命中→视觉组）：各家官方视觉系命名实锤清单 + 通用 vision/vl 词根 */
  const THINK_VISION_MODEL_RE = [
    /vision/i,
    /^glm-[\d.]+v(?:[-.].*)?$/i,   // 智谱 glm-5v-turbo / glm-4.6v / glm-4.1v-thinking-flash / glm-4v-flash
    /(?:^|[-.])vl(?:[-.]|$)/i,     // qwen-vl 系（QwenVL / -vl-）
    /^gpt-4o(?:-.*)?$/i,           // OpenAI 4o 全模态
    /omni/i,
    /^deepseek-flash$/i            // DeepSeek V4.1-Flash（官方标注支持视觉）
  ];
  const isThinkVisionModel = (value) => {
    const id = String(value || "").toLowerCase();
    return THINK_VISION_MODEL_RE.some((re) => re.test(id));
  };
  const splitThinkModelGroups = (models) => {
    const vision = [];
    const text = [];
    for (const m of Array.isArray(models) ? models : []) {
      (isThinkVisionModel(m?.value) ? vision : text).push(m);
    }
    return { vision, text };
  };

  const setThinkModelSwitcher = (open) => {
    thinkModelSwitcherOpen = open;
    const arrowEl = document.querySelector("#think-model-arrow");
    const popoverEl = document.querySelector("#think-model-popover");
    if (arrowEl) arrowEl.textContent = open ? "∧" : "∨";
    if (popoverEl) {
      popoverEl.hidden = !open;
      if (open && thinkModelSwitcherCtx.provider) {
        renderThinkModelPopover(popoverEl, thinkModelSwitcherCtx.provider, thinkModelSwitcherCtx.model, null);
      }
    }
  };

  const bindThinkModelSwitcher = (provider, model) => {
    thinkModelSwitcherCtx.provider = provider;
    thinkModelSwitcherCtx.model = model;
    // v3.49.1 自查修复：可点态与标题必须在 bound 早退**之前**每次重挂——SSH/本机/群聊态的
    // 让位清理（v3.49.0）会 removeClass("think-selectable")+title 改写为「工作模式/逐成员挡位」，
    // 切回云端时若被 bound 早退吞掉，顶行永远停留在 SSH/群聊提示态（实际点击仍弹浮层，
    // 显示与功能错位）。事件绑定仍只绑一次（早退之下不会重复 addEventListener）。
    modelEl.classList.add("think-selectable");
    modelEl.title = "点击切换模型（按官方模型列表，分视觉 / 文本两组）";
    if (thinkModelSwitcherCtx.bound) return; // 面板重建复用静态骨架：事件只绑一次，ctx 每次刷新
    thinkModelSwitcherCtx.bound = true;
    const toggle = () => setThinkModelSwitcher(!thinkModelSwitcherOpen);
    modelEl.addEventListener("click", toggle);
    document.querySelector("#think-model-arrow")?.addEventListener("click", (event) => {
      event.stopPropagation();
      toggle();
    });
    // v3.54.3（方案 A·用户拍板「入口显化」）：顶行新增显眼「切换模型 ▾」胶囊按钮——
    // 长串顶行文案不像可点的死标签（真机实锤断点轮），显化按钮与顶行/箭头同链 toggle，零新链路
    document.querySelector("#think-model-switch")?.addEventListener("click", (event) => {
      event.stopPropagation();
      toggle();
    });
  };

  async function renderThinkModelPopover(popoverEl, provider, currentModel, snapshot) {
    popoverEl.replaceChildren();
    const loading = document.createElement("div");
    loading.className = "think-model-note";
    loading.textContent = "正在拉取该密钥可用的模型…";
    popoverEl.append(loading);
    let models = null;
    let failReason = "";
    // v3.55.0 自查修复③①（旗舰清单拉取接线）：sentinel 选中时拉取切独立通道——provider 传
    // "officialAuto"，主进程兜底 officialAuto 独立密钥拉 OpenAI 官方清单（非 custom 不读 baseUrl）。
    // 旧版固定传原厂商 provider：官方自动独立可用（无任何厂商密钥）时旗舰清单反而拉不出，
    // 主进程 officialAuto 兜底分支死代码。
    const isAutoFetch = String(currentModel) === OFFICIAL_AUTO_SENTINEL;
    const fetchProvider = isAutoFetch ? "officialAuto" : provider;
    try {
      const result = await window.agentChatPro.fetchCloudModels({ provider: fetchProvider, baseUrl: (CLOUD_PROVIDERS[fetchProvider] || {}).baseUrl || "" });
      if (result?.ok && Array.isArray(result.models) && result.models.length) models = result.models;
      else failReason = String(result?.reason || "拉取失败，请检查密钥和网络");
    } catch (error) {
      failReason = String(error?.message || error);
    }
    let usedFallback = false;
    // v3.55.0 自查修复③①：sentinel 拉取失败不做厂商内置清单回退——官方自动清单与原厂商无关，
    // 误展示厂商模型有歧义；officialItem 置顶常显仍可点，失败提示引导设置页填独立密钥。
    if (!models && !isAutoFetch && Array.isArray((CLOUD_PROVIDERS[provider] || {}).models) && (CLOUD_PROVIDERS[provider] || {}).models.length) {
      models = CLOUD_PROVIDERS[provider].models; // 豆包无列表端点/其它失败：回退内置在役清单
      usedFallback = true;
    }
    popoverEl.replaceChildren();
    // v3.55.0「官方自动」：任意厂商置顶常显（含拉取失败/custom 早退分支——「官方自动」不依赖具体厂商清单）。
    // sentinel 值程序常量非外部输入，DOM API 渲染与铁律 v3.40.0 同款；点击链复用既有 saveSettings→同步设置页
    const officialItem = document.createElement("div");
    officialItem.className = "think-model-item";
    if (String(currentModel) === OFFICIAL_AUTO_SENTINEL) officialItem.classList.add("active");
    const officialName = document.createElement("span");
    officialName.className = "think-model-item-name";
    officialName.textContent = OFFICIAL_AUTO_LABEL;
    officialItem.append(officialName);
    officialItem.addEventListener("click", async () => {
      try {
        const fresh = await window.agentChatPro.loadSettings();
        await window.agentChatPro.saveSettings({ ...fresh, cloudAiModel: OFFICIAL_AUTO_SENTINEL });
        const modelSelect = document.querySelector("#cloud-model");
        if (modelSelect) {
          let option = Array.from(modelSelect.options).find((o) => o.value === OFFICIAL_AUTO_SENTINEL);
          if (!option) { option = buildOfficialAutoOption(); modelSelect.append(option); }
          modelSelect.value = OFFICIAL_AUTO_SENTINEL;
        }
        setThinkModelSwitcher(false);
        await refreshComposerModePopup();
      } catch (error) { setConnection("模型切换失败：" + (error?.message || error), "error"); }
    });
    popoverEl.append(officialItem);
    if (!models) {
      const fail = document.createElement("div");
      fail.className = "think-model-note";
      fail.textContent = `⚠️ ${failReason || "暂无可用模型清单"}`;
      popoverEl.append(fail);
      return;
    }
    if (usedFallback) {
      const note = document.createElement("div");
      note.className = "think-model-note";
      note.textContent = failReason ? `ℹ️ ${failReason}，已用内置在役清单` : "ℹ️ 该服务商无模型列表接口，显示内置在役清单";
      popoverEl.append(note);
    }
    // custom 手填框语义不进快捷菜单（模型任意粘贴由设置中心承载）
    if (provider === "custom") {
      const note = document.createElement("div");
      note.className = "think-model-note";
      note.textContent = "自定义服务商请在「配置设置 → 云端 AI」填写 Model ID";
      popoverEl.append(note);
      return;
    }
    const seq = ++renderThinkModelPopoverSeq; // 拉取期间面板可能重开关：仅最新一帧可渲染（独立序号，不劫 thinkModelStamp）
    const { vision, text } = splitThinkModelGroups(models);
    const buildGroup = (labelText, list) => {
      if (!list.length) return null;
      const wrap = document.createElement("div");
      const label = document.createElement("div");
      label.className = "think-model-group-label";
      label.textContent = `${labelText} · ${list.length}`;
      wrap.append(label);
      for (const m of list) {
        const item = document.createElement("div");
        item.className = "think-model-item";
        if (String(m.value) === String(currentModel)) item.classList.add("active");
        const name = document.createElement("span");
        name.className = "think-model-item-name";
        name.textContent = String(m.value || "");
        item.append(name);
        if (m.label && m.label !== m.value) name.title = String(m.label);
        // 保守：label 全文兜 title；视觉项加小标签（内置清单已有「（视觉）」标注，API 拉取项按词根判定）
        if (isThinkVisionModel(m.value) && !/视觉/.test(String(m.label || ""))) {
          const tag = document.createElement("span");
          tag.className = "think-model-item-tag";
          tag.textContent = "视觉";
          item.append(tag);
        }
        item.addEventListener("click", async () => {
          try {
            const fresh = await window.agentChatPro.loadSettings();
            const providerNow = fresh.cloudAiProvider || "zhipu";
            const pickValue = String(m.value || "");
            if (isAutoFetch) {
              // v3.55.0 自查修复③①（旗舰清单项语义）：sentinel 态点击旗舰清单项 = 保持官方自动选中
              // + 写独立模型域 officialAutoModel（请求链 resolveOfficialAuto 从 officialAuto.model 取
              // 默认模型）。写 cloudAiModel 会把旗舰模型挂回原厂商通道必 404。
              await window.agentChatPro.saveSettings({ ...fresh, cloudAiModel: OFFICIAL_AUTO_SENTINEL, officialAutoModel: pickValue });
            } else {
              await window.agentChatPro.saveSettings({ ...fresh, cloudAiModel: pickValue });
            }
            // 设置页模型下拉同步（在场即补选项，防快捷选的模型不在静态清单里被回填回退名）
            const modelSelect = document.querySelector("#cloud-model");
            if (modelSelect) {
              if (isAutoFetch) {
                let option = Array.from(modelSelect.options).find((o) => o.value === OFFICIAL_AUTO_SENTINEL);
                if (!option) { option = buildOfficialAutoOption(); modelSelect.append(option); }
                modelSelect.value = OFFICIAL_AUTO_SENTINEL;
              } else {
                let option = Array.from(modelSelect.options).find((o) => o.value === pickValue);
                if (!option) {
                  option = document.createElement("option");
                  option.value = pickValue;
                  option.textContent = String(m.label === m.value ? "" : (m.label ?? m.value ?? ""));
                  modelSelect.append(option);
                }
                modelSelect.value = pickValue;
              }
            }
            // 官方自动独立模型域输入框同步（与 saveSettings 落库一致，回填旗舰模型）
            if (isAutoFetch) {
              const officialModelInput = document.querySelector("#cloud-official-model");
              if (officialModelInput) officialModelInput.value = pickValue;
            }
            setThinkModelSwitcher(false);
            await refreshComposerModePopup();
          } catch (error) { setConnection("模型切换失败：" + (error?.message || error), "error"); }
        });
        wrap.append(item);
      }
      return wrap;
    };
    // 过期回包守卫（更新的拉取帧已接管/浮层已被收起 → 本帧放弃渲染）
    if (seq !== renderThinkModelPopoverSeq || popoverEl.hidden) return;
    const visionGroup = buildGroup("视觉", vision);
    const textGroup = buildGroup("文本", text);
    if (visionGroup) popoverEl.append(visionGroup);
    if (textGroup) popoverEl.append(textGroup);
    const total = vision.length + text.length;
    if (!total) {
      const empty = document.createElement("div");
      empty.className = "think-model-note";
      empty.textContent = "该密钥未开通任何模型";
      popoverEl.append(empty);
    }
  }

  const buildSlider = async () => {
    const stamp = ++thinkModelStamp; // v3.24.3：面板重建计数（作废旧型号异步回包）
    // v3.35.7 群聊分支：成员堆叠面板（群工作区绑定了工作组的对话）——不叠建群设置滑条，挡位进群聊面板独立调
    if (groupActiveConversationId && groupRosterAgents.length) {
      await renderGroupThinkPanel(stamp);
      return;
    }
    // 非群（单聊）：静态骨架复位（群模式残留在面板里的 hidden 状态还原）
    const groupRows = document.querySelector("#think-group-rows");
    if (groupRows) { groupRows.hidden = true; groupRows.replaceChildren(); }
    const trackWrapEl = document.querySelector(".think-track-wrap");
    if (trackWrapEl) trackWrapEl.hidden = false;
    levelsRow.hidden = false;
    meta.hidden = false;
    levelsRow.replaceChildren();
    meta.innerHTML = "";
    const resetBtnEl = document.querySelector("#think-reset");
    if (resetBtnEl) resetBtnEl.hidden = true;
    if (currentConnectionMode === "cloud") {
      const snapshot = await window.agentChatPro.loadSettings();
      const provider = snapshot.cloudAiProvider || "zhipu";
      const model = snapshot.cloudAiModel || "";
      const choice = String(((snapshot.thinkingChoices || {}).cloud || {})[`${provider}/${model}`] || "");
      let profile = null;
      try { profile = (await window.agentChatPro.getThinkingProfile({ provider, model })).profile; } catch {}
      modelEl.textContent = `cloud•${officialAutoDisplayName(model) || "未设置模型"}`; // 顶行先占位（模型域），挡位解出后重拼含英文标全串（composeThinkTop）；v3.55.0 sentinel 转显示名
      // v3.54.2 思考按钮常显同步（挡位解出前的占位态=纯模型名）
      { const thinkBtnCloudEl = document.querySelector("#think-level-trigger"); if (thinkBtnCloudEl) thinkBtnCloudEl.textContent = composeThinkButton("cloud", model, currentModeId, choice); }
      // v3.49.0 顶行可点=快捷切换模型（任务#4：云端模式仅此入口，群聊态在 buildSlider 前已 return）；
      // v3.54.3（方案 A）：「切换模型 ▾」胶囊入口同批显示（箭头/顶行/胶囊三件同链）
      const arrowEl = document.querySelector("#think-model-arrow");
      const switchCloudEl = document.querySelector("#think-model-switch");
      const popoverEl = document.querySelector("#think-model-popover");
      bindThinkModelSwitcher(provider, model);
      if (arrowEl) { arrowEl.hidden = false; arrowEl.textContent = thinkModelSwitcherOpen ? "∧" : "∨"; }
      if (switchCloudEl) switchCloudEl.hidden = false;
      // 桥版兼容：无箭头/胶囊元素时仅靠顶行文案点击（bindThinkModelSwitcher 内可点态不受影响）
      if (popoverEl && thinkModelSwitcherOpen) { popoverEl.hidden = false; renderThinkModelPopover(popoverEl, provider, model, snapshot); }
      if (!profile || !Array.isArray(profile.levels) || !profile.levels.length) {
        slider.disabled = true;
        slider.value = 0;
        ticksRow.replaceChildren();
        levelsRow.innerHTML = `<span class="think-unsupported">该模型不支持思考调节</span>`;
        if (meta) meta.textContent = "思考挡位按模型原生支持显示；未列出时不注入任何思考参数。";
        return;
      }
      // v3.24.2：ECO 挡显示层前置；v3.49.0：ECO=真实省（映射该模型最低挡注入——开关族 off=关思考、
      // OpenAI 系 minimal、其余 effort 族 low；主进程 thinking-levels ecoChoiceFor 同源）
      // 未选挡位（服务商默认）时滑块对位 off/默认挡，不再落在 eco
      const levels = [{ id: "eco", label: "ECO", hint: "真实省 token：强制该模型最低思考（关思考或最低挡）" }, ...profile.levels];
      slider.disabled = false;
      slider.min = 0;
      slider.max = String(levels.length - 1);
      slider.step = 1;
      const defaultIdx = Math.max(0, levels.findIndex((l) => l.id === "off"));
      slider.value = String(choice ? Math.max(0, levels.findIndex((l) => l.id === choice)) : defaultIdx);
      renderSliderTheme(slider, levels);
      renderTrackMarks(ticksRow, levelsRow, levels, Number(slider.value));
      const active = levels[Number(slider.value)] || levels[0];
      modelEl.textContent = composeThinkTop("cloud", model, currentModeId, active.id);
      { const thinkBtnCloudTop = document.querySelector("#think-level-trigger"); if (thinkBtnCloudTop) thinkBtnCloudTop.textContent = composeThinkButton("cloud", model, currentModeId, active.id); } // v3.54.2 按钮同步（挡位解出态）
      renderMeta(active, Boolean(choice));
      slider.oninput = () => { renderSliderTheme(slider, levels); syncMarkActive(ticksRow, levelsRow, Number(slider.value)); modelEl.textContent = composeThinkTop("cloud", model, currentModeId, levels[Number(slider.value)].id); const thinkBtnCloudInput = document.querySelector("#think-level-trigger"); if (thinkBtnCloudInput) thinkBtnCloudInput.textContent = composeThinkButton("cloud", model, currentModeId, levels[Number(slider.value)].id); };
      // v3.56.0 修复：落档前补检反向顺序警告（先完全权限再拉满也弹）——取消=回弹 change 前挡位
      let prevThinkCloudIdx = Number(slider.value);
      slider.onchange = async () => {
        const idx = Number(slider.value);
        const ok = await confirmThinkingAtTop(levels, idx, prevThinkCloudIdx, (p) => {
          slider.value = String(p);
          renderSliderTheme(slider, levels);
          syncMarkActive(ticksRow, levelsRow, p);
          modelEl.textContent = composeThinkTop("cloud", model, currentModeId, levels[p].id);
          const thinkBtnRevert = document.querySelector("#think-level-trigger");
          if (thinkBtnRevert) thinkBtnRevert.textContent = composeThinkButton("cloud", model, currentModeId, levels[p].id);
        });
        if (!ok) return;
        prevThinkCloudIdx = idx;
        applyChoice(levels[idx].id);
        maybeShowThinkEgg(levels, idx);
      };
    } else {
      // SSH / 本机 claude 引擎：挡位=会话偏好（settings.thinkingChoices.ssh[工作模式]），
      // 未调整时用模式默认挡位（内置三模式 none/medium/none 继续生效）
      // v3.49.0：模型快捷切换仅云端模式（任务#4）——非云端收起浮层+隐藏箭头+去可点态
      //（v3.54.3：「切换模型 ▾」胶囊同批隐藏）
      const arrowSshEl = document.querySelector("#think-model-arrow");
      const switchSshEl = document.querySelector("#think-model-switch");
      const popoverSshEl = document.querySelector("#think-model-popover");
      if (arrowSshEl) arrowSshEl.hidden = true;
      if (switchSshEl) switchSshEl.hidden = true;
      if (popoverSshEl) { popoverSshEl.hidden = true; popoverSshEl.replaceChildren(); }
      modelEl.classList.remove("think-selectable");
      modelEl.title = "工作模式";
      thinkModelSwitcherOpen = false;
      const snapshot = await window.agentChatPro.loadSettings();
      const modesRaw = window._cachedModes && window._cachedModes.length ? window._cachedModes : await window.agentChatPro.listModes();
      const modes = Array.isArray(modesRaw) ? modesRaw : [];
      const mode = modes.find((m) => m.id === currentModeId);
      const engineClaude = currentConnectionMode === "ssh" || (currentConnectionMode === "local" && currentLocalEngine === "claude");
      const modeLevel = (mode && ["eco", "high", "low", "none"].includes(mode.thinkingLevel)) ? mode.thinkingLevel : "medium";
      const modeKey = currentModeId || "regular";
      // v3.54.4 统一键：ssh.default → ssh[modeKey] → ssh.regular 兼容链（切权限不再跳挡）
      const levelValue = readSshThinkingLevel(snapshot.thinkingChoices, modeKey, modeLevel);
      const levelId = THINK_CLAUDE_LEVEL_REVERSE[levelValue] || "medium";
      // v3.25.1 顶行重写（用户令）：（连接模式）•（模型 工作模式英标 思考挡英标）——ssh•GLM 5.3 flash auto 形态；
      // v3.24.3 模型渐显机制保留（模式显式配置优先 thinkModeModelText 去[后缀]，否则后台拉生效模型重拼）
      const stampTop = (m, lvl) => composeThinkTop(currentConnectionMode, m, modeKey, lvl ?? levelId);
      // v3.54.2 思考按钮常显同步（SSH/本机：模式显式模型生效/后台拉生效模型两态）
      const syncThinkButtonSsh = (m, lvl) => { const el = document.querySelector("#think-level-trigger"); if (el) el.textContent = composeThinkButton(currentConnectionMode, m, modeKey, lvl ?? levelId); };
      const modeModel = thinkModeModelText(mode);
      modelEl.textContent = stampTop(modeModel);
      syncThinkButtonSsh(modeModel);
      if (!modeModel) {
        fetchThinkRemoteModel().then((remoteModel) => {
          if (stamp !== thinkModelStamp || !remoteModel) return; // 面板已重建/拿不到 → 不追加
          modelEl.textContent = stampTop(remoteModel);
          syncThinkButtonSsh(remoteModel);
        });
      }
      const levels = THINK_SSH_LEVELS;
      if (!engineClaude) {
        slider.disabled = true;
        slider.value = 0;
        ticksRow.replaceChildren();
        levelsRow.innerHTML = `<span class="think-unsupported">当前引擎不支持思考调节</span>`;
        return;
      }
      slider.disabled = false;
      slider.min = 0;
      slider.max = String(levels.length - 1);
      slider.step = 1;
      slider.value = String(Math.max(0, levels.findIndex((l) => l.id === levelId)));
      renderSliderTheme(slider, levels);
      renderTrackMarks(ticksRow, levelsRow, levels, Number(slider.value));
      const active = levels[Number(slider.value)] || levels[0];
      // v3.54.4 统一键：重置钮记忆判定改「ssh 对象任一键非空」（default 统一键+旧分档残留都算）
      const sshLevels = (snapshot.thinkingChoices || {}).ssh || {};
      renderMeta(active, Object.keys(sshLevels).some((key) => String(sshLevels[key] || "").trim()));
      slider.oninput = () => { renderSliderTheme(slider, levels); syncMarkActive(ticksRow, levelsRow, Number(slider.value)); modelEl.textContent = stampTop(modeModel || (thinkModelCache && thinkModelCache.model) || "", levels[Number(slider.value)].id); syncThinkButtonSsh(modeModel || (thinkModelCache && thinkModelCache.model) || "", levels[Number(slider.value)].id); };
      // v3.56.0 修复：SSH/本机路同款反向顺序补检（同 cloud 分支）
      let prevThinkSshIdx = Number(slider.value);
      slider.onchange = async () => {
        const idx = Number(slider.value);
        const revertModel = modeModel || (thinkModelCache && thinkModelCache.model) || "";
        const ok = await confirmThinkingAtTop(levels, idx, prevThinkSshIdx, (p) => {
          slider.value = String(p);
          renderSliderTheme(slider, levels);
          syncMarkActive(ticksRow, levelsRow, p);
          modelEl.textContent = stampTop(revertModel, levels[p].id);
          syncThinkButtonSsh(revertModel, levels[p].id);
        });
        if (!ok) return;
        prevThinkSshIdx = idx;
        applyChoice(levels[idx].id);
        maybeShowThinkEgg(levels, idx);
      };
    }
  };

  // v3.54.0（用户令 2026-12-19「将思考程度滑动菜单下面的三个权限选择单独做一个按钮」）：
  // 三内置 chips 迁出思考面板——模式切换入口=composer 权限菜单（#permission-selector，
  // GPT 式三选项浮层）。思考面板回归纯思考调节；modesRow/id 保留为空位锚（桥版兼容）。
  modesRow.replaceChildren();
  slider.onchange = null;

  await buildSlider();
}

// v3.24.1：常显思考徽标已移除（用户拍板「难看」）——挡位只进面板看。
// v3.54.3（用户令）：「⚡ 完全权限」按钮整块拆除（含此 click 绑定）。背景=用户令「完全权限这个
// 按钮本身应不存在」：工作模式快捷按钮与「🛡 权限」菜单是功能重复的双胞胎（真机截图+v3.54.1 注释
// 已记实锤），三档模式切换唯一入口收敛为「🛡 权限」菜单；点外关闭/互斥守卫链保留（elements 空转安全）

// v3.45.5 拖滑条误关修复：关闭判定改看本次按击的起点（pointerdown）——
// 拖滑条（含群聊逐成员挡位）时习惯把鼠标拖出面板边界再释放，合成 click 的 target
// 会落在面板外的公共祖先上，旧逻辑按 click 目标判定=拖动一结束面板直接消失，拖好的
// 挡位来不及走 change 存档。按击起点在面板内 → 这次点击一概不算「点外面」。
// v3.54.2 注意：本守卫必须保持在顶层 click 注册序的第 2 位（外链拦截之后）——
// test-v3-45-5 A1 按注册序取守卫 handler；思考弹层块排在守卫之后。
let modePopupPress = { inside: false };
document.addEventListener("pointerdown", (event) => {
  modePopupPress.inside = Boolean(event.target?.closest?.(".composer-mode-selector"));
});
document.addEventListener("click", (event) => {
  if (composerModePopupOpen && !modePopupPress.inside && !event.target.closest(".composer-mode-selector")) closeComposerModePopup();
});

// v3.54.2 思考程度常显按钮（用户令：「GLM 5.3-low」常显=当前模型-思考挡，发送按钮左侧、去胶囊边）；
// 点击开思考弹层（think-panel 由工作模式弹层迁入；滑条渲染链 refreshComposerModePopup 不变——
// 模式/思考/技能三弹层互斥+点外关闭，与 skill-popup 同款三态模式）。注册序在模式守卫之后。
if (document.querySelector("#think-level-trigger")) {
  document.querySelector("#think-level-trigger").addEventListener("click", async (event) => {
    event.stopPropagation();
    thinkLevelPopupOpen = !thinkLevelPopupOpen;
    if (thinkLevelPopupOpen) {
      if (composerModePopupOpen) { composerModePopupOpen = false; if (elements.composerModePopup) elements.composerModePopup.hidden = true; } // 面板互斥（同 6180 技能互斥语义）
      closeSkillPopup(); // v3.54.5 互斥补全：开思考关技能（原先只关模式，与技能/权限可双开）
      closePermissionPopup(); // v3.54.5 互斥补全：开思考关权限
      await refreshComposerModePopup();
    }
    const popup = document.querySelector("#think-level-popup");
    if (popup) popup.hidden = !thinkLevelPopupOpen;
  });
  // 点外关闭（判定起点在 #think-level-selector 内则不算点外——与技能弹层 pointerdown 同款修复）
  document.addEventListener("pointerdown", (event) => {
    thinkLevelPopupPress.inside = Boolean(event.target?.closest?.("#think-level-selector"));
  });
  document.addEventListener("click", (event) => {
    if (thinkLevelPopupOpen && !thinkLevelPopupPress.inside && !event.target.closest("#think-level-selector")) {
      thinkLevelPopupOpen = false;
      const popup = document.querySelector("#think-level-popup");
      if (popup) popup.hidden = true;
    }
  });
}

/* ── v3.50.0 技能库面板（口令一键填入 / 技能·判断词汇·定时任务管理）────────────
 * 入口=composer 🧩 按钮；数据=skills:list + schedules:list；
 * 口令是用户输入侧模板（点选填入输入框），技能/判断词汇是 AI 侧注入面（此处只读+删除），
 * 定时任务可启停/删除（创建走 AI 的 schedule_task 工具）。 */

let skillPopupOpen = false;
const skillPopupPress = { inside: false };
const SKILL_TASK_META = { every: "每隔 N 分钟", daily: "每天固定时刻" };

function describeScheduleTask(task) {
  const mode = task.mode === "every" ? `每隔 ${task.intervalMinutes} 分钟` : `每天 ${task.dailyTime}`;
  const next = task.nextRunAt ? new Date(task.nextRunAt).toLocaleString("zh-CN", { hour12: false }) : "已停用";
  return `${mode} · 下次 ${next}`;
}

async function renderSkillPanel() {
  const panel = document.querySelector("#skill-panel");
  if (!panel) return;
  panel.innerHTML = "";
  let library = { skill: [], shortcut: [], preference: [] };
  let schedules = [];
  try { library = (await window.agentChatPro.listSkills()) || library; }
  catch (error) { panel.textContent = `技能库读取失败：${error.message}`; return; }
  try { schedules = (await window.agentChatPro.listSchedules()) || []; }
  catch { schedules = []; }
  const section = (title, iconKey = "") => {
    const heading = document.createElement("div");
    heading.className = "skill-section-title";
    heading.textContent = "";
    if (iconKey) appendLabeledIcon(heading, iconKey, title); // v3.58.0：段标 emoji→SVG
    else heading.textContent = title;
    panel.append(heading);
  };
  const row = (nameText, previewText, buttons) => {
    const line = document.createElement("div");
    line.className = "skill-row";
    const name = document.createElement("span");
    name.className = "skill-row-name";
    name.textContent = nameText;
    const preview = document.createElement("span");
    preview.className = "skill-row-preview";
    preview.textContent = previewText || "";
    line.append(name, preview);
    for (const { text, ghost, onClick } of buttons) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "skill-row-button" + (ghost ? " ghost" : "");
      button.textContent = text;
      button.addEventListener("click", onClick);
      line.append(button);
    }
    panel.append(line);
  };
  const empty = () => {
    const blank = document.createElement("div");
    blank.className = "skill-empty";
    blank.textContent = "（暂无）";
    panel.append(blank);
  };
  // 口令段：点选填入输入框（输入模板，用户侧）
  section("口令（点选填入输入框）", "bolt");
  if (!library.shortcut.length) empty();
  for (const entry of library.shortcut) {
    row(entry.name, String(entry.content || "").split("\n")[0].slice(0, 40), [
      { text: "填入", onClick: () => {
          const existing = elements.prompt.value.endsWith("\n") || !elements.prompt.value ? elements.prompt.value : `${elements.prompt.value}\n`;
          elements.prompt.value = `${existing}${entry.content}`;
          adjustTextarea();
          onPromptInputChanged();
          closeSkillPopup();
          elements.prompt.focus();
        } },
      { text: "删", ghost: true, onClick: async () => {
          try { await window.agentChatPro.deleteSkill(entry.id); await renderSkillPanel(); } catch (error) { setConnection(`删除失败：${error.message}`, "connected"); }
        } }
    ]);
  }
  // 技能段（AI 侧注入面）
  section("技能（新对话自动注入索引）", "skill");
  if (!library.skill.length) empty();
  for (const entry of library.skill) {
    row(entry.name, String(entry.content || "").split("\n")[0].slice(0, 40), [
      { text: "删", ghost: true, onClick: async () => {
          try { await window.agentChatPro.deleteSkill(entry.id); await renderSkillPanel(); } catch (error) { setConnection(`删除失败：${error.message}`, "connected"); }
        } }
    ]);
  }
  // 判断词汇段（自动拼 system prompt）
  section("判断词汇（长期约定自动注入）", "pin");
  if (!library.preference.length) empty();
  for (const entry of library.preference) {
    row(entry.name, String(entry.content || "").slice(0, 40), [
      { text: "删", ghost: true, onClick: async () => {
          try { await window.agentChatPro.deleteSkill(entry.id); await renderSkillPanel(); } catch (error) { setConnection(`删除失败：${error.message}`, "connected"); }
        } }
    ]);
  }
  // 定时任务段（启停/删除；创建走 AI 的 schedule_task）
  section("定时任务（AI 建的到点自动跑）", "timer");
  if (!schedules.length) empty();
  for (const task of schedules) {
    row(task.name, describeScheduleTask(task), [
      { text: task.enabled === false ? "启用" : "停用", ghost: true, onClick: async () => {
          try { await window.agentChatPro.scheduleAction({ action: "toggle", task_name: task.id || task.name }); await renderSkillPanel(); } catch (error) { setConnection(`操作失败：${error.message}`, "connected"); }
        } },
      { text: "删", ghost: true, onClick: async () => {
          try { await window.agentChatPro.scheduleAction({ action: "delete", task_name: task.id || task.name }); await renderSkillPanel(); } catch (error) { setConnection(`删除失败：${error.message}`, "connected"); }
        } }
    ]);
  }
}

function closeSkillPopup() {
  skillPopupOpen = false;
  const popup = document.querySelector("#skill-popup");
  if (popup) popup.hidden = true;
}

if (document.querySelector("#skill-trigger")) {
  document.querySelector("#skill-trigger").addEventListener("click", async (event) => {
    event.stopPropagation();
    skillPopupOpen = !skillPopupOpen;
    if (skillPopupOpen) {
      if (composerModePopupOpen) { composerModePopupOpen = false; if (elements.composerModePopup) elements.composerModePopup.hidden = true; } // 两面板互斥
      // v3.54.2：思考弹层同入互斥体系（三弹层互斥=模式/思考/技能）
      if (thinkLevelPopupOpen) { thinkLevelPopupOpen = false; const tp = document.querySelector("#think-level-popup"); if (tp) tp.hidden = true; }
      closePermissionPopup(); // v3.54.5 互斥补全：开技能关权限（四弹层互斥到齐）
      await renderSkillPanel();
    }
    const popup = document.querySelector("#skill-popup");
    if (popup) popup.hidden = !skillPopupOpen;
  });
  // 点外关闭（判定起点在 #skill-selector 内则不算点外——与模式弹层 pointerdown 同款修复）
  document.addEventListener("pointerdown", (event) => {
    skillPopupPress.inside = Boolean(event.target?.closest?.("#skill-selector"));
  });
  document.addEventListener("click", (event) => {
    if (skillPopupOpen && !skillPopupPress.inside && !event.target.closest("#skill-selector")) closeSkillPopup();
  });
}

// ── v3.50.0 定时任务到点：自动把任务 prompt 发到绑定会话（AI 继续执行）──────────
// 防打扰护栏：任务进行中由 sendMessage 的 activeId 闸兜底提示；用户正在起草时只填入输入框不发送
if (window.agentChatPro.onTaskSchedulerFired) {
  window.agentChatPro.onTaskSchedulerFired(async (data) => {
    const prompt = String((data && data.prompt) || "").trim();
    const taskName = String((data && data.name) || "定时任务");
    const targetId = String((data && data.conversationId) || "");
    if (!prompt) return;
    if (elements.prompt.value.trim()) {
      elements.prompt.value = `${elements.prompt.value}\n${prompt}`;
      adjustTextarea();
      onPromptInputChanged();
      setConnection(`定时任务「${taskName}」到点：内容已放入输入框，确认后发送`, "connected");
      return;
    }
    // v3.50.2 修复（Bug F）：activeId 闸内 sendMessage 静默 return（不抛错→catch 不触发），
    // 任务指令会无声丢失——正忙时改放输入框+提示，用户随后手动发送
    if (activeId) {
      elements.prompt.value = prompt;
      adjustTextarea();
      onPromptInputChanged();
      setConnection(`定时任务「${taskName}」到点：当前有任务进行中，指令已放入输入框，稍后发送`, "connected");
      return;
    }
    if (targetId && targetId !== conversationId) {
      try { await loadConversation(targetId); }
      catch { setConnection(`定时任务「${taskName}」的绑定会话已删除，指令已放入输入框`, "connected"); elements.prompt.value = prompt; adjustTextarea(); onPromptInputChanged(); return; }
    }
    try { await sendMessage(`（定时任务「${taskName}」自动执行）\n${prompt}`); }
    catch (error) { setConnection(`定时任务「${taskName}」自动执行失败：${error.message}`, "connected"); }
  });
}

// ── v3.50.0 定时任务通知点击回跳：切会话+回看 ──
// v3.50.2 修复（Bug B）：去掉自动发送——fire 事件已自动执行过同一任务，点通知再自动发一遍=同一任务双发。
// 回跳语义改为「带我回去看」：切到绑定会话；输入框为空时把任务指令回填（不发送），确认后用户自行发送。
if (window.agentChatPro.onTaskSchedulerActivated) {
  window.agentChatPro.onTaskSchedulerActivated(async (data) => {
    const targetId = String((data && data.conversationId) || "");
    const prompt = String((data && data.prompt) || "").trim();
    const taskName = String((data && data.name) || "定时任务");
    if (targetId && targetId !== conversationId) {
      try { await loadConversation(targetId); } catch { /* 回跳失败不炸 */ }
    }
    // 输入框为空才回填——fire 自动执行若被草稿/闸拦下，指令已在输入框，不清不动
    if (prompt && !elements.prompt.value.trim()) {
      elements.prompt.value = prompt;
      adjustTextarea();
      onPromptInputChanged();
      setConnection(`定时任务「${taskName}」：已切到绑定会话，指令已放入输入框（不自动重复执行，确认后发送）`, "connected");
    }
    focusPrompt();
  });
}
elements.filePicker.addEventListener("change", () => { addFiles(elements.filePicker.files); elements.filePicker.value = ""; });
elements.composer.addEventListener("dragover", (event) => event.preventDefault());
elements.composer.addEventListener("drop", (event) => { event.preventDefault(); addFiles(event.dataTransfer.files); });
// ── v3.56.0（新功能④）：Ctrl+C / Ctrl+V 粘贴上传——粘贴板里的文件/截图直接进附件列
// （与拖拽同一条 addFiles 链：30MB 单件上限 / 10 件上限 / 附件 chips 渲染全复用）。
// 只在剪贴板确有文件条目时 preventDefault——纯文本/富文本粘贴（贴字进输入框）行为完全不变。
// v3.56.1 修复（装机前自查 Bug#6）：混合内容（同一剪贴板里「文本 + 图片」并存，如网页截图复制、
// Word 局部复制）旧版只要有文件条目就 preventDefault 接管 → 文本条目被吞，用户贴的说明文字丢失。
// 修=对齐规格「剪贴板仅有文件时接管」：items 同时含 kind==="string" 条目（哪怕富文本是空壳，
// 编辑器都会为剪贴板补 text/plain 条目）→ 交还浏览器默认粘贴文本，文件条目放弃不注入。
elements.prompt.addEventListener("paste", (event) => {
  const items = event.clipboardData?.items;
  if (!items) return;
  let hasText = false;
  const pasted = [];
  for (const item of items) {
    if (item.kind === "string") { hasText = true; continue; }
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (file) pasted.push(file);
  }
  if (pasted.length && !hasText) {
    event.preventDefault();
    addFiles(pasted);
  }
});
elements.prompt.addEventListener("keydown", (event) => {
  // v3.40.0：@ 成员浮层打开时接管四键——↑↓ 导航 / Enter、Tab 选中（不误触发送）/ Esc 关闭
  if (atPopoverState.open && ["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(event.key)) {
    event.preventDefault();
    if (event.key === "ArrowDown") atPopoverState.index = (atPopoverState.index + 1) % atPopoverState.items.length;
    else if (event.key === "ArrowUp") atPopoverState.index = (atPopoverState.index - 1 + atPopoverState.items.length) % atPopoverState.items.length;
    else if (event.key === "Enter" || event.key === "Tab") { acceptAt(atPopoverState.items[atPopoverState.index] || null); return; }
    else closeAtPopover();
    paintAtActive();
    return;
  }
  if (event.key === "Enter" && !event.shiftKey) {
    // v3.59.0：页面上存在未作答 ask 卡且输入栏有草稿 → 第一次回车不发送，
    // 把草稿+焦点转移到该卡小输入栏（再按一次回车=小栏发送）——回答必经就近位
    const askCard = firstActiveAskCard();
    if (askCard && String(elements.prompt.value || "").trim()) {
      event.preventDefault();
      routeDraftToAskCard(askCard, String(elements.prompt.value || "").trim());
      return;
    }
    // v3.15.6：Enter 与点击发送按钮语义一致——本对话任务进行中不动作（停止走按钮/Esc），
    // 任务属于其他对话时进入 sendMessage 拿到明确提示（不再静默无反应）
    if (!activeId || streamingConversationId !== conversationId) {
      event.preventDefault();
      sendMessage();
    } else event.preventDefault();
  }
});
window.addEventListener("focus", () => requestAnimationFrame(() => focusPrompt()));
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") requestAnimationFrame(() => focusPrompt());
});
// v3.56.0 修复（用户令 bug2「偶尔在 AI 工作/输出时，无法动输入栏任何按钮」）：单聊流式渲染合帧。
// 实锤=旧版每条 delta 直写 DOM（textContent +=）+estimateTokens+updateTokenDisplay+滚动跟随——
// 长输出高频把主线程打满，输入栏点击/弹层开合间歇性点不动（群聊线 v3.35.6 已有 24ms 合帧
// enqueueGroupDelta，单聊漏同款管线）。修=同款形态：delta 只入缓冲，≤24ms 合帧一次 DOM 写
// （滚动跟随仅在缓冲时点判定贴底；后台轮照常积累不拉扯当前视图——v3.15.1 红线对偶保留）。
let singleDeltaTimer = null;
const singleDeltaBuffer = new Map(); // id → { text, scroll }
function enqueueSingleDelta(id, text) {
  const entry = singleDeltaBuffer.get(id) || { text: "", scroll: false };
  entry.text += String(text || "");
  if (streamingConversationId === conversationId && isNearBottom()) entry.scroll = true;
  singleDeltaBuffer.set(id, entry);
  if (singleDeltaTimer) return;
  singleDeltaTimer = setTimeout(() => {
    singleDeltaTimer = null;
    for (const [deltaId, buf] of singleDeltaBuffer.entries()) {
      singleDeltaBuffer.delete(deltaId);
      const answer = messages.get(deltaId);
      if (!answer) continue;
      // v3.56.1 修复（装机前自查 Bug#3）：跳过已落定气泡。合帧定时器可能恰落在「finalize 已
      // renderAssistant 覆写 innerHTML（可能渲染 markdown 卡片）但 generating 类尚未移除、
      // messages.delete 尚未执行」窗口——旧版此时 textContent += 会把覆写后的富内容打回纯文本
      // 并把迟到 delta 追加出尾部重复。气泡已非 generating（=已 settle）即视为终稿，残余缓冲弃置。
      if (!answer.classList.contains("generating")) continue;
      const content = answer.querySelector(".message-content");
      if (content) content.textContent += buf.text;
      if (buf.scroll) elements.messages.scrollTop = elements.messages.scrollHeight;
      // 实时估算流式 token（合帧批量同口径；仅当前显示的对话计账——后台任务不挪用当前对话的计量）
      if (streamingConversationId === conversationId) {
        streamingTokens += estimateTokens(buf.text);
        updateTokenDisplay();
      }
    }
  }, 24);
}
// v3.56.1 修复（装机前自查 Bug#3）：单聊合帧残余丢弃 + 差量 token 补账。finalize（cancelled/
// 正常/error）收口前调用：残余缓冲里的迟到 delta 一律弃置（主进程 result.text 为本轮全文，
// ≥ 已发 delta 之和，零内容损失），差量 token 与 flush 定时器同口径补进 streamingTokens。
function discardSingleDeltaResidue(id) {
  const buf = singleDeltaBuffer.get(id);
  if (buf?.text && streamingConversationId === conversationId) streamingTokens += estimateTokens(buf.text);
  singleDeltaBuffer.delete(id);
}
window.agentChatPro.onDelta(({ id, text }) => {
  // v3.35.6：群轮走专用通道（chat:group-delta → onGroupDelta；单聊 delta 合帧缓冲）
  if (groupTurnsLive.has(id)) return;
  if (messages.get(id)) enqueueSingleDelta(id, text);
});
window.agentChatPro.onChatEvent((event) => {
  // v3.42.0 修复①：群轮「启动即返」两事件（主进程编排层直发，均不挂任何气泡 id 判断链）——
  // group-turn-start：事件先到即建「正在思考」气泡+注册悬等（sendGroupMessage resolve 的快照建轮幂等）；幽灵轮出灰态缺席气泡
  // group-turn-settled：主进程全组终局收口信号（全部轮 promise 已 settle 后发）——finalize 兜底收口
  if (event.type === "group-turn-start") {
    ensureGroupTurnBubble({ ...(event.turn || {}), conversationId: event.conversationId || groupActiveConversationId });
    return;
  }
  if (event.type === "group-turn-settled") {
    const settleId = event.conversationId || String(event.id || "").replace(/^group-/, "");
    setTimeout(() => { checkGroupSendSettle(settleId); checkGroupSendSettle(groupActiveConversationId); }, 120);
    return;
  }
  const answer = messages.get(event.id);
  // v3.35.6 群轮分支：群轮的 connection/lifecycle 不再单聊状态条投影（多成员互踩红线①；
  // thinking/round/ask-user 走下方通用分支按 messages.get(id) 挂群轮气泡）。
  // v3.42.1：usage 从不透明名单移除——群轮真账照收（主进程 v3.42.1 起每轮轮末发累计真账）。
  const GROUP_OPAQUE_EVENTS = ["upload", "connection", "lifecycle"];
  if (groupTurnsLive.has(String(event?.id || ""))) {
    // v3.42.1 修复（用户实测：群聊 token 计数只有几千~2 万 ≈ 只有输出）：群轮真账实时上屏。
    // 主进程事件形态：{id: 群轮 requestId, type: "usage", subId?（子 Agent 派生轮）,
    //   usage: {inputTokens, outputTokens, totalTokens, cumulative: true, requests}, conversationId}。
    // 桶覆盖语义（cumulative 绝对值——多轮工具循环/子轮换脑重试每轮发累计值，不重复累计）；
    // 桶键带 subId 区分成员轮与子轮；合计 = Σ桶（所有 AI 加起来一条）。
    if (event.type === "usage") {
      const liveTurn = groupTurnsLive.get(String(event.id || ""));
      // 真账（cumulative）已到 → 估算止步（原始单轮账不算，估算仍先垫底到轮末真账覆盖）
      if (liveTurn && event.usage?.cumulative === true) liveTurn.usageSeen = true;
      const eventConversationId = String(event.conversationId || liveTurn?.conversationId || "");
      if (!eventConversationId || eventConversationId !== conversationId) return; // 红线：后台群轮账不挪用当前对话计数
      if (event.usage?.cumulative !== true) return; // 只吃累计真账（流中原始单轮账忽略）
      const realUsage = Number(event.usage.totalTokens ?? event.usage.total_tokens ?? 0) || 0;
      if (!realUsage) return;
      const usageKey = String(event.id) + (event.subId ? `:${event.subId}` : "");
      groupUsageLedger.set(usageKey, realUsage);
      updateTokenDisplay();
      return;
    }
    if (GROUP_OPAQUE_EVENTS.includes(event.type)) return;
    if (event.type === "group-agent-failed") {
      const live = groupTurnsLive.get(event.id);
      if (live) {
        live.item.classList.add("group-failed");
        const note = document.createElement("div");
        note.className = "draft-note";
        note.textContent = `@${live.name} 本轮失败：${event.error?.message || ""}`.slice(0, 200);
        live.item.prepend(note);
      }
      return;
    }
  }
  if (event.type === "upload") {
    setConnection(`正在上传 ${event.name} · ${Math.round(event.overall * 100)}%`, "");
  } else if (event.type === "connection") {
    // v3.15.0：进行中任务的文案标签用发起时的模式（切到别的对话/模式后不再错标）
    const modeLabel = activeId ? streamingConnectionMode : currentConnectionMode;
    const labels = modeLabel === "local"
      ? (currentLocalEngine === "atomcode"
        ? { "local-starting": "正在启动 AtomCode daemon…", connected: "AtomCode 正在处理…" }
        : currentLocalEngine === "custom"
        ? { "local-starting": "正在启动本机命令…", connected: "本机命令正在处理…" }
        : { "local-starting": "正在启动本机 Claude…", connected: "本机 Claude 正在处理…" })
      : modeLabel === "cloud"
      ? { connecting: "正在连接云端 AI…", connected: "云端 AI 正在处理…", stopping: "正在停止…" }
      : { connecting: "正在连接 NAS…", reconnecting: "连接中断，正在自动重连…", connected: "已连接，Claude 正在处理…", stopping: "Claude 已收到停止请求，正在结束当前操作…", stopped: "连接已被强制关闭，正在结束当前请求…" };
    setConnection(labels[event.status] || "正在处理…", event.status === "connected" ? "connected" : "");
  } else if (event.type === "tool" && answer) {
    // v3.24.6 开发面板：工具事件入账本（三模式共用通道），入账了才刷新面板 DOM
    if (devPanelAccount(event.tool)) renderDevPanel();
    renderTool(answer, event.tool);
    // v3.15.0 智能滚动：仅当用户停在底部附近才跟随
    if (isNearBottom()) elements.messages.scrollTop = elements.messages.scrollHeight;
  } else if (event.type === "round" && answer) {
    // v3.21.3 修复②：跨轮标记——主进程不再注入正文分隔线，这里画轻量轮次徽标
    // v3.24.9：续写提示徽标（主进程截断续写时带 mark 自定义文案）
    appendRoundMark(answer, event.round, event.mark);
  } else if (event.type === "thinking" && answer) {
    // v3.24.0 功能C：思考过程流式折叠块（云端 reasoning 流 + SSH/local claude 扩展思考透传共用通道）
    appendThinkingDelta(answer, event.text || "");
    // v3.37.0 群轮思考可视化：思考流到达 → 群气泡 note 保持/切回「正在思考…」（正文到达后被 enqueueGroupDelta 覆写）
    const live = groupTurnsLive.get(event.id);
    if (live && live.item.classList.contains("group-streaming")) {
      const note = live.item.querySelector(".draft-note");
      if (note && note.textContent !== `@${live.name} 正在思考…`) note.textContent = `@${live.name} 正在思考…`;
    }
  } else if (event.type === "ask-user" && answer) {
    // v3.24.0 功能B：AI 选择题提问悬等卡（云端 ask_user 工具；点选经 IPC 回传继续工具循环）
    renderCloudAskUserCard(answer, event);
    // v3.41.0：AI 提问悬等同样系统通知——用户切走时不能让轮在 480s 超时里白等一个选择
    reportTaskNotify({
      kind: "ask",
      id: streamingConversationId,
      title: (conversationCache.find((item) => item.id === streamingConversationId) || {}).title || conversationTitle,
      force: streamingConversationId !== conversationId,
      summary: event.question || event.text || ""
    });
  } else if (event.type === "usage") {
    // v3.15.1：后台任务的 usage 不挪用当前对话的 token 计量（切回该对话时按消息重算兜底）
    if (streamingConversationId !== conversationId) return;
    // v3.43.1：子 Agent 派生轮的子账事件（cumulative 但值为子轮独立累计的绝对值）——此处是单聊分支
    // （群轮分支在上方 groupTurnsLive 内已按 `requestId:subId` 桶收账），直接覆盖 confirmedTokens 会把
    // 主轮已累计的真账顶掉。主进程已把子账并进主轮累计器（v3.43.1 单聊并账）并随 emit 真账，
    // 故带 subId 的事件在单聊分支一律忽略，等主轮累计事件到达。
    if (event.subId) return;
    // 处理 usage 事件：用实际 token 数据替换估算值
    if (event.usage) {
      const usage = event.usage;
      // v3.21.3 修复①：轮末累计事件（主进程工具循环跨轮累计器）——服务商真实账目直接替换估算。
      // 财务口径 = Σ每轮(输入+输出)：每一轮请求都把全部上下文重算一次输入费用，input 必须计入。
      if (usage.cumulative === true) {
        const realTotal = Number(usage.totalTokens ?? usage.total_tokens ?? 0) || 0;
        if (realTotal) {
          streamingTokens = 0;
          confirmedTokens = realTotal;
          updateTokenDisplay();
        }
        return;
      }
      // 三种字段风格兼容（v3.12.1 修复：SSH/local 模式 protocol 已归一为驼峰，
      // 旧代码只读下划线 → 确认值恒 0；OpenAI 风格为 prompt_tokens/completion_tokens）
      const inputTokens = Number(usage.inputTokens ?? usage.input_tokens ?? usage.prompt_tokens ?? 0) || 0;
      const outputTokens = Number(usage.outputTokens ?? usage.output_tokens ?? usage.completion_tokens ?? 0) || 0;
      if (inputTokens || outputTokens) {
        // 把之前估算的流式 token 清零，用实际数据
        streamingTokens = 0;
        // ⚠️ 累计口径只记本轮真实输出：usage.input 是本轮请求的总输入（含全部历史上下文），
        //    全量累加会随轮数平方级膨胀；输入部分已由用户消息按估算入账
        confirmedTokens = outputTokens;
        updateTokenDisplay();
      }
    }
  }
});

// ── v3.35.6 群聊事件通道 ──
window.agentChatPro.onGroupDelta(({ id, text }) => {
  // 红线①：入缓冲合帧（enqueueGroupDelta 内部 ≤24ms 一次 DOM 写）
  enqueueGroupDelta(id, text);
});
window.agentChatPro.onSubagentEvent?.((payload) => {
  // 模块四：树状折叠行（└─ 子 Agent …）；单聊路（无父轮气泡在群登记时）忽略
  renderSubagentTreeLine(payload);
});
window.agentChatPro.onTaskTreeEvent?.((payload) => {
  // v3.60.0 任务树三态面板：快照全推全量重渲染（专用通道 chat:task-tree-event）
  renderTaskTreePanel(payload);
});
// 桥被强制关闭（SSH 断开 / runner 进程被杀）：状态条降级为错误态并清除等待 UI
window.agentChatPro.onBridgeForceClosed?.((detail) => {
  setConnection(`连接已被强制关闭${detail?.reason === "runner-stopped" ? "（Agent 已停止）" : ""}。`, "error");
  if (activeId) forceClearActiveState("连接已被强制关闭");
});

// ── 上下文进度条事件（v3.10.0）：model / usage / compact 三类 ──
window.agentChatPro.onContextEvent?.((event) => {
  if (!event) return;
  // v3.15.1：后台任务的上下文事件不挪用当前对话的进度条（切回该对话时按记录回填兜底）
  if (activeId && streamingConversationId !== conversationId) return;
  if (event.type === "model") {
    contextLimit = Number(event.contextLimit) || 0;
    renderContextBar();
  } else if (event.type === "usage") {
    if (event.contextTokens) contextTokens = Number(event.contextTokens);
    renderContextBar();
  } else if (event.type === "compact") {
    handleCompactEvent(event);
  } else if (event.type === "compact-runner") {
    // 压缩执行器状态（connecting/connected/finished）：仅提示
    if (event.status === "connected") setConnection("正在压缩上下文…", "");
  }
});

function handleCompactEvent(event) {
  const button = document.querySelector("#context-compact");
  if (event.phase === "started") {
    compactingNow = true;
    compactPromptSettled = false; // v3.47.0 Bug①：新一轮压缩开始，终态幂等挡重置
    if (button) {
      button.disabled = true;
      button.classList.add("compacting");
      setButtonIconLabel(button, "scissors", "压缩中…", 13); // v3.56.0（UI②）
    }
    // v3.56.0 文案通用化：云端走摘要压缩（无 /compact），SSH/本机才是 CLI 命令——不再写死 /compact
    setConnection("正在压缩上下文…", "");
  } else if (event.phase === "boundary") {
    // 压缩边界：用 postTokens 覆盖上下文占用
    if (Number(event.postTokens) > 0) contextTokens = Number(event.postTokens);
    renderContextBar();
  } else if (event.phase === "finished") {
    // v3.47.0 Bug①：终态幂等——同一轮压缩首条 finished 定案，后续翻案事件（收尾 catch 线等）
    // 一律不覆盖已弹文案；按钮态照常复位。
    const settled = compactPromptSettled;
    compactPromptSettled = true;
    compactingNow = false;
    if (button) {
      button.disabled = false;
      button.classList.remove("compacting");
      setButtonIconLabel(button, "scissors", "压缩", 13); // v3.56.0（UI②）
    }
    if (settled) return; // 已有终态文案在牌上——重复 finished/翻案事件不得覆盖
    if (event.success === true) {
      const post = event.postTokens ? `，当前 ${formatCompactNumber(event.postTokens)} tokens` : "";
      setConnection(`上下文压缩完成${post} · 会话已保留`, "connected");
    } else if (event.success === false) {
      setConnection(`上下文压缩失败${event.error ? `：${event.error}` : ""}`, "error");
    }
  }
}

// ── 信号灯带（移植自 Agent Orbit 0.9.6）：16 盏状态灯 + 维修灯位 ──
const SIGNAL_LIGHT_COUNT = 16;

function createSignalLightStripDom() {
  const titlebar = document.querySelector(".titlebar");
  const menu = titlebar?.querySelector(".app-menu");
  if (!titlebar || !menu || document.querySelector("#signal-light-strip")) return;
  const strip = document.createElement("div");
  strip.id = "signal-light-strip";
  strip.className = "signal-light-strip";
  strip.setAttribute("role", "status");
  strip.setAttribute("aria-label", "信号灯带：等待下一轮信号");
  strip.title = "信号灯带：等待下一轮信号";
  for (let index = 1; index <= SIGNAL_LIGHT_COUNT; index += 1) {
    const light = document.createElement("span");
    light.className = "signal-light is-idle";
    light.dataset.position = String(index);
    strip.append(light);
  }
  titlebar.insertBefore(strip, menu);
}

function renderSignalLights(payload) {
  const states = Array.isArray(payload?.lights) ? payload.lights : [];
  document.querySelectorAll("#signal-light-strip .signal-light").forEach((light, index) => {
    const item = states[index] || { state: "idle", label: "等待信号" };
    light.className = `signal-light is-${item.state}`;
    light.title = item.label;
  });
}

createSignalLightStripDom();
window.agentChatPro.onSignalLights?.((payload) => renderSignalLights(payload));
window.agentChatPro.getSignalLights?.().then((payload) => renderSignalLights(payload)).catch(() => {});

// 设置开关即时生效：保存设置后按返回值切换灯带可见性
function applySignalLightsVisibility(showSignalLights) {
  document.body.classList.toggle("signal-lights-hidden", showSignalLights === false);
}

function closeAppMenus(except) {
  document.querySelectorAll(".menu-group.open").forEach((group) => {
    if (group !== except) group.classList.remove("open");
  });
}

document.querySelectorAll(".menu-trigger").forEach((trigger) => {
  trigger.addEventListener("click", (event) => {
    event.stopPropagation();
    const group = trigger.closest(".menu-group");
    const opening = !group.classList.contains("open");
    closeAppMenus(group);
    group.classList.toggle("open", opening);
  });
});
document.querySelectorAll("[data-window-action]").forEach((button) => {
  button.addEventListener("click", async () => {
    closeAppMenus();
    // 「关于」走设置中心的关于页（v3.12.2），其余窗口动作照旧发 main
    if (button.dataset.windowAction === "about") {
      populateSettings(await window.agentChatPro.loadSettings());
      switchSettingsTab("about");
      elements.dialog.showModal();
      return;
    }
    await window.agentChatPro.windowAction(button.dataset.windowAction);
  });
});
document.querySelectorAll("[data-app-action]").forEach((button) => {
  button.addEventListener("click", async () => {
    closeAppMenus();
    await runAppAction(button.dataset.appAction);
  });
});
document.addEventListener("click", () => closeAppMenus());
document.querySelector(".titlebar").addEventListener("dblclick", (event) => {
  if (!event.target.closest("button, nav")) window.agentChatPro.windowAction("toggle-maximize");
});
document.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "n") {
    event.preventDefault();
    runAppAction("new-chat");
  }
  if (event.key === "Escape") {
    closeAppMenus();
    // v3.15.6：Esc 只停止当前正在查看对话的任务——任务属于其他对话时不误停
    if (activeId && streamingConversationId === conversationId) {
      event.preventDefault();
      stopActiveMessage();
    }
  }
});

function setMaximized(maximized) {
  document.body.classList.toggle("maximized", Boolean(maximized));
  const button = document.querySelector("#maximize-window");
  button.classList.toggle("is-restoring", Boolean(maximized));
  button.title = maximized ? "还原" : "最大化";
  button.setAttribute("aria-label", maximized ? "还原" : "最大化");
}

// v3.47.0 Bug②全屏态同步：body 挂 fullscreen 标记（视觉装饰可用）+ 查看菜单里的全屏按钮文字随态切换
function setFullscreen(on) {
  document.body.classList.toggle("fullscreen", Boolean(on));
  const button = document.querySelector('button[data-window-action="fullscreen"]');
  if (button) {
    button.textContent = on ? "退出全屏" : "全屏";
    button.title = on ? "退出全屏（返回窗口模式）" : "切换到全屏";
  }
}

window.agentChatPro.onWindowMaximized(setMaximized);
window.agentChatPro.onWindowFullscreen?.(setFullscreen);
window.agentChatPro.onWindowFocus(() => {
  const prompt = document.getElementById("prompt");
  if (prompt && !window.getSelection().toString()) prompt.focus();
});

// ── v3.41.0 任务完成系统通知：点击通知回跳——切回对应会话＋输入框聚焦，直接打字续聊 ──
if (window.agentChatPro.onTaskNotificationActivated) {
  window.agentChatPro.onTaskNotificationActivated(async (data) => {
    const targetId = String((data && data.conversationId) || "");
    if (targetId && targetId !== conversationId) {
      try { await loadConversation(targetId); } catch { /* 回跳失败不炸（会话可能已被删除） */ }
    }
    requestAnimationFrame(() => focusPrompt());
  });
}

// ── 模式选择器 ──────────────────────────────────

let currentModeId = "regular";
let modeDropdownOpen = false;

// v3.49.0 任务#5：侧边栏模式选择块已删（HTML 留注释），以下函数保留骨架+null 守卫空转——
// 模式编辑/导入/导出三入口迁移到思考面板 think-modes 行（manage chips）。

function closeModeDropdown() {
  modeDropdownOpen = false;
  const dropdown = document.querySelector("#mode-dropdown");
  if (dropdown) dropdown.hidden = true;
}

// v3.49.2（用户令）：侧栏列表已删+编辑/导入/导出整链移除——本函数仅剩缓存刷新职责
// （_cachedModes 供思考面板内置 chips/workModeId 切换链用；listModes 通道保留）
async function refreshModeSelector() {
  try {
    window._cachedModes = await window.agentChatPro.listModes();
  } catch (error) { console.error("Failed to load modes:", error); }
}

function updateModeDisplay(mode) {
  // v3.49.0：侧栏三件（icon/name/trigger 标题）随块删除——守卫空转（composer 图标与 badge 渲染权不变）
  const iconEl = document.querySelector("#mode-icon");
  if (iconEl) iconEl.textContent = mode.icon;
  const nameEl = document.querySelector("#mode-name");
  if (nameEl) nameEl.textContent = mode.name;
  const triggerEl = document.querySelector("#mode-trigger");
  if (triggerEl) triggerEl.title = `${mode.name}：${mode.description}`;
  setToolModeAppearance(mode.skipPermissions);
  // v3.24.0 修复退役：composerModeTrigger（工作模式快捷按钮）已随 v3.54.3 整块拆除，
  // 图标/胶囊文字/配色覆写随 HTML 下线——图标渲染权唯一保留在上方 iconEl/nameEl（头部徽标）。
  // v3.54.1（用户令）：权限 trigger 文案固定「🛡 权限」（index.html 静态）不再随模式覆写图标与
  // 模式名——v3.54.0 的 textContent=mode.icon/dataset.label=mode.name 使其与 composerModeTrigger
  // 「⚡ 完全权限」撞成同款双胞胎（真机截图吐槽实锤）；档位配色 automatic/safe 保留作状态暗示。
  const permTriggerEl = document.querySelector("#composer-permission-trigger");
  if (permTriggerEl) {
    permTriggerEl.title = `${mode.name}：${mode.description}`;
    permTriggerEl.className = `composer-permission-trigger ${mode.skipPermissions ? "automatic" : "safe"}`;
  }
  // 同步更新聊天区模式 badge（v3.49.0 任务#6：badge 元素已随头部文案删除——守卫空转）
  const badge = document.querySelector("#chat-mode-badge");
  if (badge) {
    badge.textContent = `${mode.icon} ${mode.name}`;
    badge.title = `${mode.name}：${mode.description}`;
  }
  // v3.54.2 思考程度常显按钮：模式/连接变化触发面（启动/ populateSettings）同步真实模型-挡位文案。
  requestThinkButtonSync();
}

// v3.49.2（用户令）：模式管理三功能（编辑/导入/导出）整链移除——原侧栏 #mode-import/#mode-export
// 绑定体（v3.49.0 迁思考面板 manage chips）、#mode-edit-dialog 编辑弹窗全链（const 区/openModeEditDialog/
// updatePermissionLabels/系统提示词预览/save/delete/绑定）全部删除；主进程 modes:create/update/delete/
// export/import 五通道与 mode-manager 五函数同步下线。模式切换仅剩思考面板三内置 chips 唯一入口。

// v3.49.0 任务#5：#mode-trigger/#mode-edit 顶层绑定删除（元素已不存在，绑定会 TypeError 白屏）；
// 点外关闭监听保留（closest 空转安全——旧下拉 DOM 删除后恒判 true，closeModeDropdown 空转无害）
document.addEventListener("click", (event) => {
  if (!event.target.closest(".mode-selector")) closeModeDropdown();
});

/* ── v3.54.0 权限菜单（GPT 式三选项浮层，用户令 2026-12-19）────────────────────
   AI 执行命令应如何核准？要求核准=按需审批(eco) / 代我核准=高危审批(regular) / 完全存取权=完全权限(automatic)。
   菜单序=严→宽（GPT 图1 形态）；选中项橙勾；底部=审批记忆一览+清空。
   选「完全存取权」且当前思考挡位最高 → 图2 式警告弹窗（permission-warning-dialog）确认才落档。 */

let permissionPopupOpen = false;
const permissionPopupPress = { inside: false };
const PERMISSION_MENU_TEXT = {
  eco: { name: "要求核准", desc: "执行任何命令前都会先询问" },
  regular: { name: "代我核准", desc: "仅对检测为可能高危的操作要求核准（永久删除 / 高危指令 / 修改系统文件）" },
  automatic: { name: "完全存取权", desc: "可不受限制地执行命令、访问互联网和电脑上的任何文件" }
};

// 「思考程度最高」判定：单聊=主滑条处于最高挡；群聊=任一成员滑条最高（宁弹勿漏）
function isThinkingAtTopLevel() {
  const slider = document.querySelector("#think-slider");
  if (slider && !slider.disabled && slider.max !== "0" && Number(slider.value) === Number(slider.max)) return true;
  const groupRows = document.querySelectorAll("#think-group-rows input[type=range]");
  for (const member of groupRows || []) {
    if (!member.disabled && member.max !== "0" && Number(member.value) === Number(member.max)) return true;
  }
  return false;
}

function showPermissionWarningDialog() {
  return new Promise((resolve) => {
    const dialog = document.querySelector("#permission-warning-dialog");
    if (!dialog || !dialog.showModal) { resolve(false); return; }
    const cancel = dialog.querySelector("#pw-cancel");
    const confirm = dialog.querySelector("#pw-confirm");
    const done = (value) => {
      try { dialog.close(); } catch { /* dialog 已关 */ }
      cancel?.removeEventListener("click", onCancel);
      confirm?.removeEventListener("click", onConfirm);
      dialog.removeEventListener("cancel", onCancelEvent);
      resolve(value);
    };
    const onCancel = () => done(false);
    const onConfirm = () => done(true);
    const onCancelEvent = (event) => { event.preventDefault(); done(false); };
    cancel?.addEventListener("click", onCancel);
    confirm?.addEventListener("click", onConfirm);
    dialog.addEventListener("cancel", onCancelEvent); // Esc=取消
    try { dialog.showModal(); } catch { resolve(false); }
  });
}

// v3.56.0 修复（用户令 bug3「只检测'思考拉满后调权限'不检测'先完全权限再思考拉满'」）：
// 警告补检反向顺序——旧版唯一检测点在 applyWorkModeChoice（先拉满再切完全权限才弹），
// 「先切完全权限→再拖思考拉满」直接落档零警告。补检=单聊两处滑条落档 handler
// （cloud/SSH）在「最高挡 + 当前完全权限」时弹同一 permission-warning-dialog；
// 确认=照常落档，取消=滑条回弹 change 前挡位（轨道/顶行/常显按钮同步还原）。
// 群聊逐成员滑条无工作模式联动语义，不加检（群发带 workModeId 走群发忙闸另有收口）。
const isAutomaticWorkMode = () => String(currentModeId || "") === "automatic";
const confirmThinkingAtTop = async (levels, idx, prevIdx, revert) => {
  if (levels.length && idx === levels.length - 1 && isAutomaticWorkMode()) {
    const confirmed = await showPermissionWarningDialog();
    if (confirmed) return true;
    if (typeof revert === "function") revert(Math.min(Math.max(Number(prevIdx) || 0, 0), levels.length - 1));
    return false;
  }
  return true;
};

async function applyWorkModeChoice(mode) {
  // v3.54.0（用户令）：「思考程度最高+完全权限」组合 → 图2 式警告弹窗，确认才落档
  if (mode.id === "automatic" && isThinkingAtTopLevel()) {
    const confirmed = await showPermissionWarningDialog();
    if (!confirmed) return;
  }
  currentModeId = mode.id;
  const resolved = (window._cachedModes || []).find((m) => m.id === mode.id) || mode;
  updateModeDisplay(resolved);
  await refreshModeSelector();
  try {
    const settings = await window.agentChatPro.saveSettings({ ...(await window.agentChatPro.loadSettings()), workModeId: mode.id });
    populateSettings(settings);
  } catch (error) { setConnection("模式切换失败：" + error.message, "error"); }
  await refreshComposerModePopup();
}

async function renderPermissionMenu() {
  const list = document.querySelector("#permission-list");
  const foot = document.querySelector("#permission-memory-foot");
  if (!list) return;
  list.innerHTML = "";
  let modes = window._cachedModes;
  if (!Array.isArray(modes) || !modes.length) {
    try { modes = await window.agentChatPro.listModes(); window._cachedModes = modes; } catch { modes = []; }
  }
  const builtins = (Array.isArray(modes) ? modes : []).filter((m) => m.isBuiltIn);
  // GPT 菜单序：严→宽（要求核准=eco / 代我核准=regular / 完全存取权=automatic）
  const order = { eco: 0, regular: 1, automatic: 2 };
  const shown = builtins.slice().sort((a, b) => ((order[a.id] ?? 9) - (order[b.id] ?? 9)));
  const currentId = currentModeId || "regular";
  for (const mode of shown) {
    const text = PERMISSION_MENU_TEXT[mode.id] || { name: mode.name, desc: mode.description || "" };
    const row = document.createElement("button");
    row.type = "button";
    row.className = `permission-option${mode.id === currentId ? " active" : ""}`;
    row.innerHTML = `<span class="permission-option-name"></span><span class="permission-option-desc"></span><span class="permission-check">✔</span>`;
    row.querySelector(".permission-option-name").textContent = text.name;
    row.querySelector(".permission-option-desc").textContent = text.desc;
    row.addEventListener("click", async () => {
      closePermissionPopup();
      await applyWorkModeChoice(mode);
    });
    list.append(row);
  }
  // 底部：审批记忆一览+清空（清空后所有命令重新审批）
  if (foot) {
    foot.innerHTML = "";
    try {
      const mem = await window.agentChatPro.listToolApprovalMemory();
      const categoryNames = { delete: "永久删除", system: "系统修改", dangerous: "高危指令" };
      const line = document.createElement("div");
      line.className = "permission-memory-line";
      line.textContent = `已放行记忆：${mem.commands || 0} 条命令 · ${(mem.categories || []).map((c) => categoryNames[c] || c).join("/") || "无"}`;
      line.title = mem.items && mem.items.length ? `最近放行：\n${mem.items.slice(-5).join("\n")}` : "";
      const clearBtn = document.createElement("button");
      clearBtn.type = "button";
      clearBtn.className = "permission-memory-clear";
      clearBtn.textContent = "清空";
      clearBtn.title = "清除全部审批记忆（之后所有命令重新审批）";
      clearBtn.addEventListener("click", async () => {
        clearBtn.disabled = true;
        try {
          await window.agentChatPro.clearToolApprovalMemory();
          setConnection("审批记忆已清空，之后所有命令将重新审批", "connected");
        } catch (error) { setConnection("审批记忆清空失败：" + error.message, "error"); }
        clearBtn.disabled = false;
        await renderPermissionMenu();
      });
      foot.append(line, clearBtn);
    } catch { /* 通道异常静默（桥版兼容） */ }
  }
}

function closePermissionPopup() {
  permissionPopupOpen = false;
  const popup = document.querySelector("#permission-popup");
  if (popup) popup.hidden = true;
}

const permTrigger = document.querySelector("#composer-permission-trigger");
if (permTrigger) {
  permTrigger.addEventListener("click", async (event) => {
    event.stopPropagation();
    permissionPopupOpen = !permissionPopupOpen;
    const popup = document.querySelector("#permission-popup");
    if (permissionPopupOpen) {
      // v3.54.5 互斥补全：开权限关模式/思考/技能（原先三弹层体系漏权限位，双向可双开）
      if (composerModePopupOpen) { composerModePopupOpen = false; if (elements.composerModePopup) elements.composerModePopup.hidden = true; }
      if (thinkLevelPopupOpen) { thinkLevelPopupOpen = false; const tp = document.querySelector("#think-level-popup"); if (tp) tp.hidden = true; }
      closeSkillPopup(); // v3.54.5 互斥补全
      await renderPermissionMenu();
    }
    if (popup) popup.hidden = !permissionPopupOpen;
  });
}
document.addEventListener("pointerdown", (event) => {
  permissionPopupPress.inside = Boolean(event.target?.closest?.("#permission-selector"));
});
document.addEventListener("click", (event) => {
  if (permissionPopupOpen && !permissionPopupPress.inside && !event.target.closest("#permission-selector")) closePermissionPopup();
});

/* ── v3.54.0 工具审批嵌卡（审批执行层交互端，用户令 2026-12-19）────────────────
   主进程 cloudApprovalGate 前台（isFocused && !isMinimized）时经 IPC 推送：
   卡片=「你允许 AI 要执行以下命令吗？」+命令+危险标签+选项（三类记忆文案按需出现）。
   ↑↓ 键或 W,S 键移动高亮、Enter 确认、Esc=拒绝；鼠标可直接点选。
   最小化/失焦时主进程走 dialog 弹窗兜底（本卡不出现）；2 分钟无应答主进程超时拒并推送关卡。 */

const approvalQueue = []; // 待审队列（并发审批顺序显示）
let approvalCurrent = null;
let approvalHighlight = 0;

function hideApprovalCard() {
  approvalCurrent = null;
  const card = document.querySelector("#approval-card");
  if (card) card.hidden = true;
  document.removeEventListener("keydown", approvalKeysHandler);
}

function showNextApproval() {
  const card = document.querySelector("#approval-card");
  if (!card) { approvalQueue.length = 0; return; }
  const next = approvalQueue.shift();
  if (!next) { hideApprovalCard(); return; }
  approvalCurrent = next;
  approvalHighlight = 0;
  card.querySelector("#approval-command").textContent = next.command;
  const riskEl = card.querySelector("#approval-risk");
  riskEl.hidden = !next.riskLabel;
  riskEl.textContent = next.riskLabel ? `（${next.riskLabel}）` : "";
  const optionsEl = card.querySelector("#approval-options");
  optionsEl.innerHTML = "";
  next.options.forEach((option, index) => {
    const row = document.createElement("button");
    row.type = "button";
    row.className = `approval-option${index === 0 ? " highlighted" : ""}${option.scope === "deny" ? " deny" : ""}`;
    row.textContent = option.label;
    row.addEventListener("click", () => answerApproval(option));
    optionsEl.append(row);
  });
  card.hidden = false;
  document.addEventListener("keydown", approvalKeysHandler);
}

function answerApproval(option) {
  if (!approvalCurrent || !option) return;
  const id = approvalCurrent.id;
  hideApprovalCard();
  try { window.agentChatPro.answerToolApproval({ id, choice: { scope: option.scope } }).catch(() => {}); } catch { /* 桥版兼容 */ }
  showNextApproval();
}

const approvalKeysHandler = (event) => {
  if (!approvalCurrent) return;
  const tag = (event.target && event.target.tagName) || "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "BUTTON") return; // 输入框打字/按钮焦点不被审批键抢（焦点在按钮时 Enter 走原生激活，防同击键双答）
  const key = event.key;
  const count = (approvalCurrent.options || []).length;
  if (key === "ArrowUp" || key === "w" || key === "W") {
    event.preventDefault();
    approvalHighlight = (approvalHighlight - 1 + count) % count;
  } else if (key === "ArrowDown" || key === "s" || key === "S") {
    event.preventDefault();
    approvalHighlight = (approvalHighlight + 1) % count;
  } else if (key === "Enter") {
    event.preventDefault();
    answerApproval(approvalCurrent.options[approvalHighlight] || { scope: "none" });
    return;
  } else if (key === "Escape") {
    event.preventDefault();
    answerApproval({ scope: "deny" });
    return;
  } else {
    return;
  }
  const rows = document.querySelectorAll("#approval-options .approval-option");
  rows.forEach((el, i) => el.classList.toggle("highlighted", i === approvalHighlight));
};

try {
  window.agentChatPro.onToolApprovalShow((payload) => {
    approvalQueue.push(payload || {});
    if (!approvalCurrent) showNextApproval();
  });
  window.agentChatPro.onToolApprovalClose(({ id } = {}) => {
    if (approvalCurrent && approvalCurrent.id === id) hideApprovalCard();
    const idx = approvalQueue.findIndex((p) => p && p.id === id);
    if (idx >= 0) approvalQueue.splice(idx, 1);
  });
} catch { /* 桥版兼容：通道缺失时不炸渲染层 */ }

// ── 网络配置 UI ─────────────────────────────────

function updateNetworkModeUI() {
  const mode = document.querySelector("#network-type").value;
  const isExternal = mode === "external";
  document.querySelector("#mode-internal").classList.toggle("active", !isExternal);
  document.querySelector("#mode-external").classList.toggle("active", isExternal);
  document.querySelector("#external-fields").hidden = !isExternal;
  updateExternalMethodUI();
}

function updateExternalMethodUI() {
  const method = document.querySelector("#external-method").value;
  document.querySelector("#frp-config").hidden = method !== "frp";
  document.querySelector("#derp-config").hidden = method !== "derp";
  document.querySelector("#p2p-config").hidden = method !== "p2p";
  document.querySelector("#n2n-config").hidden = method !== "n2n";
  // FRP 参数在 auto 或 frp 时显示
  if (method === "auto") {
    document.querySelector("#frp-config").hidden = false;
    document.querySelector("#derp-config").hidden = false;
  }
}

function populateNetworkSettings(settings) {
  document.querySelector("#network-type").value = settings.networkType || "internal";
  document.querySelector("#external-method").value = settings.externalMethod || "auto";
  if (settings.frp) {
    document.querySelector("#frp-server-addr").value = settings.frp.serverAddr || "";
    document.querySelector("#frp-server-port").value = settings.frp.serverPort || 7000;
    document.querySelector("#frp-local-port").value = settings.frp.localPort || 22;
    document.querySelector("#frp-remote-port").value = settings.frp.remotePort || 6000;
    document.querySelector("#frp-token").value = "";
    document.querySelector("#frp-token").placeholder = settings.frp.hasToken ? "已安全保存；留空不修改" : "可选";
  }
  if (settings.derp) {
    document.querySelector("#derp-relay-addr").value = settings.derp.relayAddr || "";
    document.querySelector("#derp-relay-port").value = settings.derp.relayPort || 3478;
    document.querySelector("#derp-auth-key").value = "";
    document.querySelector("#derp-auth-key").placeholder = settings.derp.hasAuthKey ? "已安全保存；留空不修改" : "可选";
  }
  if (settings.p2p) {
    document.querySelector("#p2p-stun-addr").value = settings.p2p.stunAddr || "stun.l.google.com";
    document.querySelector("#p2p-stun-port").value = settings.p2p.stunPort || 19302;
  }
  if (settings.n2n) {
    document.querySelector("#n2n-supernode-addr").value = settings.n2n.supernodeAddr || "";
    document.querySelector("#n2n-supernode-port").value = settings.n2n.supernodePort || 7777;
    document.querySelector("#n2n-community").value = "";
    document.querySelector("#n2n-community").placeholder = settings.n2n.hasCommunity ? "已安全保存；留空不修改" : "社区标识";
    document.querySelector("#n2n-key").value = "";
    document.querySelector("#n2n-key").placeholder = settings.n2n.hasKey ? "已安全保存；留空不修改" : "可选";
  }
  if (settings.hasAccessPassword) {
    document.querySelector("#access-password").placeholder = "已安全保存；留空不修改";
  }
  updateNetworkModeUI();
}

function networkSettingsFromForm() {
  return {
    frp: {
      serverAddr: document.querySelector("#frp-server-addr").value,
      serverPort: Number(document.querySelector("#frp-server-port").value) || 7000,
      localPort: Number(document.querySelector("#frp-local-port").value) || 22,
      remotePort: Number(document.querySelector("#frp-remote-port").value) || 6000,
      token: document.querySelector("#frp-token").value
    },
    derp: {
      relayAddr: document.querySelector("#derp-relay-addr").value,
      relayPort: Number(document.querySelector("#derp-relay-port").value) || 3478,
      authKey: document.querySelector("#derp-auth-key").value
    },
    p2p: {
      stunAddr: document.querySelector("#p2p-stun-addr").value,
      stunPort: Number(document.querySelector("#p2p-stun-port").value) || 19302
    },
    n2n: {
      supernodeAddr: document.querySelector("#n2n-supernode-addr").value,
      supernodePort: Number(document.querySelector("#n2n-supernode-port").value) || 7777,
      community: document.querySelector("#n2n-community").value,
      key: document.querySelector("#n2n-key").value
    },
    accessPassword: document.querySelector("#access-password").value
  };
}

document.querySelectorAll("[data-network-mode]").forEach((button) => {
  button.addEventListener("click", () => {
    document.querySelector("#network-type").value = button.dataset.networkMode;
    updateNetworkModeUI();
  });
});

document.querySelector("#external-method").addEventListener("change", updateExternalMethodUI);

document.querySelector("#toggle-access-password").addEventListener("click", () => {
  const input = document.querySelector("#access-password");
  const visible = input.type === "text";
  input.type = visible ? "password" : "text";
  document.querySelector("#toggle-access-password").textContent = visible ? "显示" : "隐藏";
  input.focus();
});

// ── v3.23.0：N2N 体检 + 一键部署（检测哪坏、缺哪补哪、日志上屏） ──

const N2N_DOCTOR_LEVEL_MARKS = { ok: "✓", warn: "△", fail: "✗", skip: "—" };

function n2nDoctorItemNode(item) {
  const row = document.createElement("div");
  row.className = `n2n-check n2n-check-${item.level}`;
  const mark = document.createElement("span");
  mark.className = "n2n-check-mark";
  mark.textContent = N2N_DOCTOR_LEVEL_MARKS[item.level] || "·";
  const body = document.createElement("div");
  body.className = "n2n-check-body";
  const title = document.createElement("strong");
  title.textContent = item.title;
  const detail = document.createElement("small");
  detail.textContent = item.detail;
  body.appendChild(title);
  body.appendChild(detail);
  if (item.hint) {
    const hint = document.createElement("small");
    hint.className = "n2n-hint";
    hint.textContent = item.hint;
    body.appendChild(hint);
  }
  row.appendChild(mark);
  row.appendChild(body);
  return row;
}

function appendN2nDeployLine(line) {
  const box = document.querySelector("#n2n-deploy-log");
  if (!box) return;
  box.hidden = false;
  box.textContent += line + "\n";
  box.scrollTop = box.scrollHeight;
}

// N2N 表单当前值 → 体检/部署 payload（地址为空时不带，远端回落默认入口）
function collectN2nFormPayload() {
  const addrInput = document.querySelector("#n2n-supernode-addr");
  const portInput = document.querySelector("#n2n-supernode-port");
  return {
    n2n: {
      supernodeAddr: addrInput ? addrInput.value.trim() : "",
      supernodePort: Number(portInput && portInput.value) || 7777
    }
  };
}

let n2nDoctorRunning = false;
let n2nDeployRunning = false;

document.querySelector("#n2n-doctor-run")?.addEventListener("click", async () => {
  if (n2nDoctorRunning || n2nDeployRunning) return;
  const button = document.querySelector("#n2n-doctor-run");
  const box = document.querySelector("#n2n-doctor-result");
  n2nDoctorRunning = true;
  button.disabled = true;
  button.textContent = "⏳ 体检中…";
  box.hidden = false;
  box.textContent = "";
  const status = document.createElement("div");
  status.className = "n2n-doctor-status";
  status.textContent = "正在体检（最多约 15 秒）…";
  box.appendChild(status);
  try {
    const result = await window.agentChatPro.runN2nDoctor(collectN2nFormPayload());
    status.remove();
    const verdict = document.createElement("div");
    verdict.className = result.ok ? "n2n-verdict n2n-verdict-ok" : "n2n-verdict n2n-verdict-fail";
    verdict.textContent = result.ok ? `✅ ${result.nextAction}` : `⚠️ ${result.nextAction}`;
    box.appendChild(verdict);
  } catch (error) {
    status.textContent = `体检失败：${error.message}`;
  } finally {
    n2nDoctorRunning = false;
    button.disabled = false;
    button.textContent = "🔍 N2N 体检";
  }
});

document.querySelector("#n2n-deploy-run")?.addEventListener("click", async () => {
  if (n2nDoctorRunning || n2nDeployRunning) return;
  const button = document.querySelector("#n2n-deploy-run");
  n2nDeployRunning = true;
  button.disabled = true;
  button.textContent = "⏳ 部署中…";
  const logBox = document.querySelector("#n2n-deploy-log");
  logBox.hidden = false;
  logBox.textContent = "";
  try {
    const payload = collectN2nFormPayload();
    const result = await window.agentChatPro.runN2nDeploy(payload);
    if (result.canceled) {
      appendN2nDeployLine("── 已取消部署 ──");
    } else if (result.ok) {
      appendN2nDeployLine("✅ 部署完成——无需重启，可直接连接。");
    } else {
      appendN2nDeployLine("⚠️ 部署未完全成功——按上方日志处理后再试。");
    }
    if (Array.isArray(result.summary)) result.summary.forEach((line) => appendN2nDeployLine("· " + line));
  } catch (error) {
    appendN2nDeployLine(`✗ 部署失败：${error.message}`);
  } finally {
    n2nDeployRunning = false;
    button.disabled = false;
    setButtonIconLabel(button, "bolt", "一键部署"); // v3.56.0（UI②）
  }
});

// 体检逐项实时上屏（顶层注册一次，点击触发期间推送逐项插入）
window.agentChatPro?.onN2nDoctorItem?.((item) => {
  const box = document.querySelector("#n2n-doctor-result");
  if (!box) return;
  box.hidden = false;
  const status = box.querySelector(".n2n-doctor-status");
  if (status) status.remove();
  box.appendChild(n2nDoctorItemNode(item));
});

// 部署逐行实时上屏
window.agentChatPro?.onN2nDeployLine?.((line) => {
  appendN2nDeployLine(String(line ?? ""));
});

// ── 网络状态更新 ──────────────────────────────────

function updateNetworkStatus(status) {
  const modeLabel = document.querySelector("#network-mode-label");
  const latencyLabel = document.querySelector("#network-latency-label");
  const networkInfo = document.querySelector("#network-info");

  const modeLabels = {
    "ssh-direct": "内网直连",
    "p2p-nat": "P2P 打洞",
    "derp-relay": "DERP 中继",
    "frp-tunnel": "FRP 穿透",
    "n2n-mesh": "N2N 虚拟局域网"
  };

  if (status.state === "connected" || status.state === "degraded") {
    networkInfo.hidden = false;
    modeLabel.textContent = modeLabels[status.type] || status.mode || "已连接";
    if (status.latencyMs !== null) {
      latencyLabel.textContent = `${status.latencyMs}ms`;
      latencyLabel.className = status.latencyMs < 50 ? "quality-excellent" : status.latencyMs < 150 ? "quality-good" : status.latencyMs < 300 ? "quality-fair" : "quality-poor";
    } else {
      latencyLabel.textContent = "";
      latencyLabel.className = "";
    }
    // 连接成功时更新连接状态指示器
    setConnection(`${modeLabels[status.type] || "外网"}已连接`, "connected");
  } else if (status.state === "reconnecting" || status.state === "probing") {
    networkInfo.hidden = false;
    modeLabel.textContent = status.state === "reconnecting" ? "重连中…" : "连接中…";
    latencyLabel.textContent = "";
    setConnection(status.detail || "正在建立外网连接…", "");
  } else if (status.state === "failed") {
    networkInfo.hidden = false;
    modeLabel.textContent = "连接失败";
    latencyLabel.textContent = "";
    setConnection(status.detail || "外网连接失败", "error");
  } else {
    networkInfo.hidden = true;
  }
}

window.agentChatPro.onNetworkStatusChange((event) => {
  updateNetworkStatus(networkManager.getStatus());
});

// ── 主题切换 ──────────────────────────────────

function applyTheme(theme) {
  // v3.56.0（新功能③）：新增 newyear（新年红）——主题值经 saveSettings.theme 直通持久化
  document.documentElement.setAttribute("data-theme", theme);
  // 更新外观面板中的主题按钮状态（遍历三态，暗色表为兜底原值）
  document.querySelectorAll("#appearance-dialog [data-theme-value]").forEach((button) => {
    button.classList.toggle("active", button.dataset.themeValue === theme);
  });
  // 更新毛玻璃 RGB 值（深色/浅色/新年红 三种底色）
  updateFrostedGlassRGB(theme);
  try { localStorage.setItem("theme", theme); } catch {}
}

function updateFrostedGlassRGB(theme) {
  if (theme === "light") document.documentElement.style.setProperty("--main-bg-rgb", "240, 242, 245");
  else if (theme === "newyear") document.documentElement.style.setProperty("--main-bg-rgb", "42, 18, 20"); // v3.56.0 新年红：深枣红底
  else document.documentElement.style.setProperty("--main-bg-rgb", "27, 34, 39");
}

// v3.56.0（新功能③）：主题按钮统一绑定（data-theme-value 遍历，旧版 dark/light 两行合并）
document.querySelectorAll("#appearance-dialog [data-theme-value]").forEach((button) => {
  button.addEventListener("click", async () => {
    const theme = button.dataset.themeValue || "dark";
    applyTheme(theme);
    try { await window.agentChatPro.saveSettings({ ...(await window.agentChatPro.loadSettings()), theme }); } catch {}
  });
});

// 初始化主题（优先使用主进程推送，回退到设置和 localStorage）
let themeInitialized = false;
function initTheme(theme) {
  if (themeInitialized) return;
  themeInitialized = true;
  applyTheme(theme || "dark");
}
window.agentChatPro.onThemeInit((theme) => initTheme(theme));
setTimeout(() => {
  if (!themeInitialized) initTheme(localStorage.getItem("theme") || "dark");
}, 1000);

// ── v3.49.0 任务#8 外观颜色板 ────────────────────────────────
// 画布=x 轴色相全谱、y 轴饱和度（上满下淡），亮度滑块单独调明度；
// 挪动实时提取像素色并应用到全 UI（--accent/--accent-bright 行内覆盖，两主题共用），
// 离开画布 / 明确点击 / 亮度落定=持久化 saveSettings.accentColor（主进程 normalizeAccentColor 校验）。

const hslToHex = (h, s, l) => {
  const channel = (n) => {
    const k = (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const v = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(255 * v).toString(16).padStart(2, "0");
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
};

const hexToHsl = (hex) => {
  const raw = String(hex || "").replace("#", "").toLowerCase();
  const r = parseInt(raw.slice(0, 2), 16) / 255, g = parseInt(raw.slice(2, 4), 16) / 255, b = parseInt(raw.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s, l };
};

const brightenAccent = (hex) => {
  const { h, s, l } = hexToHsl(hex);
  return hslToHex(h, s, Math.min(0.92, l + 0.08));
};

const paletteCanvas = document.querySelector("#accent-palette-canvas");
const palettePreview = document.querySelector("#accent-palette-preview");
const paletteHex = document.querySelector("#accent-palette-hex");
const paletteBright = document.querySelector("#accent-brightness-range");
const paletteReset = document.querySelector("#accent-palette-reset");
let paletteCursor = { h: 31, s: 0.62 }; // 默认档位近似（#d99d5c 的 HSL），挪动后即替换
let paletteLastSaved = ""; // 去重落盘（同一色反复离开画布不重复写档）

const drawAccentPalette = () => {
  // v3.49.0 守门兼容：测试套 mock DOM 画布无 2D 上下文（getContext 缺失）——防御返回不炸启动链
  if (!paletteCanvas || typeof paletteCanvas.getContext !== "function") return;
  const ctx = paletteCanvas.getContext("2d");
  const w = paletteCanvas.width, h = paletteCanvas.height;
  const image = ctx.createImageData(w, h);
  const light = Number(paletteBright ? paletteBright.value : 50) / 100;
  const data = image.data;
  for (let y = 0; y < h; y++) {
    const s = 1 - y / (h - 1);
    for (let x = 0; x < w; x++) {
      const hex = hslToHex((x / (w - 1)) * 360, s, light);
      const idx = (y * w + x) * 4;
      data[idx] = parseInt(hex.slice(1, 3), 16);
      data[idx + 1] = parseInt(hex.slice(3, 5), 16);
      data[idx + 2] = parseInt(hex.slice(5, 7), 16);
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
};

const applyAccentColor = (hex) => {
  const root = document.documentElement;
  const normalized = /^#[0-9a-f]{6}$/.test(String(hex || "")) ? hex.toLowerCase() : "";
  if (normalized) {
    root.style.setProperty("--accent", normalized);
    root.style.setProperty("--accent-bright", brightenAccent(normalized));
  } else {
    root.style.removeProperty("--accent");
    root.style.removeProperty("--accent-bright");
  }
  const shown = normalized || getComputedStyle(root).getPropertyValue("--accent").trim();
  if (palettePreview) palettePreview.style.background = shown;
  if (paletteHex) paletteHex.textContent = shown;
};

const persistAccent = async () => {
  const hex = paletteHex ? paletteHex.textContent.trim() : "";
  if (!/^#[0-9a-f]{6}$/.test(hex) || hex === paletteLastSaved) return;
  paletteLastSaved = hex;
  try {
    await window.agentChatPro.saveSettings({ ...(await window.agentChatPro.loadSettings()), accentColor: hex });
  } catch { /* 存档失败静默（会话内已生效，重开回落默认） */ }
};

if (paletteCanvas && paletteBright) {
  const pickAccent = (event) => {
    const rect = paletteCanvas.getBoundingClientRect();
    const xRatio = Math.min(Math.max(event.clientX - rect.left, 0), rect.width - 1) / rect.width;
    const yRatio = Math.min(Math.max(event.clientY - rect.top, 0), rect.height - 1) / rect.height;
    paletteCursor = { h: xRatio * 360, s: 1 - yRatio };
    applyAccentColor(hslToHex(paletteCursor.h, paletteCursor.s, Number(paletteBright.value) / 100));
  };
  paletteCanvas.addEventListener("mousemove", pickAccent); // 挪动=实时提取该像素色并应用
  paletteCanvas.addEventListener("mousedown", (event) => {
    pickAccent(event);
    persistAccent(); // 明确点击=选定落盘
  });
  paletteCanvas.addEventListener("mouseleave", () => persistAccent()); // 挪完离开=以最后停留色落盘
  paletteBright.addEventListener("input", () => {
    drawAccentPalette();
    applyAccentColor(hslToHex(paletteCursor.h, paletteCursor.s, Number(paletteBright.value) / 100));
  });
  paletteBright.addEventListener("change", () => persistAccent());
}
paletteReset?.addEventListener("click", async () => {
  paletteCursor = { h: 31, s: 0.62 };
  if (paletteBright) paletteBright.value = "50";
  paletteLastSaved = "";
  applyAccentColor(""); // 行内变量移除→回落主题默认（深/浅各自默认档）
  try { await window.agentChatPro.saveSettings({ ...(await window.agentChatPro.loadSettings()), accentColor: "" }); } catch {}
});

// 启动恢复：读存档强调色（空=默认档不覆盖）→ 对位光标/亮度 → 绘制画布
(async () => {
  try {
    const accentSettings = await window.agentChatPro.loadSettings();
    const savedHex = String(accentSettings.accentColor || "");
    if (/^#[0-9a-f]{6}$/.test(savedHex)) {
      paletteLastSaved = savedHex;
      const { h, s, l } = hexToHsl(savedHex);
      paletteCursor = { h, s };
      if (paletteBright) paletteBright.value = String(Math.round(l * 100));
    }
    drawAccentPalette();
    if (/^#[0-9a-f]{6}$/.test(savedHex)) applyAccentColor(savedHex);
  } catch {
    drawAccentPalette();
  }
})();

window.agentChatPro.onNetworkLatency((summary) => {
  const latencyLabel = document.querySelector("#network-latency-label");
  if (latencyLabel) {
    latencyLabel.textContent = `${summary.avgLatency}ms · ${summary.label}`;
    latencyLabel.className = `quality-${Object.entries({ excellent: 90, good: 70, fair: 50 }).find(([, v]) => summary.quality >= v)?.[0] || "poor"}`;
  }
});

// ── 品牌验证 ──

function updateBrandDisplay() {
  const config = brandConfig || { appName: "Agent Chat Pro", appSubtitle: "三模式 AI 聊天客户端", appIcon: "🤖" };

  // 更新侧边栏品牌名（v3.35.6 起此元素为工作区切换器主标题：多人工作区品牌名不写穿，由 setWorkspaceDisplay 定名）
  const brandName = document.querySelector("#sidebar-brand-name");
  if (brandName && currentWorkspace !== "team") brandName.textContent = config.appName;

  // 更新标题栏
  const titleIdentity = document.querySelector("#titlebar-identity");
  if (titleIdentity) titleIdentity.querySelector("strong").textContent = config.appName;

  // 更新水印
  const watermark = document.querySelector("#brand-watermark");
  if (watermark) watermark.hidden = brandVerified;
}

window.agentChatPro.onBrandConfig((config) => {
  brandConfig = config;
  updateBrandDisplay();
});
window.agentChatPro.onBrandStatus((status) => {
  brandVerified = status.verified;
  updateBrandDisplay();
});

// 品牌验证水印按钮
document.querySelector("#watermark-admin-btn")?.addEventListener("click", () => {
  const dialog = document.querySelector("#brand-admin-dialog");
  if (dialog) dialog.showModal();
});

// 品牌管理员覆盖弹窗
document.querySelector("#close-brand-admin")?.addEventListener("click", () => {
  document.querySelector("#brand-admin-dialog")?.close();
});
document.querySelector("#brand-admin-cancel")?.addEventListener("click", () => {
  document.querySelector("#brand-admin-dialog")?.close();
});
document.querySelector("#brand-admin-submit")?.addEventListener("click", async () => {
  const password = document.querySelector("#brand-admin-password")?.value;
  const status = document.querySelector("#brand-admin-status");
  if (!password) { if (status) status.textContent = "请输入管理员密码"; return; }
  try {
    const result = await window.agentChatPro.submitAdminOverride(password);
    if (result.success) {
      if (status) { status.textContent = "验证成功！"; status.className = "brand-admin-status success"; }
      setTimeout(() => { document.querySelector("#brand-admin-dialog")?.close(); updateBrandDisplay(); }, 1000);
    } else {
      if (status) { status.textContent = result.message || "验证失败"; status.className = "brand-admin-status error"; }
    }
  } catch (e) {
    if (status) { status.textContent = "连接失败: " + e.message; status.className = "brand-admin-status error"; }
  }
});

// 初始化品牌验证
window.agentChatPro.getBrandStatus().then(status => {
  brandVerified = status.verified;
  brandConfig = status.brandConfig;
  updateBrandDisplay();
}).catch(() => {});
window.agentChatPro.getBrandConfig().then(config => {
  brandConfig = config;
  updateBrandDisplay();
}).catch(() => {});

(async () => {
  setMaximized(await window.agentChatPro.isWindowMaximized());
  const settings = await window.agentChatPro.loadSettings();
  // v3.54.4：SSH 挡位统一键一次性迁移（旧 [regular/eco/automatic] 分档 → ssh.default，幂等静默）
  await normalizeSshThinkingChoices();
  populateSettings(settings);
  // 阉割版 Bridge Edition：门控应用（隐藏本机模式/设备联动等，放行桥设置卡）——必须在 loadConversation 之前
  await applyEdition();
  // 初始化模式选择器
  currentModeId = settings.workModeId || "regular";
  await refreshModeSelector();
  const currentMode = await window.agentChatPro.getMode(currentModeId);
  if (currentMode) updateModeDisplay(currentMode);
  // 初始化网络配置
  populateNetworkSettings(settings);
  // 初始化外观设置
  appearanceSettings.frostedGlass = Boolean(settings.frostedGlass);
  appearanceSettings.frostedBlur = Number(settings.frostedBlur) || 20;
  appearanceSettings.frostedOpacity = Number(settings.frostedOpacity) || 85;
  appearanceSettings.backgroundImage = settings.backgroundImage || "";
  appearanceSettings.backgroundBlur = Number(settings.backgroundBlur) || 0;
  appearanceSettings.backgroundOpacity = Number(settings.backgroundOpacity) || 100;
  applyFrostedGlass();
  applyBackgroundImage();
  // v3.35.6 工作区：先恢复上次工作区（含切换器渲染），历史列表按工作区过滤后再恢复最近对话
  initWorkspaceSelector();
  initGroupSetupUI();
  bindEmptyStateGroupEntry();
  const conversations = await window.agentChatPro.listConversations(currentWorkspace);
  if (conversations.length) await loadConversation(conversations[0].id);
  else await createNewConversation();
  // 启动必填检查（v3.13.0：非 Claude 本机引擎不依赖唤醒命令，自定义命令引擎要求命令模板）
  const claudeEngine = settings.connectionMode !== "local" || String(settings.localEngine || "claude") === "claude";
  if ((claudeEngine && !settings.wakeName)
    || (settings.connectionMode !== "local" && (!settings.host || !settings.username || !settings.hasPassword))
    || (settings.connectionMode === "local" && settings.localEngine === "custom" && !settings.customCliCommand)) {
    openSettings();
  }
  // v3.40.0：首次启动=新手向导（三段分流）；必填检查若已打开设置中心则不叠弹（下次启动再引导）
  // v3.59.0：v3.57.0 误加的应用内免责协议弹窗撤除——协议告知回归本源=NSIS 安装向导协议页
  // （build/license_zh.txt·license_en.txt，装机必经弹一次，见 build/ 与 package.json nsis.license）
  setTimeout(() => {
    if (document.querySelector("#settings-dialog")?.open) return; // 必填检查先开的设置=等下次启动
    openOnboarding();
  }, 1400);
})();

// ── v3.40.0：新手向导（三段分流）──────────────────────────────────────
// 三段：①新/老用户（老用户直达全功能）②专业/普通（专业人士直达全功能）③普通用户三步引导（选 AI 类型→是否现在配置）
const ONBOARDING_KEY = "acp-onboarding-v1";

function openOnboarding(force = false) {
  const dialog = document.querySelector("#onboarding-dialog");
  if (!dialog) return;
  if (!force && localStorage.getItem(ONBOARDING_KEY)) return; // 已完成过=静默（force 从设置→关于进入）
  showOnboardingStep("welcome");
  if (!dialog.open) dialog.showModal();
}

function showOnboardingStep(step) {
  ["welcome", "experience", "guide", "config"].forEach((name) => {
    const section = document.querySelector(`#onboarding-step-${name}`);
    if (section) section.hidden = name !== step;
  });
}

function finishOnboarding() {
  try { localStorage.setItem(ONBOARDING_KEY, "done"); } catch { /* 存储不可用时忽略（下次启动会再引导） */ }
  document.querySelector("#onboarding-dialog")?.close();
}

document.querySelectorAll("[data-onboarding-choice]").forEach((button) => {
  button.addEventListener("click", () => {
    const choice = button.dataset.onboardingChoice;
    if (choice === "new") showOnboardingStep("experience");      // 新用户 → 进入第二段（专业/普通分流）
    else if (choice === "old") finishOnboarding();               // 老用户 → 直接跳过全部引导
    else if (choice === "pro") finishOnboarding();               // 专业人士 → 直接跳过全部引导
    else if (choice === "normal") showOnboardingStep("guide");   // 普通用户 → 进入三步引导
    else finishOnboarding();                                     // 「稍后再说」等 → 完成本次引导
  });
});

const ONBOARDING_MODE_DETAILS = {
  cloud: "云端 AI：只需一个服务商 API 密钥（部分服务商有免费模型/额度）。连接页选服务商、保存密钥即可开聊。", // v3.58.0：前缀 emoji 去除（按钮侧已换 SVG）
  local: "本机 AI：需要本机装有 Claude Code / AtomCode 等 CLI；连接页选「本机」模式并选择引擎。",
  ssh: "SSH 远程：需要一台开了 SSH 的机器（NAS / 服务器）上面装着 Claude Code；连接页填地址、账号、密码（或密钥）。"
};

document.querySelectorAll("[data-onboarding-mode]").forEach((button) => {
  button.addEventListener("click", () => {
    const mode = button.dataset.onboardingMode;
    const detail = document.querySelector("#onboarding-mode-detail");
    if (detail) detail.textContent = ONBOARDING_MODE_DETAILS[mode] || "";
    showOnboardingStep("config");
  });
});

document.querySelector("#onboarding-open-settings")?.addEventListener("click", () => {
  finishOnboarding();
  openSettings();
  switchSettingsTab("connection");
});
document.querySelector("#onboarding-skip")?.addEventListener("click", () => finishOnboarding());
document.querySelector("#about-reopen-onboarding")?.addEventListener("click", () => openOnboarding(true));

// ── 右键菜单 ──────────────────────────────────────────

let activeContextMenu = null;

// v3.54.4（用户令装机复验「右键弹窗点其他任意区域关不掉，必须点选项才关」）：点外关闭双保险——
// ①pointerdown capture 主链：滚动条拖动/文本拖选/mousedown 起手等场景 click 事件根本不发生，
//   老链只挂 click 的实锤漏洞就在这；②click capture 兜底（键盘激活/合成 click 等无 pointerdown 场景）。
// 菜单内部点击不关（closest 守卫），选项 handler 各自显式 closeContextMenu，行为与原链一致。
const closeMessageContextMenuOnOuterPointer = (event) => {
  const menu = document.querySelector("#context-menu");
  if (!menu || menu.hidden) return;
  if (event.target?.closest?.("#context-menu")) return; // 菜单内=选项交互
  closeContextMenu();
};
const closeMessageContextMenuOnOuterClick = (event) => {
  const menu = document.querySelector("#context-menu");
  if (!menu || menu.hidden) return;
  if (event.target?.closest?.("#context-menu")) return;
  closeContextMenu();
};

function showMessageContextMenu(event, item, kind) {
  event.preventDefault();
  closeContextMenu();
  const menu = document.querySelector("#context-menu");
  const content = menu.querySelector(".context-menu-content");
  content.replaceChildren();

  // 通用：复制
  const copyItem = createContextMenuItem("📋", "复制文本", () => {
    const text = item.querySelector(".message-content").textContent;
    navigator.clipboard.writeText(text).then(() => {}).catch(() => {});
    closeContextMenu();
  });
  content.append(copyItem);

  if (kind === "user") {
    // 用户消息：编辑、引用、删除+同步删除AI回复
    const editItem = createContextMenuItem("✎", "编辑消息", () => {
      elements.prompt.value = item.querySelector(".message-content").textContent;
      adjustTextarea();
      onPromptInputChanged();
      elements.prompt.focus();
      closeContextMenu();
    });
    content.append(editItem);

    const quoteItem = createContextMenuItem("❝", "引用到输入框", () => {
      const text = item.querySelector(".message-content").textContent;
      elements.prompt.value = `> ${text.split("\n").join("\n> ")}\n\n` + elements.prompt.value;
      adjustTextarea();
      onPromptInputChanged();
      elements.prompt.focus();
      closeContextMenu();
    });
    content.append(quoteItem);

    content.append(createContextMenuSeparator());

    const deleteItem = createContextMenuItem("🗑", "删除此条及下方所有消息", async () => {
      closeContextMenu();
      // v3.15.5 修复2：先同步落库（truncate IPC）成功后再删 DOM——切走切回不再复活
      // v3.57.0 bug⑤（用户实锤「任意对话下删除发送的消息没有警告」）：落库删除前补确认框——
      // 该操作会连本条带下方全部一并删除且不可恢复，删错了没有任何撤销手段，必须用户点明同意
      if (!confirm("确定删除这条消息吗？\n删除会连同它下方的所有消息一并移除，且无法恢复。")) return;
      const anchorId = item.dataset.msgId || "";
      const anchorAt = item.dataset.msgAt || "";
      const anchorRole = item.dataset.msgRole || "user";
      if (!anchorId && !anchorAt) {
        alert("本条消息还没有同步记录，请重新进入该对话后再删除。");
        return;
      }
      try {
        await window.agentChatPro.truncateConversationMessages(conversationId, { mid: anchorId, at: anchorAt, role: anchorRole });
      } catch (error) {
        alert("删除失败：" + (error.message || error));
        return;
      }
      const allMessages = Array.from(elements.messages.querySelectorAll(".message"));
      const startIndex = allMessages.indexOf(item);
      if (startIndex === -1) return;
      // 删除当前及后续所有消息
      for (let i = allMessages.length - 1; i >= startIndex; i--) {
        allMessages[i].remove();
      }
      // 如果没有消息了，显示空状态
      if (!elements.messages.querySelector(".message")) {
        elements.empty.hidden = false;
      }
      updateEmptyLanding(); // v3.56.0：删空对话回到居中形态
      // 按落库消息重算累计 token（删除的消息不再计入；v3.21.3 修复①：云端消息优先真实账目）
      conversationTokens = 0;
      try {
        const stored = await window.agentChatPro.getConversation(conversationId);
        for (const msg of stored?.messages || []) {
          conversationTokens += tokensForMessage(msg);
        }
      } catch {}
      updateTokenDisplay();
    }, true);
    content.append(deleteItem);
  } else if (kind === "assistant") {
    // AI消息：重新生成
    content.append(createContextMenuSeparator());

    const retryItem = createContextMenuItem("↻", "重新生成", () => {
      retryFromMessage(item);
      closeContextMenu();
    });
    content.append(retryItem);
  }

  // 定位菜单（v3.54.3：上下边界双向钳制——原先只钳右/底，窄窗气泡贴右/贴底时 y 无下限）
  menu.hidden = false;
  const menuRect = menu.getBoundingClientRect();
  const x = Math.max(8, Math.min(event.clientX, window.innerWidth - menuRect.width - 8));
  const y = Math.max(8, Math.min(event.clientY, window.innerHeight - menuRect.height - 8));
  menu.style.left = x + "px";
  menu.style.top = y + "px";
  activeContextMenu = menu;

  // 点击其他地方关闭（v3.54.4：pointerdown capture 主链+click capture 兜底双保险，见上方常量注释）
  setTimeout(() => {
    document.addEventListener("pointerdown", closeMessageContextMenuOnOuterPointer, true);
    document.addEventListener("click", closeMessageContextMenuOnOuterClick, true);
  });
}

function createContextMenuItem(icon, label, handler, isDanger = false) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "context-menu-item" + (isDanger ? " danger" : "");
  button.innerHTML = `<span class="context-icon">${icon}</span>${label}`;
  button.addEventListener("click", handler);
  return button;
}

function createContextMenuSeparator() {
  const div = document.createElement("div");
  div.className = "context-menu-separator";
  return div;
}

function closeContextMenu() {
  const menu = document.querySelector("#context-menu");
  if (menu) menu.hidden = true;
  // v3.54.4：双保险链随菜单关闭双除（防止菜单已关监听常驻）
  document.removeEventListener("pointerdown", closeMessageContextMenuOnOuterPointer, true);
  document.removeEventListener("click", closeMessageContextMenuOnOuterClick, true);
  activeContextMenu = null;
}

// Escape 关闭右键菜单
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && activeContextMenu) {
    closeContextMenu();
    e.preventDefault();
  }
});

// ── 外观设置面板 ──────────────────────────────────────────

async function openAppearanceDialog() {
  const dialog = document.querySelector("#appearance-dialog");
  // 加载当前设置
  const settings = await window.agentChatPro.loadSettings();
  appearanceSettings.frostedGlass = Boolean(settings.frostedGlass);
  appearanceSettings.frostedBlur = Number(settings.frostedBlur) || 20;
  appearanceSettings.frostedOpacity = Number(settings.frostedOpacity) || 85;
  appearanceSettings.backgroundImage = settings.backgroundImage || "";
  appearanceSettings.backgroundBlur = Number(settings.backgroundBlur) || 0;
  appearanceSettings.backgroundOpacity = Number(settings.backgroundOpacity) || 100;

  // 硬件检测
  const toggle = document.querySelector("#frosted-glass-toggle");
  const statusEl = document.querySelector("#frosted-glass-status");
  const hardwareOK = detectFrostedGlassSupport();
  if (!hardwareOK) {
    toggle.disabled = true;
    toggle.checked = false;
    statusEl.textContent = "⚠️ 当前设备不支持毛玻璃效果（需 GPU 加速）";
    appearanceSettings.frostedGlass = false;
  } else {
    toggle.disabled = false;
    toggle.checked = appearanceSettings.frostedGlass;
    statusEl.textContent = appearanceSettings.frostedGlass ? "毛玻璃效果已开启" : "点击开关启用毛玻璃效果";
  }

  // 滑块
  document.querySelector("#frosted-blur-range").value = appearanceSettings.frostedBlur;
  document.querySelector("#blur-value-label").textContent = appearanceSettings.frostedBlur + "px";
  document.querySelector("#frosted-opacity-range").value = appearanceSettings.frostedOpacity;
  document.querySelector("#opacity-value-label").textContent = appearanceSettings.frostedOpacity + "%";

  // 主题按钮状态（v3.56.0：三态遍历）
  const currentTheme = document.documentElement.getAttribute("data-theme") || "dark";
  document.querySelectorAll("#appearance-dialog [data-theme-value]").forEach((button) => {
    button.classList.toggle("active", button.dataset.themeValue === currentTheme);
  });

  // 背景图片
  updateBackgroundPreview();

  dialog.showModal();
}

function detectFrostedGlassSupport() {
  // 检测 GPU 和 backdrop-filter 支持
  try {
    // WebGL 检测
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl") || canvas.getContext("experimental-webgl");
    if (!gl) return false;
    // 检查 renderer 是否为软件渲染
    const debugInfo = gl.getExtension("WEBGL_debug_renderer_info");
    if (debugInfo) {
      const renderer = gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL);
      // 排除已知软件渲染器
      if (renderer && (renderer.includes("SwiftShader") || renderer.includes("llvmpipe") || renderer.includes("Software"))) {
        return false;
      }
    }
    // CSS backdrop-filter 检测
    return CSS.supports("backdrop-filter", "blur(1px)") || CSS.supports("-webkit-backdrop-filter", "blur(1px)");
  } catch {
    return false;
  }
}

function updateBackgroundPreview() {
  const noneCard = document.querySelector("#background-preview-none");
  const uploadCard = document.querySelector("#background-preview-upload");
  const uploadSection = document.querySelector("#background-upload-section");
  const blurRow = document.querySelector("#background-blur-row");
  const opacityRow = document.querySelector("#background-opacity-row");
  const pathInput = document.querySelector("#background-image-path");

  noneCard.classList.toggle("background-preview-active", !appearanceSettings.backgroundImage);
  uploadCard.classList.toggle("background-preview-active", Boolean(appearanceSettings.backgroundImage));
  uploadSection.hidden = !appearanceSettings.backgroundImage && !pathInput?.value;
  if (appearanceSettings.backgroundImage) {
    pathInput.value = appearanceSettings.backgroundImage === "[uploaded]" ? "已选择本地图片" : appearanceSettings.backgroundImage;
    uploadSection.hidden = false;
  }
  blurRow.hidden = !appearanceSettings.backgroundImage;
  opacityRow.hidden = !appearanceSettings.backgroundImage;
  if (blurRow.hidden === false) {
    document.querySelector("#background-blur-range").value = appearanceSettings.backgroundBlur;
    document.querySelector("#bg-blur-value-label").textContent = appearanceSettings.backgroundBlur + "px";
    document.querySelector("#background-opacity-range").value = appearanceSettings.backgroundOpacity;
    document.querySelector("#bg-opacity-value-label").textContent = appearanceSettings.backgroundOpacity + "%";
  }
}

function applyFrostedGlass() {
  const main = document.querySelector(".main");
  if (!main) return;
  main.classList.toggle("frosted", appearanceSettings.frostedGlass);
  document.documentElement.style.setProperty("--frosted-blur", appearanceSettings.frostedBlur + "px");
  document.documentElement.style.setProperty("--frosted-opacity", (appearanceSettings.frostedOpacity / 100).toFixed(2));
}

function applyBackgroundImage() {
  const main = document.querySelector(".main");
  if (!main) return;
  if (appearanceSettings.backgroundImage) {
    main.classList.add("background-image");
    main.style.setProperty("--bg-image-blur", appearanceSettings.backgroundBlur + "px");
    if (appearanceSettings.backgroundImage.startsWith("data:") || appearanceSettings.backgroundImage.startsWith("blob:")) {
      main.style.backgroundImage = `url(${appearanceSettings.backgroundImage})`;
    } else {
      main.style.backgroundImage = `url(${appearanceSettings.backgroundImage.replace(/'/g, "\\'")})`;
    }
    // 背景透明度通过 opacity 滤镜叠加
    main.style.setProperty("--bg-image-opacity", (appearanceSettings.backgroundOpacity / 100).toFixed(2));
  } else {
    main.classList.remove("background-image");
    main.style.backgroundImage = "";
    main.style.removeProperty("--bg-image-blur");
    main.style.removeProperty("--bg-image-opacity");
  }
}

// ── 外观设置事件绑定 ──

// 毛玻璃开关
document.querySelector("#frosted-glass-toggle")?.addEventListener("change", async () => {
  appearanceSettings.frostedGlass = document.querySelector("#frosted-glass-toggle").checked;
  document.querySelector("#frosted-glass-status").textContent = appearanceSettings.frostedGlass ? "毛玻璃效果已开启" : "点击开关启用毛玻璃效果";
  applyFrostedGlass();
  try { await window.agentChatPro.saveSettings({ ...(await window.agentChatPro.loadSettings()), frostedGlass: appearanceSettings.frostedGlass, frostedBlur: appearanceSettings.frostedBlur, frostedOpacity: appearanceSettings.frostedOpacity }); } catch {}
});

// 毛玻璃模糊强度
document.querySelector("#frosted-blur-range")?.addEventListener("input", () => {
  appearanceSettings.frostedBlur = Number(document.querySelector("#frosted-blur-range").value);
  document.querySelector("#blur-value-label").textContent = appearanceSettings.frostedBlur + "px";
  applyFrostedGlass();
});
document.querySelector("#frosted-blur-range")?.addEventListener("change", async () => {
  try { await window.agentChatPro.saveSettings({ ...(await window.agentChatPro.loadSettings()), frostedBlur: appearanceSettings.frostedBlur }); } catch {}
});

// 毛玻璃透明度
document.querySelector("#frosted-opacity-range")?.addEventListener("input", () => {
  appearanceSettings.frostedOpacity = Number(document.querySelector("#frosted-opacity-range").value);
  document.querySelector("#opacity-value-label").textContent = appearanceSettings.frostedOpacity + "%";
  applyFrostedGlass();
});
document.querySelector("#frosted-opacity-range")?.addEventListener("change", async () => {
  try { await window.agentChatPro.saveSettings({ ...(await window.agentChatPro.loadSettings()), frostedOpacity: appearanceSettings.frostedOpacity }); } catch {}
});

// 背景图片选择
document.querySelector("#background-preview-none")?.addEventListener("click", async () => {
  appearanceSettings.backgroundImage = "";
  updateBackgroundPreview();
  applyBackgroundImage();
  try { await window.agentChatPro.saveSettings({ ...(await window.agentChatPro.loadSettings()), backgroundImage: "", backgroundBlur: 0, backgroundOpacity: 100 }); } catch {}
});

document.querySelector("#background-preview-upload")?.addEventListener("click", () => {
  document.querySelector("#background-upload-section").hidden = false;
  document.querySelector("#choose-background-image").click();
});

document.querySelector("#choose-background-image")?.addEventListener("click", () => {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/jpeg,image/png,image/webp";
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      appearanceSettings.backgroundImage = reader.result; // data URL
      updateBackgroundPreview();
      applyBackgroundImage();
      try { await window.agentChatPro.saveSettings({ ...(await window.agentChatPro.loadSettings()), backgroundImage: appearanceSettings.backgroundImage, backgroundBlur: appearanceSettings.backgroundBlur, backgroundOpacity: appearanceSettings.backgroundOpacity }); } catch {}
    };
    reader.readAsDataURL(file);
  });
  input.click();
});

document.querySelector("#clear-background-image")?.addEventListener("click", async () => {
  appearanceSettings.backgroundImage = "";
  document.querySelector("#background-image-path").value = "";
  updateBackgroundPreview();
  applyBackgroundImage();
  try { await window.agentChatPro.saveSettings({ ...(await window.agentChatPro.loadSettings()), backgroundImage: "", backgroundBlur: 0, backgroundOpacity: 100 }); } catch {}
});

// 背景模糊滑块
document.querySelector("#background-blur-range")?.addEventListener("input", () => {
  appearanceSettings.backgroundBlur = Number(document.querySelector("#background-blur-range").value);
  document.querySelector("#bg-blur-value-label").textContent = appearanceSettings.backgroundBlur + "px";
  applyBackgroundImage();
});
document.querySelector("#background-blur-range")?.addEventListener("change", async () => {
  try { await window.agentChatPro.saveSettings({ ...(await window.agentChatPro.loadSettings()), backgroundBlur: appearanceSettings.backgroundBlur }); } catch {}
});

// 背景透明度滑块
document.querySelector("#background-opacity-range")?.addEventListener("input", () => {
  appearanceSettings.backgroundOpacity = Number(document.querySelector("#background-opacity-range").value);
  document.querySelector("#bg-opacity-value-label").textContent = appearanceSettings.backgroundOpacity + "%";
  applyBackgroundImage();
});
document.querySelector("#background-opacity-range")?.addEventListener("change", async () => {
  try { await window.agentChatPro.saveSettings({ ...(await window.agentChatPro.loadSettings()), backgroundOpacity: appearanceSettings.backgroundOpacity }); } catch {}
});

// 外观设置面板关闭时同步
document.querySelector("#appearance-dialog")?.addEventListener("close", () => {});

// ── 菜单增加"外观设置" ──

async function runAppAction(action) {
  if (action === "new-chat") await createNewConversation();
  else if (action === "settings") await openSettings();
  else if (action === "appearance") await openAppearanceDialog();
  else if (action === "archive") {
    try { await window.agentChatPro.openArchiveDirectory(); }
    catch (error) { alert(error.message); }
  } else if (action === "diagnostics") {
    try { await window.agentChatPro.openDiagnostics(); }
    catch (error) { alert(error.message); }
  }
}

// ── v3.18.0 F2：「模型」页（设置中心第六导航）——AO 0.9.6 五项表 1:1 移植 + 云端/本机状态卡 ──
// 分派语义：ssh → NAS 五项表（读写远端 settings.json）；local+claude → 本机五项表（同一套渲染）；
// local+atomcode/custom → 引擎状态卡；cloud → 服务商/模型状态卡 + 快捷入口（不重复建编辑器，防双份配置打架）。
let modelStatusCache = null;
let modelTargetMode = ""; // 当前模型页面向的目标："ssh" | "local" | "cloud" | "local-engine"

function formatAutoCompactTokens(tokens) {
  return tokens >= 1_000_000 ? "1M tokens" : `${Math.round(tokens / 1000)}K tokens`;
}

function modelModeOf() {
  if (currentConnectionMode === "cloud") return "cloud";
  if (currentConnectionMode === "local") return currentLocalEngine === "claude" ? "local" : "local-engine";
  return "ssh";
}

function setModelBadge(text, positive = false) {
  const badge = document.querySelector("#model-badge");
  badge.textContent = text;
  badge.classList.toggle("installed", positive);
}

function renderModelStatusCard(status, target) {
  const title = document.querySelector("#model-title");
  const detail = document.querySelector("#model-detail");
  const info = document.querySelector("#model-info");
  const gotoCloud = document.querySelector("#goto-cloud-settings");
  const editor = document.querySelector("#model-editor");
  const note = document.querySelector("#model-mode-note");
  const refresh = document.querySelector("#refresh-model");
  gotoCloud.hidden = target !== "cloud";
  note.hidden = target !== "local-engine";
  editor.hidden = !(target === "ssh" || target === "local");
  refresh.hidden = target === "cloud";
  if (target === "cloud") {
    const provider = CLOUD_PROVIDERS[status?.provider];
    title.textContent = "云端 AI";
    detail.textContent = `服务商：${provider?.name || status?.provider || "智谱 AI"} · 模型：${status?.model || "-"}`;
    setModelBadge("已选择", true);
    info.textContent = "云端模式的服务商与模型在连接页配置，模型页仅显示当前选择；写 Claude 模型配置不适用于云端模式。";
  } else if (target === "local-engine") {
    title.textContent = currentLocalEngine === "atomcode" ? "AtomCode 引擎" : "自定义命令引擎";
    detail.textContent = "该引擎无 Claude 模型配置（不走 ~/.claude/settings.json 五项映射）。";
    setModelBadge("不适用");
    info.textContent = "如需管理模型配置，请在本机模式切回 Claude CLI 引擎，或使用 SSH 远程模式。";
  }
}

function renderModelEntryRow(entry) {
  const row = document.createElement("div");
  row.className = "model-entry-row";
  const copy = document.createElement("div");
  copy.className = "model-entry-copy";
  copy.innerHTML = ""; // 只用 DOM API 组装——模型名来自远端 settings.json，按不可信输入处理（防 HTML 注入）
  const strong = document.createElement("strong");
  strong.textContent = `${entry.label}（${entry.key}）`;
  const small = document.createElement("small");
  small.textContent = entry.description;
  copy.append(strong, small);
  const editor = document.createElement("div");
  editor.className = "model-entry-editor";
  const input = document.createElement("input");
  input.type = "text";
  input.autocapitalize = "off";
  input.autocorrect = "off";
  input.spellcheck = false;
  input.placeholder = entry.model || "未配置";
  input.value = entry.model || "";
  input.dataset.modelEntryInput = entry.id;
  if (entry.configured && !entry.valid) input.placeholder = `当前值无效：${entry.model}`;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "secondary";
  button.dataset.modelEntryUpdate = entry.id;
  button.textContent = "单独保存";
  editor.append(input, button);
  row.append(copy, editor);
  return row;
}

function renderClaudeEditor(status) {
  const title = document.querySelector("#model-title");
  const detail = document.querySelector("#model-detail");
  const list = document.querySelector("#model-entry-list");
  const compactCurrent = document.querySelector("#auto-compact-current");
  const compactSelect = document.querySelector("#auto-compact-window");
  const unified = document.querySelector("#claude-model");
  if (!status) return;
  // 状态卡
  const configured = (status.entries || []).filter((entry) => entry.configured);
  const consistentText = status.consistent ? `五项统一为 ${status.model}` : configured.length ? `五项并存（${configured.length}/5 已配置）` : "五项均未配置";
  title.textContent = status.model || "未配置五项模型";
  detail.textContent = `${consistentText} · ${status.settingsPath || ""}`;
  setModelBadge(status.valid === false ? "含无效值" : "已读取", status.valid !== false);
  unified.value = status.consistent ? (status.model || "") : (unified.value || "");
  // 五项明细
  list.replaceChildren(...(status.entries || []).map(renderModelEntryRow));
  // 自动压缩阈值
  const window_ = status.autoCompactWindow;
  if (window_) {
    compactCurrent.textContent = window_.mode === "auto" ? "Claude 官方自动值" : window_.valid ? formatAutoCompactTokens(window_.tokens) : `当前值无效（${window_.raw || "?"}）`;
    compactSelect.value = window_.valid && window_.mode === "fixed" ? String(window_.tokens) : "auto";
  }
}

async function refreshModelsPage() {
  const target = modelModeOf();
  modelTargetMode = target;
  renderModelStatusCard(null, target);
  document.querySelector("#auto-compact-current").textContent = "正在读取…";
  if (target === "cloud" || target === "local-engine") {
    document.querySelector("#model-password-actions").hidden = true;
    try {
      // 云端/引擎卡数据源：设置里的服务商与模型（云端）/引擎名（本机）
      const settings = await window.agentChatPro.loadSettings();
      renderModelStatusCard(target === "cloud" ? { provider: settings.cloudAiProvider, model: settings.cloudAiModel } : null, target);
    } catch (error) { setModelBadge("读取失败"); }
    return;
  }
  const title = document.querySelector("#model-title");
  const detail = document.querySelector("#model-detail");
  title.textContent = "正在读取…";
  detail.textContent = target === "ssh" ? "正在读取 NAS 的 ~/.claude/settings.json" : "正在读取本机 ~/.claude/settings.json";
  try {
    const status = await window.agentChatPro.getModelStatus();
    if (target !== modelTargetMode) return; // 用户已切走，丢弃过期结果
    modelStatusCache = status;
    renderClaudeEditor(status);
    // v3.40.0：管理员密码管理入口——已初始化（ready）才显示更换/重置
    try {
      const settings = await window.agentChatPro.loadSettings();
      document.querySelector("#model-password-actions").hidden = settings.modelAdminPasswordState !== "ready";
    } catch { document.querySelector("#model-password-actions").hidden = true; }
  } catch (error) {
    setModelBadge("读取失败");
    title.textContent = "模型配置读取失败";
    detail.textContent = error.message;
    document.querySelector("#model-entry-list").replaceChildren();
    document.querySelector("#model-password-actions").hidden = true;
  }
}

// ── 模型管理员密码对话框（v3.40.0 三态：missing/invalid → 初始化；ready → 写操作确认；change → 更换） ──
let modelPasswordResolver = null;
// v3.40.0：管理员密码会话缓存——同一会话内校验通过一次后，写模型操作不再重复弹窗
// （仅内存不落盘；更换密码/重置后立即失效，主进程判「密码不正确」时也会失效回退）
let modelPasswordSession = "";
let modelPasswordSessionValid = false;

/** v3.40.0：主进程判密码类错误 → 会话缓存立即失效（下次写操作重新校验） */
function invalidateModelPasswordSession(error) {
  if (/管理员密码/.test(String((error && error.message) || error || ""))) modelPasswordSessionValid = false;
}

function openModelPasswordDialog(mode) {
  const dialog = document.querySelector("#model-password-dialog");
  const title = document.querySelector("#model-password-title");
  const hint = document.querySelector("#model-password-hint");
  const pwdWrap = document.querySelector("#model-admin-password-wrap");
  const newWrap = document.querySelector("#model-admin-new-wrap");
  const confirmWrap = document.querySelector("#model-admin-confirmation-wrap");
  const status_ = document.querySelector("#model-password-status");
  title.textContent = mode === "initialize" ? "初始化模型管理员密码" : mode === "change" ? "更换管理员密码" : "输入模型管理员密码";
  hint.textContent = mode === "initialize"
    ? "首次写模型配置前需要设置一个管理员密码（至少 6 位）。此后所有模型写操作都要校验它，避免误触。密码保存在本机加密存储；忘记可在模型页重置。"
    : mode === "change"
    ? "先输入当前管理员密码校验身份，再设置新密码（至少 6 位）。更换成功后本会话内的写操作不再重复询问。"
    : "写模型配置前需要校验管理员密码；同一会话内校验通过后不再重复询问。";
  newWrap.hidden = mode !== "change";
  confirmWrap.hidden = mode === "confirm";
  const pwdLabel = pwdWrap.firstChild;
  if (pwdLabel && pwdLabel.nodeType === 3) {
    pwdLabel.textContent = mode === "change" ? "当前管理员密码" : mode === "initialize" ? "设置管理员密码" : "管理员密码";
  }
  status_.textContent = "";
  document.querySelector("#model-admin-password").value = "";
  document.querySelector("#model-admin-new").value = "";
  document.querySelector("#model-admin-confirmation").value = "";
  dialog.showModal();
  document.querySelector("#model-admin-password").focus();
  return new Promise((resolve) => { modelPasswordResolver = resolve; });
}

function finishModelPassword(value) {
  const resolver = modelPasswordResolver;
  modelPasswordResolver = null;
  document.querySelector("#model-password-dialog").close();
  resolver?.(value);
}

document.querySelector("#model-password-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (!modelPasswordResolver) return;
  const password = document.querySelector("#model-admin-password").value;
  const newWrap = document.querySelector("#model-admin-new-wrap");
  const changeMode = !newWrap.hidden; // 更换模式：当前密码 + 新密码 + 确认（三输入）
  const initializeMode = changeMode ? false : !document.querySelector("#model-admin-confirmation-wrap").hidden;
  if (changeMode) {
    const newPassword = document.querySelector("#model-admin-new").value;
    const confirmation = document.querySelector("#model-admin-confirmation").value;
    if (newPassword.length < 6) { document.querySelector("#model-password-status").textContent = "新密码需至少 6 位。"; return; }
    if (newPassword !== confirmation) { document.querySelector("#model-password-status").textContent = "两次输入的新密码不一致。"; return; }
    if (newPassword === password) { document.querySelector("#model-password-status").textContent = "新密码与当前密码相同，无需更换。"; return; }
    window.agentChatPro.changeModelAdminPassword({ currentPassword: password, password: newPassword, confirmation })
      .then(() => {
        modelPasswordSession = newPassword;
        modelPasswordSessionValid = true;
        finishModelPassword(newPassword);
      })
      .catch((error) => { document.querySelector("#model-password-status").textContent = error.message; });
    return;
  }
  if (initializeMode) {
    const confirmation = document.querySelector("#model-admin-confirmation").value;
    if (password.length < 6) { document.querySelector("#model-password-status").textContent = "密码需至少 6 位。"; return; }
    if (password !== confirmation) { document.querySelector("#model-password-status").textContent = "两次输入不一致。"; return; }
    window.agentChatPro.initializeModelAdminPassword({ password, confirmation })
      .then(() => {
        modelPasswordSession = password;
        modelPasswordSessionValid = true;
        finishModelPassword(password);
      })
      .catch((error) => { document.querySelector("#model-password-status").textContent = error.message; });
    return;
  }
  if (!password) { document.querySelector("#model-password-status").textContent = "请输入管理员密码。"; return; }
  // v3.40.0：confirm 模式先预校验——通过即入会话缓存（后续写操作免重输）；不通过在对话框内报错重输
  window.agentChatPro.verifyModelAdminPassword({ password })
    .then((result) => {
      if (result?.ok) {
        modelPasswordSession = password;
        modelPasswordSessionValid = true;
        finishModelPassword(password);
      } else {
        document.querySelector("#model-password-status").textContent = result?.reason || "管理员密码不正确，请重试。";
      }
    })
    .catch((error) => { document.querySelector("#model-password-status").textContent = error.message; });
});
document.querySelector("#model-password-cancel").addEventListener("click", () => finishModelPassword(null));

// v3.40.0：管理员密码管理入口——更换（change 三态对话框）/ 重置（双击确认 + 主进程二次确认，忘记密码兜底）
document.querySelector("#model-password-change").addEventListener("click", () => requestModelAdminPassword("change"));
document.querySelector("#model-password-reset").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  if (button.dataset.armed !== "1") {
    button.dataset.armed = "1";
    button.textContent = "危险操作，请再点一次确认";
    setTimeout(() => {
      if (button.isConnected && button.dataset.armed === "1") {
        button.dataset.armed = "";
        button.textContent = "重置管理员密码";
      }
    }, 5000);
    return;
  }
  button.dataset.armed = "";
  button.textContent = "重置管理员密码";
  try {
    const result = await window.agentChatPro.resetModelAdminPassword();
    if (result && !result.cancelled) {
      modelPasswordSession = "";
      modelPasswordSessionValid = false;
      modelStatusCache = null;
      setConnection("管理员密码已重置；下次写模型配置时会引导设置新密码（模型配置数据不受影响）。", "connected");
      refreshModelsPage();
    }
  } catch (error) { setStatus(error.message, true); }
});

async function requestModelAdminPassword(mode = "confirm") {
  const dialog = document.querySelector("#model-password-dialog");
  if (dialog.open) return null;
  // v3.40.0：会话内已校验通过 → 直接用存档密码（不落盘）；换密/重置/主进程判错即失效
  if (mode === "confirm" && modelPasswordSessionValid && modelPasswordSession) return modelPasswordSession;
  const settings = await window.agentChatPro.loadSettings();
  const state = settings.modelAdminPasswordState;
  if (state === "unavailable") { setConnection("Windows 系统加密不可用，无法写模型配置。", "error"); return null; }
  if (mode === "change" && state === "missing") { setConnection("尚未设置管理员密码；下次写模型配置时会引导设置。", "connected"); return null; }
  const effectiveMode = state === "missing" || state === "invalid" ? "initialize" : mode;
  return openModelPasswordDialog(effectiveMode);
}

// ── 模型页写操作三入口（统一改为 / 单项保存 / 自动压缩阈值）+ 读取 ──
document.querySelector("#refresh-model").addEventListener("click", () => refreshModelsPage());
document.querySelector("#goto-cloud-settings").addEventListener("click", () => switchSettingsTab("connection"));

document.querySelector("#save-model").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  const model = document.querySelector("#claude-model").value.trim();
  if (!model) { setConnection("请先填写要统一使用的模型名称。", "error"); return; }
  const adminPassword = await requestModelAdminPassword();
  if (adminPassword === null) return;
  button.disabled = true;
  const originalText = button.textContent;
  button.textContent = "正在切换…";
  try {
    const result = await window.agentChatPro.updateModel({ model, adminPassword });
    if (result.cancelled) return;
    if (modelTargetMode === "ssh" || modelTargetMode === "local") { modelStatusCache = result; renderClaudeEditor(result); }
    setConnection(`五项已统一更改为 ${result.model}；下一条消息将使用新配置。`, "connected");
  } catch (error) { invalidateModelPasswordSession(error); setStatus(error.message, true); }
  finally { button.disabled = false; button.textContent = originalText; }
});

document.querySelector("#model-entry-list").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-model-entry-update]");
  if (!button) return;
  const entryId = button.dataset.modelEntryUpdate;
  const input = document.querySelector(`[data-model-entry-input="${entryId}"]`);
  const model = input?.value.trim() || "";
  const adminPassword = await requestModelAdminPassword();
  if (adminPassword === null) return;
  button.disabled = true;
  const originalText = button.textContent;
  button.textContent = "正在更改…";
  try {
    const result = await window.agentChatPro.updateModelEntry({ entryId, model, adminPassword });
    if (result.cancelled) return;
    modelStatusCache = result;
    renderClaudeEditor(result);
    setConnection(`${result.entry?.label || entryId}已更改为 ${result.entry?.model || model}；其余五项未改，下一条消息将使用新配置。`, "connected");
  } catch (error) { invalidateModelPasswordSession(error); setStatus(error.message, true); }
  finally { button.disabled = false; button.textContent = originalText; }
});

document.querySelector("#save-auto-compact").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  const value = document.querySelector("#auto-compact-window").value;
  const adminPassword = await requestModelAdminPassword();
  if (adminPassword === null) return;
  button.disabled = true;
  const originalText = button.textContent;
  button.textContent = "正在更改…";
  try {
    const result = await window.agentChatPro.updateAutoCompactWindow({ value, adminPassword });
    if (result.cancelled) return;
    modelStatusCache = result;
    renderClaudeEditor(result);
    const label = result.autoCompactWindow?.mode === "auto" ? "Claude 官方自动值" : formatAutoCompactTokens(result.autoCompactWindow.tokens);
    setConnection(`自动压缩阈值已改为 ${label}；五项模型未改，下一条消息将使用新阈值。`, "connected");
  } catch (error) { invalidateModelPasswordSession(error); setStatus(error.message, true); }
  finally { button.disabled = false; button.textContent = originalText; }
});

// ── v3.35.6 建群对话框（模块一 群主视角）：Agent 池管理 + 工作组编排 ──────────────
const GROUP_PROVIDERS = [
  ["zhipu", "智谱 GLM"], ["deepseek", "DeepSeek"], ["kimi", "Kimi"], ["doubao", "豆包"],
  ["openai", "OpenAI"], ["anthropic", "Anthropic"], ["gemini", "Gemini"], ["xai", "Grok"],
  ["siliconflow", "硅基流动"], ["custom", "custom"]
];

// v3.61.0 硬壁垒包装：云端节点示例模板（点击预填名称/服务商/模型——Key 永远留空自填，不复用主设置）
const POOL_CLOUD_TEMPLATES = {
  "deepseek": { name: "DeepSeek 节点", provider: "deepseek", model: "deepseek-chat", baseURL: "" },
  "zhipu": { name: "智谱 GLM 节点", provider: "zhipu", model: "glm-4-flash", baseURL: "" },
  "openai-compatible": { name: "OpenAI 兼容节点", provider: "custom", model: "", baseURL: "https://api.example.com/v1（示例占位，替换为你的服务商地址）" }
};
document.querySelectorAll(".pool-template").forEach((button) => {
  button.addEventListener("click", () => {
    const template = POOL_CLOUD_TEMPLATES[button.dataset.tpl];
    if (!template) return;
    const nameInput = document.querySelector("#pool-cloud-name");
    const providerSelect = document.querySelector("#pool-cloud-provider");
    const baseURLInput = document.querySelector("#pool-cloud-baseurl");
    const modelInput = document.querySelector("#pool-cloud-model");
    const keyInput = document.querySelector("#pool-cloud-key");
    if (!nameInput || !providerSelect) return;
    nameInput.value = template.name;
    providerSelect.value = template.provider;
    if (baseURLInput) baseURLInput.value = template.baseURL || "";
    if (modelInput) {
      modelInput.value = template.model || "";
      modelInput.placeholder = template.model ? modelInput.placeholder : "手填该服务商可用模型名，或填好 Key 后点「拉取」直接点选";
    }
    if (keyInput && !keyInput.value) keyInput.placeholder = "API Key（必填你自己的，独立计费不复用主设置）";
  });
});

/** team 工作区空态入口按钮（规格 UI 重构需求：默认首页给建群入口） */
async function ensureEmptyStateGroupEntry() {
  const empty = document.querySelector("#empty-state");
  if (!empty) return;
  // 清理旧入口：连行容器一起删（v3.35.8 起按钮包在 .empty-group-entry-row 里，单删按钮会残留空行容器越积越多）
  empty.querySelector(".empty-group-entry-row")?.remove();
  if (currentWorkspace !== "team") return;
  const button = document.createElement("button");
  button.type = "button";
  button.id = "empty-group-entry";
  button.className = "primary empty-group-entry";
  button.textContent = "👥 建群开始协作";
  button.addEventListener("click", () => openGroupSetup());
  // v3.35.8 实锤修复：按钮不直接当 grid item（窄容器下列收缩会把它压成一字一行窄条），
  // 独立行容器包裹（flex 居中 + width:100%）隔离 grid 收缩，按钮自身 white-space:nowrap 永不断行
  const row = document.createElement("div");
  row.className = "empty-group-entry-row";
  row.append(button);
  empty.append(row);
}

function bindEmptyStateGroupEntry() {
  ensureEmptyStateGroupEntry();
}

/** 打开建群对话框（渲染 Agent 池与工作组两个列表） */
async function openGroupSetup() {
  const dialog = document.querySelector("#group-setup-dialog");
  if (!dialog) return;
  await renderSetupPoolList();
  await renderSetupWgList();
  if (!dialog.dataset.started) {
    dialog.dataset.started = "1";
    dialog.querySelectorAll("[data-group-tab]").forEach((tab) => {
      tab.addEventListener("click", () => {
        const tabId = tab.dataset.groupTab;
        document.querySelectorAll("[data-group-tab]").forEach((item) => item.classList.toggle("active", item === tab));
        document.querySelector("#group-tab-pool").hidden = tabId !== "pool";
        document.querySelector("#group-tab-workgroups").hidden = tabId !== "workgroups";
        // v3.42.2 修复（用户报障：保存云端节点后切 tab 看到旧快照）：列表只在对话框打开与保存
        // 成功时刷，tab 切换后呈现的是打开瞬间的内存快照——切到哪个 tab 就重拉哪个列表，
        // 保证勾选框/池列表任何时点与 agent-pool.json 同源最新
        if (tabId === "workgroups") void renderSetupWgList();
        else if (tabId === "pool") void renderSetupPoolList();
      });
    });
    document.querySelector("#group-setup-close").addEventListener("click", () => dialog.close());
    dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
    // ── v3.35.9 云端节点「🔄 拉取」：与配置设置云端同款官方 GET /models 实拉（用户令：填 Key 后不该再手打模型名）
    const poolCloudProvider = document.querySelector("#pool-cloud-provider");
    const poolFetchButton = document.querySelector("#pool-cloud-fetch-models");
    const poolFetchResult = document.querySelector("#pool-cloud-fetch-result");
    // ── v3.37.0（用户令⑥）：datalist 要点输入框里的小三角才展开，太别扭——弃用，改自绘浮层：
    // 拉取成功自动弹列表直接点选；之后点模型框也有列表；点选项直接回填；点浮层外收起。
    let poolModelOptions = [];
    const poolModelInput = document.querySelector("#pool-cloud-model");
    const poolModelPopover = document.querySelector("#pool-cloud-model-popover");
    const hidePoolModelPopover = () => {
      if (poolModelPopover) poolModelPopover.hidden = true;
    };
    const openPoolModelPopover = () => {
      if (!poolModelPopover || !poolModelInput || !poolModelOptions.length) return;
      const rect = poolModelInput.getBoundingClientRect();
      poolModelPopover.style.left = `${Math.round(rect.left)}px`;
      poolModelPopover.style.top = `${Math.round(rect.bottom + 4)}px`;
      poolModelPopover.style.width = `${Math.max(240, Math.round(rect.width))}px`;
      poolModelPopover.replaceChildren();
      for (const model of poolModelOptions) {
        const option = document.createElement("div");
        option.className = "model-popover-item";
        option.textContent = model.label === model.value ? model.value : `${model.label}（${model.value}）`;
        option.title = option.textContent;
        option.addEventListener("click", () => {
          poolModelInput.value = model.value;
          poolModelInput.dispatchEvent(new Event("input", { bubbles: true }));
          hidePoolModelPopover();
          poolModelInput.focus();
        });
        poolModelPopover.append(option);
      }
      poolModelPopover.hidden = false;
    };
    if (poolModelInput && poolModelPopover) {
      poolModelInput.addEventListener("click", () => {
        if (poolModelPopover.hidden && poolModelOptions.length) openPoolModelPopover();
      });
      poolModelInput.addEventListener("focus", () => {
        if (poolModelPopover.hidden && poolModelOptions.length) openPoolModelPopover();
      });
      // 场外按下即收起（mousedown 先于 click，不会吃掉场外点击）
      document.addEventListener("mousedown", (event) => {
        if (poolModelPopover.hidden) return;
        if (event.target === poolModelInput || poolModelPopover.contains(event.target)) return;
        hidePoolModelPopover();
      });
    }
    const applyPoolProviderFetch = () => {
      const provider = poolCloudProvider.value;
      const config = CLOUD_PROVIDERS[provider];
      const pullable = Boolean(config) && config.pullModels !== false;
      poolFetchButton.hidden = !pullable;
      if (poolFetchResult) {
        poolFetchResult.hidden = pullable;
        poolFetchResult.textContent = pullable ? "" : "该服务商无模型列表接口，模型名手填即可。";
      }
      poolModelOptions = [];
      hidePoolModelPopover();
      document.querySelector("#pool-cloud-baseurl").placeholder = provider === "custom" ? "API 地址（custom 必填，如 https://xx/v1）" : `自定义 baseURL（选填，走服务商默认）`;
    };
    if (poolCloudProvider) poolCloudProvider.addEventListener("change", applyPoolProviderFetch);
    applyPoolProviderFetch(); // 初始按默认服务商校准显隐
    poolFetchButton?.addEventListener("click", async () => {
      if (poolFetchButton.disabled) return;
      const provider = poolCloudProvider.value;
      const config = CLOUD_PROVIDERS[provider];
      if (!config || config.pullModels === false) return;
      const apiKey = document.querySelector("#pool-cloud-key").value.trim();
      const baseUrl = document.querySelector("#pool-cloud-baseurl").value.trim() || config.baseUrl || "";
      // 节点 Key 独立计费（不复用主设置）——未填直接拦下，绝不让主进程兜全局云端密钥
      if (!apiKey) {
        poolFetchResult.hidden = false;
        poolFetchResult.textContent = "⚠️ 请先填写该节点的 API Key 再拉取";
        return;
      }
      if (!baseUrl) {
        poolFetchResult.hidden = false;
        poolFetchResult.textContent = "⚠️ 请先填写 API 地址再拉取";
        return;
      }
      poolFetchButton.disabled = true;
      poolFetchButton.textContent = "拉取中…";
      poolFetchResult.hidden = false;
      poolFetchResult.textContent = "正在请求官方模型列表…";
      try {
        const result = await window.agentChatPro.fetchCloudModels({ provider, apiKey, baseUrl });
        if (!result?.ok) {
          poolFetchResult.textContent = `⚠️ ${result?.reason || "拉取失败，请检查密钥和网络"}`;
          return;
        }
        // v3.37.0：存进浮层数据源并自动弹出——用户不用再找输入框里的小三角
        poolModelOptions = result.models || [];
        openPoolModelPopover();
        poolFetchResult.textContent = `✅ 已拉取 ${result.count} 个该 Key 可用的模型，列表已弹出，点一个直接填入（也可手填）`;
      } catch (error) {
        poolFetchResult.textContent = `⚠️ 拉取失败：${error?.message || error}`;
      } finally {
        poolFetchButton.disabled = false;
        setButtonIconLabel(poolFetchButton, "refresh", "拉取", 13); // v3.56.0（UI②）
      }
    });
    // 三个添加块
    // v3.35.7（用户令）：建群对话框不再放思考挡位滑条——思考程度统一在群聊输入栏的
    // 思考面板里按成员叠加调（每成员一节+预计消耗倍数）；池节点保存时不带挡位（留池默认）
    document.querySelector("#pool-cloud-save").addEventListener("click", async () => {
      const status = document.querySelector("#group-setup-status");
      const provider = document.querySelector("#pool-cloud-provider").value;
      const model = document.querySelector("#pool-cloud-model").value.trim();
      try {
        await window.agentChatPro.addAgentPoolCloud({
          name: document.querySelector("#pool-cloud-name").value,
          provider,
          apiKey: document.querySelector("#pool-cloud-key").value,
          model,
          baseURL: document.querySelector("#pool-cloud-baseurl").value
        });
        status.textContent = "云端节点已入池。";
        ["#pool-cloud-name", "#pool-cloud-key", "#pool-cloud-model", "#pool-cloud-baseurl"].forEach((sel) => { document.querySelector(sel).value = ""; });
        await renderSetupPoolList();
        // v3.42.2 修复（用户报障实锤缺口）：工作组勾选框同步刷——SSH/本机实例保存双列表都刷，
        // 云端节点保存原来只刷池列表，用户切到「工作组」tab 看不到刚保存的云端节点
        await renderSetupWgList();
      } catch (error) {
        status.textContent = `保存失败：${error.message || error}`;
      }
    });
    bindInstanceForm("pool-ssh-save", (form) => window.agentChatPro.addAgentPoolInstance({ kind: "ssh", name: form[0].value, profileId: form[1].value, adapter: form[2].value }));
    bindInstanceForm("pool-local-save", (form) => window.agentChatPro.addAgentPoolInstance({ kind: "local", name: form[0].value, engine: form[1].value }));
    document.querySelector("#wg-create").addEventListener("click", createWorkgroupFromForm);
    document.querySelector("#wg-start-chat").addEventListener("click", startWorkgroupChat);
    renderCloudThinkingHint();
  }
  dialog.showModal();
}

function bindInstanceForm(saveId, submitter) {
  document.querySelector(`#${saveId}`).addEventListener("click", async () => {
    const block = document.querySelector(`#${saveId}`).closest(".group-add-block");
    const fields = [...block.querySelectorAll("input[type=text], select")].filter((el) => !el.closest("details").querySelector("summary").textContent.includes("云端"));
    const status = document.querySelector("#group-setup-status");
    try {
      await submitter(fields);
      status.textContent = "实例已入池。";
      block.querySelectorAll("input").forEach((input) => { input.value = ""; });
      await renderSetupPoolList();
      await renderSetupWgList();
    } catch (error) {
      status.textContent = `保存失败：${error.message || error}`;
    }
  });
}

/** 云端节点默认挡位提示（thinking-levels 按家挡位不同——模块二要求按各家范围独立注入） */
function renderCloudThinkingHint() {
  void 0; // 挡位表实时按 provider/model 查询（getThinkingProfile），无需预载
}

/** 建群对话框 boot 期空挂载：全部事件绑定在 openGroupSetup 内懒初始化（dialog.dataset.started） */
function initGroupSetupUI() { void 0; }

async function renderSetupPoolList() {
  const list = document.querySelector("#group-pool-list");
  if (!list) return;
  // v3.42.2 修复（用户报障「不显示云端节点的选项」）：读取失败不再静默吞成空白——
  // 反白显性上报，用户能看到原因而不是误以为池为空
  let nodes = [];
  try {
    nodes = await window.agentChatPro.listAgentPool();
  } catch (error) {
    list.replaceChildren();
    const failed = document.createElement("p");
    failed.className = "group-hint";
    failed.textContent = `⚠️ Agent 池读取失败：${error.message || error}（新建对话不修复此错，请重启应用；仍失败请反馈日志）`;
    list.append(failed);
    return;
  }
  list.replaceChildren();
  if (!nodes.length) {
    const empty = document.createElement("p");
    empty.className = "group-hint";
    empty.textContent = "池为空：先在下方添加 Agent 实例（云端 / SSH / 本机任意组合）。";
    list.append(empty);
    return;
  }
  for (const node of nodes) {
    const row = renderPoolNodeRow(node);
    list.append(row);
  }
}

/** 池节点行：名称 + 类型徽章 + 云端模型/思考挡位滑条（模块二·独立滑条） + 删除 */
function renderPoolNodeRow(node) {
  const row = document.createElement("div");
  row.className = "pool-node-row";
  row.dataset.nodeId = node.id;
  const head = document.createElement("div");
  head.className = "pool-node-head";
  const kindLabel = node.kind === "cloud" ? "云端" : node.kind === "ssh" ? "SSH" : "本机";
  const badge = document.createElement("span");
  badge.className = `pool-kind-badge pool-kind-${node.kind}`;
  badge.textContent = kindLabel;
  const name = document.createElement("span");
  name.className = "pool-node-name";
  name.textContent = `@${node.name}`;
  const key = node.kind === "cloud" ? `${node.cloud?.provider || ""} · ${node.cloud?.model || ""}${node.cloud?.keyTail ? ` · key ${node.cloud.keyTail}` : ""}`
    : node.kind === "ssh" ? `${node.ssh?.profileId || ""} · ${node.ssh?.adapter || ""}` : node.local?.engine || "";
  const meta = document.createElement("span");
  meta.className = "pool-node-meta";
  meta.textContent = key || "（未配置）";
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "pool-remove";
  remove.textContent = "删除";
  remove.addEventListener("click", async () => {
    try {
      await window.agentChatPro.removeAgentPoolNode(node.id);
      await renderSetupPoolList();
      await renderSetupWgList();
    } catch (error) {
      document.querySelector("#group-setup-status").textContent = `删除失败：${error.message || error}`;
    }
  });
  head.append(badge, name, meta, remove);
  row.append(head);
  // v3.35.7（用户令）：建群对话框不再给节点行放思考滑条——只读小字显示当前挡位；
  // 挡位调整统一在群聊输入栏思考面板里按成员叠加调（群聊设置里不出现思考程度）
  if (node.kind === "cloud" && node.thinkingLevel) {
    const levelTag = document.createElement("span");
    levelTag.className = "pool-node-level";
    levelTag.textContent = `思考:${node.thinkingLevel}`;
    levelTag.title = "挡位在群聊输入栏的思考面板里调整（每成员独立）";
    head.append(levelTag);
  }
  return row;
}

let groupSetupSelectedWorkgroupId = "";

async function renderSetupWgList() {
  const list = document.querySelector("#group-wg-list");
  if (!list) return;
  // v3.42.2 修复（用户报障「不显示云端节点的选项」）：读取失败不再静默吞成空白勾选框
  let workgroups = [];
  let nodes = [];
  try {
    [workgroups, nodes] = await Promise.all([
      window.agentChatPro.listWorkgroups(),
      window.agentChatPro.listAgentPool()
    ]);
  } catch (error) {
    list.replaceChildren();
    const failed = document.createElement("p");
    failed.className = "group-hint";
    failed.textContent = `⚠️ 工作组/Agent 池读取失败：${error.message || error}（请重启应用；仍失败请反馈日志）`;
    list.append(failed);
    return;
  }
  list.replaceChildren();
  const checks = document.querySelector("#wg-member-checks");
  checks.replaceChildren();
  // v3.37.0 默认预选最近一次建的工作组（用户实锤「选择确认超级麻烦」）：打开建群对话框即可直接「开始协作」，要换组再点
  if (!groupSetupSelectedWorkgroupId) {
    const latest = (workgroups || []).slice().sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))[0];
    if (latest) groupSetupSelectedWorkgroupId = latest.id;
  }
  const nameById = new Map(nodes.map((node) => [node.id, node.name]));
  for (const group of workgroups) {
    const row = document.createElement("div");
    row.className = "wg-row" + (group.id === groupSetupSelectedWorkgroupId ? " active" : "");
    const title = document.createElement("span");
    title.className = "wg-name";
    title.textContent = group.name;
    const members = document.createElement("span");
    members.className = "wg-members";
    members.textContent = (group.members || []).map((member) => `@${nameById.get(member.agentId) || "?"}`).join(" → ");
    const turns = document.createElement("span");
    turns.className = "wg-turns";
    turns.textContent = `上限 ${group.maxTurns} 轮`;
    const use = document.createElement("button");
    use.type = "button";
    use.className = "wg-use";
    use.textContent = "选择";
    use.addEventListener("click", () => {
      groupSetupSelectedWorkgroupId = group.id;
      void use;
      renderSetupWgList();
    });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "pool-remove";
    remove.textContent = "删除";
    remove.addEventListener("click", async () => {
      try {
        await window.agentChatPro.deleteWorkgroup(group.id);
        if (groupSetupSelectedWorkgroupId === group.id) groupSetupSelectedWorkgroupId = "";
        await renderSetupWgList();
      } catch (error) {
        document.querySelector("#group-setup-status").textContent = `删除失败：${error.message || error}`;
      }
    });
    row.append(title, members, turns, use, remove);
    list.append(row);
  }
  // 成员勾选框（按勾选顺序=自主讨论接力顺序）
  nodes.forEach((node) => {
    const label = document.createElement("label");
    label.className = "wg-member-check";
    const check = document.createElement("input");
    check.type = "checkbox";
    check.value = node.id;
    label.append(check, document.createTextNode(` @${node.name}（${node.kind === "cloud" ? "云端" : node.kind === "ssh" ? "SSH" : "本机"}）`));
    checks.append(label);
  });
  // v3.42.2 修复（用户报障核心：池空时勾选框区域全空白、零引导，用户不知道云端成员要独立入池）：
  // 主设置里的云端连接（provider/key/model）与工作群成员池是两套存储（v3.35.6 规格：成员独立
  // 计费、密钥不与主连接共用）——主连接保存了不等于池里有节点，必须在此给显性引导
  if (!nodes.length) {
    const hint = document.createElement("p");
    hint.className = "group-hint";
    hint.textContent = "还没有可勾选的成员：请切到「Agent 池」页添加节点（云端 / SSH / 本机）。主设置里的云端连接不会自动入池——工作群成员独立计费、密钥单独填，添加后回到这里勾选即可建群。";
    checks.append(hint);
  }
  if (!workgroups.length) {
    const empty = document.createElement("p");
    empty.className = "group-hint";
    empty.textContent = "还没有工作组：勾选成员后创建一个（群主视角）。";
    list.append(empty);
  }
}

async function createWorkgroupFromForm() {
  const status = document.querySelector("#group-setup-status");
  const agentIds = [...document.querySelectorAll("#wg-member-checks input:checked")].map((check) => check.value);
  const name = document.querySelector("#wg-name").value;
  const maxTurns = Number(document.querySelector("#wg-max-turns").value) || 5;
  try {
    await window.agentChatPro.createWorkgroup({ name, agentIds, maxTurns });
    status.textContent = "工作组已创建。";
    document.querySelector("#wg-name").value = "";
    document.querySelectorAll("#wg-member-checks input:checked").forEach((check) => { check.checked = false; });
    await renderSetupWgList();
  } catch (error) {
    status.textContent = `创建失败：${error.message || error}`;
  }
}

/** 「进入群聊」：选中工作组 → 新建 team 对话 → 绑定工作组 → 载入群聊布局 */
async function startWorkgroupChat() {
  const status = document.querySelector("#group-setup-status");
  if (!groupSetupSelectedWorkgroupId) {
    status.textContent = "请先在「工作组」页选择一个工作组。";
    return;
  }
  try {
    const conversation = await window.agentChatPro.createConversation("team");
    await window.agentChatPro.setConversationWorkgroup(conversation.id, groupSetupSelectedWorkgroupId);
    document.querySelector("#group-setup-dialog").close();
    await loadConversation(conversation.id);
    elements.prompt.focus();
  } catch (error) {
    status.textContent = `进入群聊失败：${error.message || error}`;
  }
}
