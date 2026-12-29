import type { CapabilityDefinition } from "@agent-app-kit/core";
import { TaskStore, type TaskStatus } from "./store";

interface ListInput {
  status?: TaskStatus;
}

interface GetInput {
  id: string;
}

interface CreateInput {
  id?: string;
  title: string;
  description?: string;
}

interface UpdateInput {
  id: string;
  title?: string;
  description?: string;
  expectedVersion?: number;
}

interface CompleteInput {
  id: string;
  expectedVersion?: number;
}

interface DeleteInput {
  id: string;
}

const idSchema = { type: "string", minLength: 1, maxLength: 64 } as const;

/**
 * 任务管理应用的六项业务能力。
 *
 * 这些能力属于示例应用，不属于 SDK；SDK 只负责执行管线和校验。
 * 业务错误（例如任务不存在）会以抛异常的方式冒泡，最终由执行引擎统一转为 HANDLER_ERROR。
 */
export function createTaskCapabilities(deps: { store: TaskStore }): CapabilityDefinition<unknown, unknown>[] {
  const { store } = deps;

  const list: CapabilityDefinition<ListInput, { tasks: unknown[]; count: number }> = {
    name: "task.list",
    version: "1.0.0",
    description: "列出任务，可按状态过滤（todo / doing / done）",
    permission: "read",
    idempotent: true,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        status: { type: "string", enum: ["todo", "doing", "done"] }
      }
    },
    handler: (input) => {
      const tasks = store.list({ status: input.status });
      return { tasks, count: tasks.length };
    }
  };

  const get: CapabilityDefinition<GetInput, { task: unknown }> = {
    name: "task.get",
    version: "1.0.0",
    description: "按 id 读取单个任务的完整信息",
    permission: "read",
    idempotent: true,
    inputSchema: {
      type: "object",
      required: ["id"],
      additionalProperties: false,
      properties: { id: idSchema }
    },
    handler: (input) => ({ task: store.get(input.id) ?? throwTaskNotFound(input.id) })
  };

  const create: CapabilityDefinition<CreateInput, { task: unknown }> = {
    name: "task.create",
    version: "1.0.0",
    description: "创建一个新的待办任务；可传入 id，重复提交同一请求不会重复创建",
    permission: "write",
    idempotent: true,
    inputSchema: {
      type: "object",
      required: ["title"],
      additionalProperties: false,
      properties: {
        id: idSchema,
        title: { type: "string", minLength: 1, maxLength: 120 },
        description: { type: "string", maxLength: 2000 }
      }
    },
    handler: (input) => ({ task: store.create(input) })
  };

  const update: CapabilityDefinition<UpdateInput, { task: unknown }> = {
    name: "task.update",
    version: "1.0.0",
    description: "修改任务的标题或描述；传入 expectedVersion 可启用乐观并发控制",
    permission: "write",
    idempotent: false,
    inputSchema: {
      type: "object",
      required: ["id"],
      additionalProperties: false,
      properties: {
        id: idSchema,
        title: { type: "string", minLength: 1, maxLength: 120 },
        description: { type: "string", maxLength: 2000 },
        expectedVersion: { type: "integer", minimum: 1 }
      }
    },
    handler: (input) => {
      if (input.title === undefined && input.description === undefined) {
        throw new Error("至少提供 title 或 description 之一");
      }
      return { task: store.update(input.id, { title: input.title, description: input.description }, input.expectedVersion) };
    }
  };

  const complete: CapabilityDefinition<CompleteInput, { task: unknown }> = {
    name: "task.complete",
    version: "1.0.0",
    description: "把指定的任务标记为已完成（done）",
    permission: "write",
    idempotent: false,
    inputSchema: {
      type: "object",
      required: ["id"],
      additionalProperties: false,
      properties: {
        id: idSchema,
        expectedVersion: { type: "integer", minimum: 1 }
      }
    },
    handler: (input) => ({ task: store.complete(input.id, input.expectedVersion) })
  };

  const remove: CapabilityDefinition<DeleteInput, { deleted: boolean; id: string }> = {
    name: "task.delete",
    version: "1.0.0",
    description: "删除任务（破坏性操作，需要 destructive 权限与人工确认）",
    permission: "destructive",
    idempotent: false,
    inputSchema: {
      type: "object",
      required: ["id"],
      additionalProperties: false,
      properties: { id: idSchema }
    },
    handler: (input) => {
      store.remove(input.id);
      return { deleted: true, id: input.id };
    }
  };

  return [list, get, create, update, complete, remove] as CapabilityDefinition<unknown, unknown>[];
}

function throwTaskNotFound(id: string): never {
  throw new Error(`任务不存在：${id}`);
}
