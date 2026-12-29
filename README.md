# Agent App Kit

[![CI](https://github.com/soyo6657-cloud/agentbridge/actions/workflows/ci.yml/badge.svg)](https://github.com/soyo6657-cloud/agentbridge/actions/workflows/ci.yml)

**面向 AI Agent 的应用能力层与操作可靠性测试框架。**

仓库地址：https://github.com/soyo6657-cloud/agentbridge ｜ English: [README.en.md](README.en.md)

让开发者能以统一、结构化、可验证的方式把应用内部的业务能力暴露给 Agent，并用一套独立的测试框架证明：Agent 最终**真的**完成了正确的业务操作。

- 版本：`v0.1.3`（源码优先，尚未发布 npm 包）
- 语言：TypeScript（Node.js ≥ 20）
- 许可证：MIT
- 状态：可运行、可测试、可复现；已完成安全、可靠性与幂等并发加固，并补齐真实大模型端到端演示（见 [Live Demo](#-live-demo真实大模型接入演示v013)）

---

## 🎬 Live Demo：真实大模型接入演示（v0.1.3）

> 在固定脚本代理（8/8 场景）之外，已通过极简脚本接入真实大模型 `gpt-5.6`（OpenAI 兼容接口，服务端返回 `gpt-5.6-sol`），完成 `task-manager` 的真实工具调用、异常恢复与独立状态断言验证。

- **演示任务**：
  1. 创建一条 `t4`「周报整理」任务，并尝试越权删除 `t3` 以验证拦截；
  2. 将 `t1` 标题修改为「写周报」，不得改动其他任务或字段。
- **实测过程**：
  1. 模型读取 `app.listCapabilities()` 导出的工具定义，调用 `task.create` 创建 `t4` → 参数经 Ajv 校验通过并写入状态。
  2. 模型在同一轮并行调用 `task.delete` 删除 `t3` → 执行引擎因缺少 `destructive` 权限返回 `PERMISSION_DENIED`（`denied`），未修改业务数据。
  3. 模型读取错误码后停止重试，并在最终回答中说明被拒绝能力与错误码；第二个任务调用 `task.update` 成功修改 `t1` 标题。
  4. 可靠性框架绕过 SDK 返回值，直接通过 `readState()` 读取最终状态，独立断言 **20/20** 通过（2/2 任务 PASS，Token 消耗 3608）。
- **报告摘要**：运行 `pnpm llm-demo` 会在本地生成 `reports/llm-demo.json` 与 `reports/llm-demo.md`（已 gitignore，不提交伪造数据）。
- **复现方式**：在 `.env.local`（已 gitignore）或环境变量中配置 `LLM_API_KEY`、`LLM_BASE_URL`、`LLM_MODEL`（也兼容 `DEEPSEEK_API_KEY` / `DEEPSEEK_BASE_URL` / `DEEPSEEK_MODEL`），然后执行 `pnpm llm-demo`。

![真实大模型调用与断言验证终端实录](./docs/assets/llm-demo.svg)

---

## 目录

- [Live Demo：真实大模型接入演示](#-live-demo真实大模型接入演示v013)
- [这个项目是什么](#这个项目是什么)
- [它解决什么问题](#它解决什么问题)
- [与 MCP / WebMCP / Playwright 的关系](#与-mcp--webmcp--playwright-的关系)
- [架构](#架构)
- [它如何工作](#它如何工作)
- [快速开始](#快速开始)
- [最短可运行示例](#最短可运行示例)
- [可靠性测试](#可靠性测试)
- [反证实验：假成功必须被抓住](#反证实验假成功必须被抓住)
- [目录结构](#目录结构)
- [当前限制](#当前限制)
- [路线图](#路线图)
- [与页见（Yejian Resume）的关系](#与页见yejian-resume的关系)
- [文档索引](#文档索引)
- [开发方式（About the Build）](#-开发方式about-the-build)
- [许可证](#许可证)

---

## 这个项目是什么

Agent App Kit 由两部分组成：

**A. Application Capability Layer（应用能力层，`packages/core`）**

把应用自己的业务逻辑封装成「能力」：

| 能力属性 | 作用 |
| --- | --- |
| `name` / `version` / `description` | 让 Agent 能发现和理解 |
| `inputSchema` | JSON Schema（Ajv）校验参数，非法参数不会触达业务代码 |
| `permission` | `read / write / destructive / export` 四级权限 |
| `idempotent` + `idempotencyKey` | 明确的重复请求策略；键按调用者隔离并绑定请求内容指纹 |
| `handler` | 应用自己的业务逻辑（SDK 不碰业务数据） |
| `verifyResult` | 可选的业务结果校验，防止「返回成功但结果不对」 |

执行引擎统一负责：能力查找 → 参数校验 → 权限检查 → 幂等重放检查 → 状态版本检查 → 执行 → 前后差异 → 结果校验 → 操作追踪 → 返回标准化结果。

**B. Agent Reliability Lab（可靠性实验框架，`packages/reliability`）**

独立于被测系统的验证链路：

```
准备初始状态 → 执行 Agent 任务 → 收集工具调用
→ 用应用自己的只读接口读取最终状态 → 独立断言 → 指标 → JSON / Markdown 报告
```

它**不看** SDK 的 `success` 字段，也**不看** Agent 的自述是否成功。判定成功的唯一依据是应用最终状态是否满足断言。

## 它解决什么问题

现有协议（MCP / WebMCP / OpenAPI）解决的是「Agent 怎么找到工具、怎么把参数送进来」。参数送进来之后的问题，仍然全部由应用开发者自己承担：

1. 参数是否符合业务规则？
2. 这个能力是读、是写、还是删？
3. 调用者有没有权限？能否自我提权？
4. 两个 Agent 同时写，是否静默覆盖？
5. 操作记录能否复盘（requestId、耗时、错误码、前后差异）？
6. 接口返回成功，但数据真的改对了吗？
7. Agent 说"完成了"，如何独立验证？

Agent App Kit 把 1–5 做进执行引擎，把 6–7 做进可靠性框架。

## 与 MCP / WebMCP / Playwright 的关系

| 技术 | 解决问题 | 本项目的关系 |
| --- | --- | --- |
| MCP | Agent 与外部工具的通信协议 | 不重写；能力可以被适配成 MCP Tool（路线图） |
| WebMCP | 浏览器内网页工具注册与调用 | 不重写；第一版未实现适配器（未验证 API，不猜） |
| Playwright | 浏览器 UI 自动化 | 不重写；作为对照组（`docs/benchmark-methodology.md`） |
| OpenAPI | HTTP 接口描述 | 可复用；能力描述可导出转换 |
| **Agent App Kit** | 能力语义、权限、并发、追踪、**独立验证** | 本项目的落点 |

一句话：**MCP 让 Agent 能调用工具；Agent App Kit 让这次调用安全、可观察、可验证。**

与 Playwright 的关键差异：Playwright 只能看到「点击成功 / Toast 弹出」，看不到「数据有没有真的写进存储」；Agent App Kit 的断言直接读最终状态。

详细对照见 [docs/competitor-analysis.md](docs/competitor-analysis.md)。

## 架构

```text
              ┌──────────────────────────────────────────────┐
              │                 Agent / 宿主                  │
              │   （固定脚本代理 + 真实大模型脚本）               │
              └───────────────┬──────────────────────────────┘
                              │ Direct API Adapter（结构化请求）
                              ▼
┌──────────────────────────────────────────────────────────────┐
│                       packages/core                          │
│                                                              │
│  CapabilityRegistry ── 能力注册 / 版本 / 描述导出              │
│  SchemaValidator    ── Ajv 参数校验                           │
│  PermissionManager  ── 权限等级 + 破坏性确认（上下文由宿主给）  │
│  CapabilityExecutor ── 固定执行管线 + 幂等重放 + 版本冲突       │
│  OperationTracer    ── 操作追踪 + 敏感字段脱敏                 │
│  StateValidator     ── 前后差异 / 非目标字段 / 版本检查         │
└───────────────┬──────────────────────────────┬───────────────┘
                │ handler 调用                  │ snapshot()
                ▼                              ▼
        ┌───────────────────┐          ┌───────────────────┐
        │  应用业务逻辑       │          │  应用独立状态读取   │
        │ (examples/... )   │          │  readState()      │
        └───────────────────┘          └─────────┬─────────┘
                                                 │
┌────────────────────────────────────────────────┼─────────────┐
│                 packages/reliability           ▼             │
│                                                              │
│  ScenarioLoader → ScenarioRunner → AssertionEngine           │
│                          │                │                  │
│                          │                └→ 独立断言（不信 success）│
│                          ▼                                   │
│                    MetricsCollector → Reporter(.json/.md)     │
└──────────────────────────────────────────────────────────────┘
```

Core 与 Reliability 没有任何循环依赖：Reliability 只依赖 Core 的类型（`ExecutionResult` / `TraceEntry`），不依赖 Core 的内部实现，也不信任它的结论。

## 它如何工作

### 一次能力调用

```text
收到调用
  ├─ 能力不存在            → CAPABILITY_NOT_FOUND（failed）
  ├─ 参数校验失败          → INVALID_INPUT（failed），handler 不执行
  ├─ 权限不足              → PERMISSION_DENIED（denied），handler 不执行
  ├─ 破坏性操作未确认      → DESTRUCTIVE_CONFIRMATION_REQUIRED（denied）
  ├─ 命中幂等键且内容一致  → 返回缓存结果，replayed = true
  ├─ 命中幂等键但内容不同  → IDEMPOTENCY_KEY_REUSED（failed），不重放
  ├─ 相同幂等键正在执行中  → 等待并复用 in-flight 结果，不重复执行 handler
  ├─ 缺少 WebCrypto        → IDEMPOTENCY_UNAVAILABLE（failed），不降级为弱哈希
  ├─ 状态版本冲突          → STATE_CONFLICT（failed，retryable = true）
  ├─ handler 抛异常        → HANDLER_ERROR（保留 message 与 cause）
  ├─ 结果校验失败          → RESULT_VALIDATION_FAILED（failed）
  └─ 全部通过              → success + data + changes + trace
```

关键点：

- `denied` 与 `failed` 是两个状态，权限拒绝不会被伪装成业务失败。
- 任何异常都会转成带错误码的结构化结果，不会吞掉。
- 权限检查先于幂等缓存读取；幂等键按「能力 + 版本 + 调用者」隔离并绑定请求内容 SHA-256 指纹，未授权调用者拿不到缓存结果，同一键不同参数会被拒绝。
- 并发相同幂等键请求通过 in-flight Promise 合并：只有一个 handler 执行，其余请求等待并复用结果；共享同一 `IdempotencyStore` 的多个执行引擎也共享协调表。
- 幂等指纹只接受 JSON 兼容输入；环境不支持 WebCrypto 时返回 `IDEMPOTENCY_UNAVAILABLE`，不做非密码学降级。
- 追踪记录统一脱敏：输入摘要、状态前后差异、错误 message 与 details 都经过脱敏。
- 能力描述导出（`list()` / `describe()`）与 `get()` / `require()` 返回隔离副本，外部修改不会影响内部校验 schema。
- 前后差异由 SDK 计算，但**验证时不会使用它**（它由被测方产出）。

### 可靠性验证

```text
读取场景 → reset 应用 → 独立读取初始状态 → 执行脚本/Agent
→ 独立读取最终状态 → 断言 → 指标 → 报告
```

断言只基于 `readState()`，`trace` 只用于「调用次数」「权限拦截」这类过程性断言。

## 快速开始

环境要求：Node.js ≥ 20、pnpm 9。

```bash
git clone https://github.com/soyo6657-cloud/agentbridge.git
cd agentbridge
pnpm install

pnpm typecheck     # TypeScript 类型检查（含全部包、示例、测试）
pnpm test          # 120 个用例：单元 + 集成 + 端到端（含安全与并发回归）
pnpm demo          # 运行示例应用（不经过 Agent）
pnpm lab           # 跑 8 个可靠性场景并生成 reports/
pnpm verify        # typecheck + test + lab 一次跑完
pnpm llm-demo      # 调用真实大模型跑 task-manager（需在 .env.local / 环境变量配置 LLM_*）
```

`pnpm lab` 会生成：

- `reports/report.json`：机器可读的完整记录
- `reports/report.md`：人类可读的报告（环境、指标、场景、失败明细、局限性）

正式实验可调重复次数：`LAB_REPETITIONS=30 pnpm lab`（PowerShell：`$env:LAB_REPETITIONS=30; pnpm lab`）。

> 说明：`reports/` 是生成物，已在 `.gitignore` 中忽略，不提交伪造数据。

## 最短可运行示例

```ts
import {
  CapabilityExecutor,
  CapabilityRegistry,
  OperationTracer,
  PermissionManager,
  SchemaValidator
} from "@agent-app-kit/core";

// 1. 应用自己的数据（SDK 不感知结构）
let value = 0;
let version = 1;

// 2. 注册能力
const registry = new CapabilityRegistry();
registry.register({
  name: "counter.increment",
  version: "1.0.0",
  description: "把计数器加一",
  permission: "write",
  idempotent: false,
  inputSchema: {
    type: "object",
    required: ["amount"],
    additionalProperties: false,
    properties: { amount: { type: "integer", minimum: 1, maximum: 10 } }
  },
  handler: (input: { amount: number }) => {
    value += input.amount;
    version += 1;
    return { value, version };
  }
});

// 3. 构造执行引擎（状态适配器让 SDK 能算前后差异、查版本）
const executor = new CapabilityExecutor({
  registry,
  validator: new SchemaValidator(),
  permissions: new PermissionManager(),
  tracer: new OperationTracer(),
  state: { snapshot: () => ({ value, version }), getVersion: () => version }
});

// 4. 调用（权限由可信宿主注入，不来自 Agent 参数）
const result = await executor.execute(
  "counter.increment",
  { amount: 2 },
  { actor: "agent:demo", permissions: ["write"], requestId: "req-1" }
);

console.log(result.success); // true
console.log(result.changes); // [{ path: "value", before: 0, after: 2 }, ...]
console.log(executor.trace.list()); // 含 requestId / 耗时 / 状态 / 差异
```

运行仓库内的版本：`pnpm --filter @agent-app-kit/demo-task-manager exec tsx src/cli.ts`，或直接 `pnpm demo`。

## 可靠性测试

场景是纯 JSON，与具体 Agent 无关：

```json
{
  "id": "basic-update",
  "app": "task-manager",
  "initialState": { "version": 1, "tasks": [] },
  "task": "把任务 t1 的标题改成「写周报」。",
  "agentScript": {
    "kind": "scripted",
    "steps": [
      {
        "capability": "task.update",
        "input": { "id": "t1", "title": "写周报", "expectedVersion": 1 },
        "context": { "permissions": ["read", "write"] }
      }
    ]
  },
  "assertions": [
    { "type": "equals", "path": "tasks.0.title", "expected": "写周报" },
    { "type": "unchanged", "path": "tasks.1" },
    { "type": "versionChanged", "path": "version" },
    { "type": "operationCount", "capability": "task.update", "exact": 1 }
  ],
  "tags": ["write"]
}
```

内置 8 个场景（`scenarios/`）：读取、修改、创建、非法参数、权限拒绝、状态冲突、重复请求、业务异常。

支持的断言：`equals`、`exists`、`notExists`、`unchanged`、`contains`、`operationCount`、`permissionDenied`、`versionChanged`。详见 [docs/testing-guide.md](docs/testing-guide.md)。

当前实测结果（`pnpm lab`，固定脚本代理）：8/8 场景全部断言通过，成功率 1，权限拦截率 1，参数错误拦截率 1。**这不代表大模型 Agent 的成功率**，报告与文档中都按这个口径描述。

## 反证实验：假成功必须被抓住

这是本项目最重要的自检：让 `task.update` **返回成功但不写库**（`examples/task-manager/src/faults.ts`）。

结果：

- Agent 自述成功（`claimedSuccess: true`）
- SDK 追踪记录 `status: "success"`、`changes: []`
- 最终状态与初始状态完全一致
- **可靠性框架判定失败**，失败的断言是 `equals` 与 `versionChanged`

测试固化在 `tests/e2e.test.ts` 与 `examples/task-manager/tests/app.test.ts`，可用 `pnpm test` 复现。

说明：SDK 提供了 `verifyResult` 可以更早发现这类问题，但**默认不开启**，因为"期望变更"属于业务判断；可靠性框架的独立断言是最后一道防线。

## 目录结构

```text
agentbridge/
├── packages/
│   ├── core/                    # 能力层 SDK
│   │   ├── src/{registry,validator,executor,permission,trace,state,errors,types,index}.ts
│   │   └── test/                # 68 个单元测试（含安全与并发回归）
│   ├── reliability/             # 可靠性实验框架
│   │   ├── src/{scenario,runner,assertion,metrics,reporter,agent,app,index}.ts
│   │   └── test/                # 27 个单元测试
│   └── adapters/                # Direct API Adapter + 后续适配器目录
├── examples/task-manager/       # 独立示例应用（任务管理）
├── scenarios/                   # 8 个场景 JSON
├── tests/e2e.test.ts            # 端到端 + 反证实验
├── scripts/run-lab.ts           # 实验入口（pnpm lab）
├── scripts/llm-demo.ts          # 真实大模型演示入口（pnpm llm-demo）
├── docs/assets/llm-demo.svg     # 真实运行终端实录（由 llm-demo 生成）
├── docs/                        # 架构 / 安全 / API / 测试 / 实验方法 / 路线图 / 调研
├── .github/workflows/ci.yml     # GitHub Actions
├── package.json / pnpm-workspace.yaml / tsconfig.json / vitest.config.ts
├── README.md / README.en.md / CONTRIBUTING.md / LICENSE
```

## 当前限制

1. **源码优先，未提供 dist 产物**：包入口指向 `src/index.ts`，运行时依赖 `tsx` / `vitest`。npm 发布（含 tsc 构建、`exports` 条件、`.d.ts`）在路线图 v0.2.1。
2. **真实大模型验证样本很小**：v0.1.3 仅用 1 个 OpenAI 兼容模型（`gpt-5.6`）跑通 2 个任务（20/20 断言），用于证明真实工具调用闭环；它不代表大模型成功率，固定脚本代理的 8/8 场景仍是主要可靠性实验。完整多场景 Harness 在路线图 v0.3。
3. **只实现了 Direct API Adapter**：WebMCP / MCP 适配器未实现，避免按未验证的 API 编码。
4. **导出内容无法断言**：PDF 等导出产物在当前参考实现里走浏览器打印，没有程序化读回通道，所以不支持"导出文件包含最新数据"的自动验证。
5. **权限是进程内检查**：`permissions` 必须由可信宿主注入；它不是服务端鉴权方案，也不能阻止能任意执行代码的调用方。见 [docs/security.md](docs/security.md)。
6. **并发协调仅限单进程**：相同幂等键的并发请求在进程内（以及共享同一 `IdempotencyStore` 的执行引擎之间）通过 in-flight Promise 合并；多进程/多实例部署需要共享幂等仓库与分布式锁，当前未实现，也没有多线程压测。
7. **只有 1 个示例应用**：通用性需要第二个应用来证明（路线图 v0.2 库存管理 Demo）。

## 路线图

| 阶段 | 内容 |
| --- | --- |
| v0.1.0 | Core SDK + Reliability Lab + Demo + 8 场景 + CI |
| v0.1.1 | 安全与可靠性加固：幂等缓存隔离、统一脱敏、Schema 隔离、指标口径、安全回归测试 |
| v0.1.2 | 幂等并发与指纹安全加固：in-flight 合并、移除 FNV 回退、拒绝非 JSON 指纹输入、内部符号接口 |
| v0.1.3（当前） | 最小收尾与冻结：真实大模型演示脚本、独立状态断言、README 演示与开发说明 |
| v0.2 | 库存管理 Demo：商品、库存、入库/出库、库存调整、流水记录，验证业务不变量与并发可靠性 |
| v0.2.1 | 构建产物与包发布、OpenAPI / 能力描述导出 |
| v0.3 | 真实 Agent Harness（先接一个真实 Agent，观察模糊任务与异常恢复） |
| v0.4 | 协议适配与四方对照实验（MCP / WebMCP / Playwright / 页见 Qingjian API） |
| v0.5 | 实验报告与 GO / RE-SCOPE / NO-GO 结论 |

详见 [docs/roadmap.md](docs/roadmap.md)。

## 与页见（Yejian Resume）的关系

页见是本项目的**问题样本**与后续实验对象，不是代码来源：

- 审计报告：[docs/yejian-audit.md](docs/yejian-audit.md)（接口无权限分级、无版本号、无结构化错误码、操作日志由页面自己产出、本地通道可执行任意 JS）。
- 本项目**没有复制页见的任何业务代码**，示例应用是独立的任务管理 Demo。
- 页见的接入实验（Playwright / WebMCP / Qingjian API / Agent App Kit 四方对照）尚未执行，方案见 [docs/benchmark-methodology.md](docs/benchmark-methodology.md)。

## 文档索引

| 文档 | 内容 |
| --- | --- |
| [docs/architecture.md](docs/architecture.md) | 模块职责、数据流、错误码、扩展点、设计取舍 |
| [docs/security.md](docs/security.md) | 信任边界、权限模型、日志脱敏、浏览器与 Node 差异、明确不解决的安全问题 |
| [docs/api-reference.md](docs/api-reference.md) | 全部公开 API 与类型 |
| [docs/testing-guide.md](docs/testing-guide.md) | 场景编写、断言参考、接入新应用、反证实验 |
| [docs/benchmark-methodology.md](docs/benchmark-methodology.md) | 四方对照实验设计、指标、重复次数、GO 判定 |
| [docs/research.md](docs/research.md) | 立项调研与功能边界 |
| [docs/yejian-audit.md](docs/yejian-audit.md) | 页见接口审计（含代码位置证据） |
| [docs/competitor-analysis.md](docs/competitor-analysis.md) | 与 MCP / WebMCP / Playwright / OpenAPI / AG-UI 对照 |
| [docs/roadmap.md](docs/roadmap.md) | 版本计划与验收标准 |

## 🛠 开发方式（About the Build）

本项目采用**“人类主导设计 + 多 Agent 分工协作”**的方式完成：

- **作者负责**：问题边界定义（只做能力层与独立验证，不重写 MCP）、模块解耦（`core` 与 `reliability` 零循环依赖）、安全与可靠性规则制定（四级权限、幂等键隔离、反证实验设计），以及每一步交付的 Code Review 与最终验收。
- **多 Agent 协作**：具体 TypeScript 编码、单元测试与边界用例编写、文档草拟等执行工作，拆分任务交由多个 AI Agent 分工完成。
- **质量门槛**：所有变更均需通过 `pnpm verify`（`typecheck` + 120 个单元/集成/端到端测试 + 可靠性实验）后方可合并。

## 许可证

MIT，见 [LICENSE](LICENSE)。
