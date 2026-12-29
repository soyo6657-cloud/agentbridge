# 测试指南

## 1. 运行全部测试

```bash
pnpm typecheck
pnpm test
```

当前共有 12 个测试文件、120 个用例：

| 范围 | 文件 | 内容 |
| --- | --- | --- |
| Core | `packages/core/test/registry.test.ts` | 注册、重名保护、版本、注销、非法定义、Schema 隔离（原始 schema / list / describe / require 副本） |
| Core | `packages/core/test/validator.test.ts` | 必填、类型、枚举、范围、长度、额外字段、缓存 |
| Core | `packages/core/test/permission.test.ts` | 四级权限、破坏性确认、伪造权限无效 |
| Core | `packages/core/test/executor.test.ts` | 成功、未注册、版本不符、非法参数、权限、冲突、异常、结果校验、幂等（含越权读取、键冲突、调用者隔离、缓存篡改、并发合并、共享仓库协调、leader 失败、WebCrypto 不可用、非 JSON 输入） |
| Core | `packages/core/test/trace.test.ts` | 输入 / changes / error 统一脱敏、截断、循环引用、深拷贝、调用方篡改隔离 |
| Core | `packages/core/test/state.test.ts` | 差异、路径、深比较、非目标字段、版本检查 |
| Reliability | `packages/reliability/test/assertion.test.ts` | 8 种断言的通过与失败 |
| Reliability | `packages/reliability/test/metrics.test.ts` | 成功率、最终状态正确率口径、分位、拦截率、Token 为 null、空输入 |
| Reliability | `packages/reliability/test/runner.test.ts` | 场景执行、假成功、非法参数、权限、重复、自定义适配器、场景校验 |
| Adapters | `packages/adapters/test/direct-api.test.ts` | 能力列表、默认最小权限、忽略请求权限、contextProvider、幂等、参数错误 |
| Demo | `examples/task-manager/tests/app.test.ts` | 六项能力、重置、冲突、权限、幂等、异常、故障注入 |
| E2E | `tests/e2e.test.ts` | 8 个场景全通过、场景加载、假成功反证、报告生成与落盘 |

### 安全与并发回归测试（v0.1.1 + v0.1.2）

以下反例均已固化为测试，修改执行链路后必须保持通过：

| 风险 | 测试位置 | 期望行为 |
| --- | --- | --- |
| 未授权调用者通过幂等键读取缓存 | `executor.test.ts` | 返回 `PERMISSION_DENIED`（denied），不返回缓存 data，handler 不执行 |
| 同一幂等键用于不同参数 | `executor.test.ts` | 返回 `IDEMPOTENCY_KEY_REUSED`，不重放旧结果，不执行 handler |
| 不同调用者复用同一幂等键 | `executor.test.ts` | 按调用者隔离，各自独立执行，不互相重放 |
| 调用方篡改缓存结果 | `executor.test.ts` | 后续重放仍返回原始结果 |
| 权限拒绝写入缓存 | `executor.test.ts` | 拒绝不缓存，授权后同一键可正常执行 |
| 并发相同幂等键 | `executor.test.ts` | 只执行一次 handler，其余请求等待并复用结果（`replayed: true`） |
| 共享同一仓库的多个执行引擎并发 | `executor.test.ts` | 共享 in-flight 表，只执行一次 handler |
| 并发相同幂等键但参数不同 | `executor.test.ts` | 等待者返回 `IDEMPOTENCY_KEY_REUSED`，handler 只执行一次 |
| 并发 leader 失败 | `executor.test.ts` | 等待者共享失败结果；失败不缓存，后续新请求可重试 |
| WebCrypto 不可用 | `executor.test.ts` | 返回 `IDEMPOTENCY_UNAVAILABLE`，不降级为弱哈希，handler 不执行 |
| 幂等输入含非 JSON 数据 | `executor.test.ts` | Date / 函数 / 循环引用返回 `INVALID_INPUT` |
| `changes` 泄露敏感字段 | `trace.test.ts` | 敏感路径与嵌套敏感字段替换为 `[REDACTED]` |
| 错误消息 / 详情泄露凭据 | `trace.test.ts` | `Bearer`、`ghp_...`、`token=...` 等被脱敏，`details` 递归脱敏 |
| 外部篡改 schema | `registry.test.ts` | 修改原始 schema、`list()`、`describe()`、`require()` 返回值均不影响后续校验 |
| 指标分母口径错误 | `metrics.test.ts` | 无状态断言的运行不计入分母；无样本时返回 `null` |

指标口径提醒：`finalStateCorrectRate` 只统计包含状态类断言的运行；`successRate` 统计全部运行。

## 2. 运行可靠性实验

