# 页见（Yejian Resume）Agent 接口审计

审计对象：`https://github.com/soyo6657-cloud/yejian-resume`
审计提交：`e20768413d9a3faf7b1039ad7e389f35e71d313c`
审计方式：浅克隆后直接阅读实现代码，不依赖 README 宣传描述。
审计目的：为本项目（Agent App Kit）提供真实问题样本，而不是为页见做安全评估报告。

---

## 1. 接口的实际位置

| 事实 | 证据 |
|---|---|
| 全部接口实现在单个脚本里 | `assets/app.js`（约 8300 行，449 KB） |
| 接口通过全局对象暴露 | `assets/app.js:8298` `globalThis.Qingjian = api` |
| 接口版本 | `assets/app.js:6393` `version: '3.2'` |
| 接口清单 | `assets/app.js:6392-6442`，共 40+ 个方法（读、写、导入、版本、接管） |
| 浏览器事件通道 | `assets/app.js:7005-7023` `handleAgentMessage`，监听 `{ source: "qingjian-agent", action, payload }` |
| 说明文档 | `llms.txt`、`skill/SKILL.md`、`resume.schema.json` |

## 2. 能力语义与权限

| 检查项 | 结论 | 证据 |
|---|---|---|
| 是否区分读 / 写 / 破坏性 / 导出 | 否。所有方法平铺在同一个 `api` 对象上 | `app.js:6392-6442` |
| 是否存在权限模型 | 否。全文没有 `permission` / `authorize` / `apiKey` 之类的检查，唯一出现的 `token` 是本地接管通道的配对令牌 | 全文检索 `permission|authoriz|token|apiKey` 仅命中 `app.js:3825-4057` 的 handoff 流程 |
| 破坏性操作是否需要确认 | 否。`deleteResume`、`removeBlock`、`setResume` 与 `getState` 调用成本完全一致 | `app.js:6404-6419` |
| 权限上下文从哪来 | 不存在。任何能执行 JS 的调用方即拥有全部权限 | 同上 |

结论：页见是「全权接口」，安全边界完全依赖调用方的自觉。这正好说明本项目把权限等级做成能力强制字段的必要性。

## 3. 参数校验

| 检查项 | 结论 | 证据 |
|---|---|---|
| 是否有 JSON Schema 校验 | 有，但只用于整体文档 | `apiValidate`（`app.js:6395`）、`resume.schema.json` |
| 写接口是否走 Schema 校验 | 否。写接口用 `pickFields(type, obj)` 按模块字段白名单过滤，不做类型 / 长度 / 枚举校验 | `app.js:638` `pickFields`；`app.js:6183-6193` `apiSetEntry` 直接 `Object.assign(e, pickFields(...))` |
| 非法值会发生什么 | 直接写入并渲染，例如把状态字段写成任意字符串；只有「条目序号不存在」「找不到模块」这类结构性检查会返回 `ok:false` | `app.js:6185-6189` |
| 错误返回形式 | `{ ok: false, error: "文本" }`，没有错误码、没有字段路径 | `app.js:152`（llms.txt 说明）与实现一致 |

结论：缺少结构化错误码（调用方只能靠字符串匹配），也缺少字段级校验。

## 4. 执行结果与真实状态

| 检查项 | 结论 | 证据 |
|---|---|---|
| 写接口返回 | `{ ok: true }` 或 `{ ok: false, error }`，不抛异常 | `app.js:6183-6220` 等 |
| 是否校验业务结果 | 否。函数执行完即返回成功，不校验数据是否真的达成目标 | 同上 |
| 是否存在「返回成功但状态不对」的可能 | 有可能，且没有任何机制能发现 | 无结果校验逻辑 |
| 数据存储 | 浏览器 `localStorage`，键前缀 `qingjian.*` | `app.js:7` `HIST_KEY = 'qingjian.history.v1'` |

## 5. 并发与状态版本

| 检查项 | 结论 | 证据 |
|---|---|---|
| 是否有状态版本号 | 否。简历对象没有 `version` / `etag` 字段 | `resume.schema.json` 与 `apiGetState` 实现中均无版本字段 |
| 并发写如何处理 | 后写覆盖先写（last write wins），无冲突检测 | `apiSetEntry` / `apiPatch` 直接修改对象 |
| 是否有历史版本 | 有，但只是自动存档快照，最多 5 份，用于撤销，不参与并发控制 | `app.js:7-8` `HIST_KEY` / `HIST_MAX = 5`；`app.js:946-982` |

