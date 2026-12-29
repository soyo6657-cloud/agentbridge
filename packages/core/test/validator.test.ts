import { describe, expect, it } from "vitest";
import { SchemaValidator } from "../src/index";

const schema = {
  type: "object",
  required: ["title", "status"],
  additionalProperties: false,
  properties: {
    title: { type: "string", minLength: 1, maxLength: 20 },
    status: { type: "string", enum: ["todo", "doing", "done"] },
    priority: { type: "number", minimum: 1, maximum: 5 },
    tags: { type: "array", items: { type: "string" }, maxItems: 3 },
    meta: {
      type: "object",
      properties: { owner: { type: "string" } },
      required: ["owner"],
      additionalProperties: false
    }
  }
};

describe("SchemaValidator", () => {
  it("合法数据通过校验", () => {
    const validator = new SchemaValidator();
    const result = validator.validate(schema, {
      title: "写文档",
      status: "todo",
      priority: 3,
      tags: ["docs"],
      meta: { owner: "alice" }
    });
    expect(result).toEqual({ valid: true, issues: [] });
  });

  it("缺少必填字段时指出字段路径", () => {
    const validator = new SchemaValidator();
    const result = validator.validate(schema, { status: "todo" });
    expect(result.valid).toBe(false);
    expect(result.issues.some((issue) => issue.path === "title" && issue.keyword === "required")).toBe(true);
  });

  it("枚举、范围、长度、类型都会被检查", () => {
    const validator = new SchemaValidator();
    const result = validator.validate(schema, {
      title: "",
      status: "archived",
      priority: 9,
      tags: ["a", "b", "c", "d"],
      meta: { owner: 1 }
    });
    expect(result.valid).toBe(false);
    const keywords = result.issues.map((issue) => issue.keyword);
    expect(keywords).toContain("minLength");
    expect(keywords).toContain("enum");
    expect(keywords).toContain("maximum");
    expect(keywords).toContain("maxItems");
    expect(keywords).toContain("type");
  });

  it("额外字段在 additionalProperties=false 时被拒绝", () => {
    const validator = new SchemaValidator();
    const result = validator.validate(schema, { title: "a", status: "todo", extra: true });
    expect(result.valid).toBe(false);
    expect(result.issues.some((issue) => issue.path === "extra")).toBe(true);
  });

  it("默认不做类型强转，字符串数字不会被当作数字", () => {
    const validator = new SchemaValidator();
    const result = validator.validate(schema, { title: "a", status: "todo", priority: "3" });
    expect(result.valid).toBe(false);
    expect(result.issues.some((issue) => issue.path === "priority" && issue.keyword === "type")).toBe(true);
  });

  it("同一 schema 重复校验结果稳定（编译缓存）", () => {
    const validator = new SchemaValidator();
    const first = validator.validate(schema, { title: "a", status: "todo" });
    const second = validator.validate(schema, { title: "a", status: "todo" });
    expect(first).toEqual(second);
    expect(first.valid).toBe(true);
  });
});
