# 路线图

## v0.1.0（当前版本，已完成）

验收清单（全部有对应实现与测试）：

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

### 未包含（见 README「当前限制」）

- [ ] 构建产物与 npm 发布
- [ ] MCP / WebMCP 适配器
- [ ] 真实大模型 Harness
- [ ] 第二个独立应用接入
- [ ] 四方对照实验
- [ ] 导出内容断言

## v0.2：可发布

- 引入 `tsc -b` 编译产物（`dist/`），`exports` 支持 `types` / `import` / `require`。
- 发布 `@agent-app-kit/core`、`@agent-app-kit/adapters`、`@agent-app-kit/reliability` 到 npm。
- 能力描述导出：`registry.list()` → OpenAPI / JSON 文件。
- 追踪持久化：文件 / SQLite 的 `TraceSink` 实现。
- 幂等仓库 TTL 与容量策略。

验收：`npm i` 后能在纯 JS 项目里 import 并跑通最短示例。

## v0.3：MCP 适配器

- 基于官方 MCP TypeScript SDK 实测后实现，把 `CapabilityDescriptor` 映射成 Tool。
- 输入输出转换层不改变业务语义（校验、权限、版本仍在 core）。
- 增加适配器契约测试。

验收：一个 MCP 客户端能列出并调用 Demo 能力，且错误码保持稳定。

## v0.4：浏览器侧验证

- WebMCP 当前 API 实测记录（写入 `docs/research.md`）。
- Playwright 对照组：用同一场景集跑 UI 自动化。
- 页见作为第二个接入对象：通过 CDP / 注入方式加载能力层。

验收：同一份场景 JSON 可以在至少两种接入方式上运行，断言一致。

## v0.5：真实 Agent

- 实现 `LlmAgentAdapter`（固定模型版本、温度、工具调用协议）。
- 场景增加"模糊任务描述"，观察模型选择能力与参数的正确率。
- 报告中区分「模型成功率」与「脚本代理成功率」，禁止混用。

验收：同一场景集在真实模型下重复 30 次，输出可复现的报告。

## v0.6：实验结论

- 执行 `docs/benchmark-methodology.md` 的四方对照。
- 给出 GO / RE-SCOPE / NO-GO 结论与证据。
- 若 RE-SCOPE：把项目收缩为纯可靠性测试框架，并保留实验结果。

## 长期不做

- 新的 Agent 模型、新的通信协议、Agent 编排平台。
- 企业级 RBAC / OAuth / 多租户 / 分布式调度。
- 执行 Agent 生成的任意代码。
- 通用数据库事务系统。