结论：这是「静默覆盖」的典型样本，也是本项目把 `STATE_CONFLICT` 做进执行引擎的直接动机。

## 6. 操作追踪

| 检查项 | 结论 | 证据 |
|---|---|---|
| 记录结构 | `{ name, ok, at, agentName, edits }` | `app.js:3397`、`app.js:3401` `agentLog.push(...)` |
| 触发条件 | 只在 Agent 主动 `connect()` 后记录；未接入时调用不留痕 | `app.js:6964-7000` 包装器只在 `agentSession` 存在时 `agentNote` |
| 是否记录 requestId | 否 | 字段列表 |
| 是否记录耗时 | 否 | 字段列表 |
| 是否区分权限拒绝 / 业务失败 | 否，只有 `ok` 布尔值 | 字段列表 |
| 差异来源 | 页面在调用前后各自快照并自行对比（`agentDiffEdits`） | `app.js:6970-6996` |
| 敏感信息处理 | 无脱敏机制；日志存在内存，页面刷新即丢失 | 字段列表 |

结论：追踪信息对用户友好（能显示「改了什么」），但不能作为独立的验证证据——它由被验证方自己产出。

## 7. 安全边界（重点）

发现三处值得记录的风险面，本项目在设计时明确**不采用**这些模式：

1. **跨源 `postMessage` 通配符回复**
   `handleAgentMessage` 只校验 `msg.source === 'qingjian-agent'`（一个可伪造的字符串），并用 `postMessage(reply, '*')` 回复任意来源，且 `action` 直接按名字派发到 `api` 对象。任何能向该页面发消息的页面都可以调用全部写接口（`app.js:7005-7023`）。

2. **本地接管通道可执行任意 JS**
   本地助手把 Agent 发来的代码字符串直接构造执行，作用域里注入 `Qingjian`：
   ```js
   fn = new Function('Qingjian', '"use strict"; return (async () => (' + code + '\n))();');
   ```
   `app.js:3840-3865`；配套本地服务 `handoff/yejian-handoff.mjs` 提供 `POST /api/agent/eval`。这是「Agent 任意代码执行」入口，没有方法白名单。

3. **错误吞掉后仍返回成功**
   日志包装器内部 `catch (e) { /* 忽略日志异常 */ }`，日志失败不影响业务返回（`app.js:6985-6996`）。单看这一处是合理的降级，但结合「返回成功 = 业务成功」的语义，会掩盖问题。

## 8. 导出

| 检查项 | 结论 | 证据 |
|---|---|---|
| 导出实现 | 浏览器打印（`window.print()`），用户手动另存为 PDF | `app.js:8211-8225` |
| 是否可程序化读回导出内容 | 否 | 无读回实现 |
| 对本项目的影响 | 「导出文件包含最新数据」这类断言第一版**无法自动验证**，在报告中标记为不支持 | `docs/research.md` §3.7 |

## 9. 可复用与不可复用的部分

可复用（作为设计参考，不复制代码）：

- 能力清单的组织方式（读 / 写 / 导入 / 版本分组）。
- 前后快照对比生成「人可读改动明细」的思路 —— 本项目把它改造成 SDK 侧的 `changes` 字段，但**验证时不再信任它**。
- `llms.txt` + JSON Schema + Skill 文档三件套的分发方式。

不可复用：

- 全局单例 + 全权接口的权限模型。
- 字符串错误、无错误码的返回结构。
- 无版本号的写入路径。
- 通过执行任意代码来「接入 Agent」。

## 10. 审计未覆盖项

- 未在真实浏览器中做动态验证（本次只做静态审计）。
- 未审查 `assets/import.js`（PDF 解析）的安全性与数据流。
- 未审查 `scripts/deploy.js`。
- 页见的 UI 层与模板渲染不在审计范围内。

以上未覆盖项不影响本项目的设计结论，因为本项目不依赖页见的实现细节，只把页见当作问题样本与后续实验对象。
