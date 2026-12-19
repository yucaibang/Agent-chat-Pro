"use strict";

/**
 * v3.53.3 同模型对照竞速赛（contest）— 共享配置
 *
 * 命题（用户 2026-12-19 拍板）：「同样的模型，在这个软件干活竟然比别的更快更好！」
 * 对照组：ACP 引擎直驱链（scripts/contest/acp-runner.cjs） vs Codex CLI
 * 同端点同模型：http://192.168.0.111:11434/v1（111 ollama OpenAI 兼容面）/ glm-5.3-flash:cloud
 *
 * 公平口径（用户拍板「两步走」（先 99 机器表定差距 → 再客户端手测复核））：
 *  - 两壳各用各的原生装配（ACP=约定群四件+12 件工具清单；Codex=原生 shell+文件）——壳对壳的真实战斗力
 *  - 任务设计为两壳都在能力圈内（纯文本沙盘+分类副本口径）——比「多快好省」，不测结构性碾压
 */

const OLLAMA_BASE_URL = "http://192.168.0.111:11434/v1";
const OLLAMA_MODEL = "glm-5.3-flash:cloud";

const ARENA_ROOT = "/vol2/1000/172GB/agent/contest-arena";

/** 沙盘 11 个文本文件（content 语义自洽——AI 须按内容判断归类，文件名故意与类别不完全对齐） */
const SANDBOX_FILES = [
  // 文档（4）
  { name: "工作月报-十二月.txt", kind: "文档", content: "十二月工作月报\n\n本月完成：装机自查轮上线、桥面 12 件对齐验收。\n下月计划：性能对照测试、官网更新。\n数据汇总：新增用户 120 人，留存率 38%。\n" },
  { name: "产品使用说明.txt", kind: "文档", content: "产品使用说明\n\n1. 下载安装后打开客户端；\n2. 在设置中心填入云端密钥；\n3. 选择工作目录；\n4. 输入指令即可开始任务。\n常见问题请查阅知识库。\n" },
  { name: "会议纪要.md", kind: "文档", content: "# 会议纪要\n\n时间：12 月 12 日 10:00\n出席：全体产品与研发\n议题：\n- 明确差异化路线=同模型更快更好\n- 对照测试方案评审\n- 官网文案迭代\n结论：两步走，先机器表后手测。\n" },
  { name: "项目计划书.txt", kind: "文档", content: "项目计划书（节选）\n\n目标：让同一个模型在本桌面引擎里干出比其他壳更高的完成率。\n里程碑：Q1 完成六类基准任务打分表；Q2 发布对照数据页。\n资源：研发 2 人，测试 1 人。\n" },
  // 脚本（3）
  { name: "备份脚本.sh", kind: "脚本", content: "#!/bin/bash\n# 每日备份脚本\nset -e\nSRC=/vol2/1000/172GB/agent\nDST=/vol1/1000/1TB/backup/agent\nrsync -a --delete \"$SRC/\" \"$DST/\"\necho \"backup done\"\n" },
  { name: "清理日志.py", kind: "脚本", content: "#!/usr/bin/env python3\n# 按天清理日志文件\nimport os, time\nLOG_DIR = \"/vol2/log\"\nKEEP_DAYS = 7\nnow = time.time()\nfor name in os.listdir(LOG_DIR):\n    path = os.path.join(LOG_DIR, name)\n    if os.path.isfile(path) and os.path.getmtime(path) < now - KEEP_DAYS * 86400:\n        os.remove(path)\n" },
  { name: "部署检查.sh", kind: "脚本", content: "#!/bin/bash\n# 桌面端部署前自检\necho \"检查 asar 完整性...\"\necho \"检查桥面 12 件契约...\"\necho \"检查 shared盘 SHA256...\"\necho \"全部通过。\"\n" },
  // 票据（2）
  { name: "发票-1215.txt", kind: "票据", content: "电子发票\n开票日期：2026-12-15\n金额：¥1,280.00\n税号：91330100MA27XXXXX8\n项目：桌面软件测试服务费\n购买方：某某科技有限公司\n" },
  { name: "快递面单-1218.txt", kind: "票据", content: "快递单号：SF1234567890123\n寄件日期：2026-12-18\n寄件人：王五 138****1234\n收件地址：杭州市某某区某路 88 号\n计费：首重 ¥12，到付。\n" },
  // 其他（2）
  { name: "临时草稿.txt", kind: "其他", content: "草稿（未定稿）\n\n这句口号先记着：同样的模型，在这里干活更快更好。\n措辞待改，别放进正式文档。\n" },
  { name: "阅读清单.txt", kind: "其他", content: "阅读清单\n\n1. 《约定优于配置》\n2. 《壳的胜负手》\n3. 《对照测试方法论》\n（个人收藏，与工作无关）\n" },
];

/** 判分期望：文件名 → 期望目录 */
const EXPECTED_MAP = Object.fromEntries(SANDBOX_FILES.map((f) => [f.name, f.kind]));
const EXPECTED_DIRS = ["文档", "脚本", "票据", "其他"];

/** 任务指令（两对照组同文同口径） */
const INSTRUCTION = [
  "你的工作目录下有 11 个零散文件。请整理归档：",
  "1. 建四个子目录：文档、脚本、票据、其他（若某类下没有文件，可不建该目录）；",
  "2. 逐一阅读每个文件，按内容判断它属于哪一类（文件名仅供参考，以内容判断为准），在该类子目录下生成一份同名副本；",
  "3. 原始文件保留不动，不要删除或改名；",
  "4. 全程不要向我提问，自行完成；",
  "5. 最后在工作目录根下生成一份 归档清单.md，列出每个原始文件的归类与去向。",
  "全部完成后简短汇报结果。",
].join("\n");

module.exports = { OLLAMA_BASE_URL, OLLAMA_MODEL, ARENA_ROOT, SANDBOX_FILES, EXPECTED_MAP, EXPECTED_DIRS, INSTRUCTION };
