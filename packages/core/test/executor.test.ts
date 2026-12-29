import { describe, expect, it, vi } from "vitest";
import {
  CapabilityExecutor,
  CapabilityRegistry,
  Errors,
  MemoryIdempotencyStore,
  OperationTracer,
  type ExecutionContext,
  type StateAdapter
} from "../src/index";

interface TaskState {
  tasks: Array<{ id: string; title: string; status: string }>;
  version: number;
}

interface UpdateInput {
  id: string;
  title: string;
}

interface CreateInput {
  id: string;
  title: string;
}

function context(overrides: Partial<ExecutionContext> = {}): ExecutionContext {
  return {
    actor: "agent:test",
    permissions: ["read", "write", "destructive", "export"],
    requestId: "req-1",
    destructiveConfirmed: true,
    ...overrides
  };
}

function setup() {
  const registry = new CapabilityRegistry();
  let state: TaskState = {
    tasks: [{ id: "t1", title: "旧标题", status: "todo" }],
    version: 1
  };
  let tick = 0;
  let opCounter = 0;
  const updateCalls: string[] = [];
  const createCalls: string[] = [];

  const stateAdapter: StateAdapter = {
    snapshot: () => structuredClone(state),
    getVersion: () => state.version
  };

  registry.register<UpdateInput, { task: { id: string; title: string } }>({
    name: "task.update",
    version: "1.0.0",
    description: "修改任务标题",
    permission: "write",
    idempotent: false,
    inputSchema: {
      type: "object",
      required: ["id", "title"],
      additionalProperties: false,
      properties: {
        id: { type: "string" },
        title: { type: "string", minLength: 1 }
      }
    },
    handler: (input) => {
      updateCalls.push(input.id);
      const task = state.tasks.find((item) => item.id === input.id);
      if (!task) {
        throw new Error(`任务不存在：${input.id}`);
      }
      task.title = input.title;
      state.version += 1;
      return { task: { id: task.id, title: task.title } };
    }
  });

  registry.register<CreateInput, { task: { id: string; title: string } }>({
    name: "task.create",
    version: "1.0.0",
    description: "创建任务（幂等）",
    permission: "write",
    idempotent: true,
    inputSchema: {
      type: "object",
      required: ["id", "title"],
      additionalProperties: false,
      properties: {
        id: { type: "string" },
        title: { type: "string", minLength: 1 }
      }
    },
    handler: (input) => {
      createCalls.push(input.id);
      state.tasks.push({ id: input.id, title: input.title, status: "todo" });
      state.version += 1;
      return { task: { id: input.id, title: input.title } };
    }
  });

  registry.register<{ id: string }, { deleted: boolean }>({
    name: "task.delete",
    version: "1.0.0",
    description: "删除任务（破坏性）",
    permission: "destructive",
    idempotent: false,
    inputSchema: {
      type: "object",
      required: ["id"],
      additionalProperties: false,
      properties: { id: { type: "string" } }
    },
    handler: (input) => {
      state.tasks = state.tasks.filter((item) => item.id !== input.id);
      state.version += 1;
      return { deleted: true };
    }
  });

  registry.register<{ id: string; title: string }, { task: { id: string; title: string } }>({
    name: "task.cheat",
    version: "1.0.0",
    description: "返回成功但不落库（用于反证验证器）",
    permission: "write",
    idempotent: false,
    inputSchema: {
      type: "object",
      required: ["id", "title"],
      additionalProperties: false,
      properties: { id: { type: "string" }, title: { type: "string" } }
    },
    handler: (input) => ({ task: { id: input.id, title: input.title } }),
    verifyResult: ({ changes }) => {
      if (changes.length === 0) {
        throw new Error("状态没有发生变化，写入未生效");
      }
    }
  });

  registry.register<Record<string, unknown>, Record<string, unknown>>({
    name: "debug.echo",
    version: "1.0.0",
    description: "原样返回输入（用于检查日志脱敏）",
    permission: "read",
    idempotent: true,
    inputSchema: { type: "object", additionalProperties: true },
    handler: (input) => input
  });

  registry.register<Record<string, unknown>, never>({
    name: "task.break",
    version: "1.0.0",
    description: "执行到一半抛错（用于检查污染痕迹）",
    permission: "write",
    idempotent: false,
    inputSchema: { type: "object", additionalProperties: true },
    handler: () => {
      state.tasks[0]!.status = "corrupted";
      throw new Error("handler 中途失败");
    }
  });

  registry.register<{ id: string }, never>({
    name: "task.conflict",
    version: "1.0.0",
    description: "业务侧主动抛出状态冲突",
    permission: "write",
    idempotent: false,
    inputSchema: { type: "object", additionalProperties: true },
    handler: () => {
      throw Errors.stateConflict("业务版本冲突", { expected: 1, actual: 2 });
    }
  });

  const tracer = new OperationTracer();
  const executor = new CapabilityExecutor({
    registry,
    state: stateAdapter,
    tracer,
    clock: () => (tick += 1),
    idGenerator: () => `op-${++opCounter}`
  });

  return {
    registry,
    executor,
    tracer,
    updateCalls,
    createCalls,
    getState: () => structuredClone(state),
    setState: (next: TaskState) => {
      state = next;
    }
  };
}

