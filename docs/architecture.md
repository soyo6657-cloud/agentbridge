# 架构设计

## 1. 分层

```text
packages/core          能力层：注册、校验、权限、执行、追踪、状态差异
packages/reliability   验证层：场景、执行、独立断言、指标、报告
packages/adapters      接入层：把外部请求形态转换成执行引擎调用
examples/task-manager  示例应用：业务逻辑 + 独立状态读取
scenarios/             与 Agent 无关的场景定义（JSON）
```

依赖方向严格单向：

```text
reliability ──依赖类型──> core
adapters    ──依赖────> core
examples    ──依赖────> core + adapters
core        ──不依赖任何内部包
```

Reliability 只从 core 引入 `ExecutionResult` / `TraceEntry` / `getPath` / `deepEqual` 等类型与纯函数，**不调用** core 的执行逻辑，也不读取 core 的执行结论来判定成功。

## 2. Core 模块职责

| 模块 | 职责 | 不负责 |
| --- | --- | --- |
| `registry.ts` | 能力注册、版本、描述导出、重名保护 | 执行能力 |
| `validator.ts` | Ajv JSON Schema 校验（唯一校验机制） | 业务规则 |
| `permission.ts` | 四级权限 + 破坏性确认 | 身份认证、服务端鉴权 |
| `executor.ts` | 固定执行管线、幂等重放、版本冲突、结果校验、错误归一化 | 业务逻辑、存储 |
| `trace.ts` | 操作追踪、敏感字段脱敏、截断 | 持久化（默认内存） |
| `state.ts` | 状态差异、独立状态校验（目标字段 / 非目标字段 / 版本） | 读取应用状态（由应用提供） |
| `errors.ts` | 稳定错误码与可重试性 | 日志上报 |

## 3. 执行管线

`CapabilityExecutor.execute(name, input, context, options)`：

1. `registry.require(name, version)`：不存在 → `CAPABILITY_NOT_FOUND`；版本不符 → `CAPABILITY_VERSION_MISMATCH`。
2. 幂等重放：能力 `idempotent === true` 且上下文有 `idempotencyKey` 时，命中缓存直接返回（`replayed: true`），记录一条追踪。
3. `validator.validate(inputSchema, input)`：失败 → `INVALID_INPUT`（**handler 不执行、状态不变**）。
4. `permissions.check(def.permission, context, def.name)`：失败 → `PERMISSION_DENIED` 或 `DESTRUCTIVE_CONFIRMATION_REQUIRED`，状态为 `denied`。
5. `context.expectedStateVersion` 与 `state.getVersion()` 比对：不一致 → `STATE_CONFLICT`（`retryable: true`，handler 不执行）。
6. 状态快照 → `handler(input, context)` → 状态快照 → `diffStates` 得到 `changes`。
7. `def.verifyResult` 存在则调用，抛错 → `RESULT_VALIDATION_FAILED`。
8. 记录 `TraceEntry`（含 requestId、耗时、状态、错误码、脱敏输入、changes）。
9. 返回 `ExecutionResult`。

任何一步抛错都会进入统一的错误归一化：`AgentAppKitError` 保留错误码，其他异常包装为 `HANDLER_ERROR`（handler 内）或 `INTERNAL_ERROR`（引擎内）。

## 4. 数据结构

### ExecutionContext

```ts
{
  actor: string;                 // 调用者标识
  permissions: CapabilityPermission[];
  requestId: string;
  destructiveConfirmed?: boolean;
  expectedStateVersion?: number | string;
  idempotencyKey?: string;
  metadata?: Record<string, unknown>;
}
```

由**可信宿主**构造，执行引擎不读取输入参数里的任何权限字段。

### ExecutionResult

```ts
{
  success: boolean;
  operationId: string;
  capability: string;
  status: "success" | "failed" | "denied";
  data?: unknown;
  error?: { code: ErrorCode; message: string; retryable: boolean; details?: object };
  changes?: Array<{ path: string; before: unknown; after: unknown }>;
  durationMs: number;
  replayed?: boolean;
}
```

### TraceEntry

在 `ExecutionResult` 基础上增加 `requestId`、`actor`、`capabilityVersion`、`permission`、`startedAt` / `finishedAt`、`inputSummary`（已脱敏）。