```bash
pnpm lab
# 正式实验：每个场景重复 30 次
$env:LAB_REPETITIONS=30; pnpm lab   # PowerShell
LAB_REPETITIONS=30 pnpm lab          # bash
```

输出：`reports/report.json`、`reports/report.md`。存在失败断言时进程退出码为 1。

### 真实大模型演示（v0.1.3）

```bash
# 在 .env.local 或环境变量中配置：
# LLM_API_KEY / LLM_BASE_URL / LLM_MODEL（也兼容 DEEPSEEK_*）
pnpm llm-demo
```

脚本从 `TaskManagerApp.listCapabilities()` 生成工具定义，调用真实模型完成 2 个任务，并直接通过 `app.readState()` 读取最终状态交给 `evaluateAssertions()` 独立断言。输出：

- `reports/llm-demo.json` / `reports/llm-demo.md`（本地生成，gitignore）
- `docs/assets/llm-demo.svg`（真实终端实录）

该演示需要网络与 API Key，不加入 `pnpm verify`，避免 CI 依赖外部模型。

## 3. 编写一个新场景

1. 在 `scenarios/` 新建 JSON。
2. 必填字段：`id`、`name`、`description`、`app`、`initialState`、`task`、`agentScript`、`assertions`。
3. `agentScript.steps[].context.permissions` 必须显式声明（框架默认只给 `read`）。
4. 至少包含 1 条状态类断言（`equals` / `unchanged` / `exists` / `notExists` / `contains` / `versionChanged`），否则等于只相信操作日志。

示例（写操作 + 非目标字段保护）：

```json
{
  "id": "my-scenario",
  "name": "修改标题",
  "description": "只允许修改标题，描述与状态不得变化",
  "app": "task-manager",
  "initialState": { "version": 1, "tasks": [{ "id": "t1", "title": "旧", "description": "d", "status": "todo", "updatedAt": "2026-01-01T00:00:00.000Z", "version": 1 }] },
  "task": "把 t1 标题改成「新」",
  "agentScript": {
    "kind": "scripted",
    "steps": [
      { "capability": "task.update", "input": { "id": "t1", "title": "新", "expectedVersion": 1 }, "context": { "permissions": ["read", "write"] } }
    ]
  },
  "assertions": [
    { "type": "equals", "path": "tasks.0.title", "expected": "新" },
    { "type": "unchanged", "path": "tasks.0.description" },
    { "type": "unchanged", "path": "tasks.0.status" },
    { "type": "versionChanged", "path": "version" }
  ],
  "tags": ["write"]
}
```

`pnpm lab` 会自动加载所有 `*.json`；格式错误会直接失败并指出字段。

## 4. 接入一个新应用

```ts
import type { AppUnderTest } from "@agent-app-kit/reliability";

export class MyApp implements AppUnderTest {
  reset(initialState: unknown): void { /* 恢复到给定状态 */ }
  async invoke(capability: string, input: unknown, context: ExecutionContext) {
    return this.executor.execute(capability, input, context);
  }
  readState(): unknown { return this.store.snapshot(); } // 不经过 SDK
  listCapabilities() { return this.registry.list(); }
  getTrace() { return this.tracer.list(); }
}
```

然后在 `scripts/run-lab.ts` 里替换 `appFactory`。

要求：

- `readState()` 必须是应用自己的读取路径，不能返回 SDK 的 `ExecutionResult`。
- `reset()` 同时清空追踪与幂等缓存，保证每次运行相互独立。

## 5. 反证实验（必须保留）

`examples/task-manager/src/faults.ts` 提供 `silent-drop-update`：`task.update` 返回成功但不写库。

期望行为：

- `agent.claimedSuccess === true`
- `trace[0].status === "success"`
- 可靠性框架 `passed === false`，失败断言包含 `equals` 与 `versionChanged`

命令：

```bash
pnpm test -- tests/e2e.test.ts
```

如果这个测试通过，说明验证链路没有退化成"相信被测系统"。

## 6. CI

`.github/workflows/ci.yml` 在 push / PR 时执行：

1. `pnpm install --frozen-lockfile`
2. `pnpm typecheck`
3. `pnpm test`
4. `pnpm lab`
5. 上传 `reports/` 为构建产物

Node 20 与 22 两套矩阵。

## 7. 已知测试局限

- 脚本代理是确定性执行，无法覆盖"Agent 选错能力"这类推理错误；v0.1.3 的真实大模型演示仅覆盖 1 个模型、2 个任务，完整的多场景真实模型 Harness 仍在路线图 v0.3。
- 没有多进程并发压力测试；`STATE_CONFLICT` 通过串行版本号验证；幂等并发合并只在单进程/共享仓库实例范围内验证。
- 导出（PDF）内容无法自动断言，场景中没有导出类断言。
- 耗时数据量级很小，P95 只作趋势参考，不能当作性能结论。
