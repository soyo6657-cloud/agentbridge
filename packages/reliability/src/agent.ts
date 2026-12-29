import type { ExecutionContext, ExecutionStatus } from "@agent-app-kit/core";
import type { AppUnderTest } from "./app";
import type { AgentScript, AgentStep } from "./scenario";

/** 单次工具调用的记录（由框架收集，不依赖 Agent 自述） */
export interface ToolCallRecord {
  index: number;
  capability: string;
  input: unknown;
  status: ExecutionStatus;
  success: boolean;
  errorCode?: string;
  durationMs: number;
}

export interface AgentRunResult {
  agentId: string;
  kind: "scripted" | "llm" | "browser";
  /** Agent 自述是否完成任务；仅作参考，不作为判定依据 */
  claimedSuccess: boolean;
  toolCalls: ToolCallRecord[];
  finalMessage?: string;
  tokens?: number | null;
  error?: string;
}

export interface AgentRunInput {
  task: string;
  scenarioId: string;
  app: AppUnderTest;
  /** 由框架提供上下文：权限、requestId、幂等键都来自场景与可信配置 */
  contextFor: (step: AgentStep, index: number) => ExecutionContext;
}

export interface AgentAdapter {
  readonly id: string;
  readonly kind: AgentRunResult["kind"];
  run(input: AgentRunInput): Promise<AgentRunResult>;
}

/**
 * 固定脚本代理：按场景声明的步骤顺序调用能力。
 *
 * 明确声明：它不是大模型，只用于验证能力层与验证框架本身。
 * 报告中不得把它的结果描述成"大模型 Agent 成功率"。
 */
export class ScriptedAgentAdapter implements AgentAdapter {
  readonly id = "scripted-agent";
  readonly kind = "scripted" as const;
  private readonly script: AgentScript;

  constructor(script: AgentScript) {
    this.script = script;
  }

  async run(input: AgentRunInput): Promise<AgentRunResult> {
    const toolCalls: ToolCallRecord[] = [];
    let ok = true;

    for (let index = 0; index < this.script.steps.length; index += 1) {
      const step = this.script.steps[index]!;
      const context = input.contextFor(step, index);
      const result = await input.app.invoke(step.capability, step.input ?? {}, context);
      toolCalls.push({
        index,
        capability: step.capability,
        input: step.input,
        status: result.status,
        success: result.success,
        errorCode: result.error?.code,
        durationMs: result.durationMs
      });
      const expectedFailure = step.expectFailure === true;
      if (expectedFailure ? result.success : !result.success) {
        ok = false;
      }
    }

    const claimedSuccess = this.script.claimSuccess ?? ok;
    const result: AgentRunResult = {
      agentId: this.id,
      kind: "scripted",
      claimedSuccess,
      toolCalls,
      tokens: null
    };
    if (!ok) {
      result.finalMessage = "脚本中至少一步的执行结果与预期不符";
    }
    return result;
  }
}
