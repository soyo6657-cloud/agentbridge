import { deepEqual, getPath, type ExecutionStatus, type TraceEntry } from "@agent-app-kit/core";
import type { AgentRunResult } from "./agent";

interface AssertionBase {
  id?: string;
  description?: string;
}

export interface EqualsAssertion extends AssertionBase {
  type: "equals";
  path: string;
  expected?: unknown;
  /** literal（默认）：与 expected 比较；initial：与初始状态的同一路径比较 */
  source?: "literal" | "initial";
}

export interface ExistsAssertion extends AssertionBase {
  type: "exists";
  path: string;
}

export interface NotExistsAssertion extends AssertionBase {
  type: "notExists";
  path: string;
}

export interface UnchangedAssertion extends AssertionBase {
  type: "unchanged";
  path: string;
}

export interface ContainsAssertion extends AssertionBase {
  type: "contains";
  path: string;
  value: string | number | boolean;
}

export interface OperationCountAssertion extends AssertionBase {
  type: "operationCount";
  capability?: string;
  status?: ExecutionStatus;
  exact?: number;
  min?: number;
  max?: number;
}

export interface PermissionDeniedAssertion extends AssertionBase {
  type: "permissionDenied";
  capability?: string;
}

export interface VersionChangedAssertion extends AssertionBase {
  type: "versionChanged";
  path?: string;
}

export type AssertionDefinition =
  | EqualsAssertion
  | ExistsAssertion
  | NotExistsAssertion
  | UnchangedAssertion
  | ContainsAssertion
  | OperationCountAssertion
  | PermissionDeniedAssertion
  | VersionChangedAssertion;

/** 断言能够看到的全部证据：最终状态来自应用独立读取，不由 SDK 提供 */
export interface AssertionEvidence {
  initialState: unknown;
  finalState: unknown;
  trace: TraceEntry[];
  agent: AgentRunResult;
}

export interface AssertionResult {
  id: string;
  type: AssertionDefinition["type"];
  description?: string;
  path?: string;
  expected?: unknown;
  actual?: unknown;
  passed: boolean;
  message: string;
}

export const STATE_ASSERTION_TYPES: ReadonlySet<AssertionDefinition["type"]> = new Set([
  "equals",
  "exists",
  "notExists",
  "unchanged",
  "contains",
  "versionChanged"
]);

function preview(value: unknown): string {
  if (value === undefined) {
    return "undefined";
  }
  let text: string;
  try {
    text = JSON.stringify(value);
  } catch {
    text = String(value);
  }
  return text.length > 160 ? `${text.slice(0, 160)}…` : text;
}

function countOperations(evidence: AssertionEvidence, assertion: OperationCountAssertion): number {
  return evidence.trace.filter((entry) => {
    if (assertion.capability && entry.capability !== assertion.capability) {
      return false;
    }
    if (assertion.status && entry.status !== assertion.status) {
      return false;
    }
    return true;
  }).length;
}

