import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createStepClock, TaskManagerApp } from "@agent-app-kit/demo-task-manager";
import {
  buildReport,
  loadScenarios,
  ScenarioRunner,
  writeReports,
  type ReportEnvironment
} from "@agent-app-kit/reliability";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function gitCommit(): string | undefined {
  try {
    return execSync("git rev-parse --short HEAD", { cwd: root, stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim();
  } catch {
    return undefined;
  }
}

async function main(): Promise<void> {
  const scenarios = await loadScenarios(join(root, "scenarios"));
  const repetitions = Number(process.env.LAB_REPETITIONS ?? "1");
  if (!Number.isInteger(repetitions) || repetitions < 1) {
    throw new Error("LAB_REPETITIONS 必须是 >= 1 的整数");
  }

  const runner = new ScenarioRunner({
    appFactory: () => new TaskManagerApp({ clock: createStepClock() })
  });

  console.log(`加载场景 ${scenarios.length} 个，每个重复 ${repetitions} 次`);
  const run = await runner.runAll(scenarios, { repetitions });

  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version?: string };
  const environment: ReportEnvironment = {
    nodeVersion: process.version,
    platform: `${process.platform} ${process.arch}`,
    agentId: "scripted-agent",
    agentKind: "scripted",
    model: "none（固定脚本，不使用大模型）",
    labVersion: pkg.version ?? "0.0.0",
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    command: `pnpm lab${repetitions !== 1 ? ` (LAB_REPETITIONS=${repetitions})` : ""}`
  };
  const commit = gitCommit();
  if (commit) {
    environment.gitCommit = commit;
  }

  const report = buildReport({ run, environment });
  const { jsonPath, mdPath } = await writeReports(report, join(root, "reports"));

  for (const record of run.records) {
    const failed = record.assertionResults.filter((result) => !result.passed);
    const mark = record.passed ? "PASS" : "FAIL";
    console.log(
      `[${mark}] ${record.scenarioId}#${record.runIndex} 断言 ${record.assertionResults.length - failed.length}/${
        record.assertionResults.length
      } ${record.durationMs}ms`
    );
    for (const item of failed) {
      console.log(`        - ${item.message}`);
    }
  }

  console.log(`\n指标：`, {
    成功: `${report.metrics.fullySuccessfulRuns}/${report.metrics.totalRuns}`,
    成功率: report.metrics.successRate,
    最终状态正确率: report.metrics.finalStateCorrectRate,
    权限拦截率: report.metrics.permissionBlockRate,
    参数错误拦截率: report.metrics.invalidInputDetectionRate,
    平均耗时: report.metrics.avgDurationMs
  });
  console.log(`报告已写入：\n- ${jsonPath}\n- ${mdPath}`);

  if (report.failures.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error("实验运行失败：", error);
  process.exitCode = 1;
});
