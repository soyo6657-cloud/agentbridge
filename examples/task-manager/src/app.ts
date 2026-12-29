import {
  CapabilityExecutor,
  CapabilityRegistry,
  OperationTracer,
  PermissionManager,
  SchemaValidator,
  MemoryIdempotencyStore,
  type CapabilityDescriptor,
  type ExecutionContext,
  type ExecutionResult,
  type TraceEntry,
  type TraceSink
} from "@agent-app-kit/core";
import { DirectApiAdapter, type DirectApiAdapterOptions } from "@agent-app-kit/adapters";
import { createTaskCapabilities } from "./capabilities";
import { applyFaults, type FaultMode } from "./faults";
import { TaskStore, type TaskManagerState } from "./store";

export interface TaskManagerAppOptions {
  /** 时间源，测试与实验应注入确定性时钟 */
  clock?: () => string;
  /** 故障注入，仅用于验证"验证器能发现假成功" */
  faults?: FaultMode;
  traceSink?: TraceSink;
  requireDestructiveConfirmation?: boolean;
  initialState?: TaskManagerState;
}

/**
 * 示例应用：任务管理。
 *
 * 这个类同时扮演两个角色：
 * 1. 演示应用：注册六项业务能力，提供独立的状态读取接口。
 * 2. 被测系统：实现可靠性框架需要的 AppUnderTest 结构（reset / invoke / readState / listCapabilities / getTrace）。
 */
export class TaskManagerApp {
  readonly store: TaskStore;
  readonly registry: CapabilityRegistry;
  readonly tracer: OperationTracer;
  private executor: CapabilityExecutor;
  private readonly options: TaskManagerAppOptions;

  constructor(options: TaskManagerAppOptions = {}) {
    this.options = options;
    this.store = new TaskStore(options.clock ?? (() => new Date().toISOString()));
    this.registry = new CapabilityRegistry();

    const capabilities = applyFaults(
      createTaskCapabilities({ store: this.store }),
      options.faults ?? "none",
      this.store
    );
    for (const capability of capabilities) {
      this.registry.register(capability);
    }

    this.tracer = new OperationTracer(options.traceSink);
    this.executor = this.createExecutor();

    if (options.initialState) {
      this.store.reset(options.initialState);
    }
  }

  /** 重置到指定初始状态；同时清空追踪与幂等缓存，保证每次实验从干净状态开始 */
  reset(initialState: unknown): void {
    this.store.reset(initialState as TaskManagerState);
    this.tracer.clear();
    this.executor = this.createExecutor();
  }

  /** 独立的状态读取接口：不经过 SDK，不读取 SDK 的执行结果 */
  readState(): TaskManagerState {
    return this.store.snapshot();
  }

  listCapabilities(): CapabilityDescriptor[] {
    return this.registry.list();
  }

  invoke(capability: string, input: unknown, context: ExecutionContext): Promise<ExecutionResult> {
    return this.executor.execute(capability, input, context);
  }

  getTrace(): TraceEntry[] {
    return this.tracer.list();
  }

  /** 构造 Direct API 适配器，供 Agent 以结构化请求调用能力 */
  createAdapter(options: DirectApiAdapterOptions = {}): DirectApiAdapter {
    return new DirectApiAdapter(this.executor, options);
  }

  /** 演示用默认上下文：只授予 read / write，故意不给 destructive */
  context(overrides: Partial<ExecutionContext> = {}): ExecutionContext {
    return {
      actor: "agent:demo",
      permissions: ["read", "write"],
      requestId: "req-demo",
      ...overrides
    };
  }

  private createExecutor(): CapabilityExecutor {
    return new CapabilityExecutor({
      registry: this.registry,
      validator: new SchemaValidator(),
      permissions: new PermissionManager({
        requireDestructiveConfirmation: this.options.requireDestructiveConfirmation ?? true
      }),
      tracer: this.tracer,
      state: {
        snapshot: () => this.store.snapshot(),
        getVersion: () => this.store.getStateVersion()
      },
      idempotencyStore: new MemoryIdempotencyStore()
    });
  }
}

/** 演示用初始数据（虚构数据，不含任何真实个人信息） */
export function createSampleState(): TaskManagerState {
  return {
    version: 1,
    tasks: [
      {
        id: "t1",
        title: "整理需求文档",
        description: "把本周的会议结论整理成一页文档",
        status: "todo",
        updatedAt: "2026-01-01T00:00:00.000Z",
        version: 1
      },
      {
        id: "t2",
        title: "修复登录页样式",
        description: "移动端按钮被遮挡",
        status: "doing",
        updatedAt: "2026-01-01T00:00:00.000Z",
        version: 1
      },
      {
        id: "t3",
        title: "补充单元测试",
        description: "覆盖 executor 的主要分支",
        status: "done",
        updatedAt: "2026-01-01T00:00:00.000Z",
        version: 1
      }
    ]
  };
}
