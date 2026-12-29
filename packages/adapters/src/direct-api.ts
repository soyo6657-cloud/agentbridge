import {
  type CapabilityDescriptor,
  type CapabilityExecutor,
  type CapabilityPermission,
  type ExecutionContext,
  type ExecutionResult
} from "@agent-app-kit/core";

/** 直接调用请求：这是"未经网络协议"的最简接入形态 */
export interface DirectApiRequest {
  capability: string;
  input?: unknown;
  requestId?: string;
  actor?: string;
  /** 仅在 trustRequestContext=true 时生效；默认忽略，避免调用方自我提权 */
  permissions?: CapabilityPermission[];
  idempotencyKey?: string;
  expectedStateVersion?: number | string;
  /** 仅在 trustRequestContext=true 时生效 */
  destructiveConfirmed?: boolean;
  version?: string;
}

export interface DirectApiAdapterOptions {
  /** 可信宿主构造上下文；提供后请求里的权限/确认字段一律忽略 */
  contextProvider?: (request: DirectApiRequest) => ExecutionContext;
  /** 默认授予的权限（最小权限：默认只有 read） */
  defaultPermissions?: CapabilityPermission[];
  defaultActor?: string;
  /**
   * 是否信任请求自带的权限与确认字段。
   * 仅用于本地演示与测试，生产环境必须保持 false 并使用 contextProvider。
   */
  trustRequestContext?: boolean;
}

let requestCounter = 0;

/**
 * Direct API Adapter：把结构化请求转换成执行引擎调用。
 *
 * 职责边界：只做输入输出转换与 requestId 记录，
 * 不改变业务语义，也不绕过校验、权限与状态检查。
 */
export class DirectApiAdapter {
  private readonly executor: CapabilityExecutor;
  private readonly options: DirectApiAdapterOptions;

  constructor(executor: CapabilityExecutor, options: DirectApiAdapterOptions = {}) {
    this.executor = executor;
    this.options = options;
  }

  listCapabilities(): CapabilityDescriptor[] {
    return this.executor.registry.list();
  }

  async call(request: DirectApiRequest): Promise<ExecutionResult> {
    const context = this.options.contextProvider
      ? this.options.contextProvider(request)
      : this.buildContext(request);
    const executeOptions = request.version ? { version: request.version } : {};
    return this.executor.execute(request.capability, request.input ?? {}, context, executeOptions);
  }

  private buildContext(request: DirectApiRequest): ExecutionContext {
    requestCounter += 1;
    const requestId = request.requestId ?? `direct-${Date.now()}-${requestCounter}`;
    const trust = this.options.trustRequestContext === true;

    const permissions: CapabilityPermission[] = trust && request.permissions
      ? [...request.permissions]
      : [...(this.options.defaultPermissions ?? ["read"])];

    const context: ExecutionContext = {
      actor: (trust && request.actor) || this.options.defaultActor || "agent:direct",
      permissions,
      requestId
    };
    if (trust && request.destructiveConfirmed !== undefined) {
      context.destructiveConfirmed = request.destructiveConfirmed;
    }
    if (request.idempotencyKey !== undefined) {
      context.idempotencyKey = request.idempotencyKey;
    }
    if (request.expectedStateVersion !== undefined) {
      context.expectedStateVersion = request.expectedStateVersion;
    }
    return context;
  }
}
