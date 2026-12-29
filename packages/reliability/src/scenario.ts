import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { CapabilityPermission } from "@agent-app-kit/core";
import type { AssertionDefinition } from "./assertion";

/** 单步调用的上下文覆盖；权限仍由可信配置提供，不来自 Agent 输入 */
export interface AgentStepContext {
  actor?: string;
  permissions?: CapabilityPermission[];
  destructiveConfirmed?: boolean;
  requestId?: string;
  idempotencyKey?: string;
  expectedStateVersion?: number | string;
}

export interface AgentStep {
  capability: string;
  input?: unknown;
  context?: AgentStepContext;
  /** 该步骤预期失败（用于非法参数、权限拒绝、状态冲突等场景） */
  expectFailure?: boolean;
  label?: string;
}

export interface AgentScript {
  kind: "scripted";
  steps: AgentStep[];
  /** 覆盖 Agent 自述结果；默认按步骤结果推断 */
  claimSuccess?: boolean;
}

export interface TestScenario {
  id: string;
  name: string;
  description: string;
  /** 被测应用标识，例如 "task-manager" */
  app: string;
  initialState: unknown;
  task: string;
  agentScript: AgentScript;
  assertions: AssertionDefinition[];
  tags?: string[];
  /** 该场景默认重复次数（正式实验应为 30） */
  repetitions?: number;
}

const ASSERTION_TYPES = new Set([
  "equals",
  "exists",
  "notExists",
  "unchanged",
  "contains",
  "operationCount",
  "permissionDenied",
  "versionChanged"
]);

function isNonEmptyString(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/** 校验场景定义；返回错误列表，空数组表示通过 */
export function validateScenario(raw: unknown): string[] {
  const errors: string[] = [];
  if (!raw || typeof raw !== "object") {
    return ["场景必须是 JSON 对象"];
  }
  const scenario = raw as Partial<TestScenario>;

  for (const field of ["id", "name", "description", "task", "app"] as const) {
    if (!isNonEmptyString(scenario[field])) {
      errors.push(`字段 ${field} 必须是非空字符串`);
    }
  }
  if (scenario.initialState === undefined) {
    errors.push("缺少 initialState");
  }
  if (!scenario.agentScript || typeof scenario.agentScript !== "object") {
    errors.push("缺少 agentScript");
  } else {
    if (scenario.agentScript.kind !== "scripted") {
      errors.push('目前只支持 agentScript.kind = "scripted"');
    }
    if (!Array.isArray(scenario.agentScript.steps) || scenario.agentScript.steps.length === 0) {
      errors.push("agentScript.steps 必须是非空数组");
    } else {
      scenario.agentScript.steps.forEach((step, index) => {
        if (!isNonEmptyString(step.capability)) {
          errors.push(`agentScript.steps[${index}].capability 必须是非空字符串`);
        }
      });
    }
  }
  if (!Array.isArray(scenario.assertions) || scenario.assertions.length === 0) {
    errors.push("assertions 必须是非空数组");
  } else {
    scenario.assertions.forEach((assertion, index) => {
      if (!assertion || typeof assertion !== "object" || !ASSERTION_TYPES.has((assertion as { type?: string }).type ?? "")) {
        errors.push(`assertions[${index}].type 不受支持`);
      }
    });
  }
  return errors;
}

/** 从目录加载全部 *.json 场景；任一场景不合法都直接抛错，避免带病运行 */
export async function loadScenarios(directory: string): Promise<TestScenario[]> {
  const files = (await readdir(directory)).filter((file) => file.endsWith(".json")).sort();
  if (files.length === 0) {
    throw new Error(`场景目录为空：${directory}`);
  }
  const scenarios: TestScenario[] = [];
  for (const file of files) {
    const content = await readFile(join(directory, file), "utf8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch (error) {
      throw new Error(`${file} 不是合法 JSON：${(error as Error).message}`);
    }
    const errors = validateScenario(parsed);
    if (errors.length > 0) {
      throw new Error(`${file} 场景定义不合法：\n- ${errors.join("\n- ")}`);
    }
    scenarios.push(parsed as TestScenario);
  }
  return scenarios;
}
