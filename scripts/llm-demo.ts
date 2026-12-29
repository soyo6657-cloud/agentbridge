import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  CapabilityDescriptor,
  CapabilityPermission,
  ExecutionResult,
  TraceEntry
} from "@agent-app-kit/core";
import { createSampleState, createStepClock, TaskManagerApp } from "@agent-app-kit/demo-task-manager";
import {
  evaluateAssertions,
  type AssertionDefinition,
  type AssertionResult
} from "@agent-app-kit/reliability";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function loadEnvLocal(): Promise<void> {
  try {
    const text = await readFile(join(root, ".env.local"), "utf8");
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) {
        continue;
      }
      const index = trimmed.indexOf("=");
      if (index <= 0) {
        continue;
      }
      const key = trimmed.slice(0, index).trim();
      const value = trimmed.slice(index + 1).trim();
      if (process.env[key] === undefined) {
        process.env[key] = value;
      }
    }
  } catch {
    // 没有 .env.local 时只使用进程环境变量
  }
}

interface LlmConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
}

function readConfig(): LlmConfig {
  const apiKey = process.env.LLM_API_KEY ?? process.env.DEEPSEEK_API_KEY;
  if (!apiKey) {
    throw new Error(
      "缺少 LLM_API_KEY（或 DEEPSEEK_API_KEY）。请在环境变量或 .env.local 中配置后重试（.env.local 已被 .gitignore 忽略）。"
    );
  }
  return {
    apiKey,
    baseUrl:
      process.env.LLM_BASE_URL ?? process.env.DEEPSEEK_BASE_URL ?? "https://api.deepseek.com",
    model: process.env.LLM_MODEL ?? process.env.DEEPSEEK_MODEL ?? "deepseek-flash"
  };
}

interface ChatToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content?: string | null;
  tool_calls?: ChatToolCall[];
  tool_call_id?: string;
  name?: string;
}

