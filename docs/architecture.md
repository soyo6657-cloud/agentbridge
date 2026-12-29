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
| `registry.ts` | 能力注册、版本、描述导出、重名保护、Schema 隔离副本 | 执行能力 |
| `validator.ts` | Ajv JSON Schema 校验（唯一校验机制） | 业务规则 |
| `permission.ts` | 四级权限 + 破坏性确认 | 身份认证、服务端鉴权 |
| `executor.ts` | 固定执行管线、幂等重放、版本冲突、结果校验、错误归一化 | 业务逻辑、存储 |
| `trace.ts` | 操作追踪、统一脱敏（输入 / changes / error）、截断 | 持久化（默认内存） |
| `state.ts` | 状态差异、独立状态校验（目标字段 / 非目标字段 / 版本） | 读取应用状态（由应用提供） |
| `errors.ts` | 稳定错误码与可重试性 | 日志上报 |

## 3. 执行管线

`CapabilityExecutor.execute(name, input, context, options)`：

1. 通过包内符号 `RESOLVE_FOR_EXECUTION` 解析定义：不存在 → `CAPABILITY_NOT_FOUND`；版本不符 → `CAPABILITY_VERSION_MISMATCH`。
2. `validator.validate(inputSchema, input)`：失败 → `INVALID_INPUT`（**handler 不执行、状态不变**）。
3. `permissions.check(def.permission, context, def.name)`：失败 → `PERMISSION_DENIED` 或 `DESTRUCTIVE_CONFIRMATION_REQUIRED`，状态为 `denied`。**权限检查先于幂等缓存读取。**
4. 幂等重放检查（仅 `idempotent === true` 且上下文有 `idempotencyKey`）：
   - 缓存键 = 能力名 + 版本 + 调用者（`actor`）+ 幂等键的稳定序列化；
   - 请求内容必须是 JSON 兼容数据（拒绝 `undefined`、函数、Symbol、BigInt、Date、非纯对象、NaN / Infinity、循环引用 → `INVALID_INPUT`）；
   - 请求内容指纹 = 对输入做稳定序列化后取 SHA-256；**没有非密码学回退**，环境不支持 WebCrypto 时返回 `IDEMPOTENCY_UNAVAILABLE`；
   - 命中且指纹一致 → 返回隔离副本（`replayed: true`），不进入状态版本检查与 handler；
   - 命中但指纹不同 → `IDEMPOTENCY_KEY_REUSED`（不重放、不执行）；
   - 未命中但存在相同缓存键的 in-flight 请求：指纹不同 → `IDEMPOTENCY_KEY_REUSED`；指纹一致 → 等待该 Promise 并复用结果（`replayed: true`），不重复执行 handler；
   - 未命中且无 in-flight 请求：注册 in-flight Promise 成为 leader，执行完成后（成功或失败）唤醒等待者并移除标记；失败结果不写入缓存，后续请求可重试。
   - in-flight 表按 `IdempotencyStore` 实例共享（`WeakMap`），因此共享同一仓库的多个执行引擎也能协调并发。
5. `context.expectedStateVersion` 与 `state.getVersion()` 比对：不一致 → `STATE_CONFLICT`（`retryable: true`，handler 不执行）。
6. 状态快照 → `handler(input, context)` → 状态快照 → `diffStates` 得到 `changes`。
7. `def.verifyResult` 存在则调用，抛错 → `RESULT_VALIDATION_FAILED`。
8. 成功时写入幂等记录（含请求指纹与结果副本）；失败不缓存。
9. 记录 `TraceEntry`（含 requestId、耗时、状态、错误码；输入、changes、error 统一脱敏）。
10. 返回 `ExecutionResult`。

任何一步抛错都会进入统一的错误归一化：`AgentAppKitError` 保留错误码，其他异常包装为 `HANDLER_ERROR`（handler 内）或 `INTERNAL_ERROR`（引擎内）。

### Schema 隔离

- `register()` / `replace()` 会深拷贝传入的 `inputSchema`，调用方后续修改原始定义不影响内部校验。
- `list()` / `describe()` 返回的描述对象含 schema 深拷贝；`get()` / `require()` 返回定义隔离副本。
- 执行引擎通过包内符号 `RESOLVE_FOR_EXECUTION`（定义在 `src/internal.ts`，不从 `index.ts` 导出）使用注册时的 schema，保证 Ajv 编译缓存稳定；普通 API 使用者无法通过公开方法拿到内部定义。
- 外部调用者修改任何返回对象都不会改变后续校验行为（有回归测试覆盖）。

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

在 `ExecutionResult` 基础上增加 `requestId`、`actor`、`capabilityVersion`、`permission`、`startedAt` / `finishedAt`、`inputSummary`。

脱敏范围（v0.1.1 起统一处理）：

- `inputSummary`：按字段名脱敏，并处理常见令牌格式（`Bearer ...`、`ghp_...`、`sk-...`、`token=...` 等）。
- `changes`：路径含敏感字段名（如 `user.password`、`tasks.0.token`）时 `before` / `after` 整体替换为 `[REDACTED]`；路径不敏感时对值递归脱敏嵌套敏感字段。
- `error`：`message` 做文本脱敏；`details` 递归按字段名脱敏。
- 所有字符串仍受长度截断、对象深度与数组长度限制；记录时生成新对象，调用方后续修改不影响已存追踪。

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
| `IDEMPOTENCY_KEY_REUSED` | failed | 否 | 同一幂等键被用于不同请求内容 |
| `IDEMPOTENCY_UNAVAILABLE` | failed | 否 | 环境不支持 WebCrypto，无法生成安全指纹 |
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
| `metrics.ts` | 成功率、最终状态正确率（仅统计含状态断言的运行，无样本为 null）、字段正确率、误改率、拦截率、耗时分位、Token（不可用为 null） |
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
| 幂等 | 必须同时满足 `idempotent` 与 `idempotencyKey`；键按能力 + 版本 + 调用者隔离，并绑定请求内容 SHA-256 指纹；并发请求通过 in-flight Promise 合并 |
| 幂等指纹 | 只接受 JSON 兼容数据；只用 SHA-256，不做非密码学降级 |
| 幂等存储 | 内存实现存哈希指纹而非原始输入，读写均深拷贝；in-flight 表按仓库实例共享；生产可替换为持久化实现 |
| Schema 隔离 | 注册与导出都做深拷贝；外部修改描述对象不影响内部校验 |
| 追踪存储 | 默认内存；生产需替换 `TraceSink`；脱敏由 `OperationTracer` 统一完成 |
| 包形态 | 源码优先（v0.1），减少构建配置带来的"看起来能跑"的假象 |
| 测试代理 | 固定脚本优先，先证明底层工程正确，再接真实模型 |

## 9. 已知技术债

1. 未提供构建产物与 npm 包（入口指向 TS 源码）。
2. `diffStates` 对数组删除按索引对齐，删除中间元素会产生后续元素的位移噪声。
3. 幂等缓存是进程内 `Map`，无 TTL / 持久化；in-flight 协调只在单进程内（含共享同一仓库实例的多个执行引擎），多进程/多实例需要共享仓库与分布式锁。
4. `MemoryTraceSink` 无上限，长时间运行需要外部实现。
5. 没有多进程并发压测；`STATE_CONFLICT` 只在串行场景验证。
6. 只有 1 个示例应用，通用性尚未被第二个独立应用证明（v0.2 库存管理 Demo）。
