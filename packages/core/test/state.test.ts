import { describe, expect, it } from "vitest";
import { StateValidator, deepEqual, diffStates, getPath } from "../src/index";

describe("getPath / deepEqual", () => {
  it("按点号路径读取嵌套字段与数组元素", () => {
    const state = { tasks: [{ title: "a" }, { title: "b" }], version: 3 };
    expect(getPath(state, "version")).toBe(3);
    expect(getPath(state, "tasks.1.title")).toBe("b");
    expect(getPath(state, "tasks.9.title")).toBeUndefined();
    expect(getPath(state, "missing.deep")).toBeUndefined();
    expect(getPath(state, "")).toBe(state);
  });

  it("deepEqual 区分类型与结构", () => {
    expect(deepEqual({ a: [1, 2] }, { a: [1, 2] })).toBe(true);
    expect(deepEqual({ a: 1 }, { a: "1" })).toBe(false);
    expect(deepEqual([1, 2], [1, 2, 3])).toBe(false);
    expect(deepEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
  });
});

describe("diffStates", () => {
  it("输出稳定的字段级差异", () => {
    const before = { tasks: [{ id: "t1", title: "旧", status: "todo" }], version: 1 };
    const after = { tasks: [{ id: "t1", title: "新", status: "todo" }], version: 2 };

    expect(diffStates(before, after)).toEqual([
      { path: "tasks.0.title", before: "旧", after: "新" },
      { path: "version", before: 1, after: 2 }
    ]);
  });

  it("新增与删除字段都会体现", () => {
    const changes = diffStates({ a: 1 }, { b: 2 });
    expect(changes).toEqual([
      { path: "a", before: 1, after: undefined },
      { path: "b", before: undefined, after: 2 }
    ]);
  });

  it("数组长度变化会补出缺失项", () => {
    const changes = diffStates({ list: [1] }, { list: [1, 2] });
    expect(changes).toEqual([{ path: "list.1", before: undefined, after: 2 }]);
  });

  it("无变化时返回空数组", () => {
    expect(diffStates({ a: 1 }, { a: 1 })).toEqual([]);
  });
});

describe("StateValidator", () => {
  const validator = new StateValidator();

  it("目标字段正确且只改目标字段时通过", () => {
    const result = validator.verify({
      before: { tasks: [{ title: "旧", desc: "d" }], version: 1 },
      after: { tasks: [{ title: "新", desc: "d" }], version: 2 },
      expected: { "tasks.0.title": "新" },
      allowedChangedPaths: ["tasks.0.title", "version"],
      expectVersionChange: true
    });
    expect(result.passed).toBe(true);
    expect(result.violations).toEqual([]);
  });

  it("非目标字段被改动时判定失败", () => {
    const result = validator.verify({
      before: { tasks: [{ title: "旧", desc: "旧描述" }], version: 1 },
      after: { tasks: [{ title: "新", desc: "被误改" }], version: 2 },
      allowedChangedPaths: ["tasks.0.title"],
      expectVersionChange: true
    });
    expect(result.passed).toBe(false);
    expect(result.violations[0]?.path).toBe("tasks.0.desc");
    expect(result.violations[0]?.reason).toContain("非目标字段");
  });

  it("期望值不匹配时判定失败", () => {
    const result = validator.verify({
      before: { title: "旧" },
      after: { title: "另一个值" },
      expected: { title: "新" }
    });
    expect(result.passed).toBe(false);
    expect(result.violations[0]).toMatchObject({ path: "title", reason: "期望值与实际值不一致" });
  });

  it("要求版本变化但版本没变时判定失败（写入可能未生效）", () => {
    const result = validator.verify({
      before: { title: "旧", version: 1 },
      after: { title: "新", version: 1 },
      expectVersionChange: true
    });
    expect(result.passed).toBe(false);
    expect(result.violations.some((violation) => violation.reason.includes("版本未变化"))).toBe(true);
  });
});
