/**
 * Agent App Kit 核心类型定义。
 *
 * 设计原则：执行上下文（权限、调用者）由可信宿主注入，绝不从 Agent 提供的
 * 输入参数里读取，避免调用方自我提权。
 */

/** 能力权限等级，按最小权限原则划分 */
export type CapabilityPermission = "read" | "write" | "destructive" | "export";

/** 可信宿主注入的执行上下文 */
export interface ExecutionContext {
  /** 调用者标识，例如 "agent:deepseek" 或 "human:local" */
  actor: string;
  /** 宿主授予的权限列表 */
  permissions: CapabilityPermission[];
  /** 请求标识，用于追踪与幂等（宿主必须为每次请求生成） */
  requestId: string;
  /** 破坏性操作是否已被人工确认；只能由宿主设置 */
  destructiveConfirmed?: boolean;
  /** 调用方看到的状态版本，用于乐观并发控制 */
  expectedStateVersion?: number | string;
  /** 幂等键：同一次业务意图重复提交时必须复用同一个键 */
  idempotencyKey?: string;
  /** 宿主附加信息，不参与权限判断 */
  metadata?: Record<string, unknown>;
}

/** 结果校验入参：执行成功后由执行引擎调用 */
export interface ResultVerificationArgs<TInput = unknown, TOutput = unknown> {
  input: TInput;
  output: TOutput;
  context: ExecutionContext;
  changes: StateChange[];
}

/** 一项可被 Agent 发现和调用的业务能力 */
export interface CapabilityDefinition<TInput = unknown, TOutput = unknown> {
  /** 唯一能力名称，例如 "task.update" */
  name: string;
  /** 能力版本，例如 "1.0.0" */
  version: string;
  /** 面向 Agent 的自然语言描述 */
  description: string;
  /** JSON Schema（draft-07 兼容） */
  inputSchema: Record<string, unknown>;
  /** 所需权限等级 */
  permission: CapabilityPermission;
  /** 是否允许安全重复执行（配合 idempotencyKey 生效） */
  idempotent: boolean;
  /** 实际业务处理函数；业务逻辑属于应用，不属于 SDK */
  handler: (input: TInput, context: ExecutionContext) => Promise<TOutput> | TOutput;
  /**
   * 可选的业务结果校验：抛错即视为"执行成功但结果不正确"。
   * 这是对"返回成功 ≠ 业务成功"的兜底。
   */
  verifyResult?: (args: ResultVerificationArgs<TInput, TOutput>) => Promise<void> | void;
}

/** 对外导出的能力描述（不含 handler，可安全交给 Agent） */
export interface CapabilityDescriptor {
  name: string;
  version: string;
  description: string;
  permission: CapabilityPermission;
  idempotent: boolean;
  inputSchema: Record<string, unknown>;
}

/** 一次操作引起的数据变化 */
export interface StateChange {
  /** 点号路径，例如 "tasks.0.title" */
  path: string;
  before: unknown;
  after: unknown;
}

/** 执行状态：denied 用于区分"权限拒绝"与"业务失败" */
export type ExecutionStatus = "success" | "failed" | "denied";

/** 稳定错误码 */
export type ErrorCode =
  | "CAPABILITY_NOT_FOUND"
  | "CAPABILITY_VERSION_MISMATCH"
  | "DUPLICATE_CAPABILITY"
  | "INVALID_CAPABILITY_DEFINITION"
  | "INVALID_INPUT"
  | "PERMISSION_DENIED"
  | "DESTRUCTIVE_CONFIRMATION_REQUIRED"
  | "STATE_CONFLICT"
  | "IDEMPOTENCY_KEY_REUSED"
  | "IDEMPOTENCY_UNAVAILABLE"
  | "HANDLER_ERROR"
  | "RESULT_VALIDATION_FAILED"
  | "INTERNAL_ERROR";

/** 结构化执行错误 */
export interface ExecutionError {
  code: ErrorCode;
  message: string;
  retryable: boolean;
  details?: Record<string, unknown>;
}

/** 统一执行结果 */
export interface ExecutionResult<T = unknown> {
  success: boolean;
  operationId: string;
  capability: string;
  status: ExecutionStatus;
  data?: T;
  error?: ExecutionError;
  changes?: StateChange[];
  durationMs: number;
  /** 是否命中幂等重放 */
  replayed?: boolean;
}

/** 单个字段的校验问题 */
export interface ValidationIssue {
  /** 字段路径，例如 "expectedVersion" 或 "(root)" */
  path: string;
  message: string;
  keyword: string;
}

/** Schema 校验结果 */
export interface ValidationResult {
  valid: boolean;
  issues: ValidationIssue[];
}
