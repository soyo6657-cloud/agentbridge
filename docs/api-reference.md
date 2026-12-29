# API 参考（v0.1.3）

所有包均为源码入口（`src/index.ts`），在 Node.js ≥ 20 下通过 `tsx` / `vitest` 运行。

```ts
import {
  CapabilityRegistry, CapabilityExecutor, SchemaValidator, PermissionManager,
  OperationTracer, MemoryTraceSink, StateValidator, MemoryIdempotencyStore,
  diffStates, getPath, deepEqual, Errors, AgentAppKitError
} from "@agent-app-kit/core";

import {
  ScenarioRunner, ScriptedAgentAdapter, loadScenarios, validateScenario,
  evaluateAssertions, computeMetrics, buildReport, renderMarkdown, writeReports
} from "@agent-app-kit/reliability";

import { DirectApiAdapter } from "@agent-app-kit/adapters";
```

## 1. Core

### 1.1 类型

```ts
type CapabilityPermission = "read" | "write" | "destructive" | "export";

interface ExecutionContext {
  actor: string;
  permissions: CapabilityPermission[];
  requestId: string;
  destructiveConfirmed?: boolean;
  expectedStateVersion?: number | string;
  idempotencyKey?: string;
  metadata?: Record<string, unknown>;
}

interface CapabilityDefinition<TInput = unknown, TOutput = unknown> {
  name: string;
  version: string;
  description: string;
  inputSchema: Record<string, unknown>;
  permission: CapabilityPermission;
  idempotent: boolean;
  handler: (input: TInput, context: ExecutionContext) => Promise<TOutput> | TOutput;
  verifyResult?: (args: {
    input: TInput; output: TOutput; context: ExecutionContext; changes: StateChange[];
  }) => Promise<void> | void;
}

interface ExecutionResult<T = unknown> {
  success: boolean;
  operationId: string;
  capability: string;
  status: "success" | "failed" | "denied";
  data?: T;
  error?: { code: ErrorCode; message: string; retryable: boolean; details?: Record<string, unknown> };
  changes?: StateChange[];
  durationMs: number;
  replayed?: boolean;
}
```

### 1.2 CapabilityRegistry

| 方法 | 说明 |
| --- | --- |
| `register(def)` | 注册能力（深拷贝 `inputSchema`）；同名同版本重复注册抛 `DUPLICATE_CAPABILITY` |
| `replace(def)` | 显式替换同版本能力（同样深拷贝 schema） |
| `get(name, version?)` | 查询能力（含 handler），返回隔离副本 |
| `require(name, version?)` | 查询或抛错（`CAPABILITY_NOT_FOUND` / `CAPABILITY_VERSION_MISMATCH`），返回隔离副本 |
| `list()` | 导出描述数组（不含 handler，按名称排序；`inputSchema` 为深拷贝） |
| `describe(name)` | 导出单个描述（`inputSchema` 为深拷贝） |
| `versionsOf(name)` | 已注册版本列表 |
| `unregister(name)` / `unregisterVersion(name, version)` | 注销 |
| `size` | 活跃能力数量 |

同名不同版本视为版本演进，后注册者成为活跃版本；`get(name, "旧版本")` 仍可取到旧定义。

Schema 隔离：外部修改注册时的原始 schema、`list()` / `describe()` 返回的 schema 或 `get()` / `require()` 返回的副本，都不会影响内部校验行为。执行引擎通过包内符号 `RESOLVE_FOR_EXECUTION`（定义在 `src/internal.ts`，不从 `index.ts` 导出）使用注册时的内部定义；普通 API 使用者没有公开方法可以直接拿到内部 schema。

### 1.3 SchemaValidator

```ts
const validator = new SchemaValidator(); // 可选 { coerceTypes: true }
const result = validator.validate(schema, data);
// { valid: boolean; issues: Array<{ path: string; message: string; keyword: string }> }
```

默认不做类型强转；`path` 使用点号（`title`、`meta.owner`），根节点为 `(root)`。

### 1.4 PermissionManager

```ts
new PermissionManager({ requireDestructiveConfirmation: true });
manager.check("destructive", context, "task.delete");
// { allowed: boolean; error?: AgentAppKitError }
```

### 1.5 CapabilityExecutor

```ts
const executor = new CapabilityExecutor({
  registry,            // 必填
  validator,           // 默认 new SchemaValidator()
  permissions,         // 默认 new PermissionManager()
  tracer,              // 默认 new OperationTracer()
  state,               // { snapshot(), getVersion?() }，不提供则不计算差异
  idempotencyStore,    // 默认 new MemoryIdempotencyStore()
  idGenerator,         // 默认 crypto.randomUUID
  clock                // 毫秒时间源，测试可注入
});

await executor.execute<TOutput>(name, input, context, { version? });
```

`executor.registry` 与 `executor.trace` 为只读访问器。

