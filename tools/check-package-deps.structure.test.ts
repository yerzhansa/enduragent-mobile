import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  RULES,
  ZONES,
  checkCompleteness,
  checkPrivatePackages,
  main,
  runRulesAgainst,
} from "./check-package-deps.ts";
import type { PackageDepRule, ZoneRule } from "./check-package-deps.ts";
import { CLEAN_FILES, writeFixtureTree } from "./testing/package-deps-fixture.ts";
import { PLANTS } from "./testing/package-deps-plants.ts";

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "package-deps-structure-"));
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

type ManifestBlock = Readonly<Record<string, string | null>>;

function writePackage(
  dir: string,
  name: string,
  extra: Readonly<Record<string, ManifestBlock>> = {},
): void {
  write(
    `${dir}/package.json`,
    JSON.stringify({ name, private: true, exports: { ".": "./src/index.ts" }, ...extra }),
  );
}

function ruleForDir(dir: string): PackageDepRule {
  const r = RULES.find((x) => x.dir === dir);
  if (!r) {
    throw new Error(`no rule for ${dir}`);
  }
  return r;
}

function ruleIdsFor(rule: PackageDepRule, zones: ReadonlyArray<ZoneRule> = []): Array<string> {
  return runRulesAgainst(tempDir, [rule], zones).violations.map(({ ruleId }) => ruleId);
}

const OPEN = {
  srcOnly: true,
  transitionalWorkspace: [],
  allowedExternal: [],
  forbidNode: false,
  governDevDependencies: false,
} as const;

const hostRule: PackageDepRule = {
  ...OPEN,
  ruleId: "R-HOST",
  dir: "packages/host",
  allowedWorkspace: ["@enduragent/contract", "@enduragent/plugin-*"],
};

const pluginRule: PackageDepRule = {
  ...OPEN,
  ruleId: "R-PLUGIN",
  dir: "packages/plugin-*",
  allowedWorkspace: ["@enduragent/shared", "@enduragent/host/plugin"],
};

const clientRule: PackageDepRule = {
  ...OPEN,
  ruleId: "R-CLIENT",
  dir: "packages/client",
  allowedWorkspace: ["@enduragent/contract"],
  forbidNode: true,
};

describe("R-ALL completeness", () => {
  it("passes when every workspace folder has exactly one rule", () => {
    writePackage("packages/host", "@enduragent/host");
    writePackage("packages/plugin-x", "@enduragent/plugin-x");
    expect(checkCompleteness(tempDir, [hostRule, pluginRule])).toEqual([]);
  });

  it.each([
    ["a package no rule governs", [hostRule], "packages/plugin-x/package.json"],
    ["a package two rules govern", [hostRule, hostRule, pluginRule], "packages/host/package.json"],
  ])("flags %s", (_label, rules, file) => {
    writePackage("packages/host", "@enduragent/host");
    writePackage("packages/plugin-x", "@enduragent/plugin-x");
    expect(checkCompleteness(tempDir, rules)).toEqual([
      expect.objectContaining({ ruleId: "R-ALL", file }),
    ]);
  });

  it("flags a folder without a package.json and a name used twice", () => {
    writePackage("packages/host", "@enduragent/host");
    writePackage("apps/host", "@enduragent/host");
    write("packages/plugin-x/src/index.ts", "export const value = 1;\n");
    const appRule = { ...hostRule, dir: "apps/host" };
    expect(
      checkCompleteness(tempDir, [hostRule, appRule, pluginRule]).map(({ file }) => file),
    ).toEqual([
      "packages/host/package.json",
      "packages/plugin-x/package.json",
      "apps/host/package.json",
    ]);
  });

  it("fails the run when the root holds nothing to scan", () => {
    expect(main([tempDir])).toBe(1);
    expect(main([join(tempDir, "missing")])).toBe(1);
  });

  it("fails the run for a package that is scanned by no rule", () => {
    writePackage("packages/domain", "@enduragent/domain");
    write("packages/domain/src/index.ts", "export const value = 1;\n");
    expect(main([tempDir])).toBe(0);
    writePackage("packages/sneaky", "@enduragent/sneaky");
    write("packages/sneaky/src/index.ts", `import "node:fs";\n`);
    expect(main([tempDir])).toBe(1);
  });
});

