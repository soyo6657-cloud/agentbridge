# @agent-app-kit/adapters

接入适配器目录。

## 当前实现

| 适配器 | 状态 | 说明 |
| --- | --- | --- |
| `DirectApiAdapter` | ✅ 已实现并有测试 | 结构化请求 → 执行引擎；不做网络传输 |
| `McpAdapter` | ⛔ 未实现 | 需先用官方 TypeScript SDK 实测，再写转换层 |
| `WebMcpAdapter` | ⛔ 未实现 | 浏览器 API 仍在演进，不按传言编码 |
| `PlaywrightAdapter` | ⛔ 未实现（规划为对照组，不是接入方式） | 用于 `docs/benchmark-methodology.md` 的 A 组 |

## 适配器的职责边界

适配器**只做三件事**：

1. 把外部请求格式转换成 `(capability, input, context, options)`。
2. 把 `ExecutionResult` 转换成外部协议要求的返回格式。
3. 记录/透传 `requestId`。

适配器**不得**：

- 跳过 Schema 校验、权限检查或状态版本检查。
- 修改业务语义（例如把 `denied` 改写成 `failed` 或 `success`）。
- 从请求参数中读取权限并直接信任（除非显式开启 `trustRequestContext`，仅限本地演示）。
- 在 SDK 内执行 Agent 生成的任意代码。

## DirectApiAdapter

```ts
import { DirectApiAdapter } from "@agent-app-kit/adapters";

const adapter = new DirectApiAdapter(executor, {
  // 推荐：由可信宿主构造上下文
  contextProvider: (request) => ({
    actor: "agent:trusted",
    permissions: ["read", "write"],
    requestId: request.requestId ?? crypto.randomUUID()
  })
});

adapter.listCapabilities();
await adapter.call({ capability: "task.update", input: { id: "t1", title: "新标题" } });
```

未提供 `contextProvider` 时：

- 默认权限为 `["read"]`（最小权限）。
- 请求里的 `permissions` / `destructiveConfirmed` 被忽略；只有 `trustRequestContext: true` 才生效，仅用于演示与测试。

## 新增适配器的检查清单

- [ ] 目标协议 API 已实测，版本与来源写入 `docs/research.md`。
- [ ] 转换层有契约测试（错误码、校验、幂等、权限均不退化）。
- [ ] README 写明支持与不支持的能力。
- [ ] 不引入新的校验库，复用 core 的 Ajv 校验。
