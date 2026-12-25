import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/src/**/*.test.ts", "tools/**/*.test.ts"],
    isolate: true,
    pool: "forks",
    setupFiles: ["tools/testing/network-guard.ts"],
    testTimeout: process.env["CI"] === undefined ? 5000 : 15_000,
  },
});
