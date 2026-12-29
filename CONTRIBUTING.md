# 贡献指南

## 环境

- Node.js ≥ 20
- pnpm 9

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm lab
```

提交前确保四条命令全部通过。

## 目录约定

- `packages/core`：能力层，不依赖任何内部包。
- `packages/reliability`：只从 core 引入类型与纯函数，不调用 core 的执行逻辑做判定。
- `packages/adapters`：只做输入输出转换，不改变业务语义。
- `examples/*`：业务逻辑只放在示例应用里，不能写进 SDK。
- `scenarios/*.json`：与 Agent 无关的场景定义。

## 代码要求

1. TypeScript `strict`，不使用 `any` 绕过类型检查。
2. 新增行为必须有测试；修 bug 必须先写能复现的测试。
3. 公共 API 必须有注释；业务内部实现保持简洁。
4. 错误必须带稳定错误码，不能把异常吞掉后返回成功。
5. 日志中禁止出现密钥、Token、密码、真实个人数据。
6. 不要为"看起来完整"提前实现未验证的适配器。

## 禁止事项

- 不允许为了让测试通过而删除失败用例、降低断言标准、跳过场景。
- 不允许伪造测试报告、性能数据或成功率。
- 不允许把固定脚本代理的结果描述成"大模型 Agent 成功率"。
- 不允许在新能力里绕过权限、Schema 校验或状态版本检查。
- 不允许在 SDK 中提供执行任意代码的入口。
- 不允许直接复制页见（Yejian Resume）的业务代码。

## 提交信息

建议格式：

```text
feat(core): 支持能力版本演进
fix(reliability): 修正 unchanged 断言的空值比较
docs: 补充安全边界说明
test(e2e): 增加假成功反证用例
```

## 新增断言的步骤

1. 在 `packages/reliability/src/assertion.ts` 增加类型与 `evaluateOne` 分支。
2. 在 `packages/reliability/src/scenario.ts` 的 `ASSERTION_TYPES` 白名单登记。
3. 在 `packages/reliability/test/assertion.test.ts` 覆盖通过与失败。
4. 更新 `docs/testing-guide.md` 与 `docs/api-reference.md`。

## 新增适配器的步骤

1. 先实测目标协议的真实 API（记录版本与来源），不按传言编码。
2. 在 `packages/adapters/src/` 新增转换层，复用 core 的执行管线。
3. 写契约测试，确认错误码与校验行为不变。
4. 在 `packages/adapters/README.md` 说明能力边界与未支持项。
