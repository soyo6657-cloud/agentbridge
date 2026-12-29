import type { StateChange } from "./types";

/** 应用需要提供给 SDK 的状态适配器：SDK 不假设任何应用数据结构 */
export interface StateAdapter {
  /** 读取当前完整状态（只读快照） */
  snapshot(): unknown;
  /** 读取状态版本；用于乐观并发控制与冲突检测 */
  getVersion?(): number | string;
}

function parsePath(path: string): string[] {
  if (path === "" || path === "(root)") {
    return [];
  }
  return path
    .split(".")
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
}

/** 按点号路径取值，例如 getPath(state, "tasks.0.title") */
export function getPath(source: unknown, path: string): unknown {
  const segments = parsePath(path);
  let current: unknown = source;
  for (const segment of segments) {
    if (current === null || current === undefined) {
      return undefined;
    }
    if (Array.isArray(current)) {
      const index = Number(segment);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) {
        return undefined;
      }
      current = current[index];
      continue;
    }
    if (typeof current !== "object") {
      return undefined;
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true;
  }
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) {
      return false;
    }
    return a.every((item, index) => deepEqual(item, b[index]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) {
      return false;
    }
    return keysA.every((key) => Object.prototype.hasOwnProperty.call(b, key) && deepEqual(a[key], b[key]));
  }
  return false;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function cloneValue<T>(value: T): T {
  if (value === undefined || value === null || typeof value !== "object") {
    return value;
  }
  try {
    return structuredClone(value);
  } catch {
    return JSON.parse(JSON.stringify(value)) as T;
  }
}

/**
 * 计算两个状态之间的差异。
 *
 * 路径格式为点号分隔，数组使用下标（tasks.0.title）。
 * 对象按键排序，保证同一输入得到稳定输出，便于断言与报告对比。
 */
export function diffStates(before: unknown, after: unknown, options: { maxChanges?: number } = {}): StateChange[] {
  const changes: StateChange[] = [];
  const maxChanges = options.maxChanges ?? 1000;

  const walk = (oldValue: unknown, newValue: unknown, path: string): void => {
    if (changes.length >= maxChanges) {
      return;
    }
    if (deepEqual(oldValue, newValue)) {
      return;
    }
    if (isPlainObject(oldValue) && isPlainObject(newValue)) {
      const keys = new Set([...Object.keys(oldValue), ...Object.keys(newValue)]);
      for (const key of [...keys].sort()) {
        walk(oldValue[key], newValue[key], path.length > 0 ? `${path}.${key}` : key);
      }
      return;
    }
    if (Array.isArray(oldValue) && Array.isArray(newValue)) {
      const length = Math.max(oldValue.length, newValue.length);
      for (let index = 0; index < length; index += 1) {
        walk(oldValue[index], newValue[index], path.length > 0 ? `${path}.${index}` : String(index));
      }
      return;
    }
    changes.push({
      path: path.length > 0 ? path : "(root)",
      before: cloneValue(oldValue),
      after: cloneValue(newValue)
    });
  };

  walk(before, after, "");
  return changes;
}

export interface StateTransitionCheck {
  before: unknown;
  after: unknown;
  /** 期望的路径 → 值，例如 { "tasks.0.title": "新标题" } */
  expected?: Record<string, unknown>;
  /** 允许发生变化的路径（目标字段）；列出后其余变化都算越权修改 */
  allowedChangedPaths?: string[];
  /** 是否要求状态版本发生变化 */
  expectVersionChange?: boolean;
  /** 状态版本字段路径，默认 "version" */
  versionPath?: string;
}

export interface StateViolation {
  path: string;
  reason: string;
  expected?: unknown;
  actual?: unknown;
}

export interface StateVerification {
  passed: boolean;
  changes: StateChange[];
  violations: StateViolation[];
}

function isPathCovered(path: string, allowed: string[]): boolean {
  return allowed.some((candidate) => path === candidate || path.startsWith(`${candidate}.`));
}

/**
 * 状态校验器：检查目标字段、非目标字段、状态版本与预期结果。
 *
 * 这是"接口返回成功但数据不对"的检测入口，断言基于应用独立提供的快照，
 * 而不是被测 SDK 返回的 changes 字段。
 */
export class StateValidator {
  verify(check: StateTransitionCheck): StateVerification {
    const changes = diffStates(check.before, check.after);
    const violations: StateViolation[] = [];

    if (check.allowedChangedPaths && check.allowedChangedPaths.length > 0) {
      for (const change of changes) {
        if (!isPathCovered(change.path, check.allowedChangedPaths)) {
          violations.push({
            path: change.path,
            reason: "非目标字段被意外修改",
            expected: change.before,
            actual: change.after
          });
        }
      }
    }

    if (check.expected) {
      for (const [path, expected] of Object.entries(check.expected)) {
        const actual = getPath(check.after, path);
        if (!deepEqual(expected, actual)) {
          violations.push({ path, reason: "期望值与实际值不一致", expected, actual });
        }
      }
    }

    if (check.expectVersionChange) {
      const versionPath = check.versionPath ?? "version";
      const beforeVersion = getPath(check.before, versionPath);
      const afterVersion = getPath(check.after, versionPath);
      if (deepEqual(beforeVersion, afterVersion)) {
        violations.push({
          path: versionPath,
          reason: "状态版本未变化，写入可能未生效",
          expected: `!= ${String(beforeVersion)}`,
          actual: afterVersion
        });
      }
    }

    return { passed: violations.length === 0, changes, violations };
  }
}
