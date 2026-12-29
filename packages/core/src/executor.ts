import { AgentAppKitError, Errors, toAgentAppKitError } from "./errors";
import { PermissionManager } from "./permission";
import type { CapabilityRegistry } from "./registry";
import { diffStates, type StateAdapter } from "./state";
import { OperationTracer, type TraceEntry } from "./trace";
import type {
  CapabilityDefinition,
  ExecutionContext,
  ExecutionError,
  ExecutionResult,
  ExecutionStatus,
  StateChange
} from "./types";
import { SchemaValidator } from "./validator";

/** 幂等记录：结果必须与原始请求内容指纹绑定，避免同一键不同参数被错误重放 */
export interface IdempotencyRecord {
  result: ExecutionResult;
  fingerprint: string;
}

/** 幂等结果仓库：只缓存成功结果，失败允许重试 */
export interface IdempotencyStore {
  get(key: string): IdempotencyRecord | undefined;
  set(key: string, record: IdempotencyRecord): void;
  clear(): void;
}

function cloneExecutionResult<T>(result: ExecutionResult<T>): ExecutionResult<T> {
  try {
    return structuredClone(result);
  } catch {
    return JSON.parse(JSON.stringify(result)) as ExecutionResult<T>;
  }
}

function cloneIdempotencyRecord(record: IdempotencyRecord): IdempotencyRecord {
  return {
    fingerprint: record.fingerprint,
    result: cloneExecutionResult(record.result)
  };
}

export class MemoryIdempotencyStore implements IdempotencyStore {
  private readonly records = new Map<string, IdempotencyRecord>();
  private readonly maxEntries: number;

  constructor(maxEntries = 1000) {
    this.maxEntries = maxEntries;
  }

  get(key: string): IdempotencyRecord | undefined {
    const record = this.records.get(key);
    return record ? cloneIdempotencyRecord(record) : undefined;
  }

  set(key: string, record: IdempotencyRecord): void {
    if (this.records.size >= this.maxEntries) {
      const oldest = this.records.keys().next();
      if (!oldest.done) {
        this.records.delete(oldest.value);
      }
    }
    // 存储副本，避免调用方后续修改缓存内容
    this.records.set(key, cloneIdempotencyRecord(record));
  }

  clear(): void {
    this.records.clear();
  }

  get size(): number {
    return this.records.size;
  }
}

export interface ExecutorOptions {
  registry: CapabilityRegistry;
  validator?: SchemaValidator;
  permissions?: PermissionManager;
  tracer?: OperationTracer;
  /** 应用提供的状态适配器；不提供时不做前后差异与版本检查 */
  state?: StateAdapter;
  idempotencyStore?: IdempotencyStore;
  idGenerator?: () => string;
  /** 毫秒时间源，便于测试注入 */
  clock?: () => number;
}

export interface ExecuteOptions {
  /** 指定能力版本；不传则使用活跃版本 */
  version?: string;
}

function defaultIdGenerator(): string {
  const cryptoObject = globalThis.crypto;
  if (cryptoObject && typeof cryptoObject.randomUUID === "function") {
    return cryptoObject.randomUUID();
  }
  return `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return typeof error === "string" ? error : JSON.stringify(error);
}

/**
 * 稳定序列化：对象键排序，保证语义相同的输入得到相同指纹。
 * 用于绑定幂等键与请求内容，防止同一键被复用于不同参数。
 */
function stableStringify(value: unknown, seen = new WeakSet<object>()): string {
  if (value === undefined) {
    return "undefined";
  }
  if (value === null) {
    return "null";
  }
  if (typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : `number:${String(value)}`;
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "bigint") {
    return `bigint:${value.toString()}`;
  }
  if (typeof value === "function" || typeof value === "symbol") {
    return `[${typeof value}]`;
  }
  if (value instanceof Date) {
    return `date:${value.toISOString()}`;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      return "[circular]";
    }
    seen.add(value);
    const items = value.map((item) => stableStringify(item, seen));
    seen.delete(value);
    return `[${items.join(",")}]`;
  }
  if (typeof value === "object") {
    if (seen.has(value)) {
      return "[circular]";
    }
    seen.add(value);
    const record = value as Record<string, unknown>;
    const entries = Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key], seen)}`);
    seen.delete(value);
    return `{${entries.join(",")}}`;
  }
  return String(value);
}

