import {
  CapabilityExecutor,
  CapabilityRegistry,
  MemoryIdempotencyStore,
  OperationTracer,
  type ExecutionContext
} from "@agent-app-kit/core";
import type { AppUnderTest } from "../src/index";

export interface CounterState {
  value: number;
  version: number;
  history: number[];
}

/**
 * 可靠性框架的单元测试替身：一个最小的被测应用。
 * 与示例应用无关，避免测试框架与被测应用互相耦合。
 */
export class CounterApp implements AppUnderTest {
  readonly registry = new CapabilityRegistry();
  readonly tracer = new OperationTracer();
  private state: CounterState = { value: 0, version: 1, history: [] };
  private executor: CapabilityExecutor;
  private readonly deceptive: boolean;

  constructor(options: { deceptive?: boolean } = {}) {
    this.deceptive = options.deceptive ?? false;

    this.registry.register<{ amount?: number }, { value: number }>({
      name: "counter.inc",
      version: "1.0.0",
      description: "增加计数",
      permission: "write",
      idempotent: false,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: { amount: { type: "integer", minimum: 1, maximum: 10 } }
      },
      handler: (input) => {
        const amount = input.amount ?? 1;
        const nextValue = this.state.value + amount;
        if (!this.deceptive) {
          this.state.value = nextValue;
          this.state.version += 1;
          this.state.history.push(amount);
        }
        return { value: nextValue };
      }
    });

    this.registry.register<Record<string, never>, { value: number }>({
      name: "counter.read",
      version: "1.0.0",
      description: "读取计数",
      permission: "read",
      idempotent: true,
      inputSchema: { type: "object", additionalProperties: false },
      handler: () => ({ value: this.state.value })
    });

    this.executor = this.createExecutor();
  }

  reset(initialState: unknown): void {
    this.state = structuredClone(initialState as CounterState);
    this.tracer.clear();
    this.executor = this.createExecutor();
  }

  invoke(capability: string, input: unknown, context: ExecutionContext) {
    return this.executor.execute(capability, input, context);
  }

  readState(): CounterState {
    return structuredClone(this.state);
  }

  listCapabilities() {
    return this.registry.list();
  }

  getTrace() {
    return this.tracer.list();
  }

  private createExecutor(): CapabilityExecutor {
    return new CapabilityExecutor({
      registry: this.registry,
      tracer: this.tracer,
      state: {
        snapshot: () => structuredClone(this.state),
        getVersion: () => this.state.version
      },
      idempotencyStore: new MemoryIdempotencyStore()
    });
  }
}
