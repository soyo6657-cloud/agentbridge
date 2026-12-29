import type {
  CapabilityDescriptor,
  ExecutionContext,
  ExecutionResult,
  TraceEntry
} from "@agent-app-kit/core";

/**
 * 被测应用需要实现的最小接口。
 *
 * 关键约束：`readState()` 必须由应用自己实现，且不能读取 SDK 的执行结果或
 * 追踪记录。断言只基于这份独立读取的数据，避免"被测系统自我证明"。
 */
export interface AppUnderTest {
  reset(initialState: unknown): void | Promise<void>;
  invoke(capability: string, input: unknown, context: ExecutionContext): Promise<ExecutionResult>;
  readState(): unknown;
  listCapabilities(): CapabilityDescriptor[];
  getTrace(): TraceEntry[];
  close?(): void | Promise<void>;
}