/** 对请求内容取指纹；不把原始输入（可能含敏感字段）直接存入幂等仓库 */
async function fingerprintInput(value: unknown): Promise<string> {
  const canonical = stableStringify(value);
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    const digest = await subtle.digest("SHA-256", new TextEncoder().encode(canonical));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  // 回退实现：环境不支持 WebCrypto 时使用 FNV-1a 64 位
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < canonical.length; index += 1) {
    hash ^= BigInt(canonical.charCodeAt(index));
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, "0");
}

/**
 * 统一执行引擎。
 *
 * 固定管线：
 *   能力存在 → 参数校验 → 权限检查 → 幂等重放检查 → 状态版本检查
 *   → 执行 handler → 计算前后差异 → 业务结果校验 → 记录追踪 → 返回标准化结果
 *
 * 关键保证：
 * - 参数不合法时绝不调用 handler，也绝不修改应用状态
 * - 权限检查先于幂等缓存读取：未授权调用者不能拿到缓存结果
 * - 幂等键按能力 + 版本 + 调用者隔离，并绑定请求内容指纹：
 *   不同调用者不会互相重放，同一键不同参数返回 IDEMPOTENCY_KEY_REUSED
 * - 权限拒绝 (denied) 与业务失败 (failed) 用不同状态返回，不丢失错误原因
 * - 不吞异常：任何异常都会变成带错误码的结构化结果
 */
export class CapabilityExecutor {
  private readonly registryRef: CapabilityRegistry;
  private readonly validator: SchemaValidator;
  private readonly permissions: PermissionManager;
  private readonly tracer: OperationTracer;
  private readonly state: StateAdapter | undefined;
  private readonly idempotencyStore: IdempotencyStore;
  private readonly idGenerator: () => string;
  private readonly clock: () => number;

  constructor(options: ExecutorOptions) {
    this.registryRef = options.registry;
    this.validator = options.validator ?? new SchemaValidator();
    this.permissions = options.permissions ?? new PermissionManager();
    this.tracer = options.tracer ?? new OperationTracer();
    this.state = options.state;
    this.idempotencyStore = options.idempotencyStore ?? new MemoryIdempotencyStore();
    this.idGenerator = options.idGenerator ?? defaultIdGenerator;
    this.clock = options.clock ?? (() => Date.now());
  }

  get registry(): CapabilityRegistry {
    return this.registryRef;
  }

  get trace(): OperationTracer {
    return this.tracer;
  }

