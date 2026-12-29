import { Errors } from "./errors";
import { RESOLVE_FOR_EXECUTION } from "./internal";
import type { CapabilityDefinition, CapabilityDescriptor } from "./types";

export interface CapabilityRegistryOptions {
  /**
   * 是否允许显式覆盖同版本能力。
   * 默认 false：重名能力必须抛错，不允许静默覆盖。
   */
  allowOverride?: boolean;
}

function cloneValue<T>(value: T): T {
  try {
    return structuredClone(value);
  } catch {
    return JSON.parse(JSON.stringify(value)) as T;
  }
}

function copyDefinition(
  definition: CapabilityDefinition<unknown, unknown>
): CapabilityDefinition<unknown, unknown> {
  return {
    ...definition,
    inputSchema: cloneValue(definition.inputSchema)
  };
}

function descriptorOf(definition: CapabilityDefinition<unknown, unknown>): CapabilityDescriptor {
  return {
    name: definition.name,
    version: definition.version,
    description: definition.description,
    permission: definition.permission,
    idempotent: definition.idempotent,
    // 深拷贝：外部修改返回的描述对象不会影响内部 schema 与后续校验
    inputSchema: cloneValue(definition.inputSchema)
  };
}

/**
 * 能力注册中心。
 *
 * - 同名 + 同版本重复注册会抛错（除非显式开启 allowOverride 或调用 replace）
 * - 同名 + 不同版本视为版本演进，后注册的版本成为当前活跃版本
 * - 对外只导出描述（不含 handler），可以安全交给 Agent
 */
export class CapabilityRegistry {
  private readonly versions = new Map<string, Map<string, CapabilityDefinition<unknown, unknown>>>();
  private readonly active = new Map<string, CapabilityDefinition<unknown, unknown>>();
  private readonly allowOverride: boolean;

  constructor(options: CapabilityRegistryOptions = {}) {
    this.allowOverride = options.allowOverride ?? false;
  }

  register<TInput, TOutput>(definition: CapabilityDefinition<TInput, TOutput>): void {
    this.assertDefinition(definition);
    const versions = this.versions.get(definition.name) ?? new Map<string, CapabilityDefinition<unknown, unknown>>();
    if (versions.has(definition.version) && !this.allowOverride) {
      throw Errors.duplicateCapability(definition.name, definition.version);
    }
    const normalized: CapabilityDefinition<unknown, unknown> = {
      ...(definition as unknown as CapabilityDefinition<unknown, unknown>),
      // 注册时深拷贝 schema：调用方后续修改原始定义不会影响内部校验
      inputSchema: cloneValue(definition.inputSchema)
    };
    versions.set(definition.version, normalized);
    this.versions.set(definition.name, versions);
    this.active.set(definition.name, normalized);
  }

  /** 显式替换（用于测试替身或热更新），必须调用方主动声明 */
  replace<TInput, TOutput>(definition: CapabilityDefinition<TInput, TOutput>): void {
    this.assertDefinition(definition);
    const versions = this.versions.get(definition.name) ?? new Map<string, CapabilityDefinition<unknown, unknown>>();
    const normalized: CapabilityDefinition<unknown, unknown> = {
      ...(definition as unknown as CapabilityDefinition<unknown, unknown>),
      inputSchema: cloneValue(definition.inputSchema)
    };
    versions.set(definition.version, normalized);
    this.versions.set(definition.name, versions);
    this.active.set(definition.name, normalized);
  }

  get(name: string, version?: string): CapabilityDefinition<unknown, unknown> | undefined {
    const definition = this.lookup(name, version);
    return definition ? copyDefinition(definition) : undefined;
  }

  /** 取能力，不存在或版本不符时抛出带错误码的异常；返回隔离副本 */
  require(name: string, version?: string): CapabilityDefinition<unknown, unknown> {
    return copyDefinition(this[RESOLVE_FOR_EXECUTION](name, version));
  }

  /**
   * 内部符号方法：仅供 CapabilityExecutor 使用，返回内部定义（含 handler 与内部 schema）。
   * 该符号不从包入口导出，普通调用方应使用 require() / describe() / list() 获取隔离副本。
   */
  [RESOLVE_FOR_EXECUTION](name: string, version?: string): CapabilityDefinition<unknown, unknown> {
    const current = this.active.get(name);
    if (!current) {
      throw Errors.capabilityNotFound(name);
    }
    if (version === undefined || version === current.version) {
      return current;
    }
    const exact = this.versions.get(name)?.get(version);
    if (!exact) {
      throw Errors.capabilityVersionMismatch(name, version, current.version);
    }
    return exact;
  }

  private lookup(name: string, version?: string): CapabilityDefinition<unknown, unknown> | undefined {
    if (version === undefined) {
      return this.active.get(name);
    }
    return this.versions.get(name)?.get(version);
  }

  has(name: string): boolean {
    return this.active.has(name);
  }

  list(): CapabilityDescriptor[] {
    return [...this.active.values()]
      .map((definition) => descriptorOf(definition))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  describe(name: string): CapabilityDescriptor | undefined {
    const definition = this.active.get(name);
    return definition ? descriptorOf(definition) : undefined;
  }

  versionsOf(name: string): string[] {
    const versions = this.versions.get(name);
    return versions ? [...versions.keys()] : [];
  }

  unregister(name: string): boolean {
    const existed = this.active.delete(name);
    this.versions.delete(name);
    return existed;
  }

  unregisterVersion(name: string, version: string): boolean {
    const versions = this.versions.get(name);
    if (!versions || !versions.delete(version)) {
      return false;
    }
    if (this.active.get(name)?.version === version) {
      const remaining = [...versions.values()];
      const last = remaining[remaining.length - 1];
      if (last) {
        this.active.set(name, last);
      } else {
        this.active.delete(name);
      }
    }
    return true;
  }

  get size(): number {
    return this.active.size;
  }

  private assertDefinition<TInput, TOutput>(definition: CapabilityDefinition<TInput, TOutput>): void {
    if (!definition || typeof definition !== "object") {
      throw Errors.invalidCapabilityDefinition("(unknown)", "能力定义必须是对象");
    }
    if (typeof definition.name !== "string" || definition.name.trim().length === 0) {
      throw Errors.invalidCapabilityDefinition(String(definition.name), "name 必须是非空字符串");
    }
    if (typeof definition.version !== "string" || definition.version.trim().length === 0) {
      throw Errors.invalidCapabilityDefinition(definition.name, "version 必须是非空字符串");
    }
    if (typeof definition.handler !== "function") {
      throw Errors.invalidCapabilityDefinition(definition.name, "handler 必须是函数");
    }
    if (!definition.inputSchema || typeof definition.inputSchema !== "object") {
      throw Errors.invalidCapabilityDefinition(definition.name, "inputSchema 必须是 JSON Schema 对象");
    }
    if (typeof definition.idempotent !== "boolean") {
      throw Errors.invalidCapabilityDefinition(definition.name, "idempotent 必须是布尔值");
    }
    const permissions = ["read", "write", "destructive", "export"];
    if (!permissions.includes(definition.permission)) {
      throw Errors.invalidCapabilityDefinition(
        definition.name,
        `permission 必须是 ${permissions.join(" / ")} 之一`
      );
    }
  }
}
