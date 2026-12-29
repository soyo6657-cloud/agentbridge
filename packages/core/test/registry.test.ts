import { describe, expect, it } from "vitest";
import { CapabilityRegistry, Errors } from "../src/index";
import type { CapabilityDefinition } from "../src/index";

function taskCapability(overrides: Partial<CapabilityDefinition> = {}): CapabilityDefinition {
  return {
    name: "task.list",
    version: "1.0.0",
    description: "列出任务",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    permission: "read",
    idempotent: true,
    handler: () => ({ tasks: [] }),
    ...overrides
  };
}

describe("CapabilityRegistry", () => {
  it("注册后可以查询、列出并导出描述（不含 handler）", () => {
    const registry = new CapabilityRegistry();
    registry.register(taskCapability());

    expect(registry.has("task.list")).toBe(true);
    expect(registry.size).toBe(1);

    const list = registry.list();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: "task.list", version: "1.0.0", permission: "read", idempotent: true });
    expect(Object.keys(list[0] as object)).not.toContain("handler");

    const definition = registry.require("task.list");
    expect(typeof definition.handler).toBe("function");
  });

  it("同名同版本重复注册会抛错，不允许静默覆盖", () => {
    const registry = new CapabilityRegistry();
    registry.register(taskCapability());

    expect(() => registry.register(taskCapability())).toThrowError(/已注册/);
    try {
      registry.register(taskCapability());
    } catch (error) {
      expect((error as { code?: string }).code).toBe("DUPLICATE_CAPABILITY");
    }
  });

  it("replace 可以显式替换同版本能力", () => {
    const registry = new CapabilityRegistry();
    registry.register(taskCapability({ description: "旧描述" }));
    registry.replace(taskCapability({ description: "新描述" }));

    expect(registry.describe("task.list")?.description).toBe("新描述");
  });

  it("同名不同版本视为版本演进，可指定旧版本", () => {
    const registry = new CapabilityRegistry();
    registry.register(taskCapability({ version: "1.0.0", description: "v1" }));
    registry.register(taskCapability({ version: "1.1.0", description: "v1.1" }));

    expect(registry.size).toBe(1);
    expect(registry.describe("task.list")?.version).toBe("1.1.0");
    expect(registry.versionsOf("task.list")).toEqual(["1.0.0", "1.1.0"]);
    expect(registry.require("task.list", "1.0.0").description).toBe("v1");
    expect(() => registry.require("task.list", "9.9.9")).toThrowError(/版本不匹配/);
  });

  it("查询不存在的能力抛出 CAPABILITY_NOT_FOUND", () => {
    const registry = new CapabilityRegistry();
    expect(() => registry.require("task.unknown")).toThrowError(/未注册/);
    expect(registry.get("task.unknown")).toBeUndefined();
  });

  it("非法能力定义会被拒绝", () => {
    const registry = new CapabilityRegistry();
    expect(() => registry.register(taskCapability({ permission: "admin" as never }))).toThrowError(/permission/);
    expect(() => registry.register(taskCapability({ handler: undefined as never }))).toThrowError(/handler/);
    expect(() => registry.register(taskCapability({ name: "" }))).toThrowError(/name/);

    try {
      registry.register(taskCapability({ inputSchema: null as never }));
    } catch (error) {
      expect((error as { code?: string }).code).toBe("INVALID_CAPABILITY_DEFINITION");
    }
  });

  it("注销能力后不可再查询", () => {
    const registry = new CapabilityRegistry();
    registry.register(taskCapability());
    expect(registry.unregister("task.list")).toBe(true);
    expect(registry.has("task.list")).toBe(false);
    expect(registry.unregister("task.list")).toBe(false);
  });

  it("错误工厂返回稳定错误码", () => {
    expect(Errors.permissionDenied("write", ["read"]).code).toBe("PERMISSION_DENIED");
    expect(Errors.stateConflict("冲突").retryable).toBe(true);
  });
});
