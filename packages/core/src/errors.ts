import type { ErrorCode, ExecutionError, ValidationIssue } from "./types";

export interface AgentAppKitErrorOptions {
  retryable?: boolean;
  details?: Record<string, unknown>;
  cause?: unknown;
}

/**
 * SDK 统一错误类型。
 * 只有这一类错误会保留稳定的错误码；其他异常一律归为 HANDLER_ERROR / INTERNAL_ERROR。
 */
export class AgentAppKitError extends Error {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;

  constructor(code: ErrorCode, message: string, options: AgentAppKitErrorOptions = {}) {
    super(message);
    this.name = "AgentAppKitError";
    this.code = code;
    this.retryable = options.retryable ?? false;
    if (options.details !== undefined) {
      this.details = options.details;
    }
    if (options.cause !== undefined) {
      this.cause = options.cause;
    }
  }

  toExecutionError(): ExecutionError {
    const error: ExecutionError = {
      code: this.code,
      message: this.message,
      retryable: this.retryable
    };
    if (this.details !== undefined) {
      error.details = this.details;
    }
    return error;
  }
}

function describeCause(cause: unknown): string {
  if (cause instanceof Error) {
    return cause.message;
  }
  if (typeof cause === "string") {
    return cause;
  }
  try {
    return JSON.stringify(cause);
  } catch {
    return String(cause);
  }
}

/** 错误工厂：集中维护错误码、可重试性与附加信息 */
export const Errors = {
  capabilityNotFound(name: string): AgentAppKitError {
    return new AgentAppKitError("CAPABILITY_NOT_FOUND", `能力未注册：${name}`, {
      details: { capability: name }
    });
  },

  capabilityVersionMismatch(name: string, requested: string, available: string | undefined): AgentAppKitError {
    return new AgentAppKitError(
      "CAPABILITY_VERSION_MISMATCH",
      `能力 ${name} 的版本不匹配：请求 ${requested}，当前 ${available ?? "(无)"}`,
      { details: { capability: name, requested, available } }
    );
  },

  duplicateCapability(name: string, version: string): AgentAppKitError {
    return new AgentAppKitError(
      "DUPLICATE_CAPABILITY",
      `能力 ${name}@${version} 已注册，禁止静默覆盖；如需替换请显式调用 replace()`,
      { details: { capability: name, version } }
    );
  },

  invalidCapabilityDefinition(name: string, reason: string): AgentAppKitError {
    return new AgentAppKitError("INVALID_CAPABILITY_DEFINITION", `能力定义不合法：${reason}`, {
      details: { capability: name, reason }
    });
  },

  invalidInput(capability: string, issues: ValidationIssue[]): AgentAppKitError {
    const first = issues[0];
    const summary = first ? `${first.path}: ${first.message}` : "未知参数错误";
    return new AgentAppKitError("INVALID_INPUT", `能力 ${capability} 的参数校验失败：${summary}`, {
      details: { capability, issues }
    });
  },

  permissionDenied(required: string, granted: string[]): AgentAppKitError {
    return new AgentAppKitError("PERMISSION_DENIED", `缺少所需权限：${required}（当前：${granted.join(", ") || "无"}）`, {
      details: { required, granted }
    });
  },

  destructiveConfirmationRequired(capability: string): AgentAppKitError {
    return new AgentAppKitError(
      "DESTRUCTIVE_CONFIRMATION_REQUIRED",
      `破坏性能力 ${capability} 需要人工确认后才能执行`,
      { details: { capability } }
    );
  },

  stateConflict(message: string, details: Record<string, unknown> = {}): AgentAppKitError {
    // 冲突是可重试的：重新读取最新状态后再次尝试即可
    return new AgentAppKitError("STATE_CONFLICT", message, { retryable: true, details });
  },

  idempotencyKeyReused(capability: string): AgentAppKitError {
    return new AgentAppKitError(
      "IDEMPOTENCY_KEY_REUSED",
      `能力 ${capability} 的幂等键已绑定到其他请求内容，拒绝错误重放`,
      { details: { capability } }
    );
  },

  idempotencyUnavailable(capability: string): AgentAppKitError {
    return new AgentAppKitError(
      "IDEMPOTENCY_UNAVAILABLE",
      `能力 ${capability} 需要安全指纹但当前环境不支持 WebCrypto，拒绝启用幂等重放`,
      { details: { capability } }
    );
  },

  handlerError(capability: string, cause: unknown): AgentAppKitError {
    return new AgentAppKitError("HANDLER_ERROR", `能力 ${capability} 执行失败：${describeCause(cause)}`, {
      details: { capability },
      cause
    });
  },

  resultValidationFailed(capability: string, message: string): AgentAppKitError {
    return new AgentAppKitError("RESULT_VALIDATION_FAILED", `能力 ${capability} 执行成功但结果校验失败：${message}`, {
      details: { capability }
    });
  },

  internal(message: string, cause?: unknown): AgentAppKitError {
    return new AgentAppKitError("INTERNAL_ERROR", message, { cause });
  }
};

/** 把任意异常归一化为 AgentAppKitError；保留业务显式抛出的错误码 */
export function toAgentAppKitError(error: unknown, capability?: string): AgentAppKitError {
  if (error instanceof AgentAppKitError) {
    return error;
  }
  if (capability !== undefined) {
    return Errors.handlerError(capability, error);
  }
  return Errors.internal(describeCause(error), error);
}
