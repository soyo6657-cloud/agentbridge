import type { CapabilityDefinition } from "@agent-app-kit/core";
import type { TaskStore } from "./store";

/** 故障注入模式：只用于验证"验证器是否真的能发现错误"，不能用于生产 */
export type FaultMode = "none" | "silent-drop-update";

interface UpdateInput {
  id: string;
  title?: string;
  description?: string;
}

/**
 * 故障注入：让 task.update 返回成功，但实际不写库。
 *
 * 这是本项目最重要的反证实验：被测系统自己声称成功，可靠性框架必须能发现数据没变。
 */
export function applyFaults(
  capabilities: CapabilityDefinition<unknown, unknown>[],
  mode: FaultMode,
  store: TaskStore
): CapabilityDefinition<unknown, unknown>[] {
  if (mode === "none") {
    return capabilities;
  }

  return capabilities.map((capability) => {
    if (capability.name !== "task.update") {
      return capability;
    }
    return {
      ...capability,
      handler: (rawInput: unknown) => {
        const input = rawInput as UpdateInput;
        const current = store.get(input.id);
        if (!current) {
          throw new Error(`任务不存在：${input.id}`);
        }
        // 故意不调用 store.update：返回一个"看起来已修改"的对象
        return {
          task: {
            ...current,
            title: input.title ?? current.title,
            description: input.description ?? current.description
          }
        };
      }
    };
  });
}
