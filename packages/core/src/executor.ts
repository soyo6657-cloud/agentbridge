import { AgentAppKitError, Errors, toAgentAppKitError } from "./errors";
import { RESOLVE_FOR_EXECUTION } from "./internal";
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

/** 正在执行中的幂等请求结果，供并发等待者复用 */
interface InFlightOutcome {
  status: ExecutionStatus;
  data?: unknown;
  error?: ExecutionError;
  changes?: StateChange[];
}

interface InFlightEntry {
  fingerprint: string;
  promise: Promise<InFlightOutcome>;
}

/**
 * 按幂等仓库实例共享 in-flight 表：共享同一个 IdempotencyStore 的多个执行引擎
 * 也能协调同一缓存键的并发请求。不同仓库实例之间没有共享缓存，不需要协调。
 */
const inFlightByStore = new WeakMap<IdempotencyStore, Map<string, InFlightEntry>>();

function inFlightMapFor(store: IdempotencyStore): Map<string, InFlightEntry> {
  let map = inFlightByStore.get(store);
  if (!map) {
    map = new Map<string, InFlightEntry>();
    inFlightByStore.set(store, map);
  }
  return map;
}

function createDeferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolver) => {
    resolve = resolver;
  });
  return { promise, resolve };
}

function cloneInFlightOutcome(outcome: InFlightOutcome): InFlightOutcome {
  try {
    return structuredClone(outcome);
  } catch {
    try {
      return JSON.parse(JSON.stringify(outcome)) as InFlightOutcome;
    } catch {
      return { ...outcome };
    }
  }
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

function invalidFingerprintInput(capability: string, path: string, message: string): AgentAppKitError {
  return Errors.invalidInput(capability, [{ path, message, keyword: "type" }]);
}

/**
 * 稳定序列化：对象键排序，保证语义相同的输入得到相同指纹。
 *
 * 只接受 JSON 兼容数据（null / boolean / 有限数字 / 字符串 / 数组 / 纯对象），
 * 拒绝 undefined、函数、Symbol、BigInt、Date、非纯对象、NaN / Infinity 与循环引用，
 * 避免不同特殊值被序列化成相同表示或绕过指纹校验。
 */
function stableStringify(
  value: unknown,
  capability: string,
  path = "(root)",
  seen = new WeakSet<object>()
): string {
  if (value === null) {
    return "null";
  }
  const type = typeof value;
  if (type === "string") {
    return JSON.stringify(value);
  }
  if (type === "number") {
    if (!Number.isFinite(value)) {
      throw invalidFingerprintInput(capability, path, "幂等请求内容必须是 JSON 兼容数据（不支持 NaN / Infinity）");
    }
    return String(value);
  }
  if (type === "boolean") {
    return value ? "true" : "false";
  }
  if (type === "undefined") {
    throw invalidFingerprintInput(capability, path, "幂等请求内容不能包含 undefined");
  }
  if (type === "function" || type === "symbol" || type === "bigint") {
    throw invalidFingerprintInput(capability, path, `幂等请求内容不能包含 ${type}`);
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      throw invalidFingerprintInput(capability, path, "幂等请求内容不能包含循环引用");
    }
    seen.add(value);
    const items = value.map((item, index) =>
      stableStringify(
        item,
        capability,
        path === "(root)" ? String(index) : `${path}.${index}`,
        seen
      )
    );
    seen.delete(value);
    return `[${items.join(",")}]`;
  }
  if (typeof value === "object") {
    if (value instanceof Date) {
      throw invalidFingerprintInput(capability, path, "幂等请求内容不能包含 Date");
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw invalidFingerprintInput(capability, path, "幂等请求内容只能包含纯对象");
    }
    if (Object.getOwnPropertySymbols(value).length > 0) {
      throw invalidFingerprintInput(capability, path, "幂等请求内容不能包含 Symbol 键");
    }
    if (seen.has(value)) {
      throw invalidFingerprintInput(capability, path, "幂等请求内容不能包含循环引用");
    }
    seen.add(value);
    const record = value as Record<string, unknown>;
    const entries = Object.keys(record)
      .sort()
      .map((key) => {
        const childPath = path === "(root)" ? key : `${path}.${key}`;
        return `${JSON.stringify(key)}:${stableStringify(record[key], capability, childPath, seen)}`;
      });
    seen.delete(value);
    return `{${entries.join(",")}}`;
  }
  throw invalidFingerprintInput(capability, path, "不支持的幂等请求数据类型");
}

/**
 * 对请求内容取 SHA-256 指纹；不把原始输入（可能含敏感字段）直接存入幂等仓库。
 * 环境不支持 WebCrypto 时拒绝启用幂等重放，不做非密码学降级。
 */
async function fingerprintInput(value: unknown, capability: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw Errors.idempotencyUnavailable(capability);
  }
  const canonical = stableStringify(value, capability);
  let digest: ArrayBuffer;
  try {
    digest = await subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  } catch {
    throw Errors.idempotencyUnavailable(capability);
  }
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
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
  /** 进程内并发协调：同一幂等缓存键同时只允许一个 handler 执行 */
  private readonly inFlight: Map<string, InFlightEntry>;
  private readonly idGenerator: () => string;
  private readonly clock: () => number;

  constructor(options: ExecutorOptions) {
    this.registryRef = options.registry;
    this.validator = options.validator ?? new SchemaValidator();
    this.permissions = options.permissions ?? new PermissionManager();
    this.tracer = options.tracer ?? new OperationTracer();
    this.state = options.state;
    this.idempotencyStore = options.idempotencyStore ?? new MemoryIdempotencyStore();
    this.inFlight = inFlightMapFor(this.idempotencyStore);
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
    let leader: { key: string; resolve: (outcome: InFlightOutcome) => void } | undefined;

    try {
      // 执行引擎使用内部符号方法解析定义（避免每次调用克隆 schema 导致校验编译缓存失效）
      definition = this.registryRef[RESOLVE_FOR_EXECUTION](name, options.version);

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
      const fingerprint = idempotencyKey
        ? await fingerprintInput(input === undefined ? {} : input, name)
        : undefined;

      let replayOutcome: InFlightOutcome | undefined;
      if (cacheKey && fingerprint) {
        const record = this.idempotencyStore.get(cacheKey);
        if (record) {
          if (record.fingerprint !== fingerprint) {
            throw Errors.idempotencyKeyReused(name);
          }
          replayOutcome = cloneInFlightOutcome({
            status: record.result.status,
            data: record.result.data,
            error: record.result.error,
            changes: record.result.changes
          });
        } else {
          const existing = this.inFlight.get(cacheKey);
          if (existing) {
            if (existing.fingerprint !== fingerprint) {
              throw Errors.idempotencyKeyReused(name);
            }
            // 并发等待：复用正在执行的那次请求结果，不重复调用 handler
            replayOutcome = cloneInFlightOutcome(await existing.promise);
          } else {
            const deferred = createDeferred<InFlightOutcome>();
            this.inFlight.set(cacheKey, { fingerprint, promise: deferred.promise });
            leader = { key: cacheKey, resolve: deferred.resolve };
          }
        }
      }

      if (replayOutcome) {
        replayed = true;
        status = replayOutcome.status;
        data = replayOutcome.data;
        error = replayOutcome.error;
        changes = replayOutcome.changes;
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

    // 无论成功或失败都要唤醒并发等待者并移除 in-flight 标记，避免死锁
    if (leader) {
      leader.resolve(cloneInFlightOutcome({ status, data, error, changes }));
      this.inFlight.delete(leader.key);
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
    return stableStringify([definition.name, definition.version, actor, key], definition.name);
  }
}
