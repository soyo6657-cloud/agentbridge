import { describe, expect, it } from "vitest";
import { CapabilityExecutor, CapabilityRegistry } from "@agent-app-kit/core";
import { DirectApiAdapter } from "../src/index";

function setup() {
  const registry = new CapabilityRegistry();
  let value = 0;
  const seenActors: string[] = [];

  registry.register<{ amount: number }, { value: number }>({
    name: "counter.add",
    version: "1.0.0",
    description: "累加计数",
    permission: "write",
    idempotent: true,
    inputSchema: {
      type: "object",
      required: ["amount"],
      additionalProperties: false,
      properties: { amount: { type: "integer", minimum: 1 } }
    },
    handler: (input, context) => {
      seenActors.push(context.actor);
      value += input.amount;
      return { value };
    }
  });

  registry.register<Record<string, never>, { value: number }>({
    name: "counter.read",
    version: "1.0.0",
    description: "读取计数",
    permission: "read",
    idempotent: true,
    inputSchema: { type: "object", additionalProperties: false },
    handler: () => ({ value })
  });

  const executor = new CapabilityExecutor({ registry });
  return { registry, executor, seenActors, getValue: () => value };
}

describe("DirectApiAdapter", () => {
  it("列出能力时直接复用注册中心描述", () => {
    const { executor } = setup();
    const adapter = new DirectApiAdapter(executor);
    const names = adapter.listCapabilities().map((item) => item.name);
    expect(names).toEqual(["counter.add", "counter.read"]);
  });

  it("默认只授予 read 权限，写入请求会被拒绝", async () => {
    const { executor, getValue } = setup();
    const adapter = new DirectApiAdapter(executor);

    const result = await adapter.call({ capability: "counter.add", input: { amount: 1 } });

    expect(result.status).toBe("denied");
    expect(result.error?.code).toBe("PERMISSION_DENIED");
    expect(getValue()).toBe(0);
  });

  it("请求自带的权限在默认模式下被忽略（防自我提权）", async () => {
    const { executor, getValue } = setup();
    const adapter = new DirectApiAdapter(executor);

    const result = await adapter.call({
      capability: "counter.add",
      input: { amount: 2 },
      permissions: ["read", "write", "destructive"],
      destructiveConfirmed: true
    });

    expect(result.status).toBe("denied");
    expect(getValue()).toBe(0);
  });

  it("trustRequestContext 模式下可以按请求授权（仅用于演示）", async () => {
    const { executor, getValue, seenActors } = setup();
    const adapter = new DirectApiAdapter(executor, { trustRequestContext: true });

    const result = await adapter.call({
      capability: "counter.add",
      input: { amount: 2 },
      permissions: ["write"],
      actor: "agent:local"
    });

    expect(result.success).toBe(true);
    expect(getValue()).toBe(2);
    expect(seenActors).toEqual(["agent:local"]);
  });

  it("contextProvider 提供的上下文拥有最终决定权", async () => {
    const { executor, getValue } = setup();
    const adapter = new DirectApiAdapter(executor, {
      contextProvider: (request) => ({
        actor: "host:trusted",
        permissions: ["write"],
        requestId: request.requestId ?? "host-1"
      }),
      defaultPermissions: []
    });

    const result = await adapter.call({
      capability: "counter.add",
      input: { amount: 3 },
      permissions: []
    });

    expect(result.success).toBe(true);
    expect(getValue()).toBe(3);
  });

  it("自动生成 requestId，并透传幂等键", async () => {
    const { executor, getValue } = setup();
    const adapter = new DirectApiAdapter(executor, { defaultPermissions: ["write"] });

    const first = await adapter.call({ capability: "counter.add", input: { amount: 1 }, idempotencyKey: "k1" });
    const second = await adapter.call({ capability: "counter.add", input: { amount: 1 }, idempotencyKey: "k1" });

    expect(first.success).toBe(true);
    expect(second.replayed).toBe(true);
    expect(getValue()).toBe(1);
  });

  it("参数错误不会被适配器吞掉", async () => {
    const { executor } = setup();
    const adapter = new DirectApiAdapter(executor, { defaultPermissions: ["write"] });
    const result = await adapter.call({ capability: "counter.add", input: { amount: 0 } });
    expect(result.error?.code).toBe("INVALID_INPUT");
  });
});