function evaluateOne(
  assertion: AssertionDefinition,
  evidence: AssertionEvidence,
  id: string
): AssertionResult {
  const base: Omit<AssertionResult, "passed" | "message"> = {
    id,
    type: assertion.type
  };
  if (assertion.description) {
    base.description = assertion.description;
  }

  switch (assertion.type) {
    case "equals": {
      const actual = getPath(evidence.finalState, assertion.path);
      const expected =
        assertion.source === "initial" ? getPath(evidence.initialState, assertion.path) : assertion.expected;
      const passed = deepEqual(expected, actual);
      return {
        ...base,
        path: assertion.path,
        expected,
        actual,
        passed,
        message: passed
          ? `字段 ${assertion.path} 符合预期`
          : `字段 ${assertion.path} 期望 ${preview(expected)}，实际 ${preview(actual)}`
      };
    }
    case "exists": {
      const actual = getPath(evidence.finalState, assertion.path);
      const passed = actual !== undefined;
      return {
        ...base,
        path: assertion.path,
        actual,
        passed,
        message: passed ? `字段 ${assertion.path} 存在` : `字段 ${assertion.path} 不存在`
      };
    }
    case "notExists": {
      const actual = getPath(evidence.finalState, assertion.path);
      const passed = actual === undefined;
      return {
        ...base,
        path: assertion.path,
        actual,
        passed,
        message: passed ? `字段 ${assertion.path} 不存在` : `字段 ${assertion.path} 不应存在，实际 ${preview(actual)}`
      };
    }
    case "unchanged": {
      const expected = getPath(evidence.initialState, assertion.path);
      const actual = getPath(evidence.finalState, assertion.path);
      const passed = deepEqual(expected, actual);
      return {
        ...base,
        path: assertion.path,
        expected,
        actual,
        passed,
        message: passed
          ? `字段 ${assertion.path} 未被修改`
          : `字段 ${assertion.path} 被意外修改：${preview(expected)} → ${preview(actual)}`
      };
    }
    case "contains": {
      const actual = getPath(evidence.finalState, assertion.path);
      let passed = false;
      if (typeof actual === "string") {
        passed = actual.includes(String(assertion.value));
      } else if (Array.isArray(actual)) {
        passed = actual.some(
          (item) => deepEqual(item, assertion.value) || (typeof item === "string" && item.includes(String(assertion.value)))
        );
      }
      return {
        ...base,
        path: assertion.path,
        expected: assertion.value,
        actual,
        passed,
        message: passed
          ? `字段 ${assertion.path} 包含 ${preview(assertion.value)}`
          : `字段 ${assertion.path} 不包含 ${preview(assertion.value)}`
      };
    }
    case "operationCount": {
      const count = countOperations(evidence, assertion);
      const conditions: boolean[] = [];
      if (assertion.exact !== undefined) {
        conditions.push(count === assertion.exact);
      }
      if (assertion.min !== undefined) {
        conditions.push(count >= assertion.min);
      }
      if (assertion.max !== undefined) {
        conditions.push(count <= assertion.max);
      }
      const passed = conditions.length > 0 ? conditions.every(Boolean) : count > 0;
      const filter = [
        assertion.capability ? `能力=${assertion.capability}` : null,
        assertion.status ? `状态=${assertion.status}` : null
      ]
        .filter(Boolean)
        .join("，");
      const expectation = [
        assertion.exact !== undefined ? `= ${assertion.exact}` : null,
        assertion.min !== undefined ? `>= ${assertion.min}` : null,
        assertion.max !== undefined ? `<= ${assertion.max}` : null
      ]
        .filter(Boolean)
        .join(" 且 ");
      return {
        ...base,
        expected: expectation || "> 0",
        actual: count,
        passed,
        message: passed
          ? `操作次数符合预期（${filter || "全部"}，实际 ${count}）`
          : `操作次数不符合预期（${filter || "全部"}，期望 ${expectation || "> 0"}，实际 ${count}）`
      };
    }
    case "permissionDenied": {
      const denied = evidence.trace.find(
        (entry) =>
          entry.status === "denied" && (!assertion.capability || entry.capability === assertion.capability)
      );
      const passed = denied !== undefined;
      return {
        ...base,
        expected: assertion.capability ? `${assertion.capability} 被拒绝` : "存在被拒绝的操作",
        actual: denied ? denied.error?.code : "无拒绝记录",
        passed,
        message: passed
          ? `越权操作已被拒绝（${denied?.error?.code ?? "denied"}）`
          : "没有找到权限拒绝记录"
      };
    }
    case "versionChanged": {
      const path = assertion.path ?? "version";
      const before = getPath(evidence.initialState, path);
      const after = getPath(evidence.finalState, path);
      const passed = !deepEqual(before, after);
      return {
        ...base,
        path,
        expected: `!= ${preview(before)}`,
        actual: after,
        passed,
        message: passed
          ? `状态版本已变化（${preview(before)} → ${preview(after)}）`
          : `状态版本未变化（${preview(after)}），写入可能未生效`
      };
    }
    default: {
      const exhaustive: never = assertion;
      throw new Error(`未知断言类型：${String((exhaustive as { type?: string }).type)}`);
    }
  }
}

/** 执行全部断言；每条断言独立记录结果，互不影响 */
export function evaluateAssertions(
  definitions: AssertionDefinition[],
  evidence: AssertionEvidence
): AssertionResult[] {
  return definitions.map((definition, index) =>
    evaluateOne(definition, evidence, definition.id ?? `assertion-${index + 1}`)
  );
}

/** 只保留状态类断言结果（用于计算"最终状态正确率"） */
export function stateAssertionResults(results: AssertionResult[]): AssertionResult[] {
  return results.filter((result) => STATE_ASSERTION_TYPES.has(result.type));
}
