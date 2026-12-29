# Agent App Kit

**An application-side capability layer and reliability test framework for AI agents.**

Agent App Kit helps developers expose their application's business capabilities to AI agents in a structured, permission-aware, verifiable way — and then independently verify that the agent actually completed the business operation.

- Version: `v0.1.3` (source-first, not published to npm yet)
- Language: TypeScript, Node.js ≥ 20
- License: MIT

## Live demo: real LLM verification (v0.1.3)

Beyond the deterministic scripted agent (8/8 scenarios), `pnpm llm-demo` connects a real OpenAI-compatible model (`gpt-5.6`, served as `gpt-5.6-sol`) to the `task-manager` app:

- The model creates task `t4` via `task.create` and attempts `task.delete` on `t3`; the executor returns `PERMISSION_DENIED` because the host context has no `destructive` permission.
- The model stops retrying, reports the error code, and updates `t1` via `task.update` in a second task.
- The reliability framework bypasses the SDK result and reads final state through `readState()`; **20/20 assertions pass** across 2/2 tasks (3,608 tokens).

Run `pnpm llm-demo` with `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL` configured in `.env.local` (gitignored) or environment variables. Reports are generated locally under `reports/llm-demo.{json,md}`; the terminal transcript is committed at [docs/assets/llm-demo.svg](docs/assets/llm-demo.svg).

## Why

MCP, WebMCP and OpenAPI solve how an agent *finds* and *calls* a tool. They do not solve what happens after the parameters arrive:

- Is the input valid according to business rules?
- Is this capability a read, a write, or a destructive action?
- Is the caller allowed to do it, and can it escalate its own permissions?
- What happens when two agents write concurrently?
- Can we tell "returned success" from "actually changed the data"?
- Did the agent really finish the task, or does it only claim so?

Agent App Kit has two parts:

1. **Capability layer (`@agent-app-kit/core`)** — capability registry, JSON Schema validation (Ajv), `read / write / destructive / export` permissions with destructive confirmation, idempotency by key, state version conflict detection, operation tracing with redaction, and a stable `ExecutionResult` with distinct `failed` / `denied` states.
2. **Reliability Lab (`@agent-app-kit/reliability`)** — scenario runner, independent final-state reading through the application's own `readState()`, 8 assertion types, metrics, and JSON / Markdown reports.

The verifier never trusts the agent's self-report or the SDK's `success` flag. Success is decided only by assertions on the independently read final state.

## Quick start

```bash
git clone https://github.com/soyo6657-cloud/agentbridge.git
cd agentbridge
pnpm install
pnpm typecheck
pnpm test      # 120 tests (including security and concurrency regression)
pnpm demo      # example task-manager app
pnpm lab       # 8 reliability scenarios -> reports/report.json + report.md
pnpm llm-demo  # real LLM demo (requires LLM_* in .env.local or environment)
```

## Minimal example

```ts
const registry = new CapabilityRegistry();
registry.register({
  name: "counter.increment",
  version: "1.0.0",
  description: "Increment the counter",
  permission: "write",
  idempotent: false,
  inputSchema: { type: "object", required: ["amount"], properties: { amount: { type: "integer", minimum: 1 } } },
  handler: (input: { amount: number }) => ({ value: (value += input.amount) })
});

const executor = new CapabilityExecutor({
  registry,
  state: { snapshot: () => ({ value }), getVersion: () => version }
});

const result = await executor.execute(
  "counter.increment",
  { amount: 2 },
  { actor: "agent:demo", permissions: ["write"], requestId: "req-1" }
);
```

## Proof that verification is independent

`examples/task-manager/src/faults.ts` injects a fault where `task.update` returns success but never writes to the store:

- agent claims success ✔
- SDK trace records `status: "success"` ✔
- final state is unchanged ✘
- **reliability framework marks the run as failed** (assertions `equals` / `versionChanged`)

This is fixed by tests in `tests/e2e.test.ts`.

## Security hardening (v0.1.1 + v0.1.2)

- Idempotency cache lookup happens **after** input validation and permission checks.
- Idempotency keys are scoped by capability + version + actor and bound to a request-content fingerprint (SHA-256); reusing a key with different input returns `IDEMPOTENCY_KEY_REUSED`.
- Concurrent requests with the same idempotency key are coalesced via an in-flight Promise: only one handler runs, other requests wait and reuse the result. Executors sharing the same `IdempotencyStore` share the coordination table.
- There is no non-cryptographic fingerprint fallback: if WebCrypto is unavailable, idempotent replay is refused with `IDEMPOTENCY_UNAVAILABLE`. Fingerprint input must be JSON-compatible; Date, function, Symbol, BigInt, non-finite numbers, undefined and circular references are rejected with `INVALID_INPUT`.
- Operation traces redact `inputSummary`, `changes` (including nested sensitive fields), and `error` message/details.
- Exported capability descriptors and `get()` / `require()` return isolated schema copies; the executor resolves internal definitions via a package-internal symbol that is not exported from the public API.
- `finalStateCorrectRate` is computed only over runs that contain state assertions, and is `null` when there are no such runs.

## Honest limitations

- Source-first packages: no `dist/` build or npm publish yet.
- The real LLM demo is a small sample (1 OpenAI-compatible model, 2 tasks, 20/20 assertions); it proves the end-to-end tool-calling loop, not an LLM success rate. The deterministic scripted agent remains the main 8/8 reliability suite; a broader LLM harness is planned for v0.3.
- Only the Direct API adapter exists; WebMCP / MCP adapters are intentionally not written before their APIs are verified.
- Exported PDF content cannot be asserted automatically (the reference app prints via `window.print()`).
- Permissions are in-process checks supplied by a trusted host; this is not server-side authorization.
- Concurrent idempotency coordination is in-process only (shared via `IdempotencyStore`); no distributed lock or shared store is implemented yet.
- Only one example app (`task-manager`) exists; a second independent app is planned to show the core is app-agnostic.

## Documentation (Chinese)

- [README.md](README.md) — full project overview
- [docs/architecture.md](docs/architecture.md)
- [docs/security.md](docs/security.md)
- [docs/api-reference.md](docs/api-reference.md)
- [docs/testing-guide.md](docs/testing-guide.md)
- [docs/benchmark-methodology.md](docs/benchmark-methodology.md)
- [docs/yejian-audit.md](docs/yejian-audit.md) — audit of a real-world agent API
- [docs/competitor-analysis.md](docs/competitor-analysis.md)
- [docs/roadmap.md](docs/roadmap.md)
