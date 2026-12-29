import { describe, expect, it } from "vitest";
import { MemoryTraceSink, OperationTracer, type TraceEntry } from "../src/index";

function entry(overrides: Partial<TraceEntry> = {}): TraceEntry {
  return {
    operationId: "op-1",
    requestId: "req-1",
    actor: "agent:test",
    capability: "task.update",
    status: "success",
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: "2026-01-01T00:00:00.010Z",
    durationMs: 10,
    replayed: false,
    ...overrides
  };
}

describe("OperationTracer", () => {
  it("敏感字段被脱敏", () => {
    const tracer = new OperationTracer();
    const summary = tracer.summarize({
      title: "正常字段",
      password: "p@ssw0rd",
      apiKey: "sk-123",
      nested: { authorization: "Bearer x", token: "t" },
      list: [{ secret: "s" }]
    }) as Record<string, unknown>;

    expect(summary.title).toBe("正常字段");
    expect(summary.password).toBe("[REDACTED]");
    expect(summary.apiKey).toBe("[REDACTED]");
    expect((summary.nested as Record<string, unknown>).authorization).toBe("[REDACTED]");
    expect((summary.nested as Record<string, unknown>).token).toBe("[REDACTED]");
    expect(((summary.list as unknown[])[0] as Record<string, unknown>).secret).toBe("[REDACTED]");
  });

  it("超长字符串与超深结构被截断", () => {
    const tracer = new OperationTracer({ maxStringLength: 10, maxDepth: 2 });
    const summary = tracer.summarize({ text: "0123456789abcdef", deep: { a: { b: { c: 1 } } } }) as Record<
      string,
      unknown
    >;
    expect(summary.text).toBe("0123456789…(truncated)");
    expect(JSON.stringify(summary.deep)).toContain("[max-depth]");
  });

  it("循环引用不会导致死循环", () => {
    const tracer = new OperationTracer();
    const circular: Record<string, unknown> = { name: "root" };
    circular.self = circular;
    const summary = tracer.summarize(circular) as Record<string, unknown>;
    expect(summary.self).toBe("[circular]");
  });

  it("记录时会自动摘要输入，并做深拷贝", () => {
    const sink = new MemoryTraceSink();
    const tracer = new OperationTracer(sink);
    const input = { password: "secret", title: "a" };
    tracer.record(entry({ inputSummary: input }));
    input.title = "被调用方后续修改";

    const list = tracer.list();
    expect(list).toHaveLength(1);
    expect((list[0]?.inputSummary as Record<string, unknown>).password).toBe("[REDACTED]");
    expect((list[0]?.inputSummary as Record<string, unknown>).title).toBe("a");
  });

  it("清空后记录为空", () => {
    const tracer = new OperationTracer();
    tracer.record(entry());
    expect(tracer.list()).toHaveLength(1);
    tracer.clear();
    expect(tracer.list()).toHaveLength(0);
  });

  it("changes 中敏感路径与嵌套敏感字段统一脱敏", () => {
    const tracer = new OperationTracer();
    const stored = tracer.record(
      entry({
        changes: [
          { path: "user.password", before: "old-password", after: "new-password" },
          {
            path: "profile",
            before: { name: "alice", token: "secret-token" },
            after: { name: "bob", apiKey: "secret-key" }
          },
          { path: "tasks.0.title", before: "旧标题", after: "新标题" }
        ]
      })
    );

    expect(stored.changes?.[0]).toEqual({
      path: "user.password",
      before: "[REDACTED]",
      after: "[REDACTED]"
    });
    const before = stored.changes?.[1]?.before as Record<string, unknown>;
    const after = stored.changes?.[1]?.after as Record<string, unknown>;
    expect(before.token).toBe("[REDACTED]");
    expect(before.name).toBe("alice");
    expect(after.apiKey).toBe("[REDACTED]");
    expect(after.name).toBe("bob");
    expect(stored.changes?.[2]).toEqual({ path: "tasks.0.title", before: "旧标题", after: "新标题" });
    expect(tracer.list()[0]?.changes).toEqual(stored.changes);
  });

  it("error.message 与 error.details 统一脱敏", () => {
    const tracer = new OperationTracer();
    const stored = tracer.record(
      entry({
        status: "failed",
        error: {
          code: "HANDLER_ERROR",
          message:
            "调用失败：Authorization: Bearer abc.def.ghi，token=ghp_1234567890abcdefghij，其余正常",
          retryable: false,
          details: {
            apiKey: "sk-secret",
            nested: { password: "p@ss", note: "正常信息" }
          }
        }
      })
    );

    expect(stored.error?.message).not.toContain("abc.def.ghi");
    expect(stored.error?.message).not.toContain("ghp_1234567890abcdefghij");
    expect(stored.error?.message).toContain("[REDACTED]");
    expect(stored.error?.message).toContain("其余正常");

    const details = stored.error?.details as Record<string, unknown>;
    expect(details.apiKey).toBe("[REDACTED]");
    const nested = details.nested as Record<string, unknown>;
    expect(nested.password).toBe("[REDACTED]");
    expect(nested.note).toBe("正常信息");
  });

  it("记录后修改原始 changes / error 不会影响已存追踪", () => {
    const tracer = new OperationTracer();
    const changes = [{ path: "tasks.0.title", before: "旧", after: "新" }];
    const error = {
      code: "HANDLER_ERROR" as const,
      message: "失败",
      retryable: false,
      details: { password: "原始密码" }
    };
    tracer.record(entry({ changes, error }));

    changes[0]!.after = "被调用方篡改";
    (error.details as Record<string, unknown>).password = "被调用方篡改";

    const stored = tracer.list()[0];
    expect(stored?.changes?.[0]?.after).toBe("新");
    expect((stored?.error?.details as Record<string, unknown>).password).toBe("[REDACTED]");
  });
});
