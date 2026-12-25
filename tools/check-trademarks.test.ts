// trademark-lint:skip-file
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { findTrademarkHits, main } from "./check-trademarks.ts";
import type { TrademarkHit } from "./check-trademarks.ts";
import { collectFiles } from "./lint-fs.ts";

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "trademark-lint-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function write(rel: string, contents: string): string {
  const p = join(tempDir, rel);
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, contents, "utf8");
  return p;
}

function runMain(argv: ReadonlyArray<string>, cwd?: string): { code: number; errors: string } {
  const errors: Array<string> = [];
  const originalCwd = process.cwd();
  const spy = vi.spyOn(console, "error").mockImplementation((...args: Array<unknown>) => {
    errors.push(args.map(String).join(" "));
  });
  try {
    if (cwd !== undefined) {
      process.chdir(cwd);
    }
    return { code: main(argv), errors: errors.join("\n") };
  } finally {
    process.chdir(originalCwd);
    spy.mockRestore();
  }
}

describe("findTrademarkHits — TypeScript files (AST-walked)", () => {
  it("flags forbidden tokens inside string literals", () => {
    const file = write(
      "sample.ts",
      `export const label = "Athlete CTL trend";\nexport const note = "TSS rising";\n`,
    );
    const hits = findTrademarkHits([file]);
    expect(hits).toHaveLength(2);
    expect(hits.map((h: TrademarkHit) => h.token).sort()).toEqual(["CTL", "TSS"]);
    for (const h of hits) {
      expect(h.file).toBe(file);
      expect(h.line).toBeGreaterThan(0);
    }
  });

  it("flags forbidden tokens inside comments", () => {
    const file = write(
      "comment.ts",
      `// Use ATL for fatigue tracking\nexport const x = 1;\n/* TSB band guidance below */\nexport const y = 2;\n`,
    );
    const hits = findTrademarkHits([file]);
    const tokens = hits.map((h: TrademarkHit) => h.token).sort();
    expect(tokens).toEqual(["ATL", "TSB"]);
  });

  it("flags forbidden tokens in every part of a template literal", () => {
    const file = write(
      "template.ts",
      "const n = 1;\nexport const a = `CTL ${n} ATL ${n} TSB`;\nexport const b = `TSS`;\n",
    );
    const hits = findTrademarkHits([file]);
    expect(hits.map((h: TrademarkHit) => h.token)).toEqual(["CTL", "ATL", "TSB", "TSS"]);
  });

  it("flags comments that follow a template literal with substitutions", () => {
    const file = write(
      "after-template.ts",
      "const y = 1;\nexport const a = `x ${y} z`;\n// CTL here\nexport const b = `w`;\n",
    );
    const hits = findTrademarkHits([file]);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ line: 3, column: 4, token: "CTL" });
  });

  it("flags JSDoc, JSX and end-of-file comments once each", () => {
    const file = write(
      "comments.tsx",
      "/** CTL */\nexport const A = () => <View>{/* ATL */}</View>;\n// TSB\n",
    );
    const hits = findTrademarkHits([file]);
    expect(hits.map((h: TrademarkHit) => h.token).sort()).toEqual(["ATL", "CTL", "TSB"]);
  });

  it.each([
    { how: "in JSDoc", ending: "/** CTL */" },
    { how: "before JSDoc", ending: "// CTL\n/** x */" },
  ])("flags a token $how at the end of the file", ({ ending }) => {
    const file = write("ending.ts", `export const a = 1;\n${ending}\n`);
    expect(findTrademarkHits([file]).map((h: TrademarkHit) => h.token)).toEqual(["CTL"]);
  });

  it("flags forbidden tokens in JSX text where they appear", () => {
    const file = write(
      "jsx-text.tsx",
      "export const A = () => (\n  <Text>\n    Your CTL is {n} and Normalized\n    Power is up\n  </Text>\n);\n",
    );
    expect(findTrademarkHits([file])).toEqual([
      { file, line: 3, column: 10, token: "CTL" },
      { file, line: 3, column: 25, token: "Normalized Power" },
    ]);
  });

  it("accepts plain-English names and longer words in JSX text", () => {
    const file = write("jsx-clean.tsx", "export const A = () => <Text>Fitness, NPC, iF</Text>;\n");
    expect(findTrademarkHits([file])).toEqual([]);
  });

  it("does not mistake slashes in JSX text for a comment", () => {
    const clean = write("slashes.tsx", "export const A = () => <Text>// see {IF}</Text>;\n");
    const flagged = write("slashes-token.tsx", "export const A = () => <Text>// see NP</Text>;\n");
    expect(findTrademarkHits([clean, flagged])).toEqual([
      { file: flagged, line: 1, column: 37, token: "NP" },
    ]);
  });

  it("ignores forbidden tokens that are code identifiers, not strings or comments", () => {
    const file = write(
      "identifiers.ts",
      `const IF = 1;\nconst NP = "value";\nconst Pacing = { IF: 0.85 };\n`,
    );
    const hits = findTrademarkHits([file]);
    expect(hits).toHaveLength(0);
  });

  it("flags `Normalized Power` as a phrase token in strings", () => {
    const file = write("phrase.ts", `export const note = "Includes Normalized Power data";\n`);
    const hits = findTrademarkHits([file]);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.token).toBe("Normalized Power");
  });

  it("names the substitute for a phrase token split across lines", () => {
    const file = write("split-phrase.md", "Report Normalized\nPower here.\n");
    const result = runMain([file]);
    expect(result.code).toBe(1);
    expect(result.errors).toContain('"Normalized Power" — use "weighted average power"');
  });

  it("returns each hit with file, line, column, and token", () => {
    const file = write("loc.ts", `export const a = 1;\nexport const note = "CTL";\n`);
    const hits = findTrademarkHits([file]);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      file,
      line: 2,
      token: "CTL",
    });
    expect(hits[0]?.column).toBe(22);
  });

  it("avoids word-boundary false positives (`MUST` is not `TSS`)", () => {
    const file = write(
      "boundaries.ts",
      `export const note = "MUST PRESERVE: Athlete identifiers";\nexport const word = "consultsST";\n`,
    );
    const hits = findTrademarkHits([file]);
    expect(hits).toHaveLength(0);
  });
});

