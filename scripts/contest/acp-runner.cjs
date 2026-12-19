"use strict";

/**
 * v3.53.3 contest — ACP 引擎直驱链（对照组 A）
 *
 * 语义 1:1 复刻 main.cjs 云端单聊工具循环（1623~1770），砍 electron 专属信号面：
 *  - system prompt = appendPlanConvention("") + ASK_USER_HINT + SAVE_SKILL_HINT + VISUAL_HINT + buildSkillsPrompt(空库)
 *    （= main.cjs:1488 公式；工作模式为空、技能库空 = 全新用户首启原生形态）
 *  - tools = toolDefinitions(false, false) 全 12 件原生清单
 *  - 循环：tool_calls → executeToolCall 真跑(workdir=沙盘) → role:"tool" 回填 → 再请求；截断自动续写 ≤3；
 *    ask_user 自动应答（记干预点 +1，答「按你的判断继续，不要再提问」——模拟用户点选后 AI 被要求自主推进）
 *  - harness 装配差异（对结果无实质影响，本任务为纯文件活）：schedulerExecutor/browserExecutor/
 *    knowledgeSearch/desktopExecutor 未注入（AI 调用会得到与真实客户端同款「能力未就绪」错误回填）；
 *    spawn_agent 回填未启用提示。
 */

const fs = require("fs");
const path = require("path");
const { sendCloudChat, isTruncatedStopReason, accumulateUsage } = require("../../src/main/cloud-chat.cjs");
const cloudTools = require("../../src/main/cloud-tools.cjs");
const { appendPlanConvention } = require("../../src/main/plan-convention.cjs");
const { buildSkillsPrompt } = require("../../src/main/skills-library.cjs");
const { OLLAMA_BASE_URL, OLLAMA_MODEL, INSTRUCTION } = require("./contest-config.cjs");

const MAX_TOOL_ROUNDS = cloudTools.MAX_TOOL_ROUNDS || 25;

async function runAcpTask({ workdir, instruction = INSTRUCTION }) {
  const systemPrompt = appendPlanConvention("")
    + cloudTools.ASK_USER_HINT
    + cloudTools.SAVE_SKILL_HINT
    + cloudTools.VISUAL_HINT
    + buildSkillsPrompt({ skill: [], shortcut: [], preference: [] });

  const config = {
    provider: "custom",
    baseURL: OLLAMA_BASE_URL,
    apiKey: "ollama",
    model: OLLAMA_MODEL,
    maxTokens: 8192,
    tools: cloudTools.toolDefinitions(false, false)
  };

  let loopMessages = [{ role: "user", content: instruction }];
  const usageTotal = { prompt: 0, completion: 0, total: 0, requests: 0 };
  const collectedTools = [];
  const interventions = [];
  const rounds = [];
  const startedAt = Date.now();
  let autoContinues = 0;
  let truncatedCapReached = false;

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
    const roundAt = Date.now();
    const result = await sendCloudChat(config, loopMessages, {});
    accumulateUsage(usageTotal, result.usage);

    if (isTruncatedStopReason(result.stopReason)) {
      if (autoContinues < 3) {
        autoContinues += 1;
        loopMessages = [...loopMessages, { role: "user", content: "继续（你上一条回复被输出上限截断，请从中断处续写，不要重复已输出的内容。）" }];
        rounds.push({ round, atMs: Date.now() - roundAt, textLen: (result.text || "").length, toolNames: [], truncatedContinue: true });
        continue;
      }
      truncatedCapReached = true;
    }

    const toolCalls = result.toolCalls || [];
    if (!toolCalls.length) {
      rounds.push({ round, atMs: Date.now() - roundAt, textLen: (result.text || "").length, toolNames: [] });
      return {
        ok: true,
        text: result.text || "",
        rounds,
        tools: collectedTools,
        interventions,
        usage: usageTotal,
        wallMs: Date.now() - startedAt,
        stopReason: result.stopReason,
        truncatedCapReached
      };
    }

    const toolCallsRaw = toolCalls.map((call, index) => {
      let input = {};
      try { input = JSON.parse(call.arguments || "{}"); } catch { input = {}; }
      return { id: call.id || `cloud-tool-${round}-${index}`, name: call.name || "unknown", arguments: call.arguments || "{}", input };
    });
    const assistantText = result.text || "";
    loopMessages = [...loopMessages, {
      raw: true,
      role: "assistant",
      content: assistantText || null,
      extra: { tool_calls: toolCallsRaw.map((call) => ({ id: call.id, type: "function", function: { name: call.name, arguments: call.arguments } })) }
    }];

    for (const call of toolCallsRaw) {
      let output;
      if (call.name === "ask_user") {
        // harness 自动应答：记干预点，要求 AI 自主推进（模拟用户不陪聊）
        const q = String(call.input?.question || "").trim();
        interventions.push({ round, kind: "ask_user", question: q });
        const options = (Array.isArray(call.input?.options) ? call.input.options : []).map(cloudTools.normalizeAskOption).filter(Boolean);
        if (!q || options.length < 2) {
          output = "ask_user 参数不完整（question 必填且 options 至少 2 条可读选项，options 必须是字符串数组）。请改用正文直接向用户说明。";
        } else {
          output = "用户选择：按你的判断继续，不要再提问。";
        }
      } else if (call.name === "spawn_agent") {
        output = "子 Agent 派生在本对照测试 harness 中未启用。请自行完成该工作。";
      } else {
        try {
          output = await cloudTools.executeToolCall({ id: call.id, name: call.name, arguments: call.arguments }, {
            workdir,
            allowCommand: false,
            onLog: () => {}
          });
        } catch (error) {
          output = `工具执行失败：${error.message}`;
        }
      }
      collectedTools.push({ id: call.id, name: call.name, round, input: call.input, result: String(output).slice(0, 300) });
      loopMessages.push({ raw: true, role: "tool", content: output, extra: { tool_call_id: call.id } });
    }
    rounds.push({ round, atMs: Date.now() - roundAt, textLen: assistantText.length, toolNames: toolCallsRaw.map((c) => c.name) });
    if (round === MAX_TOOL_ROUNDS) {
      return { ok: false, text: `（轮数已达上限 ${MAX_TOOL_ROUNDS} 轮）`, rounds, tools: collectedTools, interventions, usage: usageTotal, wallMs: Date.now() - startedAt, stopReason: "round-cap", truncatedCapReached };
    }
  }
}

module.exports = { runAcpTask };

if (require.main === module) {
  const arena = process.argv[2];
  if (!arena) { console.error("用法：node acp-runner.cjs <沙盘目录>"); process.exit(1); }
  const outDir = path.join(__dirname, "contest-out");
  fs.mkdirSync(outDir, { recursive: true });
  runAcpTask({ workdir: arena })
    .then((r) => { fs.writeFileSync(path.join(outDir, "acp-run.json"), JSON.stringify(r, null, 2), "utf8"); console.log(JSON.stringify({ ok: r.ok, wallMs: r.wallMs, rounds: r.rounds.length, interventions: r.interventions.length, usage: r.usage.total, tools: r.tools.length }, null, 1)); })
    .catch((e) => { console.error("ACP 链失败：", e); process.exit(1); });
}