执行顺序：能力查找 → 参数校验 → 权限检查 → 幂等重放检查（含 in-flight 等待）→ 状态版本检查 → handler → 结果校验 → 追踪。

幂等仓库接口（v0.1.1 起，v0.1.2 起指纹只使用 SHA-256）：

```ts
interface IdempotencyRecord {
  result: ExecutionResult;
  fingerprint: string; // 请求内容的 SHA-256 指纹
}

interface IdempotencyStore {
  get(key: string): IdempotencyRecord | undefined;
  set(key: string, record: IdempotencyRecord): void;
  clear(): void;
}
```

- 缓存键由能力名、版本、调用者 `actor`、`idempotencyKey` 稳定序列化组成。
- 同一键不同请求内容返回 `IDEMPOTENCY_KEY_REUSED`。
- 请求内容必须是 JSON 兼容数据；`undefined`、函数、Symbol、BigInt、Date、非纯对象、NaN / Infinity、循环引用返回 `INVALID_INPUT`。
- 环境不支持 WebCrypto 时返回 `IDEMPOTENCY_UNAVAILABLE`，不降级为非密码学哈希。
- 并发相同幂等键请求通过 in-flight Promise 合并：leader 执行 handler，其余等待并复用结果（`replayed: true`）；等待者指纹不同返回 `IDEMPOTENCY_KEY_REUSED`。in-flight 表按 `IdempotencyStore` 实例共享（`WeakMap`）。
- `MemoryIdempotencyStore` 读写均为深拷贝，且只保存指纹而不保存原始输入。
- 失败结果不缓存；权限拒绝、参数错误、版本冲突不会写入缓存。leader 失败时并发等待者共享失败结果，后续新请求可重试。
- 并发协调范围：单进程内（含共享同一仓库实例的多个执行引擎）；多进程/多实例需要共享仓库与分布式锁。

### 1.6 OperationTracer / TraceSink

```ts
const tracer = new OperationTracer(options?);          // 内存 sink
const tracer = new OperationTracer(sink, options?);    // 自定义 sink
tracer.summarize(input);   // 脱敏 + 截断
tracer.record(entry);      // 统一脱敏 inputSummary / changes / error
tracer.list();
tracer.clear();
```

`TracerOptions`：`sensitiveKeyPattern`、`maxStringLength`（200）、`maxDepth`（6）、`maxArrayLength`（50）、`maxObjectKeys`（50）。

`record()` 会：

- 对 `inputSummary` 递归脱敏并截断；
- 对 `changes` 做路径级脱敏（路径含敏感字段名时 `before` / `after` 整体替换为 `[REDACTED]`），其余值递归脱敏嵌套敏感字段；
- 对 `error.message` 做常见凭据文本脱敏，对 `error.details` 递归脱敏；
- 生成新对象，后续修改原始输入、changes 或 error 不会影响已存记录。

`MemoryTraceSink` 提供 `record` / `list` / `clear` / `size`，记录为深拷贝。

### 1.7 状态工具

```ts
diffStates(before, after, { maxChanges? }); // StateChange[]
getPath(state, "tasks.0.title");            // unknown
deepEqual(a, b);                            // boolean

new StateValidator().verify({
  before, after,
  expected: { "tasks.0.title": "新标题" },
  allowedChangedPaths: ["tasks.0.title", "version"],
  expectVersionChange: true,
  versionPath: "version" // 默认
});
// { passed, changes, violations: [{ path, reason, expected, actual }] }
```

### 1.8 错误

```ts
new AgentAppKitError(code, message, { retryable?, details?, cause? });
error.toExecutionError();
Errors.permissionDenied("write", ["read"]);
Errors.stateConflict("版本冲突", { expected: 1, actual: 2 });
Errors.idempotencyKeyReused("task.create"); // IDEMPOTENCY_KEY_REUSED
Errors.idempotencyUnavailable("task.create"); // IDEMPOTENCY_UNAVAILABLE
toAgentAppKitError(unknownError, capabilityName?);
```

## 2. Reliability

### 2.1 被测应用接口

```ts
interface AppUnderTest {
  reset(initialState: unknown): void | Promise<void>;
  invoke(capability: string, input: unknown, context: ExecutionContext): Promise<ExecutionResult>;
  readState(): unknown;                  // 必须独立于 SDK
  listCapabilities(): CapabilityDescriptor[];
  getTrace(): TraceEntry[];
  close?(): void | Promise<void>;
}
```

### 2.2 场景

```ts
interface TestScenario {
  id: string; name: string; description: string; app: string;
  initialState: unknown;
  task: string;
  agentScript: { kind: "scripted"; steps: AgentStep[]; claimSuccess?: boolean };
  assertions: AssertionDefinition[];
  tags?: string[];
  repetitions?: number;
}

interface AgentStep {
  capability: string;
  input?: unknown;
  context?: {
    actor?: string; permissions?: CapabilityPermission[]; destructiveConfirmed?: boolean;
    requestId?: string; idempotencyKey?: string; expectedStateVersion?: number | string;
  };
  expectFailure?: boolean;
  label?: string;
}
```

