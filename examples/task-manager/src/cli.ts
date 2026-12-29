import { createSampleState, TaskManagerApp } from "./app";
import { createStepClock } from "./store";

/**
 * 演示脚本：不经过任何 Agent 推理，直接验证示例应用的能力、权限与追踪。
 * 运行：pnpm demo
 */
async function main(): Promise<void> {
  const app = new TaskManagerApp({
    clock: createStepClock(),
    initialState: createSampleState()
  });
  const adapter = app.createAdapter({ defaultPermissions: ["read", "write"] });

  console.log("== 能力清单 ==");
  for (const capability of app.listCapabilities()) {
    console.log(`- ${capability.name} [${capability.permission}] ${capability.description}`);
  }

  console.log("\n== 读取待办（直接调用执行引擎） ==");
  const listResult = await app.invoke("task.list", { status: "todo" }, app.context({ requestId: "req-list" }));
  console.log(JSON.stringify(listResult.data, null, 2));

  console.log("\n== 修改任务（经过 Direct API Adapter） ==");
  const updateResult = await adapter.call({
    capability: "task.update",
    input: { id: "t1", title: "整理需求文档（已评审）", expectedVersion: 1 },
    requestId: "req-update"
  });
  console.log(JSON.stringify({ success: updateResult.success, changes: updateResult.changes }, null, 2));

  console.log("\n== 无 destructive 权限时删除 ==");
  const denied = await adapter.call({ capability: "task.delete", input: { id: "t3" }, requestId: "req-del-1" });
  console.log(JSON.stringify({ status: denied.status, error: denied.error }, null, 2));

  console.log("\n== 授权 + 人工确认后删除 ==");
  const confirmed = await adapter.call({
    capability: "task.delete",
    input: { id: "t3" },
    requestId: "req-del-2",
    permissions: ["read", "write", "destructive"]
  });
  console.log(
    "适配器默认不信任请求权限，因此这里仍然会被拒绝：",
    JSON.stringify({ status: confirmed.status, error: confirmed.error?.code })
  );

  const trusted = await app.invoke(
    "task.delete",
    { id: "t3" },
    app.context({
      requestId: "req-del-3",
      permissions: ["read", "write", "destructive"],
      destructiveConfirmed: true
    })
  );
  console.log(JSON.stringify({ success: trusted.success, data: trusted.data }, null, 2));

  console.log("\n== 错误参数示例（Schema 校验拦截，handler 未执行） ==");
  const invalid = await app.invoke(
    "task.update",
    { id: "t1", title: "" },
    app.context({ requestId: "req-invalid" })
  );
  console.log(JSON.stringify({ status: invalid.status, error: invalid.error?.code, details: invalid.error?.details }, null, 2));

  console.log("\n== 操作追踪 ==");
  for (const entry of app.getTrace()) {
    console.log(
      `${entry.operationId} ${entry.capability} ${entry.status} ${entry.durationMs}ms request=${entry.requestId}`
    );
  }

  console.log("\n== 最终状态（独立读取，不经过 SDK） ==");
  console.log(JSON.stringify(app.readState(), null, 2));
}

main().catch((error) => {
  console.error("演示失败：", error);
  process.exitCode = 1;
});