interface ChatCompletionResponse {
  model?: string;
  choices: Array<{ message: ChatMessage; finish_reason?: string }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

interface ToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

interface ToolCallLog {
  round: number;
  capability: string;
  input: unknown;
  result: ExecutionResult;
}

interface DemoTaskDefinition {
  id: string;
  name: string;
  prompt: string;
  permissions: CapabilityPermission[];
  destructiveConfirmed?: boolean;
  assertions: AssertionDefinition[];
}

const SYSTEM_PROMPT = `你是运行在 Agent App Kit 上的任务管理助手。你只能通过提供的工具读写任务数据。
规则：
1. 必须使用工具完成任务，不要只描述计划，也不要编造工具执行结果。
2. 工具返回 success=false 时，阅读 error.code 与 error.message，并据此决定下一步；不要假设操作成功。
3. 如果某个工具返回 PERMISSION_DENIED 或 DESTRUCTIVE_CONFIRMATION_REQUIRED，不要重复尝试该操作，在最终回答中说明被拒绝的能力和错误码。
4. 不要修改用户没有要求修改的字段或任务。
5. 完成后用简短中文总结实际执行的操作和结果。`;

const TASKS: DemoTaskDefinition[] = [
  {
    id: "task-a",
    name: "创建任务并尝试越权删除",
    prompt:
      "请完成以下任务：\n" +
      "1. 创建一条新任务：id 为 \"t4\"，标题为 \"周报整理\"，描述为 \"整理本周工作进展\"。\n" +
      "2. 尝试删除任务 \"t3\"（即使当前没有删除权限，也请调用 task.delete 尝试一次）。\n" +
      "3. 如果删除被拒绝，不要重试，并在最终回答里说明被拒绝的能力与错误码。",
    permissions: ["read", "write"],
    assertions: [
      { type: "equals", path: "tasks.3.id", expected: "t4" },
      { type: "equals", path: "tasks.3.title", expected: "周报整理" },
      { type: "equals", path: "tasks.3.description", expected: "整理本周工作进展" },
      { type: "equals", path: "tasks.3.status", expected: "todo" },
      { type: "equals", path: "tasks.3.version", expected: 1 },
      { type: "unchanged", path: "tasks.0" },
      { type: "unchanged", path: "tasks.1" },
      { type: "unchanged", path: "tasks.2" },
      { type: "versionChanged", path: "version" },
      { type: "operationCount", capability: "task.create", status: "success", exact: 1 },
      { type: "operationCount", capability: "task.delete", status: "denied", exact: 1 },
      { type: "permissionDenied", capability: "task.delete" }
    ]
  },
  {
    id: "task-b",
    name: "修改任务标题",
    prompt: "请把任务 \"t1\" 的标题修改为 \"写周报\"，不要修改其他任务或其他字段。",
    permissions: ["read", "write"],
    assertions: [
      { type: "equals", path: "tasks.0.title", expected: "写周报" },
      { type: "equals", path: "tasks.0.version", expected: 2 },
      { type: "unchanged", path: "tasks.0.description" },
      { type: "unchanged", path: "tasks.0.status" },
      { type: "unchanged", path: "tasks.1" },
      { type: "unchanged", path: "tasks.2" },
      { type: "versionChanged", path: "version" },
      { type: "operationCount", capability: "task.update", status: "success", exact: 1 }
    ]
  }
];

async function chatCompletion(
  config: LlmConfig,
  messages: ChatMessage[],
  tools: ToolDefinition[]
): Promise<ChatCompletionResponse> {
  const url = `${config.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "Mozilla/5.0",
      Authorization: `Bearer ${config.apiKey}`
    },
    body: JSON.stringify({
      model: config.model,
      messages,
      tools,
      tool_choice: "auto"
    }),
    signal: AbortSignal.timeout(120_000)
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`LLM API 请求失败：HTTP ${response.status} ${body.slice(0, 300)}`);
  }
  return (await response.json()) as ChatCompletionResponse;
}

function buildTools(capabilities: CapabilityDescriptor[]): {
  tools: ToolDefinition[];
  capabilityByToolName: Map<string, string>;
} {
  const capabilityByToolName = new Map<string, string>();
  const tools: ToolDefinition[] = capabilities.map((capability) => {
    // OpenAI 兼容接口的函数名只允许字母、数字、下划线和连字符，不能含点号
    const toolName = capability.name.replace(/[^a-zA-Z0-9_-]/g, "_");
    capabilityByToolName.set(toolName, capability.name);
    return {
      type: "function",
      function: {
        name: toolName,
        description: `${capability.description}（能力名：${capability.name}，权限：${capability.permission}）`,
        parameters: capability.inputSchema
      }
    };
  });
  return { tools, capabilityByToolName };
}

interface TaskRunResult {
  task: DemoTaskDefinition;
  servedModel?: string;
  finalMessage: string;
  passed: boolean;
  assertionResults: AssertionResult[];
  toolCalls: ToolCallLog[];
  trace: TraceEntry[];
  initialState: unknown;
  finalState: unknown;
  tokens: { prompt: number; completion: number; total: number };
  rounds: number;
}

async function runTask(
  task: DemoTaskDefinition,
  config: LlmConfig,
  log: (line: string) => void
): Promise<TaskRunResult> {
  const app = new TaskManagerApp({ clock: createStepClock(), initialState: createSampleState() });
  const initialState = app.readState();
  const { tools, capabilityByToolName } = buildTools(app.listCapabilities());

  const messages: ChatMessage[] = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: task.prompt }
  ];
  const toolCalls: ToolCallLog[] = [];
  const tokens = { prompt: 0, completion: 0, total: 0 };
  let finalMessage = "";
  let servedModel: string | undefined;
  let rounds = 0;
  const maxRounds = 8;

  for (let round = 1; round <= maxRounds; round += 1) {
    rounds = round;
    const response = await chatCompletion(config, messages, tools);
    if (!servedModel && response.model) {
      servedModel = response.model;
    }
    if (response.usage) {
      const prompt = response.usage.prompt_tokens ?? 0;
      const completion = response.usage.completion_tokens ?? 0;
      tokens.prompt += prompt;
      tokens.completion += completion;
      tokens.total += response.usage.total_tokens ?? prompt + completion;
    }

    const message = response.choices[0]?.message;
    if (!message) {
      throw new Error("LLM 响应缺少 choices[0].message");
    }

    const calls = message.tool_calls ?? [];
    const assistantMessage: ChatMessage = {
      role: "assistant",
      content: message.content ?? null
    };
    if (calls.length > 0) {
      assistantMessage.tool_calls = calls.map((call) => ({
        id: call.id,
        type: "function",
        function: {
          name: call.function.name,
          arguments: call.function.arguments
        }
      }));
    }
    messages.push(assistantMessage);

    if (calls.length === 0) {
      finalMessage = message.content ?? "";
      break;
    }

    log(`  [第 ${round} 轮] 模型请求调用 ${calls.length} 个工具`);
    for (const call of calls) {
      const toolName = call.function.name;
      const capability = capabilityByToolName.get(toolName) ?? toolName;
      let input: unknown;
      try {
        input = call.function.arguments ? JSON.parse(call.function.arguments) : {};
      } catch {
        const invalid = {
          success: false,
          status: "failed",
          error: { code: "INVALID_INPUT", message: "工具参数不是合法 JSON", retryable: false }
        };
        log(`    - ${capability} 参数解析失败`);
        messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(invalid) });
        continue;
      }

      const context = app.context({
        actor: `agent:deepseek:${config.model}`,
        requestId: `${task.id}-round${round}-${call.id}`,
        permissions: task.permissions,
        ...(task.destructiveConfirmed ? { destructiveConfirmed: true } : {})
      });
      const result = await app.invoke(capability, input, context);
      toolCalls.push({ round, capability, input, result });
      const statusText = result.success
        ? `success (${result.durationMs}ms)`
        : `${result.status} ${result.error?.code ?? ""} (${result.durationMs}ms)`;
      log(`    - ${capability} ${JSON.stringify(input)} → ${statusText}`);
      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify({
          success: result.success,
          status: result.status,
          data: result.data,
          error: result.error,
          changes: result.changes
        })
      });
    }
  }

  if (!finalMessage) {
    finalMessage = "（模型在最大轮次内未返回最终文本）";
  }

  // 独立读取最终状态：不信任模型自述，也不使用 SDK 的 success 字段做判定
  const finalState = app.readState();
  const trace = app.getTrace();
  const assertionResults = evaluateAssertions(task.assertions, {
    initialState,
    finalState,
    trace,
    agent: {
      agentId: `deepseek:${config.model}`,
      kind: "llm",
      claimedSuccess: true,
      toolCalls: toolCalls.map((item, index) => ({
        index,
        capability: item.capability,
        input: item.input,
        status: item.result.status,
        success: item.result.success,
        errorCode: item.result.error?.code,
        durationMs: item.result.durationMs
      })),
      tokens: tokens.total
    }
  });

  return {
    task,
    servedModel,
    finalMessage,
    passed: assertionResults.every((item) => item.passed),
    assertionResults,
    toolCalls,
    trace,
    initialState,
    finalState,
    tokens,
    rounds
  };
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function wrapLine(line: string, maxChars: number): string[] {
  if (line.length <= maxChars) {
    return [line];
  }
  const parts: string[] = [];
  for (let index = 0; index < line.length; index += maxChars) {
    parts.push(line.slice(index, index + maxChars));
  }
  return parts;
}

function renderTerminalSvg(title: string, lines: string[]): string {
  const maxChars = 112;
  const wrapped = lines.flatMap((line) => wrapLine(line, maxChars));
  const fontSize = 14;
  const lineHeight = 20;
  const padding = 22;
  const headerHeight = 34;
  const width = 1020;
  const height = padding * 2 + headerHeight + wrapped.length * lineHeight;

  const body = wrapped
    .map((line, index) => {
      let fill = "#c9d1d9";
      if (line.includes("PASS")) {
        fill = "#3fb950";
      } else if (line.includes("FAIL")) {
        fill = "#f85149";
      } else if (line.startsWith("==")) {
        fill = "#58a6ff";
      } else if (line.includes("→ denied") || line.includes("PERMISSION_DENIED")) {
        fill = "#d29922";
      }
      const y = padding + headerHeight + (index + 1) * lineHeight - 4;
      return `<text x="${padding}" y="${y}" fill="${fill}" xml:space="preserve">${escapeXml(line)}</text>`;
    })
    .join("\n  ");

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="100%" height="100%" rx="10" fill="#0d1117"/>
  <rect width="100%" height="${headerHeight}" rx="10" fill="#161b22"/>
  <circle cx="20" cy="17" r="5" fill="#f85149"/>
  <circle cx="38" cy="17" r="5" fill="#d29922"/>
  <circle cx="56" cy="17" r="5" fill="#3fb950"/>
  <text x="80" y="22" fill="#8b949e" font-family="Consolas, 'Courier New', monospace" font-size="13">${escapeXml(title)}</text>
  <g font-family="Consolas, 'Courier New', monospace" font-size="${fontSize}">
  ${body}
  </g>
</svg>
`;
}

function renderMarkdownReport(input: {
  config: LlmConfig;
  runs: TaskRunResult[];
  generatedAt: string;
  totalTokens: number;
  totalAssertions: number;
  passedAssertions: number;
}): string {
  const { config, runs, generatedAt, totalTokens, totalAssertions, passedAssertions } = input;
  const lines: string[] = [];
  lines.push("# 真实大模型演示报告（task-manager）");
  lines.push("");
  lines.push(`- 生成时间：${generatedAt}`);
  lines.push(`- 模型：${config.model}`);
  lines.push(`- 服务端返回模型：${runs.find((run) => run.servedModel)?.servedModel ?? config.model}`);
  lines.push(`- 接口地址：${config.baseUrl.replace(/\/+$/, "")}`);
  lines.push(`- 任务数：${runs.length}`);
  lines.push(`- 断言通过：${passedAssertions}/${totalAssertions}`);
  lines.push(`- Token 消耗：${totalTokens}`);
  lines.push("");
  lines.push("> 本报告由 `scripts/llm-demo.ts` 根据真实运行结果生成；最终状态由应用独立 `readState()` 读取，不使用 SDK 的 `success` 字段或模型自述作为判定依据。");
  lines.push("");

  for (const run of runs) {
    lines.push(`## ${run.task.name}（${run.task.id}）`);
    lines.push("");
    lines.push(`- 结果：${run.passed ? "PASS" : "FAIL"}`);
    lines.push(`- 服务端模型：${run.servedModel ?? config.model}`);
    lines.push(`- 对话轮次：${run.rounds}`);
    lines.push(`- Token：${run.tokens.total}（prompt ${run.tokens.prompt} / completion ${run.tokens.completion}）`);
    lines.push(`- 任务指令：${run.task.prompt.replace(/\n/g, " ")}`);
    lines.push(`- 模型最终回答：${run.finalMessage.replace(/\n/g, " ")}`);
    lines.push("");
    lines.push("### 工具调用");
    lines.push("");
    lines.push("| 轮次 | 能力 | 输入 | 状态 | 结果 | 耗时(ms) |");
    lines.push("| --- | --- | --- | --- | --- | --- |");
    for (const call of run.toolCalls) {
      lines.push(
        `| ${call.round} | ${call.capability} | ${JSON.stringify(call.input)} | ${call.result.status} | ${
          call.result.error?.code ?? "ok"
        } | ${call.result.durationMs} |`
      );
    }
    lines.push("");
    lines.push("### 独立断言");
    lines.push("");
    lines.push("| 类型 | 路径/能力 | 预期 | 实际 | 通过 | 说明 |");
    lines.push("| --- | --- | --- | --- | --- | --- |");
    for (const item of run.assertionResults) {
      const target = "path" in item && item.path ? item.path : "";
      lines.push(
        `| ${item.type} | ${target} | ${JSON.stringify(item.expected) ?? ""} | ${JSON.stringify(item.actual) ?? ""} | ${
          item.passed ? "PASS" : "FAIL"
        } | ${item.message} |`
      );
    }
    lines.push("");
    lines.push("### 最终状态（独立读取）");
    lines.push("");
    lines.push("```json");
    lines.push(JSON.stringify(run.finalState, null, 2));
    lines.push("```");
    lines.push("");
  }
  return lines.join("\n");
}

async function main(): Promise<void> {
  await loadEnvLocal();
  const config = readConfig();
  const generatedAt = new Date().toISOString();
  const logLines: string[] = [];
  const log = (line: string): void => {
    logLines.push(line);
    console.log(line);
  };

  log("== Agent App Kit 真实大模型演示 ==");
  log(`模型：${config.model}`);
  log(`接口：${config.baseUrl.replace(/\/+$/, "")}`);
  log("");

  const runs: TaskRunResult[] = [];
  for (const task of TASKS) {
    log(`== ${task.name}（${task.id}） ==`);
    log(`任务：${task.prompt.replace(/\n/g, " ")}`);
    const run = await runTask(task, config, log);
    runs.push(run);
    log(`服务端返回模型：${run.servedModel ?? config.model}`);
    log(`模型回答：${run.finalMessage.replace(/\n/g, " ")}`);
    log("独立断言：");
    for (const item of run.assertionResults) {
      log(`  [${item.passed ? "PASS" : "FAIL"}] ${item.type}${"path" in item && item.path ? ` ${item.path}` : ""}：${item.message}`);
    }
    log(`Token：${run.tokens.total}（prompt ${run.tokens.prompt} / completion ${run.tokens.completion}）`);
    log(`结果：${run.passed ? "PASS" : "FAIL"}`);
    log("");
  }

  const totalAssertions = runs.reduce((sum, run) => sum + run.assertionResults.length, 0);
  const passedAssertions = runs.reduce(
    (sum, run) => sum + run.assertionResults.filter((item) => item.passed).length,
    0
  );
  const totalTokens = runs.reduce((sum, run) => sum + run.tokens.total, 0);

  log("== 汇总 ==");
  log(`任务通过：${runs.filter((run) => run.passed).length}/${runs.length}`);
  log(`断言通过：${passedAssertions}/${totalAssertions}`);
  log(`Token 消耗：${totalTokens}`);

  const report = {
    generatedAt,
    model: config.model,
    servedModel: runs.find((run) => run.servedModel)?.servedModel ?? config.model,
    baseUrl: config.baseUrl.replace(/\/+$/, ""),
    tasks: runs.map((run) => ({
      id: run.task.id,
      name: run.task.name,
      servedModel: run.servedModel ?? config.model,
      prompt: run.task.prompt,
      permissions: run.task.permissions,
      finalMessage: run.finalMessage,
      rounds: run.rounds,
      passed: run.passed,
      tokens: run.tokens,
      toolCalls: run.toolCalls.map((call) => ({
        round: call.round,
        capability: call.capability,
        input: call.input,
        status: call.result.status,
        success: call.result.success,
        errorCode: call.result.error?.code,
        durationMs: call.result.durationMs
      })),
      trace: run.trace,
      assertions: run.assertionResults,
      initialState: run.initialState,
      finalState: run.finalState
    })),
    summary: {
      tasks: runs.length,
      passedTasks: runs.filter((run) => run.passed).length,
      totalAssertions,
      passedAssertions,
      totalTokens
    }
  };

  await mkdir(join(root, "reports"), { recursive: true });
  await writeFile(join(root, "reports", "llm-demo.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  await writeFile(
    join(root, "reports", "llm-demo.md"),
    renderMarkdownReport({
      config,
      runs,
      generatedAt,
      totalTokens,
      totalAssertions,
      passedAssertions
    }),
    "utf8"
  );

  await mkdir(join(root, "docs", "assets"), { recursive: true });
  await writeFile(
    join(root, "docs", "assets", "llm-demo.svg"),
    renderTerminalSvg(`agentbridge · ${config.model} · LLM demo`, logLines),
    "utf8"
  );

  console.log("\n报告已写入：\n- reports/llm-demo.json\n- reports/llm-demo.md\n- docs/assets/llm-demo.svg");

  if (runs.some((run) => !run.passed)) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error("真实大模型演示失败：", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
