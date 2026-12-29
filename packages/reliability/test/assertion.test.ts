import { describe, expect, it } from "vitest";
import type { TraceEntry } from "@agent-app-kit/core";
import { evaluateAssertions, stateAssertionResults, type AssertionEvidence } from "../src/index";

function traceEntry(overrides: Partial<TraceEntry> = {}): TraceEntry {
  return {
    operationId: "op-1",
    requestId: "req-1",
    actor: "agent:test",
    capability: "counter.inc",
    status: "success",
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: "2026-01-01T00:00:00.010Z",
    durationMs: 10,
    replayed: false,
    ...overrides
  };
}

function evidence(overrides: Partial<AssertionEvidence> = {}): AssertionEvidence {
  return {
    initialState: { value: 0, version: 1, history: [] },
    finalState: { value: 2, version: 2, history: [2] },
    trace: [traceEntry()],
    agent: {
      agentId: "scripted-agent",
      kind: "scripted",
      claimedSuccess: true,
      toolCalls: [],
      tokens: null
    },
    ...overrides
  };
}

describe("AssertionEngine", () => {
  it("equals 比较最终状态中的字段", () => {
    const [passed] = evaluateAssertions([{ type: "equals", path: "value", expected: 2 }], evidence());
    expect(passed?.passed).toBe(true);
    expect(passed?.expected).toBe(2);
    expect(passed?.actual).toBe(2);

    const [failed] = evaluateAssertions([{ type: "equals", path: "value", expected: 3 }], evidence());
    expect(failed?.passed).toBe(false);
    expect(failed?.message).toContain("期望 3");
  });

  it("equals 支持与初始状态的同一路径比较", () => {
    const [result] = evaluateAssertions(
      [{ type: "equals", path: "history", source: "initial" }],
      evidence({ initialState: { history: [] }, finalState: { history: [] } })
    );
    expect(result?.passed).toBe(true);
  });

  it("exists / notExists 检查字段存在性", () => {
    const results = evaluateAssertions(
      [
        { type: "exists", path: "history" },
        { type: "exists", path: "missing" },
        { type: "notExists", path: "missing" },
        { type: "notExists", path: "history" }
      ],
      evidence()
    );
    expect(results.map((item) => item.passed)).toEqual([true, false, true, false]);
  });

  it("unchanged 能发现非目标字段被改动", () => {
    const [result] = evaluateAssertions([{ type: "unchanged", path: "history" }], evidence());
    expect(result?.passed).toBe(false);
    expect(result?.message).toContain("被意外修改");
  });

  it("contains 支持字符串与数组", () => {
    const results = evaluateAssertions(
      [
        { type: "contains", path: "history", value: 2 },
        { type: "contains", path: "title", value: "报告" },
        { type: "contains", path: "history", value: 99 }
      ],
      evidence({ finalState: { value: 2, history: [2], title: "季度报告" } })
    );
    expect(results.map((item) => item.passed)).toEqual([true, true, false]);
  });

  it("operationCount 按能力与状态过滤", () => {
    const entries = [
      traceEntry({ operationId: "1", status: "success" }),
      traceEntry({ operationId: "2", status: "failed", capability: "counter.read" }),
      traceEntry({ operationId: "3", status: "denied", capability: "counter.inc", error: { code: "PERMISSION_DENIED", message: "x", retryable: false } })
    ];
    const results = evaluateAssertions(
      [
        { type: "operationCount", capability: "counter.inc", exact: 2 },
        { type: "operationCount", status: "denied", exact: 1 },
        { type: "operationCount", capability: "counter.read", status: "success", exact: 1 },
        { type: "operationCount", capability: "counter.inc", exact: 1 }
      ],
      evidence({ trace: entries })
    );
    expect(results.map((item) => item.passed)).toEqual([true, true, false, false]);
    expect(results[3]?.actual).toBe(2);
  });

  it("permissionDenied 查找拒绝记录", () => {
    const denied = evaluateAssertions(
      [{ type: "permissionDenied", capability: "counter.inc" }],
      evidence({
        trace: [
          traceEntry({
            status: "denied",
            error: { code: "PERMISSION_DENIED", message: "缺少权限", retryable: false }
          })
        ]
      })
    );
    expect(denied[0]?.passed).toBe(true);
    expect(denied[0]?.actual).toBe("PERMISSION_DENIED");

    const none = evaluateAssertions([{ type: "permissionDenied" }], evidence());
    expect(none[0]?.passed).toBe(false);
  });

  it("versionChanged 检查状态版本是否推进", () => {
    const results = evaluateAssertions(
      [{ type: "versionChanged", path: "version" }, { type: "versionChanged", path: "value" }],
      evidence({ initialState: { version: 1, value: 2 }, finalState: { version: 1, value: 2 } })
    );
    expect(results.map((item) => item.passed)).toEqual([false, false]);
  });

  it("断言 id 可以自定义，默认按序号生成", () => {
    const results = evaluateAssertions(
      [{ type: "exists", path: "value", id: "custom-id" }, { type: "exists", path: "value" }],
      evidence()
    );
    expect(results[0]?.id).toBe("custom-id");
    expect(results[1]?.id).toBe("assertion-2");
  });

  it("stateAssertionResults 只保留状态类断言", () => {
    const results = evaluateAssertions(
      [{ type: "equals", path: "value", expected: 2 }, { type: "operationCount", exact: 1 }],
      evidence()
    );
    expect(stateAssertionResults(results)).toHaveLength(1);
  });
});