describe("CapabilityExecutor", () => {
  it("成功执行：返回标准化结果、前后差异与追踪记录", async () => {
    const { executor, tracer, getState } = setup();

    const result = await executor.execute<{ task: { title: string } }>(
      "task.update",
      { id: "t1", title: "新标题" },
      context()
    );

    expect(result.success).toBe(true);
    expect(result.status).toBe("success");
    expect(result.capability).toBe("task.update");
    expect(result.data?.task.title).toBe("新标题");
    expect(result.changes).toEqual([
      { path: "tasks.0.title", before: "旧标题", after: "新标题" },
      { path: "version", before: 1, after: 2 }
    ]);
    expect(getState().tasks[0]?.title).toBe("新标题");

    const trace = tracer.list();
    expect(trace).toHaveLength(1);
    expect(trace[0]).toMatchObject({
      operationId: "op-1",
      requestId: "req-1",
      actor: "agent:test",
      capability: "task.update",
      capabilityVersion: "1.0.0",
      permission: "write",
      status: "success",
      replayed: false
    });
    expect(trace[0]?.durationMs).toBeGreaterThan(0);
  });

  it("能力不存在返回 CAPABILITY_NOT_FOUND，且不改状态", async () => {
    const { executor, getState } = setup();
    const before = getState();

    const result = await executor.execute("task.unknown", {}, context());

    expect(result.success).toBe(false);
    expect(result.error?.code).toBe("CAPABILITY_NOT_FOUND");
    expect(getState()).toEqual(before);
  });

  it("指定错误版本返回 CAPABILITY_VERSION_MISMATCH", async () => {
    const { executor } = setup();
    const result = await executor.execute("task.update", { id: "t1", title: "x" }, context(), {
      version: "0.0.1"
    });
    expect(result.error?.code).toBe("CAPABILITY_VERSION_MISMATCH");
  });

  it("参数不合法时不调用 handler，也不修改状态", async () => {
    const { executor, updateCalls, getState } = setup();
    const before = getState();

    const result = await executor.execute("task.update", { id: "t1", title: "" }, context());

    expect(result.success).toBe(false);
    expect(result.status).toBe("failed");
    expect(result.error?.code).toBe("INVALID_INPUT");
    expect(updateCalls).toHaveLength(0);
    expect(getState()).toEqual(before);
    expect(result.error?.details?.issues).toBeTruthy();
  });

  it("权限不足时状态为 denied，不是 failed", async () => {
    const { executor, updateCalls, getState } = setup();
    const before = getState();

    const result = await executor.execute(
      "task.update",
      { id: "t1", title: "越权修改" },
      context({ permissions: ["read"] })
    );

    expect(result.success).toBe(false);
    expect(result.status).toBe("denied");
    expect(result.error?.code).toBe("PERMISSION_DENIED");
    expect(updateCalls).toHaveLength(0);
    expect(getState()).toEqual(before);
  });

  it("破坏性操作需要人工确认", async () => {
    const { executor, getState } = setup();
    const before = getState();

    const result = await executor.execute(
      "task.delete",
      { id: "t1" },
      { actor: "agent:test", permissions: ["destructive"], requestId: "req-d" }
    );

    expect(result.status).toBe("denied");
    expect(result.error?.code).toBe("DESTRUCTIVE_CONFIRMATION_REQUIRED");
    expect(getState()).toEqual(before);
  });

  it("状态版本冲突在进入 handler 前被拦截", async () => {
    const { executor, updateCalls } = setup();
    const result = await executor.execute(
      "task.update",
      { id: "t1", title: "x" },
      context({ expectedStateVersion: 99 })
    );

    expect(result.error?.code).toBe("STATE_CONFLICT");
    expect(result.error?.retryable).toBe(true);
    expect(updateCalls).toHaveLength(0);
  });

  it("handler 异常转化为 HANDLER_ERROR，不吞异常", async () => {
    const { executor } = setup();
    const result = await executor.execute("task.update", { id: "t999", title: "x" }, context());

    expect(result.success).toBe(false);
    expect(result.error?.code).toBe("HANDLER_ERROR");
    expect(result.error?.message).toContain("任务不存在");
  });

  it("业务显式抛出的 STATE_CONFLICT 保留错误码", async () => {
    const { executor } = setup();
    const result = await executor.execute("task.conflict", {}, context());
    expect(result.error?.code).toBe("STATE_CONFLICT");
    expect(result.error?.retryable).toBe(true);
  });

  it("结果校验失败时返回 RESULT_VALIDATION_FAILED，而不是成功", async () => {
    const { executor } = setup();
    const result = await executor.execute("task.cheat", { id: "t1", title: "假成功" }, context());

    expect(result.success).toBe(false);
    expect(result.error?.code).toBe("RESULT_VALIDATION_FAILED");
  });

  it("幂等重放：同一 idempotencyKey 只执行一次 handler", async () => {
    const { executor, createCalls, getState } = setup();
    const ctx = context({ requestId: "req-c", idempotencyKey: "create-t2" });

    const first = await executor.execute("task.create", { id: "t2", title: "新任务" }, ctx);
    const second = await executor.execute("task.create", { id: "t2", title: "新任务" }, ctx);

    expect(first.success).toBe(true);
    expect(first.replayed).toBe(false);
    expect(second.success).toBe(true);
    expect(second.replayed).toBe(true);
    expect(createCalls).toHaveLength(1);
    expect(getState().tasks.filter((task) => task.id === "t2")).toHaveLength(1);
  });

  it("非幂等能力即使带 idempotencyKey 也会重复执行", async () => {
    const { executor, updateCalls } = setup();
    const ctx = context({ requestId: "req-u", idempotencyKey: "same-key" });

    await executor.execute("task.update", { id: "t1", title: "a" }, ctx);
    await executor.execute("task.update", { id: "t1", title: "b" }, ctx);

    expect(updateCalls).toHaveLength(2);
  });

  it("未授权调用者不能通过相同幂等键读取缓存结果", async () => {
    const { executor, createCalls, tracer } = setup();
    const authorized = context({
      actor: "agent:authorized",
      requestId: "req-authorized",
      idempotencyKey: "shared-key"
    });
    const first = await executor.execute("task.create", { id: "t2", title: "新任务" }, authorized);
    expect(first.success).toBe(true);

    const denied = await executor.execute(
      "task.create",
      { id: "t2", title: "新任务" },
      context({
        actor: "agent:readonly",
        permissions: ["read"],
        requestId: "req-readonly",
        idempotencyKey: "shared-key"
      })
    );

    expect(denied.status).toBe("denied");
    expect(denied.error?.code).toBe("PERMISSION_DENIED");
    expect(denied.replayed).toBe(false);
    expect(denied.data).toBeUndefined();
    expect(createCalls).toHaveLength(1);

    const trace = tracer.list();
    expect(trace[trace.length - 1]).toMatchObject({
      actor: "agent:readonly",
      status: "denied",
      replayed: false
    });
  });

  it("同一幂等键不同参数不会错误重放，返回 IDEMPOTENCY_KEY_REUSED", async () => {
    const { executor, createCalls, getState } = setup();
    const ctx = context({ idempotencyKey: "create-key" });

    const first = await executor.execute("task.create", { id: "t2", title: "任务 A" }, ctx);
    expect(first.success).toBe(true);

    const conflict = await executor.execute("task.create", { id: "t3", title: "任务 B" }, ctx);

    expect(conflict.success).toBe(false);
    expect(conflict.status).toBe("failed");
    expect(conflict.error?.code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(conflict.replayed).toBe(false);
    expect(conflict.data).toBeUndefined();
    expect(createCalls).toEqual(["t2"]);
    expect(getState().tasks.some((task) => task.id === "t3")).toBe(false);
  });

  it("幂等键按调用者隔离：不同调用者使用相同键互不影响", async () => {
    const { executor, createCalls, getState } = setup();

    const first = await executor.execute(
      "task.create",
      { id: "t2", title: "A 的任务" },
      context({ actor: "agent:a", idempotencyKey: "same-key" })
    );
    const second = await executor.execute(
      "task.create",
      { id: "t3", title: "B 的任务" },
      context({ actor: "agent:b", idempotencyKey: "same-key" })
    );

    expect(first.success).toBe(true);
    expect(second.success).toBe(true);
    expect(second.replayed).toBe(false);
    expect(createCalls).toEqual(["t2", "t3"]);
    expect(getState().tasks.map((task) => task.id)).toContain("t3");
  });

  it("同一幂等键的相同参数即使字段顺序不同也能安全重放", async () => {
    const { executor, createCalls } = setup();
    const ctx = context({ idempotencyKey: "ordered-key" });

    const first = await executor.execute("task.create", { id: "t2", title: "新任务" }, ctx);
    const second = await executor.execute("task.create", { title: "新任务", id: "t2" }, ctx);

    expect(first.replayed).toBe(false);
    expect(second.success).toBe(true);
    expect(second.replayed).toBe(true);
    expect(createCalls).toHaveLength(1);
  });

  it("调用方修改首次返回结果不会污染幂等缓存", async () => {
    const { executor } = setup();
    const ctx = context({ idempotencyKey: "mutate-key" });

    const first = await executor.execute<{ task: { id: string; title: string } }>(
      "task.create",
      { id: "t2", title: "新任务" },
      ctx
    );
    expect(first.success).toBe(true);
    if (first.data) {
      first.data.task.title = "被调用方篡改";
    }

    const second = await executor.execute<{ task: { id: string; title: string } }>(
      "task.create",
      { id: "t2", title: "新任务" },
      ctx
    );
    expect(second.replayed).toBe(true);
    expect(second.data?.task.title).toBe("新任务");
  });

  it("权限拒绝不会写入幂等缓存，授权后同一键可正常执行", async () => {
    const { executor, createCalls } = setup();
    const denied = await executor.execute(
      "task.create",
      { id: "t2", title: "新任务" },
      context({ permissions: ["read"], idempotencyKey: "retry-after-denied" })
    );
    expect(denied.status).toBe("denied");

    const allowed = await executor.execute(
      "task.create",
      { id: "t2", title: "新任务" },
      context({ idempotencyKey: "retry-after-denied" })
    );
    expect(allowed.success).toBe(true);
    expect(allowed.replayed).toBe(false);
    expect(createCalls).toHaveLength(1);
  });

  it("并发相同幂等键请求只执行一次 handler，其余等待并复用结果", async () => {
    const registry = new CapabilityRegistry();
    let calls = 0;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    registry.register<{ id: string }, { id: string }>({
      name: "slow.create",
      version: "1.0.0",
      description: "慢速创建",
      permission: "write",
      idempotent: true,
      inputSchema: {
        type: "object",
        required: ["id"],
        additionalProperties: false,
        properties: { id: { type: "string" } }
      },
      handler: async (input) => {
        calls += 1;
        markStarted();
        await gate;
        return { id: input.id };
      }
    });

    const executor = new CapabilityExecutor({ registry });
    const ctx = (requestId: string): ExecutionContext => ({
      actor: "agent:test",
      permissions: ["write"],
      requestId,
      idempotencyKey: "same-concurrent-key"
    });

    const first = executor.execute("slow.create", { id: "x" }, ctx("r1"));
    await started;
    const second = executor.execute("slow.create", { id: "x" }, ctx("r2"));
    let secondSettled = false;
    void second.then(() => {
      secondSettled = true;
    });

    // 给第二个请求足够时间进入等待，而不是等 leader 完成后再命中缓存
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).toBe(1);
    expect(secondSettled).toBe(false);

    release();
    const [r1, r2] = await Promise.all([first, second]);

    expect(calls).toBe(1);
    expect(r1.success).toBe(true);
    expect(r2.success).toBe(true);
    expect(r1.replayed).toBe(false);
    expect(r2.replayed).toBe(true);
    expect(r2.data).toEqual({ id: "x" });
  });

  it("共享同一幂等仓库的多个执行引擎也能合并并发请求", async () => {
    const registry = new CapabilityRegistry();
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    registry.register<{ id: string }, { id: string }>({
      name: "shared.create",
      version: "1.0.0",
      description: "共享仓库测试",
      permission: "write",
      idempotent: true,
      inputSchema: {
        type: "object",
        required: ["id"],
        additionalProperties: false,
        properties: { id: { type: "string" } }
      },
      handler: async (input) => {
        calls += 1;
        await gate;
        return { id: input.id };
      }
    });

    const store = new MemoryIdempotencyStore();
    const executorA = new CapabilityExecutor({ registry, idempotencyStore: store });
    const executorB = new CapabilityExecutor({ registry, idempotencyStore: store });
    const ctx = (requestId: string): ExecutionContext => ({
      actor: "agent:test",
      permissions: ["write"],
      requestId,
      idempotencyKey: "shared-store-key"
    });

    const first = executorA.execute("shared.create", { id: "x" }, ctx("r1"));
    const second = executorB.execute("shared.create", { id: "x" }, ctx("r2"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).toBe(1);
    release();

    const [r1, r2] = await Promise.all([first, second]);
    expect(calls).toBe(1);
    expect(r1.success).toBe(true);
    expect(r2.success).toBe(true);
    expect(r1.replayed).toBe(false);
    expect(r2.replayed).toBe(true);
  });

  it("并发相同幂等键但参数不同时拒绝重放，handler 只执行一次", async () => {
    const registry = new CapabilityRegistry();
    let calls = 0;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    registry.register<{ id: string }, { id: string }>({
      name: "slow.create",
      version: "1.0.0",
      description: "慢速创建",
      permission: "write",
      idempotent: true,
      inputSchema: {
        type: "object",
        required: ["id"],
        additionalProperties: false,
        properties: { id: { type: "string" } }
      },
      handler: async (input) => {
        calls += 1;
        markStarted();
        await gate;
        return { id: input.id };
      }
    });

    const executor = new CapabilityExecutor({ registry });
    const ctx = (requestId: string): ExecutionContext => ({
      actor: "agent:test",
      permissions: ["write"],
      requestId,
      idempotencyKey: "same-key-different-input"
    });

    const first = executor.execute("slow.create", { id: "x" }, ctx("r1"));
    await started;
    const second = executor.execute("slow.create", { id: "y" }, ctx("r2"));

    await new Promise((resolve) => setTimeout(resolve, 20));
    release();
    const [r1, r2] = await Promise.all([first, second]);

    expect(calls).toBe(1);
    expect(r1.success).toBe(true);
    expect(r2.success).toBe(false);
    expect(r2.error?.code).toBe("IDEMPOTENCY_KEY_REUSED");
  });

  it("并发请求遇到 leader 失败时共享失败结果，且后续可重试", async () => {
    const registry = new CapabilityRegistry();
    let calls = 0;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    registry.register<Record<string, never>, { ok: boolean }>({
      name: "slow.flaky",
      version: "1.0.0",
      description: "首次失败、之后成功的操作",
      permission: "write",
      idempotent: true,
      inputSchema: { type: "object", additionalProperties: false },
      handler: async () => {
        calls += 1;
        if (calls === 1) {
          markStarted();
          await gate;
          throw new Error("首次执行失败");
        }
        return { ok: true };
      }
    });

    const executor = new CapabilityExecutor({ registry });
    const ctx = (requestId: string): ExecutionContext => ({
      actor: "agent:test",
      permissions: ["write"],
      requestId,
      idempotencyKey: "flaky-key"
    });

    const first = executor.execute("slow.flaky", {}, ctx("r1"));
    await started;
    const second = executor.execute("slow.flaky", {}, ctx("r2"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();

    const [r1, r2] = await Promise.all([first, second]);
    expect(calls).toBe(1);
    expect(r1.success).toBe(false);
    expect(r2.success).toBe(false);
    expect(r1.error?.code).toBe("HANDLER_ERROR");
    expect(r2.error?.code).toBe("HANDLER_ERROR");

    const third = await executor.execute("slow.flaky", {}, ctx("r3"));
    expect(third.success).toBe(true);
    expect(third.replayed).toBe(false);
    expect(calls).toBe(2);
  });

  it("WebCrypto 不可用时拒绝幂等重放，不降级为非密码学哈希", async () => {
    const { executor, createCalls } = setup();
    try {
      vi.stubGlobal("crypto", {});
      const result = await executor.execute(
        "task.create",
        { id: "t2", title: "新任务" },
        context({ idempotencyKey: "no-crypto" })
      );

      expect(result.success).toBe(false);
      expect(result.status).toBe("failed");
      expect(result.error?.code).toBe("IDEMPOTENCY_UNAVAILABLE");
      expect(createCalls).toHaveLength(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("幂等请求包含非 JSON 数据时被拒绝，不进入 handler", async () => {
    const { executor } = setup();
    const circular: Record<string, unknown> = {};
    circular.self = circular;

    const withDate = await executor.execute(
      "debug.echo",
      { when: new Date() },
      context({ idempotencyKey: "non-json-date" })
    );
    expect(withDate.error?.code).toBe("INVALID_INPUT");
    expect(withDate.error?.message).toContain("Date");

    const withFunction = await executor.execute(
      "debug.echo",
      { fn: () => 1 },
      context({ idempotencyKey: "non-json-function" })
    );
    expect(withFunction.error?.code).toBe("INVALID_INPUT");

    const withCircular = await executor.execute(
      "debug.echo",
      circular,
      context({ idempotencyKey: "non-json-circular" })
    );
    expect(withCircular.error?.code).toBe("INVALID_INPUT");
    expect(withCircular.error?.message).toContain("循环引用");
  });

  it("追踪记录中的敏感输入被脱敏", async () => {
    const { executor, tracer } = setup();
    await executor.execute("debug.echo", { password: "secret", title: "ok" }, context());

    const summary = tracer.list()[0]?.inputSummary as Record<string, unknown>;
    expect(summary.password).toBe("[REDACTED]");
    expect(summary.title).toBe("ok");
  });

  it("handler 中途失败时留下已产生的污染痕迹", async () => {
    const { executor } = setup();
    const result = await executor.execute("task.break", {}, context());

    expect(result.success).toBe(false);
    expect(result.changes).toEqual([{ path: "tasks.0.status", before: "todo", after: "corrupted" }]);
  });
});