describe("findTrademarkHits — Markdown files (regex)", () => {
  it("flags forbidden tokens in markdown body text", () => {
    const file = write(
      "doc.md",
      `# Title\n\nWe report CTL and TSS in the dashboard.\nAlso flagged: TSB band.\n`,
    );
    const hits = findTrademarkHits([file]);
    expect(hits.length).toBeGreaterThanOrEqual(3);
    const tokens = new Set(hits.map((h: TrademarkHit) => h.token));
    expect(tokens).toContain("CTL");
    expect(tokens).toContain("TSS");
    expect(tokens).toContain("TSB");
  });

  it("ignores forbidden tokens inside fenced code blocks", () => {
    const file = write(
      "code-block.md",
      '# Title\n\n```ts\nconst IF = 1;\nconst note = "CTL"; // raw\n```\n\nNormal text without forbidden tokens.\n',
    );
    const hits = findTrademarkHits([file]);
    expect(hits).toHaveLength(0);
  });

  it("respects word boundaries on markdown (`MUST` is not `TSS`)", () => {
    const file = write("md-boundaries.md", `# Title\n\nMUST be preserved. uplifting.\n`);
    const hits = findTrademarkHits([file]);
    expect(hits).toHaveLength(0);
  });
});

describe("findTrademarkHits — clean files", () => {
  it("returns an empty array for a fully compliant TS file", () => {
    const file = write(
      "clean.ts",
      `// Use Fitness, Fatigue, Form, Load, Intensity (intervals.icu vocabulary).\nexport const tip = "Fitness rising; Fatigue stable; Form positive.";\n`,
    );
    expect(findTrademarkHits([file])).toEqual([]);
  });

  it("returns an empty array for a fully compliant MD file", () => {
    const file = write(
      "clean.md",
      `# Title\n\nWe report Fitness, Fatigue, and Form in the dashboard.\n`,
    );
    expect(findTrademarkHits([file])).toEqual([]);
  });
});

describe("findTrademarkHits — skip directive", () => {
  it("skips a TS file containing `trademark-lint:skip-file` near the top", () => {
    const file = write(
      "skip.ts",
      `// trademark-lint:skip-file\nexport const tokens = "CTL ATL TSB";\n`,
    );
    expect(findTrademarkHits([file])).toEqual([]);
  });

  it.each([
    { how: "has trailing prose", line: "// trademark-lint:skip-file — names the tokens" },
    { how: "sits in a string", line: 'export const a = "trademark-lint:skip-file";' },
    { how: "shares a line with code", line: "export const a = 1; // trademark-lint:skip-file" },
  ])("does NOT skip a TS file when the marker $how", ({ line }) => {
    const file = write("inexact.ts", `${line}\nexport const tag = "CTL";\n`);
    expect(findTrademarkHits([file]).map((h: TrademarkHit) => h.token)).toEqual(["CTL"]);
  });

  it("does NOT skip a markdown file that only mentions the marker in prose", () => {
    const file = write("mention.md", "Use `// trademark-lint:skip-file` to opt out.\n\nCTL.\n");
    expect(findTrademarkHits([file]).map((h: TrademarkHit) => h.token)).toEqual(["CTL"]);
  });

  it("skips a markdown file containing the directive in an HTML comment", () => {
    const file = write(
      "skip.md",
      `<!-- trademark-lint:skip-file -->\n# Glossary\n\nCTL, ATL, TSB are TrainingPeaks marks.\n`,
    );
    expect(findTrademarkHits([file])).toEqual([]);
  });

  it("skips an MDX file containing the directive in a JSX comment", () => {
    const file = write("skip.mdx", "{/* trademark-lint:skip-file */}\n\nCTL.\n");
    expect(findTrademarkHits([file])).toEqual([]);
  });

  it("does NOT skip when the directive appears past the 1 KB header window", () => {
    const filler = "a".repeat(1100);
    const file = write(
      "late-skip.ts",
      `${filler}\n// trademark-lint:skip-file\nexport const tag = "CTL";\n`,
    );
    const hits = findTrademarkHits([file]);
    expect(hits.length).toBeGreaterThan(0);
  });
});

