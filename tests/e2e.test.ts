import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createSampleState, createStepClock, TaskManagerApp } from "@agent-app-kit/demo-task-manager";
import {
  buildReport,
  loadScenarios,
  renderMarkdown,
  ScenarioRunner,
  writeReports,
  STATE_ASSERTION_TYPES,
  type ReportEnvironment
} from "@agent-app-kit/reliability";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const scenarioDir = join(root, "scenarios");

function runnerWith(faults: "none" | "silent-drop-update" = "none"): ScenarioRunner {
  return new ScenarioRunner({
    appFactory: () => new TaskManagerApp({ clock: createStepClock(), faults })
  });
}

const environment: ReportEnvironment = {
  nodeVersion: process.version,
  platform: `${process.platform} ${process.arch}`,
  agentId: "scripted-agent",
  agentKind: "scripted",
  model: "none",
  labVersion: "0.1.0",
  startedAt: "2026-01-01T00:00:00.000Z",
  finishedAt: "2026-01-01T00:00:01.000Z",
  command: "vitest"
};

describe("端到端：场景 → 执行 → 独立验证", () => {
  it("8 个预设场景全部通过", async () => {
    const scenarios = await loadScenarios(scenarioDir);
    expect(scenarios).toHaveLength(8);

    const run = await runnerWith().runAll(scenarios);

    for (const record of run.records) {
      const failed = record.assertionResults.filter((result) => !result.passed);
      expect(failed.map((item) => item.message), `场景 ${record.scenarioId}`).toEqual([]);
    }
    expect(run.records).toHaveLength(8);
  });

  it("每个场景都包含状态类断言（避免只靠操作日志自我证明）", async () => {
    const scenarios = await loadScenarios(scenarioDir);
    for (const scenario of scenarios) {
      const stateAssertions = scenario.assertions.filter((assertion) => STATE_ASSERTION_TYPES.has(assertion.type));
      expect(stateAssertions.length, `场景 ${scenario.id} 缺少状态类断言`).toBeGreaterThan(0);
      expect(scenario.assertions.length, `场景 ${scenario.id} 断言过少`).toBeGreaterThanOrEqual(2);
    }
  });

  it("未定义的场景字段会被加载器拒绝", async () => {
    const directory = await mkdtemp(join(tmpdir(), "aak-scenarios-"));
    try {
      await writeFile(join(directory, "broken.json"), JSON.stringify({ id: "broken" }), "utf8");
      await expect(loadScenarios(directory)).rejects.toThrow(/场景定义不合法/);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("假成功反证：接口返回成功但数据没变，必须被判为失败", async () => {
    const scenarios = await loadScenarios(scenarioDir);
    const scenario = scenarios.find((item) => item.id === "basic-update");
    expect(scenario).toBeDefined();

    const record = await runnerWith("silent-drop-update").runScenario(scenario!);

    expect(record.agent.claimedSuccess).toBe(true);
    expect(record.trace.every((entry) => entry.status === "success")).toBe(true);
    expect(record.passed).toBe(false);

    const failed = record.assertionResults.filter((result) => !result.passed);
    expect(failed.some((item) => item.type === "equals")).toBe(true);
    expect(failed.some((item) => item.type === "versionChanged")).toBe(true);
    expect(record.finalState).toEqual(scenario!.initialState);
  });

  it("报告只使用真实数据，Token 不可用时为 null", async () => {
    const scenarios = await loadScenarios(scenarioDir);
    const run = await runnerWith().runAll(scenarios);
    const report = buildReport({ run, environment });

    expect(report.metrics.totalRuns).toBe(8);
    expect(report.metrics.successRate).toBe(1);
    expect(report.metrics.totalTokens).toBeNull();
    expect(report.metrics.tokensAvailable).toBe(false);
    expect(report.failures).toEqual([]);
    expect(report.limitations.length).toBeGreaterThan(0);

    const markdown = renderMarkdown(report);
    expect(markdown).toContain("固定脚本代理");
    expect(markdown).toContain("Token");
    expect(markdown).toContain("basic-update");
  });

  it("报告可以落盘为 JSON 与 Markdown", async () => {
    const scenarios = await loadScenarios(scenarioDir);
    const run = await runnerWith().runAll(scenarios.slice(0, 1));
    const report = buildReport({ run, environment });

    const directory = await mkdtemp(join(tmpdir(), "aak-report-"));
    try {
      const { jsonPath, mdPath } = await writeReports(report, directory);
      const parsed = JSON.parse(await readFile(jsonPath, "utf8")) as { title: string };
      const markdown = await readFile(mdPath, "utf8");
      expect(parsed.title).toContain("Agent App Kit");
      expect(markdown).toContain("## 2. 汇总指标");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("示例应用可以重置到任意初始状态", async () => {
    const app = new TaskManagerApp({ clock: createStepClock() });
    app.reset(createSampleState());
    const first = app.readState();
    app.reset({ version: 7, tasks: [] });
    expect(app.readState()).toEqual({ version: 7, tasks: [] });
    expect(first.tasks).toHaveLength(3);
  });
});
