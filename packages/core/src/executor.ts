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

/** 幂等结果仓库：只缓存成功结果，失败允许重试 */
export interface IdempotencyStore {
  get(key: string): ExecutionResult | undefined;
  set(key: string, result: ExecutionResult): void;
  clear(): void;
}

export class MemoryIdempotencyStore implements IdempotencyStore {
  private readonly results = new Map<string, ExecutionResult>();
  private readonly maxEntries: number;

  constructor(maxEntries = 1000) {
    this.maxEntries = maxEntries;
  }

  get(key: string): ExecutionResult | undefined {
    return this.results.get(key);
  }

  set(key: string, result: ExecutionResult): void {
    if (this.results.size >= this.maxEntries) {
      const oldest = this.results.keys().next();
      if (!oldest.done) {
        this.results.delete(oldest.value);
      }
    }
    this.results.set(key, result);
  }

  clear(): void {
    this.results.clear();
  }

  get size(): number {
    return this.results.size;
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
 * 统一执行引擎。
 *
 * 固定管线：
 *   能力存在 → 幂等重放检查 → 参数校验 → 权限检查 → 状态版本检查
 *   → 执行 handler → 计算前后差异 → 业务结果校验 → 记录追踪 → 返回标准化结果
 *
 * 关键保证：
 * - 参数不合法时绝不调用 handler，也绝不修改应用状态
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
      definition = this.registryRef.require(name, options.version);

      const cached = this.lookupIdempotent(definition, execContext);
      if (cached) {
        replayed = true;
        status = cached.status;
        data = cached.data;
        error = cached.error;
        changes = cached.changes;
      } else {
        const validation = this.validator.validate(definition.inputSchema, input === undefined ? {} : input);
        if (!validation.valid) {
          throw Errors.invalidInput(name, validation.issues);
        }

        const decision = this.permissions.check(definition.permission, execContext, definition.name);
        if (!decision.allowed) {
          throw decision.error ?? Errors.internal("权限检查失败");
        }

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

        if (definition.idempotent && this.idempotencyKeyOf(execContext)) {
          this.idempotencyStore.set(this.cacheKey(definition, execContext.idempotencyKey as string), {
            success: true,
            operationId,
            capability: name,
            status: "success",
            data,
            changes,
            durationMs: this.clock() - startedAtMs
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

  private cacheKey(definition: CapabilityDefinition<unknown, unknown>, key: string): string {
    return `${definition.name}@${definition.version}#${key}`;
  }

  private lookupIdempotent(
    definition: CapabilityDefinition<unknown, unknown>,
    context: ExecutionContext
  ): ExecutionResult | undefined {
    if (!definition.idempotent) {
      return undefined;
    }
    const key = this.idempotencyKeyOf(context);
    if (!key) {
      return undefined;
    }
    return this.idempotencyStore.get(this.cacheKey(definition, key));
  }
}