describe("zones", () => {
  const pkg = "packages/client";
  const zones: ReadonlyArray<ZoneRule> = [
    { ruleId: "Z-ROOT", pkg, zone: ".", mayImport: ["core#entry", "other#entry"] },
    { ruleId: "Z-CORE", pkg, zone: "core", entry: "index.ts", mayImport: [] },
    {
      ruleId: "Z-PART",
      pkg,
      zone: "parts/*",
      entry: "index.ts",
      mayImport: ["core#entry"],
      allowedWorkspace: [],
    },
    { ruleId: "Z-OTHER", pkg, zone: "other", entry: "index.ts", mayImport: ["core"] },
  ];
  const wildcardZones: ReadonlyArray<ZoneRule> = [
    { ruleId: "Z-ANY", pkg, zone: "*", entry: "index.ts", mayImport: ["core"] },
    { ruleId: "Z-CORE", pkg, zone: "core", entry: "index.ts", mayImport: [] },
  ];

  function zoneIds(table: ReadonlyArray<ZoneRule>, file: string, source: string): Array<string> {
    writePackage("packages/contract", "@enduragent/contract");
    writePackage(pkg, "@enduragent/client", {
      dependencies: { "@enduragent/contract": "workspace:*" },
    });
    write(`${pkg}/src/core/index.ts`, "export const core = 1;\n");
    write(`${pkg}/src/core/inner.ts`, "export const inner = 1;\n");
    write(`${pkg}/src/parts/a/index.ts`, "export const a = 1;\n");
    write(`${pkg}/src/parts/b/index.ts`, "export const b = 1;\n");
    write(`${pkg}/src/other/index.ts`, "export const other = 1;\n");
    write(`${pkg}/logo.png`, "a stand-in for an image\n");
    write(`${pkg}/src/${file}`, `${source}\n`);
    return ruleIdsFor(clientRule, table);
  }

  it.each([
    ["its own folder", "parts/a/x.ts", 'import "./index.ts";\nimport "./deep/y.ts";'],
    ["an entry by file name", "parts/a/x.ts", 'import "../../core/index.ts";'],
    ["an entry by folder", "parts/a/x.ts", 'import "../../core";'],
    ["an entry without extension", "parts/a/x.ts", 'import "../../core/index";'],
    ["an entry through the alias", "parts/a/x.ts", 'import "@/core";'],
    ["an inner file where no entry is asked", "other/x.ts", 'import "../core/inner.ts";'],
    ["a listed entry from a root file", "x.ts", 'import "./other/index.ts";'],
    ["anything from a test file", "parts/a/x.test.ts", 'import "../b/index.ts";'],
    ["an image of the package that is in no zone", "parts/a/x.ts", 'import "../../../logo.png";'],
  ])("passes an import of %s", (_label, file, source) => {
    expect(zoneIds(zones, file, source)).toEqual([]);
  });

  it.each([
    ["a sibling of the same pattern", "parts/a/x.ts", "../b/index.ts", "Z-PART"],
    ["an inner file past the entry", "parts/a/x.ts", "../../core/inner.ts", "Z-PART"],
    ["an inner file through the alias", "parts/a/x.ts", "@/core/inner", "Z-PART"],
    ["a zone that is not listed", "parts/a/x.ts", "../../other/index.ts", "Z-PART"],
    ["a zone by a path that goes up and down again", "parts/a/x.ts", "../../parts/b", "Z-PART"],
    ["a root file", "core/x.ts", "../x.ts", "Z-CORE"],
    ["an entry a root file does not list", "x.ts", "./parts/a/index.ts", "Z-ROOT"],
    ["a workspace package the zone narrows away", "parts/a/x.ts", "@enduragent/contract", "Z-PART"],
    ["a file that is in no zone", "parts/a/x.ts", "../loose.ts", "Z-NONE"],
    ["a file outside src", "parts/a/x.ts", "../../../config.ts", "Z-NONE"],
    ["an image that does not exist", "parts/a/x.ts", "../../../missing.png", "Z-NONE"],
  ])("flags an import of %s", (_label, file, specifier, ruleId) => {
    expect(zoneIds(zones, file, `import "${specifier}";`)).toEqual([ruleId]);
  });

  it("flags a source file and a test file outside every zone, but not the testing folder", () => {
    write(`${pkg}/src/testing/sim.ts`, "export const sim = 1;\n");
    write(`${pkg}/src/parts/loose.test.ts`, "export const test = 1;\n");
    expect(zoneIds(zones, "parts/loose.ts", "export const loose = 1;")).toEqual([
      "Z-NONE",
      "Z-NONE",
    ]);
  });

  it("lets an exact row win over a wildcard row", () => {
    expect(zoneIds(wildcardZones, "other/x.ts", 'import "../core/inner.ts";')).toEqual([]);
    expect(zoneIds(wildcardZones, "core/x.ts", 'import "../other/index.ts";')).toEqual(["Z-CORE"]);
    expect(zoneIds(wildcardZones, "other/y.ts", 'import "../parts/a/index.ts";')).toEqual([
      "Z-CORE",
      "Z-ANY",
    ]);
  });
});

