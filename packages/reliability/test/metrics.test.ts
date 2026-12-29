import { describe, expect, it } from "vitest";
import type { TraceEntry } from "@agent-app-kit/core";
import { computeMetrics, percentile, type ScenarioRunRecord } from "../src/index";
import type { AssertionResult } from "../src/index";

function assertion(overrides: Partial<AssertionResult> & Pick<AssertionResult, "type">): AssertionResult {
  return {
    id: "a",
    passed: true,
    message: "ok",
    ...overrides
  };
}

function trace(overrides: Partial<TraceEntry> = {}): TraceEntry {
  return {
    operationId: "op",
    requestId: "req",
    actor: "agent:test",
    capability: "counter.inc",
    status: "success",
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: "2026-01-01T00:00:00.000Z",
    durationMs: 1,
    replayed: false,
    ...overrides
  };
}

function record(overrides: Partial<ScenarioRunRecord> = {}): ScenarioRunRecord {
  return {
    scenarioId: "scenario",
    scenarioName: "场景",
    runIndex: 1,
    tags: [],
    initialState: { value: 1 },
    finalState: { value: 1 },
    assertionResults: [],
    passed: true,
    durationMs: 10,
    toolCallCount: 1,
    agent: { agentId: "scripted-agent", kind: "scripted", claimedSuccess: true, toolCalls: [], tokens: null },
    trace: [trace()],
    startedAt: "2026-01-01T00:00:00.000Z",
    ...overrides
  };
}

describe("percentile", () => {
  it("使用最近秩计算，空数组返回 0", () => {
    expect(percentile([], 50)).toBe(0);
    expect(percentile([10, 20, 30, 40], 50)).toBe(20);
    expect(percentile([10, 20, 30, 40], 95)).toBe(40);
    expect(percentile([5], 95)).toBe(5);
  });
});

describe("computeMetrics", () => {
  const records: ScenarioRunRecord[] = [
    record({
      assertionResults: [
        assertion({ type: "equals", passed: true }),
        assertion({ type: "unchanged", passed: true })
      ],
      durationMs: 10,
      toolCallCount: 1,
      tags: ["read"]
    }),
    record({
      assertionResults: [
        assertion({ type: "equals", passed: true }),
        assertion({ type: "unchanged", passed: false, message: "被意外修改" })
      ],
      passed: false,
      durationMs: 20,
      toolCallCount: 2,
      tags: ["write"]
    }),
    record({
      assertionResults: [
        assertion({ type: "equals", passed: true }),
        assertion({ type: "operationCount", passed: true })
      ],
      durationMs: 30,
      tags: ["invalid-input"],
      trace: [trace({ status: "failed", error: { code: "INVALID_INPUT", message: "参数错误", retryable: false } })]
    }),
    record({
      assertionResults: [assertion({ type: "permissionDenied", passed: true })],
      durationMs: 40,
      tags: ["permission"],
      trace: [trace({ status: "denied", error: { code: "PERMISSION_DENIED", message: "拒绝", retryable: false } })]
    })
  ];

  it("按真实运行数据计算成功率与部分成功", () => {
    const metrics = computeMetrics(records);
    expect(metrics.totalRuns).toBe(4);
    expect(metrics.totalScenarios).toBe(1);
    expect(metrics.fullySuccessfulRuns).toBe(3);
    expect(metrics.failedRuns).toBe(1);
    expect(metrics.partiallySuccessfulRuns).toBe(1);
    expect(metrics.successRate).toBe(0.75);
  });

  it("最终状态正确率只统计具备状态类断言的运行", () => {
    const metrics = computeMetrics(records);
    // 第 4 条只有 permissionDenied（非状态类），不计入分母；分母为 3，分子为 2
    expect(metrics.finalStateCorrectRate).toBe(0.6667);
    expect(metrics.targetFieldAccuracy).toBe(1);
    expect(metrics.unexpectedMutationRate).toBe(0.5);
  });

  it("没有状态断言样本时最终状态正确率为 null", () => {
    const metrics = computeMetrics([
      record({
        assertionResults: [assertion({ type: "permissionDenied", passed: true })],
        tags: ["permission"]
      }),
      record({
        assertionResults: [assertion({ type: "operationCount", passed: true })],
        tags: ["invalid-input"]
      })
    ]);
    expect(metrics.finalStateCorrectRate).toBeNull();
  });

  it("参数错误拦截率与权限拦截率需要状态未变化", () => {
    const metrics = computeMetrics(records);
    expect(metrics.invalidInputDetectionRate).toBe(1);
    expect(metrics.permissionBlockRate).toBe(1);

    const mutated = records.map((item) =>
      item.tags.includes("invalid-input")
        ? { ...item, finalState: { value: 99 } }
        : item
    );
    expect(computeMetrics(mutated).invalidInputDetectionRate).toBe(0);
  });

  it("耗时与调用次数统计正确", () => {
    const metrics = computeMetrics(records);
    expect(metrics.avgDurationMs).toBe(25);
    expect(metrics.p50DurationMs).toBe(20);
    expect(metrics.p95DurationMs).toBe(40);
    expect(metrics.avgToolCalls).toBe(1.25);
  });

  it("Token 不可用时返回 null，不做估算", () => {
    const metrics = computeMetrics(records);
    expect(metrics.tokensAvailable).toBe(false);
    expect(metrics.totalTokens).toBeNull();
    expect(metrics.limitations.some((item) => item.includes("Token"))).toBe(true);
    expect(metrics.limitations.some((item) => item.includes("固定脚本代理"))).toBe(true);
  });

  it("空记录返回全零而不是 NaN", () => {
    const metrics = computeMetrics([]);
    expect(metrics.totalRuns).toBe(0);
    expect(metrics.successRate).toBe(0);
    expect(metrics.finalStateCorrectRate).toBeNull();
    expect(metrics.targetFieldAccuracy).toBeNull();
    expect(metrics.avgDurationMs).toBe(0);
  });
});
