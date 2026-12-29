import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@agent-app-kit/core": `${root}packages/core/src/index.ts`,
      "@agent-app-kit/reliability": `${root}packages/reliability/src/index.ts`,
      "@agent-app-kit/adapters": `${root}packages/adapters/src/index.ts`,
      "@agent-app-kit/demo-task-manager": `${root}examples/task-manager/src/index.ts`
    }
  },
  test: {
    include: ["packages/**/test/**/*.test.ts", "examples/**/tests/**/*.test.ts", "tests/**/*.test.ts"],
    testTimeout: 20000,
    hookTimeout: 20000,
    environment: "node",
    reporters: ["default"]
  }
});
