import Ajv from "ajv";
import type { ValidationIssue, ValidationResult } from "./types";

interface AjvLikeError {
  instancePath?: string;
  message?: string;
  keyword?: string;
  params?: Record<string, unknown>;
}

type CompiledSchema = ((data: unknown) => boolean) & {
  errors?: null | AjvLikeError[];
};

function toPath(error: AjvLikeError): string {
  const instancePath = error.instancePath ?? "";
  const base = instancePath
    .split("/")
    .filter((segment) => segment.length > 0)
    .join(".");
  const missing = typeof error.params?.missingProperty === "string" ? error.params.missingProperty : undefined;
  const additional = typeof error.params?.additionalProperty === "string" ? error.params.additionalProperty : undefined;
  const suffix = missing ?? additional;
  if (!suffix) {
    return base.length > 0 ? base : "(root)";
  }
  return base.length > 0 ? `${base}.${suffix}` : suffix;
}

/**
 * JSON Schema 校验器（基于 Ajv）。
 *
 * 全项目只使用这一套校验机制，避免同一模块混用多种校验导致行为不一致。
 * 编译后的 schema 会缓存，重复调用不会重复编译。
 */
export class SchemaValidator {
  private readonly ajv: Ajv;
  private readonly cache = new WeakMap<object, CompiledSchema>();

  constructor(options: { coerceTypes?: boolean } = {}) {
    this.ajv = new Ajv({
      allErrors: true,
      strict: false,
      coerceTypes: options.coerceTypes ?? false,
      allowUnionTypes: true
    });
  }

  validate(schema: Record<string, unknown>, data: unknown): ValidationResult {
    const validate = this.compile(schema);
    const valid = validate(data);
    if (valid) {
      return { valid: true, issues: [] };
    }
    const errors = validate.errors ?? [];
    const issues: ValidationIssue[] = errors.map((error) => ({
      path: toPath(error),
      message: error.message ?? "未知校验错误",
      keyword: error.keyword ?? "unknown"
    }));
    return { valid: false, issues };
  }

  private compile(schema: Record<string, unknown>): CompiledSchema {
    const cached = this.cache.get(schema);
    if (cached) {
      return cached;
    }
    const compiled = this.ajv.compile(schema) as unknown as CompiledSchema;
    this.cache.set(schema, compiled);
    return compiled;
  }
}
