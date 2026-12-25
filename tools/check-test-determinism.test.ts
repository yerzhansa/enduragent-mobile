import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findFakeTimerHits, findVitestConfigHits, main } from "./check-test-determinism.ts";

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "test-determinism-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function write(relativePath: string, contents: string): string {
  const path = join(tempDir, relativePath);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, contents, "utf8");
  return path;
}

describe("findFakeTimerHits", () => {
  it("flags a test file calling vi.useFakeTimers without vi.useRealTimers", () => {
    const bad = write(
      "packages/domain/src/leak.test.ts",
      'import { vi } from "vitest";\nvi.useFakeTimers();\n',
    );
    const hits = findFakeTimerHits(tempDir, [bad]);
    expect(hits.map((hit) => hit.rule)).toEqual(["unrestored-fake-timers"]);
  });

  it("accepts a test file restoring real timers directly or via an imported helper", () => {
    const direct = write(
      "packages/domain/src/direct.test.ts",
      "vi.useFakeTimers();\nvi.useRealTimers();\n",
    );
    write(
      "packages/domain/src/helpers/cleanup.ts",
      "export function reset() { vi.useRealTimers(); }\n",
    );
    const viaHelper = ["ts", "js"].map((extension) =>
      write(
        `packages/domain/src/helper-${extension}.test.ts`,
        `import { reset } from "./helpers/cleanup.${extension}";\nvi.useFakeTimers();\nreset();\n`,
      ),
    );
    expect(findFakeTimerHits(tempDir, [direct, ...viaHelper])).toEqual([]);
  });

  it("flags a test whose imported helper does not restore real timers", () => {
    write("packages/domain/src/helpers/noop.ts", "export const noop = 1;\n");
    const bad = write(
      "packages/domain/src/helper-leak.test.ts",
      'import { noop } from "./helpers/noop.ts";\nvi.useFakeTimers();\nnoop;\n',
    );
    expect(findFakeTimerHits(tempDir, [bad]).map((hit) => hit.rule)).toEqual([
      "unrestored-fake-timers",
    ]);
  });
});

describe("findVitestConfigHits", () => {
  it("flags isolate: false and missing root forks/isolate pin", () => {
    const badRoot = write(
      "vitest.config.ts",
      'export default { test: { pool: "threads", isolate: false } };\n',
    );
    const hits = findVitestConfigHits(tempDir, [badRoot]);
    expect(hits.length).toBeGreaterThanOrEqual(2);
    expect(hits.every((hit) => hit.rule === "vitest-isolation-weakened")).toBe(true);
  });

  it("accepts pinned pool: forks and isolate: true", () => {
    const goodRoot = write(
      "vitest.config.ts",
      'export default { test: { pool: "forks", isolate: true } };\n',
    );
    expect(findVitestConfigHits(tempDir, [goodRoot])).toEqual([]);
  });

  it("requires the same pins in a vitest config outside the root", () => {
    const unpinned = write("packages/domain/vitest.config.ts", "export default { test: {} };\n");
    const pinned = write(
      "apps/mobile/vitest.config.ts",
      'export default { test: { pool: "forks", isolate: true } };\n',
    );
    const hits = findVitestConfigHits(tempDir, [unpinned, pinned]);
    expect(hits.map(({ file, rule }) => ({ file, rule }))).toEqual([
      { file: "packages/domain/vitest.config.ts", rule: "vitest-isolation-weakened" },
    ]);
  });
});

describe("main", () => {
  it.each([
    "packages/domain/src/leak.test.ts",
    "apps/mobile/src/leak.test.tsx",
    "tools/leak.test.ts",
    "packages/domain/vitest.config.ts",
  ])("scans %s", (path) => {
    write(path, "vi.useFakeTimers();\n");
    const errors: Array<string> = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args: Array<unknown>) => {
      errors.push(args.map(String).join(" "));
    });
    try {
      expect(main([tempDir])).toBe(1);
    } finally {
      spy.mockRestore();
    }
    expect(errors.join("\n")).toContain(path);
  });

  it("passes on the committed repository", () => {
    expect(main([])).toBe(0);
  });
});