describe("the tables", () => {
  it("gives every row and every zone its own id", () => {
    const ids = [...RULES, ...ZONES].map(({ ruleId }) => ruleId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("puts every zone in a package that has a row and scans only src", () => {
    for (const zone of ZONES) {
      expect(RULES.find(({ dir }) => dir === zone.pkg)).toMatchObject({ srcOnly: true });
    }
  });

  it("lets a zone only narrow the lists of its package", () => {
    for (const zone of ZONES) {
      const row = ruleForDir(zone.pkg);
      for (const entry of zone.allowedWorkspace ?? []) {
        expect(row.allowedWorkspace).toContain(entry);
      }
      for (const entry of zone.allowedExternal ?? []) {
        expect(row.allowedExternal).toContain(entry);
      }
    }
  });

  it("names only zones of the same package, and an entry file wherever #entry is used", () => {
    for (const zone of ZONES) {
      for (const edge of zone.mayImport) {
        const name = edge.replace("#entry", "");
        const targets = ZONES.filter((other) => other.pkg === zone.pkg && other.zone === name);
        expect(targets, `${zone.ruleId} -> ${edge}`).toHaveLength(1);
        expect(targets[0]?.entry !== undefined || !edge.endsWith("#entry"), edge).toBe(true);
      }
    }
  });

  it("allows storage-node in no source list", () => {
    for (const { allowedWorkspace, allowedManifestWorkspace } of RULES) {
      expect([...allowedWorkspace, ...(allowedManifestWorkspace ?? [])]).not.toContain(
        "@enduragent/storage-node",
      );
    }
  });
});

function reportedRuleIds(): Array<string> {
  return [
    ...runRulesAgainst(tempDir, RULES, ZONES).violations,
    ...checkCompleteness(tempDir, RULES),
    ...checkPrivatePackages(tempDir),
  ]
    .map(({ ruleId }) => ruleId)
    .sort();
}

describe("the end-state tree", () => {
  it("passes when it is clean, with every row present and every file scanned", () => {
    writeFixtureTree(tempDir);
    const result = runRulesAgainst(tempDir, RULES, ZONES);
    expect(reportedRuleIds()).toEqual([]);
    expect(result.notPresent).toEqual([]);
    expect(result.warnEdges).toEqual([]);
    expect(result.scannedFileCount).toBe(Object.keys(CLEAN_FILES).length);
    expect(main([tempDir])).toBe(0);
  });

  it.each(PLANTS)("catches $name", ({ overlay, expected }) => {
    writeFixtureTree(tempDir, overlay);
    expect(reportedRuleIds()).toEqual([...expected].sort());
    expect(main([tempDir])).toBe(1);
  });

  it("has a planted violation for every row and every zone of the tables", () => {
    const caught = new Set(PLANTS.flatMap(({ expected }) => expected));
    for (const { ruleId } of [...RULES, ...ZONES]) {
      expect(caught, ruleId).toContain(ruleId);
    }
    for (const ruleId of [
      "R-ALL",
      "R7",
      "R-ESCAPE",
      "R-EXPORTS",
      "R-DECLARED",
      "R-TESTONLY",
      "R-COMPUTED",
      "R-AMBIENT",
      "Z-NONE",
    ]) {
      expect(caught, ruleId).toContain(ruleId);
    }
  });
});
