import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareTsOnlyBaseline, main } from "./check-ts-only.ts";

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "ts-only-"));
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

describe("compareTsOnlyBaseline", () => {
  it("detects newly added JS files and removed legacy files", () => {
    const result = compareTsOnlyBaseline(
      ["apps/mobile/scripts/legacy.mjs", "tools/new-script.mjs"],
      ["apps/mobile/scripts/legacy.mjs", "tools/old.cjs"],
    );
    expect(result.added).toEqual(["tools/new-script.mjs"]);
    expect(result.removed).toEqual(["tools/old.cjs"]);
  });
});

describe("main", () => {
  it("fails when an unbaselined .mjs file is added and ignores dist/", () => {
    write("tools/ts-only-baseline.json", '["apps/mobile/scripts/existing.mjs"]\n');
    write("apps/mobile/scripts/existing.mjs", "export const ok = 1;\n");
    write("packages/domain/dist/bundle.js", "export const compiled = 1;\n");
    expect(main([tempDir])).toBe(0);

    write("tools/forbidden.mjs", "export const bad = 1;\n");
    expect(main([tempDir])).toBe(1);
  });

  it("ignores the generated native projects but not a source folder with the same name", () => {
    write("apps/mobile/ios/Pods/Example/index.js", "export const generated = 1;\n");
    write("apps/mobile/android/app/build/index.js", "export const generated = 1;\n");
    expect(main([tempDir])).toBe(0);

    write("apps/mobile/src/android/index.js", "export const bad = 1;\n");
    expect(main([tempDir])).toBe(1);
  });

  it("refuses to add a new file to the baseline and only shrinks it", () => {
    const baseline = write("tools/ts-only-baseline.json", '["tools/kept.mjs", "tools/gone.mjs"]\n');
    write("tools/kept.mjs", "export const ok = 1;\n");
    expect(main([tempDir, "--update-baseline"])).toBe(0);
    expect(JSON.parse(readFileSync(baseline, "utf8"))).toEqual(["tools/kept.mjs"]);

    write("tools/forbidden.mjs", "export const bad = 1;\n");
    expect(main([tempDir, "--update-baseline"])).toBe(1);
    expect(JSON.parse(readFileSync(baseline, "utf8"))).toEqual(["tools/kept.mjs"]);
  });

  it("starts from an empty baseline on the committed repository", () => {
    expect(JSON.parse(readFileSync("tools/ts-only-baseline.json", "utf8"))).toEqual([]);
  });

  it("passes on the committed repository", () => {
    expect(main([])).toBe(0);
  });
});