describe("findTrademarkHits — markdown line-level skip", () => {
  it("skips a forbidden token on a `skip-line`-marked line but flags it elsewhere", () => {
    const file = write(
      "line-skip.md",
      `# Substitution table\n\n| TSS | Load | <!-- trademark-lint:skip-line -->\n\nWe still report TSS in the legacy export.\n`,
    );
    const hits = findTrademarkHits([file]);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ line: 5, column: 17, token: "TSS" });
  });

  it("skips the following line when `skip-next-line` is used", () => {
    const file = write(
      "next-line-skip.md",
      `# Ban list\n\n<!-- trademark-lint:skip-next-line -->\n| CTL | Fitness |\n\nUnmarked CTL mention.\n`,
    );
    const hits = findTrademarkHits([file]);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ line: 6, column: 10, token: "CTL" });
  });
});

describe("findTrademarkHits — extended scan scope", () => {
  it("collects and lints `.md` files nested inside a package", () => {
    const skillFile = write(
      "packages/domain/guides/zone-reference.md",
      `# Power Zone Reference\n\nWe report TSS on the dashboard.\n`,
    );
    const collected: Array<string> = [];
    collectFiles(join(tempDir, "packages/domain/guides"), collected);
    expect(collected).toContain(skillFile);
    const hits = findTrademarkHits(collected);
    expect(hits.map((h: TrademarkHit) => h.token)).toContain("TSS");
  });
});

describe("findTrademarkHits — file selection", () => {
  it("ignores files with unsupported extensions", () => {
    const file = write("not-checked.json", `{ "tag": "CTL" }`);
    expect(findTrademarkHits([file])).toEqual([]);
  });

  it("processes multiple files in one call and aggregates hits", () => {
    const a = write("a.ts", `export const x = "CTL";\n`);
    const b = write("b.md", `Token: TSS\n`);
    const hits = findTrademarkHits([a, b]);
    expect(hits.map((h: TrademarkHit) => h.token).sort()).toEqual(["CTL", "TSS"]);
  });
});

describe("main — default scope", () => {
  it.each([
    { path: "packages/domain/src/label.ts", contents: `export const label = "CTL trend";\n` },
    { path: "packages/domain/README.md", contents: "Athlete CTL trend.\n" },
    { path: "apps/mobile/src/app/index.tsx", contents: `export const label = "CTL trend";\n` },
    { path: "tools/report.ts", contents: `export const label = "CTL trend";\n` },
    { path: "README.md", contents: "Athlete CTL trend.\n" },
    { path: "AGENTS.md", contents: "Athlete CTL trend.\n" },
  ])("covers $path until the token is replaced", ({ path, contents }) => {
    write(path, contents);
    const failing = runMain([], tempDir);
    expect(failing.code).toBe(1);
    expect(failing.errors).toContain(path);

    write(path, contents.replace("CTL", "Fitness"));
    expect(runMain([], tempDir).code).toBe(0);
  });

  it.each([
    "apps/mobile/ios/Pods/Vendor/README.md",
    "apps/mobile/android/app/build/generated/label.ts",
    "apps/mobile/.expo/types/router.ts",
    "apps/mobile/node_modules/vendor/README.md",
  ])("skips generated and third-party file %s", (path) => {
    write("apps/mobile/src/ok.ts", `export const tip = "Fitness rising";\n`);
    write(path, `// CTL\n\nCTL\n`);
    expect(runMain([], tempDir).code).toBe(0);
    expect(runMain([join(tempDir, "apps")]).code).toBe(0);
    expect(runMain(["."], join(tempDir, "apps/mobile")).code).toBe(0);
  });

  it.each(["packages/domain/src/ios/label.ts", "apps/mobile/modules/sensors/android/label.ts"])(
    "still covers hand-written platform folder %s",
    (path) => {
      write(path, `export const label = "CTL";\n`);
      expect(runMain([], tempDir).errors).toContain(path);
    },
  );

  it("catches a forbidden token under an explicitly passed directory", () => {
    write("packages/widget/src/label.ts", `export const label = "Athlete CTL trend";\n`);
    expect(runMain([join(tempDir, "packages")]).code).toBe(1);
  });

  it("excludes CHANGELOG.md even alongside scanned files", () => {
    write("packages/widget/src/ok.ts", `export const tip = "Fitness rising";\n`);
    write("packages/widget/CHANGELOG.md", `# Changelog\n\n- historical CTL / TSS release entry.\n`);
    expect(runMain([join(tempDir, "packages")]).code).toBe(0);
  });
});