  async execute<TOutput = unknown>(
    name: string,
    input: unknown,
    context: ExecutionContext,
    options: ExecuteOptions = {}
  ): Promise<ExecutionResult<TOutput>> {
    const startedAtMs = this.clock();
    const operationId = this.idGenerator();
    const safeContext = (context ?? {}) as ExecutionContext;
    const requestId =
      typeof safeContext.requestId === "string" && safeContext.requestId.length > 0
        ? safeContext.requestId
        : operationId;
    const execContext: ExecutionContext = { ...safeContext, requestId };
    const actor = typeof execContext.actor === "string" ? execContext.actor : "(unknown)";

    let definition: CapabilityDefinition<unknown, unknown> | undefined;
    let status: ExecutionStatus = "failed";
    let data: unknown;
    let error: ExecutionError | undefined;
    let replayed = false;
    let before: unknown;
    let hasSnapshot = false;
    let changes: StateChange[] | undefined;

    try {
      // 执行引擎使用内部定义（避免每次调用克隆 schema 导致校验编译缓存失效）
      definition = this.registryRef.resolveForExecution(name, options.version);

      const validation = this.validator.validate(definition.inputSchema, input === undefined ? {} : input);
      if (!validation.valid) {
        throw Errors.invalidInput(name, validation.issues);
      }

      const decision = this.permissions.check(definition.permission, execContext, definition.name);
      if (!decision.allowed) {
        throw decision.error ?? Errors.internal("权限检查失败");
      }

      const idempotencyKey = definition.idempotent ? this.idempotencyKeyOf(execContext) : undefined;
      const cacheKey = idempotencyKey ? this.cacheKey(definition, actor, idempotencyKey) : undefined;
      const fingerprint = idempotencyKey ? await fingerprintInput(input) : undefined;

      let replayedResult: ExecutionResult | undefined;
      if (cacheKey && fingerprint) {
        const record = this.idempotencyStore.get(cacheKey);
        if (record) {
          if (record.fingerprint !== fingerprint) {
            throw Errors.idempotencyKeyReused(name);
          }
          replayedResult = cloneExecutionResult(record.result);
        }
      }

      if (replayedResult) {
        replayed = true;
        status = replayedResult.status;
        data = replayedResult.data;
        error = replayedResult.error;
        changes = replayedResult.changes;
      } else {
        this.assertStateVersion(execContext);

        if (this.state) {
          before = this.state.snapshot();
          hasSnapshot = true;
        }

        let output: unknown;
        try {
          output = await definition.handler(input, execContext);
        } catch (handlerFailure) {
          throw toAgentAppKitError(handlerFailure, name);
        }

        if (hasSnapshot && this.state) {
          changes = diffStates(before, this.state.snapshot());
        } else {
          changes = [];
        }

        if (definition.verifyResult) {
          try {
            await definition.verifyResult({ input, output, context: execContext, changes });
          } catch (verificationFailure) {
            throw Errors.resultValidationFailed(name, describeError(verificationFailure));
          }
        }

        data = output;
        status = "success";

        if (cacheKey && fingerprint) {
          this.idempotencyStore.set(cacheKey, {
            fingerprint,
            result: {
              success: true,
              operationId,
              capability: name,
              status: "success",
              data,
              changes,
              durationMs: this.clock() - startedAtMs
            }
          });
        }
      }
    } catch (failure) {
      const appError = failure instanceof AgentAppKitError ? failure : toAgentAppKitError(failure);
      error = appError.toExecutionError();
      status =
        appError.code === "PERMISSION_DENIED" || appError.code === "DESTRUCTIVE_CONFIRMATION_REQUIRED"
          ? "denied"
          : "failed";
      if (hasSnapshot && this.state && changes === undefined) {
        // handler 中途失败时也要留下已产生的污染痕迹，便于复盘
        changes = diffStates(before, this.state.snapshot());
      }
    }

    const durationMs = this.clock() - startedAtMs;
    const finishedAtMs = startedAtMs + durationMs;

    const entry: TraceEntry = {
      operationId,
      requestId,
      actor,
      capability: name,
      status,
      startedAt: new Date(startedAtMs).toISOString(),
      finishedAt: new Date(finishedAtMs).toISOString(),
      durationMs,
      replayed
    };
    if (definition) {
      entry.capabilityVersion = definition.version;
      entry.permission = definition.permission;
    }
    if (input !== undefined) {
      entry.inputSummary = input;
    }
    if (error) {
      entry.error = error;
    }
    if (changes) {
      entry.changes = changes;
    }
    this.tracer.record(entry);

    const result: ExecutionResult<TOutput> = {
      success: status === "success",
      operationId,
      capability: name,
      status,
      durationMs,
      replayed
    };
    if (data !== undefined) {
      result.data = data as TOutput;
    }
    if (error) {
      result.error = error;
    }
    if (changes) {
      result.changes = changes;
    }
    return result;
  }

  private assertStateVersion(context: ExecutionContext): void {
    if (context.expectedStateVersion === undefined || !this.state?.getVersion) {
      return;
    }
    const current = this.state.getVersion();
    if (String(current) !== String(context.expectedStateVersion)) {
      throw Errors.stateConflict(
        `状态版本冲突：期望 ${String(context.expectedStateVersion)}，实际 ${String(current)}`,
        { expected: context.expectedStateVersion, actual: current }
      );
    }
  }

  private idempotencyKeyOf(context: ExecutionContext): string | undefined {
    const key = context.idempotencyKey;
    return typeof key === "string" && key.length > 0 ? key : undefined;
  }

  private cacheKey(
    definition: CapabilityDefinition<unknown, unknown>,
    actor: string,
    key: string
  ): string {
    // 键按能力 + 版本 + 调用者隔离，使用稳定序列化避免分隔符碰撞
    return stableStringify([definition.name, definition.version, actor, key]);
  }
}
