import { Errors } from "@agent-app-kit/core";

export type TaskStatus = "todo" | "doing" | "done";

export interface Task {
  id: string;
  title: string;
  description: string;
  status: TaskStatus;
  updatedAt: string;
  version: number;
}

export interface TaskManagerState {
  tasks: Task[];
  version: number;
}

export interface TaskListFilter {
  status?: TaskStatus;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function normalizeTask(raw: Task): Task {
  const status: TaskStatus = raw.status === "doing" || raw.status === "done" ? raw.status : "todo";
  return {
    id: String(raw.id),
    title: String(raw.title ?? ""),
    description: String(raw.description ?? ""),
    status,
    updatedAt: String(raw.updatedAt ?? new Date(0).toISOString()),
    version: typeof raw.version === "number" && raw.version > 0 ? raw.version : 1
  };
}

/**
 * 任务管理的业务存储层。
 *
 * 注意：这里是应用自己的业务逻辑，不属于 SDK。
 * SDK 只通过 CapabilityDefinition 调用它，不感知 Task 的结构。
 */
export class TaskStore {
  private readonly tasks = new Map<string, Task>();
  private stateVersion = 1;
  private idCounter = 0;
  private readonly clock: () => string;

  constructor(clock: () => string = () => new Date().toISOString()) {
    this.clock = clock;
  }

  reset(initial: TaskManagerState): void {
    if (!initial || !Array.isArray(initial.tasks)) {
      throw new Error("初始状态必须包含 tasks 数组");
    }
    this.tasks.clear();
    this.idCounter = 0;
    for (const raw of initial.tasks) {
      const task = normalizeTask(raw);
      this.tasks.set(task.id, task);
    }
    this.stateVersion = typeof initial.version === "number" && initial.version > 0 ? initial.version : 1;
  }

  /** 只读快照：按 id 排序，保证同一状态得到稳定输出 */
  snapshot(): TaskManagerState {
    const tasks = [...this.tasks.values()]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((task) => clone(task));
    return { tasks, version: this.stateVersion };
  }

  getStateVersion(): number {
    return this.stateVersion;
  }

  list(filter: TaskListFilter = {}): Task[] {
    return [...this.tasks.values()]
      .filter((task) => (filter.status ? task.status === filter.status : true))
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((task) => clone(task));
  }

  get(id: string): Task | undefined {
    const task = this.tasks.get(id);
    return task ? clone(task) : undefined;
  }

  create(input: { id?: string; title: string; description?: string }): Task {
    const id = input.id && input.id.trim().length > 0 ? input.id : this.nextId();
    if (this.tasks.has(id)) {
      throw new Error(`任务已存在：${id}`);
    }
    const task: Task = {
      id,
      title: input.title,
      description: input.description ?? "",
      status: "todo",
      updatedAt: this.clock(),
      version: 1
    };
    this.tasks.set(id, task);
    this.stateVersion += 1;
    return clone(task);
  }

  update(
    id: string,
    patch: { title?: string; description?: string },
    expectedVersion?: number
  ): Task {
    const task = this.require(id);
    this.assertVersion(task, expectedVersion);
    if (patch.title !== undefined) {
      task.title = patch.title;
    }
    if (patch.description !== undefined) {
      task.description = patch.description;
    }
    this.touch(task);
    return clone(task);
  }

  complete(id: string, expectedVersion?: number): Task {
    const task = this.require(id);
    this.assertVersion(task, expectedVersion);
    task.status = "done";
    this.touch(task);
    return clone(task);
  }

  remove(id: string): Task {
    const task = this.require(id);
    this.tasks.delete(id);
    this.stateVersion += 1;
    return clone(task);
  }

  private require(id: string): Task {
    const task = this.tasks.get(id);
    if (!task) {
      throw new Error(`任务不存在：${id}`);
    }
    return task;
  }

  private assertVersion(task: Task, expectedVersion: number | undefined): void {
    if (expectedVersion === undefined) {
      return;
    }
    if (task.version !== expectedVersion) {
      throw Errors.stateConflict(`任务 ${task.id} 版本冲突：期望 ${expectedVersion}，实际 ${task.version}`, {
        id: task.id,
        expected: expectedVersion,
        actual: task.version
      });
    }
  }

  private touch(task: Task): void {
    task.updatedAt = this.clock();
    task.version += 1;
    this.stateVersion += 1;
  }

  private nextId(): string {
    let candidate: string;
    do {
      this.idCounter += 1;
      candidate = `task-${this.idCounter}`;
    } while (this.tasks.has(candidate));
    return candidate;
  }
}

/** 供演示与测试使用的确定性时钟：每次调用前进固定步长 */
export function createStepClock(startIso = "2026-01-01T00:00:00.000Z", stepMs = 1000): () => string {
  let current = new Date(startIso).getTime();
  return () => {
    const value = new Date(current).toISOString();
    current += stepMs;
    return value;
  };
}
