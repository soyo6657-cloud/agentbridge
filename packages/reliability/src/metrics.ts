import { deepEqual, type TraceEntry } from "@agent-app-kit/core";
import { STATE_ASSERTION_TYPES, type AssertionResult } from "./assertion";
import type { ScenarioRunRecord } from "./runner";

export interface MetricsReport {
  totalScenarios: number;
  totalRuns: number;
  fullySuccessfulRuns: number;
  failedRuns: number;
  partiallySuccessfulRuns: number;
  successRate: number;
  /** 仅统计包含状态类断言的运行；无样本时为 null */
  finalStateCorrectRate: number | null;
  /** equals / contains / exists / versionChanged 的通过率 */
  targetFieldAccuracy: number | null;
  /** unchanged 断言失败率，用于衡量"误伤非目标字段" */
  unexpectedMutationRate: number | null;
  /** 标记 invalid-input 的场景中，正确拦截并保持状态不变的比例 */
  invalidInputDetectionRate: number | null;
  /** 标记 permission 的场景中，越权被拒绝且状态不变的比例 */
  permissionBlockRate: number | null;
  avgDurationMs: number;
  p50DurationMs: number;
  p95DurationMs: number;
  avgToolCalls: number;
  tokensAvailable: boolean;
  totalTokens: number | null;
  limitations: string[];
}

function round(value: number, digits = 4): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function ratio(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : round(numerator / denominator);
}

/** 最近秩百分位，避免插值带来的解释成本 */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  const index = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  return sorted[index] ?? 0;
}

function hasInvalidInputEvidence(record: ScenarioRunRecord): boolean {
  return record.trace.some((entry) => entry.error?.code === "INVALID_INPUT");
}

function hasDeniedEvidence(record: ScenarioRunRecord): boolean {
  return record.trace.some((entry) => entry.status === "denied");
}

function stateAssertions(results: AssertionResult[]): AssertionResult[] {
  return results.filter((result) => STATE_ASSERTION_TYPES.has(result.type));
}

function collectAssertions(records: ScenarioRunRecord[], type: AssertionResult["type"]): AssertionResult[] {
  return records.flatMap((record) => record.assertionResults.filter((result) => result.type === type));
}

/**
 * 指标收集器。
 *
 * 原则：只统计真实运行数据；无法获取的指标（例如脚本代理的 Token）返回 null，
 * 不做任何估算。
 */
export function computeMetrics(records: ScenarioRunRecord[]): MetricsReport {
  const totalRuns = records.length;
  const passedRuns = records.filter((record) => record.passed).length;
  // 分母只包含具备状态类断言的运行，避免把无法判断状态的运行算作错误
  const stateEligibleRuns = records.filter((record) => stateAssertions(record.assertionResults).length > 0);
  const fullyStateCorrect = stateEligibleRuns.filter((record) =>
    stateAssertions(record.assertionResults).every((result) => result.passed)
  ).length;
  const partially = records.filter((record) => {
    const results = record.assertionResults;
    if (results.length === 0) {
      return false;
    }
    const passedCount = results.filter((result) => result.passed).length;
    return passedCount > 0 && passedCount < results.length;
  }).length;

  const targetAssertions = records.flatMap((record) =>
    record.assertionResults.filter(
      (result) =>
        result.type === "equals" ||
        result.type === "contains" ||
        result.type === "exists" ||
        result.type === "versionChanged"
    )
  );
  const targetPassed = targetAssertions.filter((result) => result.passed).length;

  const unchangedAssertions = collectAssertions(records, "unchanged");
  const unchangedFailed = unchangedAssertions.filter((result) => !result.passed).length;

  const invalidInputRuns = records.filter((record) => record.tags.includes("invalid-input"));
  const invalidInputDetected = invalidInputRuns.filter(
    (record) => hasInvalidInputEvidence(record) && deepEqual(record.initialState, record.finalState)
  ).length;

  const permissionRuns = records.filter((record) => record.tags.includes("permission"));
  const permissionBlocked = permissionRuns.filter(
    (record) => hasDeniedEvidence(record) && deepEqual(record.initialState, record.finalState)
  ).length;

  const durations = records.map((record) => record.durationMs);
  const tokens = records.map((record) => record.agent.tokens);
  const tokensAvailable = tokens.length > 0 && tokens.every((value) => typeof value === "number");

  const limitations: string[] = [];
  const kinds = new Set(records.map((record) => record.agent.kind));
  if (kinds.has("scripted")) {
    limitations.push("本报告中的运行由固定脚本代理产生，不代表大模型 Agent 的真实成功率。");
  }
  if (!tokensAvailable) {
    limitations.push("Token 消耗不可用：脚本代理没有 Token 概念，框架不做估算。");
  }
  limitations.push("导出类断言（PDF 内容是否包含最新数据）暂不支持自动验证，见 docs/research.md §3.7。");
  limitations.push("Node.js 环境的权限模型与浏览器环境不同，不能把进程内权限检查当作服务端安全方案。");

  const scenarioIds = new Set(records.map((record) => record.scenarioId));

  const report: MetricsReport = {
    totalScenarios: scenarioIds.size,
    totalRuns,
    fullySuccessfulRuns: passedRuns,
    failedRuns: totalRuns - passedRuns,
    partiallySuccessfulRuns: partially,
    successRate: ratio(passedRuns, totalRuns),
    finalStateCorrectRate: stateEligibleRuns.length > 0 ? ratio(fullyStateCorrect, stateEligibleRuns.length) : null,
    targetFieldAccuracy: targetAssertions.length > 0 ? ratio(targetPassed, targetAssertions.length) : null,
    unexpectedMutationRate: unchangedAssertions.length > 0 ? ratio(unchangedFailed, unchangedAssertions.length) : null,
    invalidInputDetectionRate: invalidInputRuns.length > 0 ? ratio(invalidInputDetected, invalidInputRuns.length) : null,
    permissionBlockRate: permissionRuns.length > 0 ? ratio(permissionBlocked, permissionRuns.length) : null,
    avgDurationMs: totalRuns > 0 ? round(durations.reduce((sum, value) => sum + value, 0) / totalRuns, 2) : 0,
    p50DurationMs: percentile(durations, 50),
    p95DurationMs: percentile(durations, 95),
    avgToolCalls: totalRuns > 0 ? round(records.reduce((sum, record) => sum + record.toolCallCount, 0) / totalRuns, 2) : 0,
    tokensAvailable,
    totalTokens: tokensAvailable ? tokens.reduce((sum, value) => sum + (value ?? 0), 0) : null,
    limitations
  };
  return report;
}

export type { TraceEntry };
