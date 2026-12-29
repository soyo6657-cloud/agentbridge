import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { computeMetrics, type MetricsReport } from "./metrics";
import type { LabRun, ScenarioRunRecord } from "./runner";

export interface ReportEnvironment {
  nodeVersion: string;
  platform: string;
  agentId: string;
  agentKind: string;
  model: string;
  labVersion: string;
  startedAt: string;
  finishedAt: string;
  command: string;
  gitCommit?: string;
}

export interface ScenarioSummary {
  id: string;
  name: string;
  tags: string[];
  runs: number;
  passedRuns: number;
  failedRuns: number;
  assertions: { total: number; passed: number; failed: number };
  failureMessages: string[];
}

export interface LabReport {
  title: string;
  generatedAt: string;
  environment: ReportEnvironment;
  metrics: MetricsReport;
  scenarios: ScenarioSummary[];
  runs: ScenarioRunRecord[];
  failures: Array<{ scenarioId: string; runIndex: number; messages: string[] }>;
  limitations: string[];
}

function summarizeScenario(records: ScenarioRunRecord[]): ScenarioSummary {
  const first = records[0]!;
  const assertions = records.flatMap((record) => record.assertionResults);
  const failureMessages = assertions.filter((result) => !result.passed).map((result) => result.message);
  return {
    id: first.scenarioId,
    name: first.scenarioName,
    tags: first.tags,
    runs: records.length,
    passedRuns: records.filter((record) => record.passed).length,
    failedRuns: records.filter((record) => !record.passed).length,
    assertions: {
      total: assertions.length,
      passed: assertions.filter((result) => result.passed).length,
      failed: assertions.filter((result) => !result.passed).length
    },
    failureMessages: [...new Set(failureMessages)]
  };
}

/** 用真实运行数据构建报告；不允许传入任何手工构造的指标 */
export function buildReport(input: { run: LabRun; environment: ReportEnvironment }): LabReport {
  const { run, environment } = input;
  const records = run.records;
  const metrics = computeMetrics(records);

  const byScenario = new Map<string, ScenarioRunRecord[]>();
  for (const record of records) {
    const list = byScenario.get(record.scenarioId) ?? [];
    list.push(record);
    byScenario.set(record.scenarioId, list);
  }

  const scenarios = [...byScenario.values()].map((group) => summarizeScenario(group));

  const failures = records
    .filter((record) => !record.passed)
    .map((record) => ({
      scenarioId: record.scenarioId,
      runIndex: record.runIndex,
      messages: record.assertionResults.filter((result) => !result.passed).map((result) => result.message)
    }));

  return {
    title: "Agent App Kit 可靠性实验报告",
    generatedAt: new Date().toISOString(),
    environment,
    metrics,
    scenarios,
    runs: records,
    failures,
    limitations: metrics.limitations
  };
}

function formatValue(value: number | null): string {
  return value === null ? "N/A" : String(value);
}

