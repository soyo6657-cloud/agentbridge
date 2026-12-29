import { describe, expect, it } from "vitest";
import { PermissionManager, type ExecutionContext } from "../src/index";

function context(overrides: Partial<ExecutionContext> = {}): ExecutionContext {
  return {
    actor: "agent:test",
    permissions: ["read"],
    requestId: "req-1",
    ...overrides
  };
}

describe("PermissionManager", () => {
  const manager = new PermissionManager();

  it("拥有 read 权限时允许读操作", () => {
    expect(manager.check("read", context()).allowed).toBe(true);
  });

  it("缺少 write 权限时拒绝并给出 PERMISSION_DENIED", () => {
    const decision = manager.check("write", context());
    expect(decision.allowed).toBe(false);
    expect(decision.error?.code).toBe("PERMISSION_DENIED");
  });

  it("权限只能来自上下文，不读取任何输入参数", () => {
    // 即便调用方在 metadata 里伪造权限，也不会生效
    const decision = manager.check(
      "write",
      context({ metadata: { permissions: ["write", "destructive"], role: "admin" } })
    );
    expect(decision.allowed).toBe(false);
  });

  it("destructive 需要权限 + 人工确认", () => {
    const withoutConfirm = manager.check("destructive", context({ permissions: ["destructive"] }));
    expect(withoutConfirm.allowed).toBe(false);
    expect(withoutConfirm.error?.code).toBe("DESTRUCTIVE_CONFIRMATION_REQUIRED");

    const confirmed = manager.check(
      "destructive",
      context({ permissions: ["destructive"], destructiveConfirmed: true }),
      "task.delete"
    );
    expect(confirmed.allowed).toBe(true);
  });

  it("可以关闭破坏性确认（仅用于不涉及删除的应用）", () => {
    const lenient = new PermissionManager({ requireDestructiveConfirmation: false });
    expect(lenient.check("destructive", context({ permissions: ["destructive"] })).allowed).toBe(true);
  });

  it("缺少上下文时拒绝执行", () => {
    const decision = manager.check("read", undefined);
    expect(decision.allowed).toBe(false);
    expect(decision.error?.code).toBe("INTERNAL_ERROR");
  });

  it("拒绝信息里带上能力名，便于追踪", () => {
    const decision = manager.check(
      "destructive",
      context({ permissions: ["destructive"] }),
      "task.delete"
    );
    expect(decision.error?.message).toContain("task.delete");
  });
});
