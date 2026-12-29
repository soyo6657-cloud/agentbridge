import type {
  CapabilityPermission,
  ExecutionError,
  ExecutionStatus,
  StateChange
} from "./types";

/** 操作追踪记录：一次调用的完整证据 */
export interface TraceEntry {
  operationId: string;
  requestId: string;
  actor: string;
  capability: string;
  capabilityVersion?: string;
  permission?: CapabilityPermission;
  status: ExecutionStatus;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  replayed: boolean;
  inputSummary?: unknown;
  error?: ExecutionError;
  changes?: StateChange[];
}

export interface TraceSink {
  record(entry: TraceEntry): void;
  list(): TraceEntry[];
  clear(): void;
}

/** 内存实现，用于 Demo 与测试；生产环境应替换为持久化实现 */
export class MemoryTraceSink implements TraceSink {
  private readonly entries: TraceEntry[] = [];

  record(entry: TraceEntry): void {
    // 深拷贝，避免调用方后续修改污染追踪记录
    this.entries.push(structuredCloneSafe(entry));
  }

  list(): TraceEntry[] {
    return this.entries.map((entry) => structuredCloneSafe(entry));
  }

  clear(): void {
    this.entries.length = 0;
  }

  get size(): number {
    return this.entries.length;
  }
}

export interface TracerOptions {
  /** 命中该正则的字段会被脱敏 */
  sensitiveKeyPattern?: RegExp;
  maxStringLength?: number;
  maxDepth?: number;
  maxArrayLength?: number;
  maxObjectKeys?: number;
}

const REDACTED = "[REDACTED]";
const DEFAULT_SENSITIVE = /pass(word)?|secret|token|api[-_]?key|authoriz|cookie|credential|private[-_]?key/i;

/**
 * 操作追踪器。
 *
 * 职责：
 * - 输入摘要脱敏（密码、Token、Cookie 等绝不落盘）
 * - 超长字符串/超深结构截断，避免日志膨胀
 * - 区分 success / failed / denied
 *
 * 注意：追踪记录成功不代表业务成功；可靠性验证必须独立读取最终状态。
 */
export class OperationTracer {
  private readonly sink: TraceSink;
  private readonly sensitiveKeyPattern: RegExp;
  private readonly maxStringLength: number;
  private readonly maxDepth: number;
  private readonly maxArrayLength: number;
  private readonly maxObjectKeys: number;

  constructor(sinkOrOptions: TraceSink | TracerOptions = {}, options: TracerOptions = {}) {
    const isSink = typeof (sinkOrOptions as TraceSink).record === "function";
    this.sink = isSink ? (sinkOrOptions as TraceSink) : new MemoryTraceSink();
    const resolved = isSink ? options : (sinkOrOptions as TracerOptions);
    this.sensitiveKeyPattern = resolved.sensitiveKeyPattern ?? DEFAULT_SENSITIVE;
    this.maxStringLength = resolved.maxStringLength ?? 200;
    this.maxDepth = resolved.maxDepth ?? 6;
    this.maxArrayLength = resolved.maxArrayLength ?? 50;
    this.maxObjectKeys = resolved.maxObjectKeys ?? 50;
  }

  record(entry: TraceEntry): TraceEntry {
    const stored: TraceEntry = { ...entry };
    if (entry.inputSummary !== undefined) {
      stored.inputSummary = this.summarize(entry.inputSummary);
    }
    this.sink.record(stored);
    return stored;
  }

  list(): TraceEntry[] {
    return this.sink.list();
  }

  clear(): void {
    this.sink.clear();
  }

  get traceSink(): TraceSink {
    return this.sink;
  }

  summarize(input: unknown): unknown {
    return this.walk(input, 0, new WeakSet<object>());
  }

  private walk(value: unknown, depth: number, seen: WeakSet<object>): unknown {
    if (value === null || value === undefined) {
      return value;
    }
    if (typeof value === "string") {
      return value.length > this.maxStringLength ? `${value.slice(0, this.maxStringLength)}…(truncated)` : value;
    }
    if (typeof value === "number" || typeof value === "boolean") {
      return value;
    }
    if (typeof value === "bigint") {
      return value.toString();
    }
    if (typeof value === "function" || typeof value === "symbol") {
      return `[${typeof value}]`;
    }
    if (depth >= this.maxDepth) {
      return "[max-depth]";
    }
    if (value instanceof Date) {
      return value.toISOString();
    }
    if (typeof value === "object") {
      if (seen.has(value)) {
        return "[circular]";
      }
      seen.add(value);
      if (Array.isArray(value)) {
        const items = value.slice(0, this.maxArrayLength).map((item) => this.walk(item, depth + 1, seen));
        if (value.length > this.maxArrayLength) {
          items.push(`…(${value.length - this.maxArrayLength} more)`);
        }
        return items;
      }
      const output: Record<string, unknown> = {};
      const entries = Object.entries(value as Record<string, unknown>);
      for (const [key, item] of entries.slice(0, this.maxObjectKeys)) {
        if (this.sensitiveKeyPattern.test(key)) {
          output[key] = REDACTED;
        } else {
          output[key] = this.walk(item, depth + 1, seen);
        }
      }
      if (entries.length > this.maxObjectKeys) {
        output["…"] = `(${entries.length - this.maxObjectKeys} more keys)`;
      }
      return output;
    }
    return String(value);
  }
}

function structuredCloneSafe<T>(value: T): T {
  try {
    return structuredClone(value);
  } catch {
    return JSON.parse(JSON.stringify(value)) as T;
  }
}