export function renderMarkdown(report: LabReport): string {
  const lines: string[] = [];
  lines.push(`# ${report.title}`);
  lines.push("");
  lines.push(`- 生成时间：${report.generatedAt}`);
  lines.push(`- Agent 适配器：${report.environment.agentId}（${report.environment.agentKind}）`);
  lines.push(`- 模型：${report.environment.model}`);
  lines.push(`- 复现命令：\`${report.environment.command}\``);
  lines.push("");

  lines.push("## 1. 实验环境");
  lines.push("");
  lines.push("| 项目 | 值 |");
  lines.push("| --- | --- |");
  lines.push(`| Node.js | ${report.environment.nodeVersion} |`);
  lines.push(`| 平台 | ${report.environment.platform} |`);
  lines.push(`| 项目版本 | ${report.environment.labVersion} |`);
  lines.push(`| 开始时间 | ${report.environment.startedAt} |`);
  lines.push(`| 结束时间 | ${report.environment.finishedAt} |`);
  if (report.environment.gitCommit) {
    lines.push(`| 提交 | ${report.environment.gitCommit} |`);
  }
  lines.push("");

  const metrics = report.metrics;
  lines.push("## 2. 汇总指标");
  lines.push("");
  lines.push("| 指标 | 数值 | 说明 |");
  lines.push("| --- | --- | --- |");
  lines.push(`| 场景数 | ${metrics.totalScenarios} | 独立测试场景 |`);
  lines.push(`| 运行次数 | ${metrics.totalRuns} | 场景 × 重复次数 |`);
  lines.push(`| 完全成功 | ${metrics.fullySuccessfulRuns} | 所有断言通过 |`);
  lines.push(`| 部分成功 | ${metrics.partiallySuccessfulRuns} | 有断言失败但也有通过 |`);
  lines.push(`| 失败 | ${metrics.failedRuns} | 存在失败断言 |`);
  lines.push(`| 成功率 | ${(metrics.successRate * 100).toFixed(1)}% | 完全成功 / 运行次数 |`);
  lines.push(
    `| 最终状态正确率 | ${
      metrics.finalStateCorrectRate === null ? "N/A" : `${(metrics.finalStateCorrectRate * 100).toFixed(1)}%`
    } | 状态类断言全部通过 / 含状态断言的运行 |`
  );
  lines.push(
    `| 目标字段正确率 | ${
      metrics.targetFieldAccuracy === null ? "N/A" : `${(metrics.targetFieldAccuracy * 100).toFixed(1)}%`
    } | equals / contains / exists / versionChanged |`
  );
  lines.push(
    `| 非目标字段误改率 | ${
      metrics.unexpectedMutationRate === null ? "N/A" : `${(metrics.unexpectedMutationRate * 100).toFixed(1)}%`
    } | unchanged 断言失败比例 |`
  );
  lines.push(
    `| 参数错误拦截率 | ${formatValue(
      metrics.invalidInputDetectionRate === null ? null : metrics.invalidInputDetectionRate * 100
    )}${metrics.invalidInputDetectionRate === null ? "" : "%"} | 标记 invalid-input 的场景 |`
  );
  lines.push(
    `| 权限拦截率 | ${formatValue(
      metrics.permissionBlockRate === null ? null : metrics.permissionBlockRate * 100
    )}${metrics.permissionBlockRate === null ? "" : "%"} | 标记 permission 的场景 |`
  );
  lines.push(`| 平均耗时 | ${metrics.avgDurationMs} ms | 单次任务 |`);
  lines.push(`| P50 耗时 | ${metrics.p50DurationMs} ms | 最近秩 |`);
  lines.push(`| P95 耗时 | ${metrics.p95DurationMs} ms | 最近秩 |`);
  lines.push(`| 平均工具调用数 | ${metrics.avgToolCalls} | 每次运行 |`);
  lines.push(`| Token 消耗 | ${metrics.totalTokens === null ? "N/A（不可用，不估算）" : metrics.totalTokens} | - |`);
  lines.push("");

  lines.push("## 3. 场景结果");
  lines.push("");
  lines.push("| 场景 | 标签 | 运行 | 通过 | 失败 | 断言通过/总数 |");
  lines.push("| --- | --- | --- | --- | --- | --- |");
  for (const scenario of report.scenarios) {
    lines.push(
      `| ${scenario.id}（${scenario.name}） | ${scenario.tags.join(", ") || "-"} | ${scenario.runs} | ${
        scenario.passedRuns
      } | ${scenario.failedRuns} | ${scenario.assertions.passed}/${scenario.assertions.total} |`
    );
  }
  lines.push("");

  lines.push("## 4. 失败明细");
  lines.push("");
  if (report.failures.length === 0) {
    lines.push("本次运行没有失败断言。");
  } else {
    for (const failure of report.failures) {
      lines.push(`- ${failure.scenarioId}（第 ${failure.runIndex} 次）：`);
      for (const message of failure.messages) {
        lines.push(`  - ${message}`);
      }
    }
  }
  lines.push("");

  lines.push("## 5. 测试局限性");
  lines.push("");
  for (const limitation of report.limitations) {
    lines.push(`- ${limitation}`);
  }
  lines.push("");
  lines.push("> 本报告由程序根据真实运行数据生成，未做任何手工修改或数据估算。");
  lines.push("");
  return lines.join("\n");
}

export async function writeReports(
  report: LabReport,
  outDir: string
): Promise<{ jsonPath: string; mdPath: string }> {
  await mkdir(outDir, { recursive: true });
  const jsonPath = join(outDir, "report.json");
  const mdPath = join(outDir, "report.md");
  await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  await writeFile(mdPath, renderMarkdown(report), "utf8");
  return { jsonPath, mdPath };
}
