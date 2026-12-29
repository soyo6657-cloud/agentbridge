import { AgentAppKitError, Errors } from "./errors";
import type { CapabilityPermission, ExecutionContext } from "./types";

export interface PermissionDecision {
  allowed: boolean;
  error?: AgentAppKitError;
}

const KNOWN_PERMISSIONS: readonly CapabilityPermission[] = ["read", "write", "destructive", "export"];

export interface PermissionManagerOptions {
  /**
   * 破坏性操作是否强制要求宿主传入 destructiveConfirmed=true。
   * 默认 true：删除类操作必须有明确的人工确认路径。
   */
  requireDestructiveConfirmation?: boolean;
}

/**
 * 权限管理（最小权限原则）。
 *
 * 信任边界（务必阅读 docs/security.md）：
 * - 权限只从 ExecutionContext 读取，该上下文必须由可信宿主构造。
 * - 执行引擎完全不读取 Agent 输入参数里的任何权限字段，
 *   因此 Agent 无法通过伪造参数提权。
 * - 本类只做进程内的能力级检查，不是服务端鉴权方案；
 *   如果调用方本身能任意执行代码（例如浏览器公开接口），
 *   任何进程内检查都可以被绕过。
 */
export class PermissionManager {
  private readonly requireDestructiveConfirmation: boolean;

  constructor(options: PermissionManagerOptions = {}) {
    this.requireDestructiveConfirmation = options.requireDestructiveConfirmation ?? true;
  }

  check(
    required: CapabilityPermission,
    context: ExecutionContext | undefined,
    capabilityName = "(unknown)"
  ): PermissionDecision {
    if (!context || typeof context !== "object") {
      return { allowed: false, error: Errors.internal("缺少执行上下文，拒绝执行") };
    }
    if (!KNOWN_PERMISSIONS.includes(required)) {
      return { allowed: false, error: Errors.internal(`未知权限等级：${String(required)}`) };
    }
    const granted = Array.isArray(context.permissions) ? context.permissions : [];
    if (!granted.includes(required)) {
      return { allowed: false, error: Errors.permissionDenied(required, granted) };
    }
    if (required === "destructive" && this.requireDestructiveConfirmation && context.destructiveConfirmed !== true) {
      return { allowed: false, error: Errors.destructiveConfirmationRequired(capabilityName) };
    }
    return { allowed: true };
  }
}
