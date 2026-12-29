# 示例应用：任务管理（task-manager）

这是一个**独立**的示例应用，用来证明 Agent App Kit 不依赖任何特定产品（例如页见）。

## 运行

```bash
pnpm demo
```

会依次演示：能力清单、读取待办、修改任务（经过 Direct API Adapter）、无权限删除、授权后删除、非法参数被拦截、操作追踪、独立读取最终状态。

## 数据结构

```ts
interface Task {
  id: string;
  title: string;
  description: string;
  status: "todo" | "doing" | "done";
  updatedAt: string;
  version: number;   // 单任务版本，用于乐观并发
}

interface TaskManagerState {
  tasks: Task[];
  version: number;   // 全局状态版本
}
```

## 能力

| 能力 | 权限 | 幂等 | 说明 |
| --- | --- | --- | --- |
| `task.list` | read | 是 | 按状态列出任务 |
| `task.get` | read | 是 | 按 id 读取 |
| `task.create` | write | 是 | 创建任务（可指定 id） |
| `task.update` | write | 否 | 修改标题/描述，支持 `expectedVersion` |
| `task.complete` | write | 否 | 标记完成 |
| `task.delete` | destructive | 否 | 删除（需权限 + 人工确认） |

## 关键设计

1. **业务逻辑与 SDK 分离**：`store.ts` / `capabilities.ts` 是应用代码，SDK 只负责执行管线。
2. **独立状态读取**：`app.readState()` 直接读 store，不经过 SDK，可靠性框架的断言只用它。
3. **双版本机制**：`context.expectedStateVersion` 校验全局版本；`input.expectedVersion` 校验单任务版本。
4. **重置**：`reset()` 恢复初始数据并清空追踪与幂等缓存。
5. **故障注入**：`faults: "silent-drop-update"` 让 `task.update` 返回成功但不写库，用于验证「假成功会被发现」。

## 直接调用示例

```ts
import { TaskManagerApp, createSampleState, createStepClock } from "@agent-app-kit/demo-task-manager";

const app = new TaskManagerApp({ clock: createStepClock(), initialState: createSampleState() });

const result = await app.invoke(
  "task.update",
  { id: "t1", title: "写周报", expectedVersion: 1 },
  app.context({ requestId: "req-1" })
);
console.log(result.success, result.changes, app.readState());
```

## 测试

```bash
pnpm test -- examples/task-manager
```

覆盖：六项能力、权限分级、重置、版本冲突、非法参数、权限拒绝、幂等创建、业务异常、故障注入。
