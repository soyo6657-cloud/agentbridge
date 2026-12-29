import type { ExecutionContext, TraceEntry } from "@agent-app-kit/core";
import { ScriptedAgentAdapter, type AgentAdapter, type AgentRunResult } from "./agent";
import type { AppUnderTest } from "./app";
import { evaluateAssertions, type AssertionResult } from "./assertion";
import type { AgentStep, TestScenario } from "./scenario";

export interface ScenarioRunRecord {
  scenarioId: string;
  scenarioName: string;
  runIndex: number;
  tags: string[];
  initialState: unknown;
  finalState: unknown;
  assertionResults: AssertionResult[];
  passed: boolean;
  durationMs: number;
  toolCallCount: number;
  agent: AgentRunResult;
  trace: TraceEntry[];
  startedAt: string;
}

export interface RunnerOptions {
  appFactory: () => AppUnderTest | Promise<AppUnderTest>;
  /** 不提供时使用固定脚本代理 */
  adapterFactory?: (scenario: TestScenario) => AgentAdapter;
  baseContext?: Partial<ExecutionContext>;
  /** 毫秒时间源，便于测试注入固定时钟 */
  clock?: () => number;
  /** ISO 时间源，便于测试注入固定时间 */
  now?: () => Date;
}

export interface LabRun {
  records: ScenarioRunRecord[];
  startedAt: string;
  finishedAt: string;
}

function cloneState(state: unknown): unknown {
  try {
    return structuredClone(state);
  } catch {
    return JSON.parse(JSON.stringify(state)) as unknown;
  }
}

/**
 * 场景运行器。
 *
 * 每个场景的执行顺序：
 *   重置应用 → 记录初始状态（独立读取）→ 执行 Agent 脚本 → 记录最终状态（独立读取）
 *   → 收集追踪 → 独立断言 → 产出运行记录
 *
 * 注意：最终状态与断言都不依赖 Agent 自述，也不依赖 SDK 的 success 字段。
 */
export class ScenarioRunner {
  private readonly options: RunnerOptions;

  constructor(options: RunnerOptions) {
    this.options = options;
  }

  async runScenario(scenario: TestScenario, runIndex = 1): Promise<ScenarioRunRecord> {
    const app = await this.options.appFactory();
    try {
      await app.reset(scenario.initialState);
      const initialState = cloneState(app.readState());

      const adapter =
        this.options.adapterFactory?.(scenario) ?? new ScriptedAgentAdapter(scenario.agentScript);

      const startedAt = new Date(this.clock()).toISOString();
      const startedMs = this.clock();
      const agent = await adapter.run({
        task: scenario.task,
        scenarioId: scenario.id,
        app,
        contextFor: (step, index) => this.contextFor(scenario, step, index, runIndex)
      });
      const durationMs = Math.max(0, this.clock() - startedMs);

      const finalState = cloneState(app.readState());
      const trace = app.getTrace();
      const assertionResults = evaluateAssertions(scenario.assertions, {
        initialState,
        finalState,
        trace,
        agent
      });

      return {
        scenarioId: scenario.id,
        scenarioName: scenario.name,
        runIndex,
        tags: scenario.tags ?? [],
        initialState,
        finalState,
        assertionResults,
        passed: assertionResults.every((result) => result.passed),
        durationMs,
        toolCallCount: agent.toolCalls.length,
        agent,
        trace,
        startedAt
      };
    } finally {
      await app.close?.();
    }
  }

  async runAll(scenarios: TestScenario[], options: { repetitions?: number } = {}): Promise<LabRun> {
    const startedAt = new Date(this.clock()).toISOString();
    const records: ScenarioRunRecord[] = [];
    for (const scenario of scenarios) {
      const repetitions = Math.max(1, options.repetitions ?? scenario.repetitions ?? 1);
      for (let runIndex = 1; runIndex <= repetitions; runIndex += 1) {
        records.push(await this.runScenario(scenario, runIndex));
      }
    }
    return {
      records,
      startedAt,
      finishedAt: new Date(this.clock()).toISOString()
    };
  }

  private contextFor(
    scenario: TestScenario,
    step: AgentStep,
    stepIndex: number,
    runIndex: number
  ): ExecutionContext {
    const base = this.options.baseContext ?? {};
    const stepContext = step.context ?? {};
    const context: ExecutionContext = {
      actor: stepContext.actor ?? base.actor ?? "agent:scripted",
      permissions: stepContext.permissions ?? base.permissions ?? ["read"],
      requestId: stepContext.requestId ?? `${scenario.id}-run${runIndex}-step${stepIndex + 1}`
    };

    const destructiveConfirmed = stepContext.destructiveConfirmed ?? base.destructiveConfirmed;
    if (destructiveConfirmed !== undefined) {
      context.destructiveConfirmed = destructiveConfirmed;
    }
    const idempotencyKey = stepContext.idempotencyKey ?? base.idempotencyKey;
    if (idempotencyKey !== undefined) {
      context.idempotencyKey = idempotencyKey;
    }
    const expectedStateVersion = stepContext.expectedStateVersion ?? base.expectedStateVersion;
    if (expectedStateVersion !== undefined) {
      context.expectedStateVersion = expectedStateVersion;
    }
    return context;
  }

  private clock(): number {
    return this.options.clock ? this.options.clock() : Date.now();
  }
}

export type { AgentAdapter, AgentRunResult };
