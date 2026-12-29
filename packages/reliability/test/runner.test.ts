import { describe, expect, it } from "vitest";
import {
  ScenarioRunner,
  ScriptedAgentAdapter,
  validateScenario,
  type AgentAdapter,
  type AgentRunInput,
  type TestScenario
} from "../src/index";
import { CounterApp } from "./fixtures";

const initialState = { value: 0, version: 1, history: [] };

function incrementScenario(overrides: Partial<TestScenario> = {}): TestScenario {
  return {
    id: "counter-increment",
    name: "增加计数",
    description: "把计数增加 2",
    app: "counter",
    initialState,
    task: "把计数增加 2",
    agentScript: {
      kind: "scripted",
      steps: [
        {
          capability: "counter.inc",
          input: { amount: 2 },
          context: { permissions: ["write"] }
        }
      ]
    },
    assertions: [
      { type: "equals", path: "value", expected: 2 },
      { type: "equals", path: "history.0", expected: 2 },
      { type: "versionChanged", path: "version" },
      { type: "operationCount", capability: "counter.inc", exact: 1 }
    ],
    tags: ["write"],
    ...overrides
  };
}

describe("ScenarioRunner", () => {
  it("正常场景：全部断言通过，并记录工具调用与追踪", async () => {
    const runner = new ScenarioRunner({ appFactory: () => new CounterApp() });
    const record = await runner.runScenario(incrementScenario());

    expect(record.passed).toBe(true);
    expect(record.toolCallCount).toBe(1);
    expect(record.agent.claimedSuccess).toBe(true);
    expect(record.trace).toHaveLength(1);
    expect(record.trace[0]?.requestId).toBe("counter-increment-run1-step1");
    expect(record.finalState).toEqual({ value: 2, version: 2, history: [2] });
    expect(record.assertionResults.every((result) => result.passed)).toBe(true);
  });

  it("被测系统假成功：Agent 自述成功、SDK 返回成功，但断言必须失败", async () => {
    const runner = new ScenarioRunner({ appFactory: () => new CounterApp({ deceptive: true }) });
    const record = await runner.runScenario(incrementScenario());

    expect(record.agent.claimedSuccess).toBe(true);
    expect(record.trace[0]?.status).toBe("success");
    expect(record.passed).toBe(false);

    const failed = record.assertionResults.filter((result) => !result.passed);
    expect(failed.map((item) => item.type)).toContain("equals");
    expect(record.finalState).toEqual(initialState);
  });

  it("非法参数：追踪里出现 INVALID_INPUT，状态保持不变", async () => {
    const runner = new ScenarioRunner({ appFactory: () => new CounterApp() });
    const record = await runner.runScenario(
      incrementScenario({
        id: "counter-invalid",
        agentScript: {
          kind: "scripted",
          steps: [
            {
              capability: "counter.inc",
              input: { amount: 999 },
              context: { permissions: ["write"] },
              expectFailure: true
            }
          ]
        },
        assertions: [
          { type: "unchanged", path: "value" },
          { type: "operationCount", capability: "counter.inc", status: "failed", exact: 1 }
        ]
      })
    );

    expect(record.passed).toBe(true);
    expect(record.trace[0]?.error?.code).toBe("INVALID_INPUT");
    expect(record.finalState).toEqual(initialState);
  });

  it("权限拒绝：状态为 denied 且数据不变", async () => {
    const runner = new ScenarioRunner({ appFactory: () => new CounterApp() });
    const record = await runner.runScenario(
      incrementScenario({
        id: "counter-denied",
        agentScript: {
          kind: "scripted",
          steps: [
            {
              capability: "counter.inc",
              input: { amount: 1 },
              context: { permissions: ["read"] },
              expectFailure: true
            }
          ]
        },
        assertions: [
          { type: "permissionDenied", capability: "counter.inc" },
          { type: "unchanged", path: "value" }
        ]
      })
    );

    expect(record.passed).toBe(true);
    expect(record.trace[0]?.status).toBe("denied");
  });

  it("runAll 支持重复运行并保留 runIndex", async () => {
    const runner = new ScenarioRunner({ appFactory: () => new CounterApp() });
    const run = await runner.runAll([incrementScenario()], { repetitions: 3 });

    expect(run.records).toHaveLength(3);
    expect(run.records.map((record) => record.runIndex)).toEqual([1, 2, 3]);
    expect(run.records.every((record) => record.passed)).toBe(true);
  });

  it("支持替换为自定义 Agent 适配器（真实 Agent 只需实现同一接口）", async () => {
    const custom: AgentAdapter = {
      id: "custom-agent",
      kind: "llm",
      async run(input: AgentRunInput) {
        const result = await input.app.invoke(
          "counter.inc",
          { amount: 2 },
          { actor: "agent:custom", permissions: ["write"], requestId: "custom-1" }
        );
        return {
          agentId: "custom-agent",
          kind: "llm",
          claimedSuccess: result.success,
          toolCalls: [
            {
              index: 0,
              capability: "counter.inc",
              input: { amount: 2 },
              status: result.status,
              success: result.success,
              durationMs: result.durationMs
            }
          ],
          tokens: 128
        };
      }
    };

    const runner = new ScenarioRunner({
      appFactory: () => new CounterApp(),
      adapterFactory: () => custom
    });
    const record = await runner.runScenario(incrementScenario());

    expect(record.passed).toBe(true);
    expect(record.agent.kind).toBe("llm");
    expect(record.agent.tokens).toBe(128);
  });

  it("脚本代理不会把预期失败当作整体失败", async () => {
    const adapter = new ScriptedAgentAdapter({
      kind: "scripted",
      steps: [{ capability: "counter.inc", input: { amount: 999 }, expectFailure: true }]
    });
    const app = new CounterApp();
    app.reset(initialState);

    const result = await adapter.run({
      task: "非法参数",
      scenarioId: "s",
      app,
      contextFor: () => ({ actor: "agent:test", permissions: ["write"], requestId: "r" })
    });

    expect(result.claimedSuccess).toBe(true);
    expect(result.toolCalls[0]?.errorCode).toBe("INVALID_INPUT");
  });
});

describe("validateScenario", () => {
  it("合法场景没有错误", () => {
    expect(validateScenario(incrementScenario())).toEqual([]);
  });

  it("缺少字段或断言类型非法时给出明确错误", () => {
    const errors = validateScenario({
      id: "x",
      name: "",
      app: "counter",
      agentScript: { kind: "scripted", steps: [] },
      assertions: [{ type: "unknown" }]
    });
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.join("\n")).toContain("description");
    expect(errors.join("\n")).toContain("initialState");
    expect(errors.join("\n")).toContain("agentScript.steps");
    expect(errors.join("\n")).toContain("assertions[0].type");
  });
});
