# 安全模型与边界

本文件说明 Agent App Kit **做了什么**、**没做什么**，避免把进程内检查误当成安全方案。

## 1. 信任边界

```text
可信宿主（开发者自己的服务端 / 桌面进程 / 浏览器应用代码）
  │  构造 ExecutionContext（actor / permissions / destructiveConfirmed）
  ▼
不可信输入（Agent 生成的能力名称与参数）
  ▼
CapabilityExecutor（本 SDK）
  ▼
应用业务逻辑
```

规则：

1. `permissions`、`destructiveConfirmed`、`actor` 只能来自宿主。
2. 执行引擎不读取输入参数中的任何权限或确认字段；`DirectApiAdapter` 默认也忽略请求里的 `permissions` / `destructiveConfirmed`（需显式 `trustRequestContext: true` 才生效，仅用于本地演示）。
3. 输入参数只经过 JSON Schema 校验后传给 handler，不做动态代码执行。

## 2. 权限模型

| 等级 | 含义 | 额外要求 |
| --- | --- | --- |
| `read` | 读取类能力 | 无 |
| `write` | 修改类能力 | 无 |
| `destructive` | 删除 / 覆盖类能力 | 需 `destructive` 权限 + `destructiveConfirmed: true` |
| `export` | 导出类能力 | 需 `export` 权限 |

权限不会自动继承：拥有 `write` 不代表拥有 `read`，也不代表拥有 `destructive`。

## 3. 明确不解决的问题

| 问题 | 说明 |
| --- | --- |
| 身份认证 | 没有登录、Token、OAuth；`actor` 只是一个标识字符串，由宿主保证可信 |
| 服务端鉴权 | 进程内检查无法阻止能任意执行代码的调用方（浏览器公开接口、被注入的页面脚本） |
| 网络攻击 | 不处理 CSRF / XSS / 重放攻击；`requestId` 与幂等键由宿主生成并校验 |
| 数据加密 | 不加密存储，不做传输加密 |
| 租户隔离 | 无多租户模型 |
| 权限提升链 | 只能在单个能力调用的粒度上限制，不考虑跨能力组合攻击 |

**关键结论：如果应用把能力层直接暴露给任意页面脚本或任意跨源消息，本 SDK 的权限检查可以被绕过。** 浏览器场景必须配合同源策略、CSP、明确的调用方白名单，以及必要的服务端校验。

## 4. 浏览器环境 vs Node.js 环境

| 维度 | Node.js（示例应用 / 服务端） | 浏览器（页见这类应用） |
| --- | --- | --- |
| 谁能调用 | 进程内代码、受控的 IPC | 页面内任意脚本、`postMessage`、扩展、DevTools |
| 权限检查是否可信 | 相对可信（前提是宿主不被攻破） | **不可信**，只能作为"防误操作"而非"防攻击" |
| 日志存放 | 进程内存 / 文件，可审计 | 内存或 localStorage，用户可改，刷新可能丢失 |
| 任意代码执行 | 不应提供 | 页见的本地通道提供了 `new Function(...)` 执行 Agent 代码（见 `docs/yejian-audit.md` §7），本项目明确不采用 |

本项目**不提供**「执行 Agent 生成的 JS」的入口。Agent 只能通过结构化能力调用操作应用。

## 5. 日志与隐私

1. `OperationTracer` 对键名命中 `pass(password)?|secret|token|api[-_]?key|authoriz|cookie|credential|private[-_]?key` 的字段替换为 `[REDACTED]`。
2. 超长字符串默认截断到 200 字符；对象深度默认 6 层；数组默认 50 项。
3. 默认不落盘；如需持久化，请实现 `TraceSink` 并确认存储位置符合数据合规要求。
4. 测试数据必须是虚构数据。本仓库所有示例任务、简历、用户均为虚构。

## 6. 破坏性操作

`destructive` 能力需要同时满足：

```ts
{ permissions: ["read", "write", "destructive"], destructiveConfirmed: true }
```

`destructiveConfirmed` 的语义是「人类已经在宿主 UI 上确认过」。SDK 不提供确认 UI，也不允许 Agent 自己设置该字段。

## 7. 幂等与重复提交

- 只有 `idempotent: true` 的能力才启用重放。
- 必须有 `idempotencyKey`（由宿主生成，与业务意图绑定）。
- 只缓存成功结果；失败允许重试。
- 非幂等能力即使带 `idempotencyKey` 也会重复执行。

## 8. 状态一致性

- `context.expectedStateVersion` 与 `state.getVersion()` 不一致 → `STATE_CONFLICT`，不进入 handler，不覆盖数据。
- 业务层也可以主动抛 `STATE_CONFLICT`（例如单个实体的版本号）。
- 冲突是可重试错误：调用方应重新读取最新状态后再提交。

## 9. 输入校验

- 所有能力必须提供 `inputSchema`（JSON Schema）。
- 建议在 schema 中设置 `additionalProperties: false`，避免 Agent 传入隐藏字段。
- 校验失败不会调用 handler，也不会修改状态。
- 业务规则（例如"至少提供一个修改字段"）仍在 handler 内检查，错误以 `HANDLER_ERROR` 返回。

## 10. 安全自检清单（接入新应用时）

- [ ] 权限上下文是否由宿主注入，而不是来自请求参数？
- [ ] 破坏性能力是否要求人工确认？
- [ ] 写能力是否设置了 `idempotent`，并实现了幂等键？
- [ ] 是否有状态版本，并检查 `expectedStateVersion`？
- [ ] 日志中是否可能出现密钥 / Token / 个人敏感信息？
- [ ] 是否暴露了任意脚本执行入口？
- [ ] 浏览器场景是否额外做了同源 / CSP / 调用方白名单？