## 5. 错误码

| 错误码 | 状态 | 可重试 | 触发条件 |
| --- | --- | --- | --- |
| `CAPABILITY_NOT_FOUND` | failed | 否 | 能力未注册 |
| `CAPABILITY_VERSION_MISMATCH` | failed | 否 | 指定版本不存在 |
| `DUPLICATE_CAPABILITY` | 抛异常 | - | 同名同版本重复注册 |
| `INVALID_CAPABILITY_DEFINITION` | 抛异常 | - | 能力定义不合法 |
| `INVALID_INPUT` | failed | 否 | Schema 校验失败 |
| `PERMISSION_DENIED` | denied | 否 | 缺少所需权限 |
| `DESTRUCTIVE_CONFIRMATION_REQUIRED` | denied | 否 | 破坏性操作未确认 |
| `STATE_CONFLICT` | failed | 是 | 状态版本不一致 / 业务主动抛出 |
| `HANDLER_ERROR` | failed | 否 | 业务 handler 抛异常 |
| `RESULT_VALIDATION_FAILED` | failed | 否 | `verifyResult` 判定结果不正确 |
| `INTERNAL_ERROR` | failed | 否 | 引擎内部问题（含缺少上下文） |

## 6. 可靠性层职责

| 模块 | 职责 |
| --- | --- |
| `scenario.ts` | 场景类型、校验、目录加载（非法场景直接失败） |
| `runner.ts` | 每个场景：reset → 初始快照 → 执行 → 最终快照 → 收集 trace → 断言 |
| `agent.ts` | `AgentAdapter` 接口 + 固定脚本代理 |
| `assertion.ts` | 8 种断言，输出预期值 / 实际值 / 通过与否 |
| `metrics.ts` | 成功率、状态正确率、字段正确率、误改率、拦截率、耗时分位、Token（不可用为 null） |
| `reporter.ts` | JSON + Markdown 报告，含环境、逐场景结果、失败明细、局限性 |

## 7. 扩展点

1. **新增应用**：实现 `AppUnderTest`（`reset` / `invoke` / `readState` / `listCapabilities` / `getTrace`）。
2. **新增 Agent**：实现 `AgentAdapter.run()`；框架只消费 `claimedSuccess` 与 `toolCalls`，不信任它们做判定。
3. **新增协议**：在 `packages/adapters` 增加转换层，业务语义与校验仍在 core。
4. **新增断言**：在 `assertion.ts` 增加类型，并在 `validateScenario` 的白名单登记。
5. **持久化追踪**：实现 `TraceSink` 接口（例如写 SQLite / 文件），不修改引擎。

## 8. 设计取舍

| 取舍 | 选择与理由 |
| --- | --- |
| 参数校验 | 只用 Ajv；避免多套校验机制行为不一致 |
| 权限来源 | 只认 `ExecutionContext`；参数里的权限一律忽略，防自我提权 |
| 破坏性操作 | 需要 `destructive` 权限 **且** `destructiveConfirmed === true`；确认只能由宿主设置 |
| 状态差异 | 由 core 计算，但验证时不用它，避免"自我证明" |
| 结果校验 | 默认关闭的 `verifyResult`；"期望变更"属于业务判断，不能由框架臆测 |
| 幂等 | 必须同时满足 `idempotent` 与 `idempotencyKey`；不靠布尔字段自动保证 |
| 追踪存储 | 默认内存；生产需替换 `TraceSink`，并注意脱敏 |
| 包形态 | 源码优先（v0.1），减少构建配置带来的"看起来能跑"的假象 |
| 测试代理 | 固定脚本优先，先证明底层工程正确，再接真实模型 |

## 9. 已知技术债

1. 未提供构建产物与 npm 包（入口指向 TS 源码）。
2. `diffStates` 对数组删除按索引对齐，删除中间元素会产生后续元素的位移噪声。
3. 幂等缓存是进程内 `Map`，无 TTL / 持久化。
4. `MemoryTraceSink` 无上限，长时间运行需要外部实现。
5. 没有并发压测；`STATE_CONFLICT` 只在串行场景验证。
