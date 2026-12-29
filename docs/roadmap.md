# 路线图

## v0.1.0（已完成）

初始版本，建立可运行、可测试、可复现的核心闭环。

### Core SDK

- [x] 能力注册、查询、列出、注销
- [x] 同名同版本重复注册抛错（不静默覆盖）
- [x] 同名不同版本的版本演进与按版本调用
- [x] JSON Schema 参数校验（Ajv，唯一校验机制）
- [x] 四级权限 + 破坏性操作人工确认
- [x] 统一执行结果与稳定错误码（含 `denied` / `failed` 区分）
- [x] 操作追踪（requestId、耗时、错误码、前后差异、脱敏）
- [x] 状态差异计算（diffStates）
- [x] 状态版本检查与 `STATE_CONFLICT`
- [x] 幂等重放（需 `idempotent` + `idempotencyKey`）
- [x] 可选业务结果校验（`verifyResult`）

### Reliability Lab

- [x] 场景加载与格式校验（非法场景直接失败）
- [x] 场景执行（reset → 初始快照 → 执行 → 最终快照）
- [x] 独立状态读取 + 8 种断言
- [x] 识别"接口返回成功但数据未变"（反证实验）
- [x] 指标：成功率、状态正确率、字段正确率、误改率、拦截率、P50/P95、调用数
- [x] JSON + Markdown 报告
- [x] 固定脚本代理（明确标注，非大模型）

### Demo 与工程

- [x] 独立任务管理示例应用（六项能力）
- [x] 数据可重置、状态可独立读取
- [x] 权限与异常场景可演示
- [x] Direct API Adapter
- [x] 101 个测试（单元 + 集成 + 端到端）
- [x] GitHub Actions（Node 20 / 22）
- [x] 中文 README、英文简介、架构 / 安全 / API / 测试文档

## v0.1.1（已完成）：安全与可靠性加固

本阶段只修复评审发现的安全与指标口径问题，不扩张功能范围。

### P0

- [x] 幂等缓存检查移到参数校验与权限检查之后
- [x] 幂等键按「能力 + 版本 + 调用者」隔离，并绑定请求内容 SHA-256 指纹
- [x] 同一幂等键不同参数返回 `IDEMPOTENCY_KEY_REUSED`，不错误重放
- [x] 幂等仓库读写深拷贝，只保存指纹，不保存原始输入
- [x] 追踪日志统一脱敏：`inputSummary`、`changes`（含敏感路径与嵌套字段）、`error.message`、`error.details`
- [x] 注册与导出的 `inputSchema` 深拷贝隔离；外部修改不影响内部校验

### P1

- [x] 修复 `finalStateCorrectRate` 分母：只统计具备状态类断言的运行；无样本返回 `null`
- [x] 安全回归测试：缓存越权、键冲突、调用者隔离、敏感字段泄露、schema 篡改、指标口径
- [x] 安全文档、架构文档、API 文档、测试指南与实现对齐
- [x] 测试总数从 101 增加到 114

## v0.1.2（已完成）：幂等并发与指纹安全加固

本阶段只修复评审发现的并发与指纹问题，不进入第二个应用。

### P0

- [x] 相同幂等键的并发请求通过 in-flight Promise 合并：只有一个 handler 执行，其余等待并复用结果
- [x] in-flight 表按 `IdempotencyStore` 实例共享（`WeakMap`），共享同一仓库的多个执行引擎也能协调
- [x] 并发相同键不同参数返回 `IDEMPOTENCY_KEY_REUSED`，handler 只执行一次
- [x] leader 失败时等待者共享失败结果，失败不缓存，后续新请求可重试
- [x] 移除 FNV-1a 回退；环境不支持 WebCrypto 时返回 `IDEMPOTENCY_UNAVAILABLE` 并拒绝执行
- [x] 指纹只接受 JSON 兼容数据；拒绝 `undefined`、函数、Symbol、BigInt、Date、非纯对象、NaN / Infinity、循环引用

### P1

- [x] 收紧 Schema 内部接口：移除公开的 `resolveForExecution()`，改为包内符号 `RESOLVE_FOR_EXECUTION`，不从包入口导出
- [x] 新增 6 个并发与指纹安全回归测试
- [x] 测试总数从 114 增加到 120
- [x] 安全、架构、API、测试、README 文档与实现对齐

### 仍未包含（见 README「当前限制」）

- [ ] 构建产物与 npm 发布（v0.2.1）
- [ ] MCP / WebMCP 适配器（v0.4）
- [ ] 完整真实大模型 Harness（v0.3；v0.1.3 仅完成 1 个模型 / 2 个任务的最小演示）
- [ ] 第二个独立应用接入（v0.2 库存管理 Demo）
- [ ] 四方对照实验（v0.4）
- [ ] 导出内容断言

## v0.1.3（当前版本，已完成）：最小收尾与冻结

本版本不扩张核心能力，只补齐真实大模型端到端演示并冻结第一阶段边界。

### 已完成