`loadScenarios(dir)` 读取排序后的 `*.json`，任一场景不合法直接抛错；`validateScenario(raw)` 返回错误字符串数组。

### 2.3 断言

| type | 关键字段 | 判定 |
| --- | --- | --- |
| `equals` | `path`、`expected` 或 `source: "initial"` | 最终状态字段等于期望值 |
| `exists` | `path` | 字段不为 `undefined` |
| `notExists` | `path` | 字段为 `undefined` |
| `unchanged` | `path` | 与初始状态同一路径深比较相等 |
| `contains` | `path`、`value` | 字符串包含 / 数组包含元素 |
| `operationCount` | `capability?`、`status?`、`exact?`、`min?`、`max?` | 追踪记录条数满足条件 |
| `permissionDenied` | `capability?` | 存在 `status: "denied"` 的记录 |
| `versionChanged` | `path`（默认 `version`） | 初始与最终值不同 |

`evaluateAssertions(defs, evidence)` 返回 `AssertionResult[]`（含 `expected` / `actual` / `message` / `passed`）。

### 2.4 ScenarioRunner

```ts
const runner = new ScenarioRunner({
  appFactory: () => new TaskManagerApp(),
  adapterFactory: (scenario) => new ScriptedAgentAdapter(scenario.agentScript), // 可选
  baseContext: { actor: "agent:scripted" }, // 可选
  clock: () => Date.now()                    // 可选
});

const record = await runner.runScenario(scenario, 1);      // ScenarioRunRecord
const run = await runner.runAll(scenarios, { repetitions: 3 }); // LabRun
```

`ScenarioRunRecord`：`scenarioId`、`scenarioName`、`runIndex`、`tags`、`initialState`、`finalState`、`assertionResults`、`passed`、`durationMs`、`toolCallCount`、`agent`、`trace`、`startedAt`。

### 2.5 AgentAdapter

```ts
interface AgentAdapter {
  id: string;
  kind: "scripted" | "llm" | "browser";
  run(input: {
    task: string; scenarioId: string; app: AppUnderTest;
    contextFor: (step: AgentStep, index: number) => ExecutionContext;
  }): Promise<AgentRunResult>;
}
```

`AgentRunResult`：`agentId`、`kind`、`claimedSuccess`、`toolCalls`、`finalMessage?`、`tokens?`（不可用为 `null`）、`error?`。

### 2.6 指标与报告

```ts
computeMetrics(records): MetricsReport;
buildReport({ run, environment }): LabReport;
renderMarkdown(report): string;
await writeReports(report, dir); // { jsonPath, mdPath }
```

`MetricsReport` 字段：`totalScenarios`、`totalRuns`、`fullySuccessfulRuns`、`failedRuns`、`partiallySuccessfulRuns`、`successRate`、`finalStateCorrectRate`、`targetFieldAccuracy`、`unexpectedMutationRate`、`invalidInputDetectionRate`、`permissionBlockRate`、`avgDurationMs`、`p50DurationMs`、`p95DurationMs`、`avgToolCalls`、`tokensAvailable`、`totalTokens`、`limitations`。

口径说明：

- `finalStateCorrectRate: number | null`：分母只包含**具备状态类断言**的运行，分子为这些运行中状态类断言全部通过的数量；没有任何含状态断言的运行时返回 `null`。
- `successRate`：所有运行中全部断言通过的比例。
- `targetFieldAccuracy`、`unexpectedMutationRate`、`invalidInputDetectionRate`、`permissionBlockRate`：按对应断言或标签场景计算，无样本时为 `null`。

无法获取的指标返回 `null`，不做估算。

## 3. Adapters

```ts
const adapter = new DirectApiAdapter(executor, {
  contextProvider?: (request) => ExecutionContext,
  defaultPermissions?: CapabilityPermission[], // 默认 ["read"]
  defaultActor?: string,
  trustRequestContext?: boolean                 // 默认 false，仅演示/测试用
});

adapter.listCapabilities();
await adapter.call({ capability, input, requestId?, actor?, permissions?, idempotencyKey?, expectedStateVersion?, version? });
```

`contextProvider` 优先级最高；未提供时使用默认权限（默认只有 `read`），请求里的 `permissions` 与 `destructiveConfirmed` 默认被忽略，避免自我提权。

## 4. 稳定性说明

v0.1.3 的公开 API 与 v0.1.2 一致（v0.1.3 仅新增 `scripts/llm-demo.ts` 演示脚本，不改动 `packages/core` 架构）；v0.2.1 计划加入构建产物与 npm 发布，届时会保证 `main` / `types` / `exports` 指向编译产物，源码入口的行为不变。
