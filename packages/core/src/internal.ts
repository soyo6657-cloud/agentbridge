import type { CapabilityDefinition } from "./types";

/**
 * 包内符号：仅供 CapabilityExecutor 解析注册时的内部定义。
 * 不通过 index.ts 导出，避免普通 API 使用者绕过隔离副本修改内部 Schema。
 */
export const RESOLVE_FOR_EXECUTION: unique symbol = Symbol("agent-app-kit.resolveForExecution");

export interface InternalCapabilityRegistry {
  [RESOLVE_FOR_EXECUTION](name: string, version?: string): CapabilityDefinition<unknown, unknown>;
}
