import { describe, expect, it } from "vitest";
import {
  createSampleState,
  createStepClock,
  TaskManagerApp,
  type TaskManagerAppOptions
} from "../src/index";

function createApp(options: TaskManagerAppOptions = {}): TaskManagerApp {
  return new TaskManagerApp({
    clock: createStepClock(),
    initialState: createSampleState(),
    ...options
  });
}

describe("任务管理示例应用", () => {
  it("注册了六项能力，权限等级符合设计", () => {
    const app = createApp();
    const list = app.listCapabilities();
    expect(list.map((item) => item.name).sort()).toEqual([
      "task.complete",
      "task.create",
      "task.delete",
      "task.get",
      "task.list",
      "task.update"
    ]);
    const permissionOf = (name: string) => list.find((item) => item.name === name)?.permission;
    expect(permissionOf("task.list")).toBe("read");
    expect(permissionOf("task.get")).toBe("read");
    expect(permissionOf("task.create")).toBe("write");
    expect(permissionOf("task.update")).toBe("write");
    expect(permissionOf("task.complete")).toBe("write");
    expect(permissionOf("task.delete")).toBe("destructive");
  });

  it("不经过 Agent 也能完成全部基本业务操作", async () => {
    const app = createApp();
    const ctx = app.context({ requestId: "req-1" });

    const created = await app.invoke("task.create", { id: "t9", title: "新任务" }, ctx);
    expect(created.success).toBe(true);

    const updated = await app.invoke("task.update", { id: "t9", title: "新任务（改）", expectedVersion: 1 }, ctx);
    expect(updated.success).toBe(true);

    const completed = await app.invoke("task.complete", { id: "t9", expectedVersion: 2 }, ctx);
    expect(completed.success).toBe(true);

    const got = await app.invoke("task.get", { id: "t9" }, ctx);
    expect((got.data as { task: { status: string; title: string } }).task).toMatchObject({
      title: "新任务（改）",
      status: "done"
    });

    const removed = await app.invoke(
      "task.delete",
      { id: "t9" },
      app.context({ requestId: "req-2", permissions: ["read", "write", "destructive"], destructiveConfirmed: true })
    );
    expect(removed.success).toBe(true);

    const state = app.readState();
    expect(state.tasks.some((task) => task.id === "t9")).toBe(false);
  });

  it("reset 可以恢复初始状态", async () => {
    const app = createApp();
    const ctx = app.context();
    await app.invoke("task.update", { id: "t1", title: "被改过", expectedVersion: 1 }, ctx);
    expect(app.readState().tasks.find((task) => task.id === "t1")?.title).toBe("被改过");

    app.reset(createSampleState());
    expect(app.readState().tasks.find((task) => task.id === "t1")?.title).toBe("整理需求文档");
    expect(app.getTrace()).toHaveLength(0);
  });

  it("乐观并发：版本不匹配时拒绝写入且状态不变", async () => {
    const app = createApp();
    const before = app.readState();

    const result = await app.invoke("task.update", { id: "t1", title: "覆盖", expectedVersion: 99 }, app.context());

    expect(result.error?.code).toBe("STATE_CONFLICT");
    expect(result.error?.retryable).toBe(true);
    expect(app.readState()).toEqual(before);
  });

  it("非法参数被 Schema 拦截，状态不变", async () => {
    const app = createApp();
    const before = app.readState();

    const result = await app.invoke("task.update", { id: "t1", title: "" }, app.context());

    expect(result.error?.code).toBe("INVALID_INPUT");
    expect(app.readState()).toEqual(before);
  });

  it("默认上下文没有 destructive 权限，删除被拒绝", async () => {
    const app = createApp();
    const before = app.readState();

    const result = await app.invoke("task.delete", { id: "t3" }, app.context());

    expect(result.status).toBe("denied");
    expect(result.error?.code).toBe("PERMISSION_DENIED");
    expect(app.readState()).toEqual(before);
  });

  it("有权限但没有人工确认时仍然拒绝删除", async () => {
    const app = createApp();
    const result = await app.invoke(
      "task.delete",
      { id: "t3" },
      app.context({ permissions: ["read", "write", "destructive"] })
    );
    expect(result.error?.code).toBe("DESTRUCTIVE_CONFIRMATION_REQUIRED");
  });

  it("同一幂等键重复创建不会产生两条任务", async () => {
    const app = createApp();
    const ctx = app.context({ requestId: "req-create", idempotencyKey: "create-once" });

    const first = await app.invoke("task.create", { id: "t8", title: "只创建一次" }, ctx);
    const second = await app.invoke("task.create", { id: "t8", title: "只创建一次" }, ctx);

    expect(first.success).toBe(true);
    expect(second.replayed).toBe(true);
    expect(app.readState().tasks.filter((task) => task.id === "t8")).toHaveLength(1);
  });

  it("不存在的任务返回 HANDLER_ERROR 并保留原因", async () => {
    const app = createApp();
    const result = await app.invoke("task.get", { id: "nope" }, app.context());
    expect(result.error?.code).toBe("HANDLER_ERROR");
    expect(result.error?.message).toContain("任务不存在");
  });

  it("故障注入：接口返回成功但数据没有变化（SDK 不开启结果校验时无法发现）", async () => {
    const app = createApp({ faults: "silent-drop-update" });
    const before = app.readState();

    const result = await app.invoke("task.update", { id: "t1", title: "假成功" }, app.context());

    expect(result.success).toBe(true);
    expect(result.changes).toEqual([]);
    expect(app.readState()).toEqual(before);
    // 这条断言本身说明：只看 success 字段会误判，必须独立读取最终状态
  });

  it("每次写入都会推进状态版本", async () => {
    const app = createApp();
    const ctx = app.context();
    const v0 = app.readState().version;
    await app.invoke("task.update", { id: "t1", title: "改一次", expectedVersion: 1 }, ctx);
    expect(app.readState().version).toBe(v0 + 1);
  });
});