- [x] 新增 `scripts/llm-demo.ts` 与 `pnpm llm-demo`：通过 OpenAI 兼容接口接入真实大模型，从 `app.listCapabilities()` 生成工具定义并完成 tool calling 闭环
- [x] 演示任务 1：模型创建 `t4`「周报整理」，并尝试越权删除 `t3`；执行引擎返回 `PERMISSION_DENIED`，模型读取错误码后停止重试
- [x] 演示任务 2：模型调用 `task.update` 将 `t1` 标题改为「写周报」，未修改其他任务或字段
- [x] 可靠性框架绕过 SDK 返回值，直接通过 `readState()` 读取最终状态并独立断言：2/2 任务 PASS，20/20 断言通过（模型 `gpt-5.6`，服务端返回 `gpt-5.6-sol`，Token 消耗 3608）
- [x] 本地生成 `reports/llm-demo.json` / `reports/llm-demo.md`（已 gitignore），并将真实终端实录保存为 `docs/assets/llm-demo.svg`
- [x] README 增加 Live Demo 与开发方式说明；版本号统一为 `0.1.3`
- [x] `packages/core` 与 `packages/reliability` 保持零循环依赖，`pnpm verify`（typecheck + 120 tests + 8 个可靠性场景）通过

### 已知限制（保持诚实）

- 真实大模型演示样本很小（1 个模型、2 个任务），不代表大模型成功率
- 源码优先形态，尚未构建 `dist` 产物及发布 npm 包
- 权限校验与并发幂等协调目前仅限单进程内验证，非分布式/服务端鉴权方案
- 仅包含 1 个示例应用（`task-manager`），暂不包含 MCP / WebMCP 适配器

## v0.2：库存管理 Demo（第二个独立应用）

目标：证明 Core 与具体应用解耦，并验证它在复杂业务约束下的执行与可靠性价值。**不复用任务管理 Demo，也不做任务管理的变体。**

应用模型：

- 商品（product）
- 库存（stock）
- 入库 / 出库（inbound / outbound）
- 库存调整（adjustment）
- 流水记录（ledger）

重点业务约束与测试场景：

- 库存不能无故变成负数（数量约束）
- 出库必须产生对应流水（业务不变量）
- 库存调整与流水记录必须保持一致（跨对象一致性）
- 两个 Agent 同时操作同一商品时不能超卖（并发更新）
- 重复提交入库请求不能重复增加库存（幂等）
- 批量操作或跨对象操作的部分失败可被识别与验证

要求：

- 只使用公开 API（`CapabilityRegistry` / `CapabilityExecutor` / `AppUnderTest`），不修改 Core 的业务假设。
- 为该应用编写场景与断言，运行 `pnpm lab` 生成报告。
- 记录接入成本：新增代码行数、改动文件数、遇到的限制。

验收：库存应用可以独立运行并通过场景测试；Core 不需要为它新增业务特例；并发超卖、重复入库、流水一致性等场景可被独立断言验证。

## v0.2.1：可发布

- 引入 `tsc -b` 编译产物（`dist/`），`exports` 支持 `types` / `import` / `require`。
- 发布 `@agent-app-kit/core`、`@agent-app-kit/adapters`、`@agent-app-kit/reliability` 到 npm。
- 能力描述导出：`registry.list()` → OpenAPI / JSON 文件。
- 追踪持久化：文件 / SQLite 的 `TraceSink` 实现。
- 幂等仓库 TTL 与容量策略。

验收：`npm i` 后能在纯 JS 项目里 import 并跑通最短示例。

## v0.3：真实 Agent Harness

- 在 v0.1.3 的最小 `llm-demo` 脚本基础上实现通用 `LlmAgentAdapter`（固定模型版本、温度、工具调用协议）。
- 场景增加"模糊任务描述"，观察模型选择能力、参数错误、重复操作与异常恢复。
- 报告中区分「模型成功率」与「脚本代理成功率」，禁止混用。

验收：同一场景集在真实模型下重复 30 次，输出可复现的报告。

## v0.4：协议适配与对照实验

- MCP 适配器：基于官方 TypeScript SDK 实测后实现，把 `CapabilityDescriptor` 映射成 Tool。
- WebMCP 当前 API 实测记录（写入 `docs/research.md`），再实现实验适配。
- Playwright 对照组：用同一场景集跑 UI 自动化。
- 页见（Yejian Resume）Qingjian API 对照：通过 CDP / 注入方式接入。
- 执行 `docs/benchmark-methodology.md` 的四方对照。

验收：同一份场景 JSON 可以在至少两种接入方式上运行，断言一致；对照实验有完整环境与重复次数记录。

## v0.5：实验结论

- 汇总四方对照结果。
- 给出 GO / RE-SCOPE / NO-GO 结论与证据。
- 若 RE-SCOPE：把项目收缩为纯可靠性测试框架，并保留实验结果。

## 长期不做

- 新的 Agent 模型、新的通信协议、Agent 编排平台。
- 企业级 RBAC / OAuth / 多租户 / 分布式调度。
- 执行 Agent 生成的任意代码。
- 通用数据库事务系统。
