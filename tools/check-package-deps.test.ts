import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  RULES,
  ZONES,
  checkBuiltDependencyGraph,
  checkBuiltEntries,
  checkCompleteness,
  checkPrivatePackages,
  externalRoot,
  main,
  matchesEntry,
  packageRoot,
  runRulesAgainst,
} from "./check-package-deps.ts";
import type { BuiltEntryRule, PackageDepRule, ZoneRule } from "./check-package-deps.ts";

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "package-deps-lint-"));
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

function writeJson(rel: string, obj: unknown): string {
  return write(rel, JSON.stringify(obj, null, 2));
}

type ManifestBlock = Readonly<Record<string, string | null>>;

function writePackage(
  dir: string,
  name: string,
  extra: Readonly<Record<string, ManifestBlock>> = {},
): void {
  writeJson(`${dir}/package.json`, {
    name,
    private: true,
    exports: { ".": "./src/index.ts" },
    ...extra,
  });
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

function violationsFor(rule: PackageDepRule): number {
  return ruleIdsFor(rule).length;
}

const rDomain = ruleForDir("packages/domain");
const rMobile = ruleForDir("apps/mobile");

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
  allowedManifestWorkspace: ["@enduragent/shared", "@enduragent/host"],
};

const legacyRule: PackageDepRule = {
  ...OPEN,
  ruleId: "R-LEGACY",
  dir: "packages/legacy",
  allowedWorkspace: ["@enduragent/contract"],
  transitionalWorkspace: ["@enduragent/host", "@enduragent/shared"],
};

const clientRule: PackageDepRule = {
  ...OPEN,
  ruleId: "R-CLIENT",
  dir: "packages/client",
  allowedWorkspace: ["@enduragent/contract"],
  forbidNode: true,
};

describe("relative and alias imports", () => {
  it.each([
    'import { value } from "../../../apps/mobile/src/index.ts";',
    'import "../../../apps/mobile/src/index.ts";',
    'export { value } from "../../../apps/mobile/src/index.ts";',
    'export * from "../../../apps/mobile/src/index.ts";',
    'export const value = import("../../../apps/mobile/src/index.ts");',
    'export const value = require("../../../apps/mobile/src/index.ts");',
    'import value = require("../../../apps/mobile/src/index.ts");',
    'export type Value = import("../../../apps/mobile/src/index.ts").Value;',
  ])("rejects a relative import of another package: %s", (source) => {
    writePackage("apps/mobile", "@enduragent/mobile");
    write("apps/mobile/src/index.ts", "export const value = 1;");
    const file = write("packages/domain/src/bad.ts", source);
    expect(runRulesAgainst(tempDir, [rDomain]).violations).toEqual([
      expect.objectContaining({
        file,
        specifier: "../../../apps/mobile/src/index.ts",
        ruleId: "R-ESCAPE",
      }),
    ]);
    expect(main([tempDir])).toBe(1);
  });

  it("keeps same-package imports and rejects every path out of the package", () => {
    writePackage("packages/domain", "@enduragent/domain");
    write("packages/domain/src/index.ts", "export const value = 1;");
    writePackage("apps/mobile", "@enduragent/mobile");
    write(
      "apps/mobile/src/ok.ts",
      [
        'import "./helper.ts";',
        'import "../test/helper.ts";',
        'import "@/helper.ts";',
        'import ".";',
        'import "../../../tools/helper.ts";',
        'import "../../../packages/domain/src/index.ts";',
        'import "@/../../../packages/domain/src/index.ts";',
        'import "/etc/hosts";',
      ].join("\n"),
    );
    expect(
      runRulesAgainst(tempDir, [rMobile]).violations.map(({ specifier, ruleId }) => [
        specifier,
        ruleId,
      ]),
    ).toEqual([
      ["../../../tools/helper.ts", "R-ESCAPE"],
      ["../../../packages/domain/src/index.ts", "R-ESCAPE"],
      ["@/../../../packages/domain/src/index.ts", "R-ESCAPE"],
      ["/etc/hosts", "R-ESCAPE"],
    ]);
  });

  it("rejects a relative import even where a transitional entry names the package", () => {
    writePackage("packages/host", "@enduragent/host");
    write("packages/legacy/src/shim.ts", 'export * from "../../host/src/index.ts";');
    const result = runRulesAgainst(tempDir, [legacyRule]);
    expect(result.violations.map(({ ruleId }) => ruleId)).toEqual(["R-ESCAPE"]);
    expect(result.warnEdges).toEqual([]);
  });

  it("resolves imports across workspace groups and normalizes parent segments", () => {
    writePackage("apps/mobile", "@enduragent/mobile");
    write(
      "packages/domain/src/bad.tsx",
      'import "../../../packages/other/../../apps/mobile/src/index.ts";',
    );
    expect(ruleIdsFor(rDomain)).toEqual(["R-ESCAPE"]);
  });

  it.each([
    "src/contracts/plugin",
    "src/contracts/plugin/index.ts",
    "dist/contracts/plugin/index.js",
    "src/plugin.ts",
    "src/index.ts",
    "src/plugin/private.ts",
  ])("rejects a relative path into the host, exported or not: %s", (target) => {
    writePackage("packages/host", "@enduragent/host", {
      exports: { "./plugin": "./dist/contracts/plugin/index.js" },
    });
    write("packages/plugin-x/src/bad.ts", `export * from "../../host/${target}";`);
    expect(ruleIdsFor(pluginRule)).toEqual(["R-ESCAPE"]);
  });
});

describe("R1 domain purity", () => {
  it("R1 flags a node: prefixed import", () => {
    write("packages/domain/src/bad.ts", `import { readFileSync } from "node:fs";\n`);
    expect(ruleIdsFor(rDomain)).toEqual(["R1"]);
  });

  it("R1 flags a bare Node builtin import", () => {
    write("packages/domain/src/bad.ts", `import fs from "fs";\n`);
    expect(violationsFor(rDomain)).toBe(1);
  });

  it("R1 flags a require() of a builtin", () => {
    write("packages/domain/src/bad.ts", `const fs = require("node:fs");\nexport const x = fs;\n`);
    expect(violationsFor(rDomain)).toBe(1);
  });

  it("R1 flags a dynamic import of a builtin", () => {
    write(
      "packages/domain/src/bad.ts",
      `export async function f() {\n  return await import("node:path");\n}\n`,
    );
    expect(violationsFor(rDomain)).toBe(1);
  });

  it("R1 flags a workspace import (domain imports nothing)", () => {
    write(
      "packages/domain/src/bad.ts",
      `import { z } from "@enduragent/mobile";\nexport const x = z;\n`,
    );
    expect(ruleIdsFor(rDomain)).toEqual(["R1"]);
  });

  it.each(["dependencies", "peerDependencies", "devDependencies"])(
    "R1 flags an @enduragent dependency in the manifest: %s",
    (block) => {
      write("packages/domain/src/clean.ts", `export const x = 1;\n`);
      writePackage("packages/domain", "@enduragent/domain", {
        [block]: { "@enduragent/mobile": "workspace:*" },
      });
      expect(ruleIdsFor(rDomain)).toEqual(["R1"]);
    },
  );

  it("R1 passes a clean domain (zod + relative imports)", () => {
    write(
      "packages/domain/src/clean.ts",
      `import { z } from "zod";\nimport { helper } from "./helper.ts";\nexport const x = z ?? helper;\n`,
    );
    write("packages/domain/src/helper.ts", `export const helper = 1;\n`);
    writePackage("packages/domain", "@enduragent/domain", {
      dependencies: { zod: "1.0.0" },
      devDependencies: { "@types/node": "1.0.0", typescript: "1.0.0" },
    });
    expect(violationsFor(rDomain)).toBe(0);
  });

  it("R1 flags an allowed external that the manifest does not declare", () => {
    write("packages/domain/src/bad.ts", `import { z } from "zod";\nexport const x = z;\n`);
    writePackage("packages/domain", "@enduragent/domain", { devDependencies: { zod: "1.0.0" } });
    expect(ruleIdsFor(rDomain)).toEqual(["R-DECLARED"]);
  });

  it("R1 flags a build tool as a source import and as a runtime dependency", () => {
    write("packages/domain/src/bad.ts", `import ts from "typescript";\nexport const x = ts;\n`);
    writePackage("packages/domain", "@enduragent/domain", {
      dependencies: { typescript: "1.0.0" },
    });
    expect(ruleIdsFor(rDomain)).toEqual(["R1", "R1"]);
  });

  it.each([
    "react",
    "react-native",
    "expo",
    "expo-router",
    "expo-constants",
    "react-native-safe-area-context",
  ])("R1 rejects a UI framework package in the manifest and the source: %s", (dependency) => {
    writePackage("packages/domain", "@enduragent/domain", {
      dependencies: { [dependency]: "1.0.0" },
    });
    expect(violationsFor(rDomain)).toBe(1);
    write("packages/domain/src/bad.ts", `import "${dependency}";`);
    expect(violationsFor(rDomain)).toBe(2);
  });
});

describe("test files", () => {
  const testSource = `import { expect } from "vitest";\nimport { readFileSync } from "node:fs";\nexport const x = expect ?? readFileSync;\n`;

  it("scans a co-located test file and passes declared tools and Node builtins", () => {
    write("packages/domain/src/clean.test.ts", testSource);
    writePackage("packages/domain", "@enduragent/domain", {
      devDependencies: { vitest: "1.0.0" },
    });
    const result = runRulesAgainst(tempDir, [rDomain]);
    expect(result.violations).toEqual([]);
    expect(result.scannedFileCount).toBe(1);
  });

  it("flags a test file that imports a tool its package does not declare", () => {
    write("packages/domain/src/clean.test.ts", testSource);
    writePackage("packages/domain", "@enduragent/domain");
    expect(runRulesAgainst(tempDir, [rDomain]).violations).toEqual([
      expect.objectContaining({ ruleId: "R-DECLARED", specifier: "vitest" }),
    ]);
  });

  it("holds devDependencies to the row's lists, so a test cannot bring in a UI library", () => {
    write("packages/domain/src/bad.test.ts", `import "react-native";\n`);
    writePackage("packages/domain", "@enduragent/domain", {
      devDependencies: { "react-native": "1.0.0" },
    });
    expect(runRulesAgainst(tempDir, [rDomain]).violations).toEqual([
      expect.objectContaining({ ruleId: "R1", file: "packages/domain/package.json" }),
    ]);
  });

  it.each([
    ["a test file", "packages/client/src/a.test.ts", []],
    ["a file in the testing folder", "packages/client/src/testing/sim.ts", []],
    ["a source file", "packages/client/src/a.ts", ["R-TESTONLY", "R-TESTONLY", "R-TESTONLY"]],
  ])("lets only test code import test code: %s", (_label, file, expected) => {
    writePackage("packages/contract", "@enduragent/contract", {
      exports: { ".": "./src/index.ts", "./testing": "./src/testing/index.ts" },
    });
    writePackage("packages/client", "@enduragent/client", {
      dependencies: { "@enduragent/contract": "workspace:*" },
    });
    write("packages/client/src/testing/index.ts", "export const fake = 1;\n");
    write("packages/client/src/b.test.ts", "export const helper = 1;\n");
    write(
      file,
      `import "@enduragent/contract/testing";\nimport "./${file.includes("/testing/") ? "" : "testing/"}index.ts";\nimport "${file.includes("/testing/") ? "../" : "./"}b.test.ts";\n`,
    );
    expect(ruleIdsFor(clientRule)).toEqual(expected);
  });
});

describe("R8 composition root", () => {
  it("R8 flags importing a workspace package outside the allowlist", () => {
    write(
      "apps/mobile/src/bad.ts",
      `import { z } from "@enduragent/other";\nexport const x = z;\n`,
    );
    expect(ruleIdsFor(rMobile)).toEqual(["R8"]);
  });

  it("R8 passes the domain and the app framework when they are exported and declared", () => {
    writePackage("packages/domain", "@enduragent/domain");
    write(
      "apps/mobile/src/ok.tsx",
      `import { SPORTS } from "@enduragent/domain";\nimport { Text } from "react-native";\nimport { Stack } from "expo-router";\nexport const x = [SPORTS, Text, Stack];\n`,
    );
    writePackage("apps/mobile", "@enduragent/mobile", {
      dependencies: {
        "@enduragent/domain": "workspace:*",
        "expo-router": "1.0.0",
        "react-native": "1.0.0",
      },
    });
    expect(violationsFor(rMobile)).toBe(0);
  });

  it.each([
    ["a Node builtin", `import { readFileSync } from "node:fs";`, "R8"],
    ["an external that is not on the closed list", `import pad from "left-pad";`, "R8"],
    [
      "a listed external that is not declared",
      `import { Text } from "react-native";`,
      "R-DECLARED",
    ],
    ["a deep path past the exports map", `import "@enduragent/domain/src/x.ts";`, "R-EXPORTS"],
    ["a subpath the target blocks", `import "@enduragent/domain/blocked";`, "R-EXPORTS"],
    ["an allowed package that no folder provides", `import "@enduragent/coach";`, "R-EXPORTS"],
    ["an exported package that is not declared", `import "@enduragent/recorder";`, "R-DECLARED"],
  ])("R8 flags %s", (_label, source, ruleId) => {
    writePackage("packages/domain", "@enduragent/domain", {
      exports: { ".": "./src/index.ts", "./blocked": null },
    });
    writePackage("packages/recorder", "@enduragent/recorder");
    writePackage("apps/mobile", "@enduragent/mobile", {
      dependencies: { "@enduragent/domain": "workspace:*" },
    });
    write("apps/mobile/src/bad.ts", `${source}\n`);
    expect(ruleIdsFor(rMobile)).toEqual([ruleId]);
  });

  it("R8 passes an exact declared public owning-package self-subpath", () => {
    writePackage("apps/mobile", "@enduragent/mobile", {
      exports: { "./home": "./src/home/index.ts" },
    });
    write(
      "apps/mobile/src/ok.ts",
      `import { home } from "@enduragent/mobile/home";\nexport const x = home;\n`,
    );
    expect(violationsFor(rMobile)).toBe(0);
  });

  it.each([
    ["the owning-package root", "@enduragent/mobile"],
    ["an undeclared owning-package subpath", "@enduragent/mobile/home/internal"],
    ["a blocked owning-package subpath", "@enduragent/mobile/blocked"],
  ])("R8 flags a self-import of %s", (_label, specifier) => {
    writePackage("apps/mobile", "@enduragent/mobile", {
      exports: { ".": "./src/index.ts", "./home": "./src/home/index.ts", "./blocked": null },
    });
    write("apps/mobile/src/bad.ts", `import { x } from "${specifier}";\nexport const y = x;\n`);
    expect(violationsFor(rMobile)).toBe(1);
  });
});

describe("glob and transitional workspace entries", () => {
  it.each(["@enduragent/shared", "@enduragent/legacy"])(
    "flags the host importing a package outside its allowlist: %s",
    (specifier) => {
      write("packages/host/src/bad.ts", `import { x } from "${specifier}";\nexport const y = x;\n`);
      expect(violationsFor(hostRule)).toBe(1);
    },
  );

  it("passes the host importing an exact entry and a glob entry", () => {
    writePackage("packages/contract", "@enduragent/contract");
    writePackage("packages/plugin-x", "@enduragent/plugin-x");
    writePackage("packages/host", "@enduragent/host", {
      dependencies: {
        "@enduragent/contract": "workspace:*",
        "@enduragent/plugin-x": "workspace:*",
      },
    });
    write(
      "packages/host/src/ok.ts",
      `import { a } from "@enduragent/contract";\nimport { b } from "@enduragent/plugin-x";\nexport const y = a ?? b;\n`,
    );
    expect(violationsFor(hostRule)).toBe(0);
  });

  it.each(["@enduragent/host", "@enduragent/shared"])(
    "passes a transitional source edge but surfaces the WARN: %s",
    (target) => {
      writePackage(`packages/${packageRoot(target).slice("@enduragent/".length)}`, target);
      writePackage("packages/legacy", "@enduragent/legacy", {
        dependencies: { [target]: "workspace:*" },
      });
      write("packages/legacy/src/shim.ts", `import { e } from "${target}";\nexport const y = e;\n`);
      const result = runRulesAgainst(tempDir, [legacyRule]);
      expect(result.violations).toHaveLength(0);
      expect(result.warnEdges).toEqual([{ dir: "packages/legacy", target }]);
    },
  );

  it("surfaces a transitional manifest edge once", () => {
    writePackage("packages/host", "@enduragent/host");
    write("packages/legacy/src/shim.ts", 'export * from "@enduragent/host";');
    writePackage("packages/legacy", "@enduragent/legacy", {
      dependencies: { "@enduragent/host": "workspace:*" },
    });
    const result = runRulesAgainst(tempDir, [legacyRule]);
    expect(result.violations).toHaveLength(0);
    expect(result.warnEdges).toEqual([{ dir: "packages/legacy", target: "@enduragent/host" }]);
  });

  it("flags an edge that is neither allowed nor transitional", () => {
    write(
      "packages/legacy/src/bad.ts",
      `import { x } from "@enduragent/plugin-x";\nexport const y = x;\n`,
    );
    expect(violationsFor(legacyRule)).toBe(1);
  });
});

describe("glob rule dirs and subpath entries", () => {
  it("flags a plugin importing the host root instead of the subpath", () => {
    write(
      "packages/plugin-x/src/bad.ts",
      `import { e } from "@enduragent/host";\nexport const y = e;\n`,
    );
    expect(violationsFor(pluginRule)).toBe(1);
  });

  it("passes a host owner manifest with a plugin-subpath source import", () => {
    writePackage("packages/host", "@enduragent/host", {
      exports: { "./plugin": "./src/plugin.ts" },
    });
    writePackage("packages/plugin-x", "@enduragent/plugin-x", {
      dependencies: { "@enduragent/host": "workspace:*" },
    });
    write(
      "packages/plugin-x/src/ok.ts",
      `import { e } from "@enduragent/host/plugin";\nexport const y = e;\n`,
    );
    expect(violationsFor(pluginRule)).toBe(0);
  });

  it("passes a plugin importing an exact workspace entry", () => {
    writePackage("packages/shared", "@enduragent/shared");
    writePackage("packages/plugin-x", "@enduragent/plugin-x", {
      dependencies: { "@enduragent/shared": "workspace:*" },
    });
    write(
      "packages/plugin-x/src/ok.ts",
      `import { k } from "@enduragent/shared";\nexport const y = k;\n`,
    );
    expect(violationsFor(pluginRule)).toBe(0);
  });

  it("governs every directory the glob matches", () => {
    for (const name of ["plugin-x", "plugin-y"]) {
      write(
        `packages/${name}/src/bad.ts`,
        `import { c } from "@enduragent/legacy";\nexport const y = c;\n`,
      );
    }
    expect(runRulesAgainst(tempDir, [pluginRule]).violations.map(({ pkg }) => pkg)).toEqual([
      "packages/plugin-x",
      "packages/plugin-y",
    ]);
  });
});

describe("closed external allowlist", () => {
  it("allows only globals, relative modules, and the contract in source and runtime manifest", () => {
    writePackage("packages/contract", "@enduragent/contract");
    write(
      "packages/client/src/ok.ts",
      `import type { Contract } from "@enduragent/contract";\nimport { local } from "./local.ts";\nexport const socket: WebSocket | null = null;\nexport const signal: AbortSignal | null = null;\nexport const timer = setTimeout;\nexport const value: Contract | null = local;\n`,
    );
    write("packages/client/src/local.ts", `export const local = null;\n`);
    writePackage("packages/client", "@enduragent/client", {
      dependencies: { "@enduragent/contract": "workspace:*" },
    });
    expect(violationsFor(clientRule)).toBe(0);
  });

  it.each([
    [`import value from "ws";\nexport { value };\n`, "ws"],
    [
      `import type { Config } from 'other-external';\nexport const value: Config | null = null;\n`,
      "other-external",
    ],
    [`import 'ws';\n`, "ws"],
    [`export { value } from 'other-external';\n`, "other-external"],
    [`export const value = import("ws");\n`, "ws"],
    [`export const value = require('other-external');\n`, "other-external"],
    [`import value = require("ws");\nexport { value };\n`, "ws"],
    [`export type Value = import("other-external").Value;\n`, "other-external"],
    [`import { readFileSync } from "node:fs";\nexport { readFileSync };\n`, "node:fs"],
    [`import fs from 'fs';\nexport { fs };\n`, "fs"],
  ])("rejects closed source import form for %s", (source, specifier) => {
    write("packages/client/src/bad.ts", source);
    writePackage("packages/client", "@enduragent/client");
    const result = runRulesAgainst(tempDir, [clientRule]);
    expect(result.violations.map((violation) => violation.specifier)).toEqual([specifier]);
  });

  it.each([
    ["a computed import()", "export const load = (name: string) => import(name);\n"],
    ["a computed require()", "export const load = (name: string) => require(name);\n"],
    ["a template with a hole", "export const load = (name: string) => import(`./${name}.ts`);\n"],
  ])("rejects %s in a source file", (_label, source) => {
    write("packages/client/src/bad.ts", source);
    writePackage("packages/client", "@enduragent/client");
    const result = runRulesAgainst(tempDir, [clientRule]);
    expect(result.violations.map((violation) => violation.ruleId)).toEqual(["R-COMPUTED"]);
  });

  it.each([
    ["declare const", "declare const fetch: (url: string) => Promise<number>;\n"],
    ["declare function", "declare function setTimeout(run: () => void, ms: number): number;\n"],
    ["declare class", "declare class WebSocket {}\n"],
    ["declare global", "declare global {\n  var localStorage: object;\n}\nexport {};\n"],
    ["declare in a .d.ts file", "declare const process: { env: object };\n", "globals.d.ts"],
  ])("rejects %s in a source file", (_label, source, file = "bad.ts") => {
    write(`packages/client/src/${file}`, source);
    writePackage("packages/client", "@enduragent/client");
    const result = runRulesAgainst(tempDir, [clientRule]);
    expect(result.violations.map((violation) => violation.ruleId)).toEqual(["R-AMBIENT"]);
  });

  it("passes a declare statement in a test file and a module augmentation", () => {
    write("packages/client/src/fake.test.ts", "declare const fetch: () => number;\n");
    write(
      "packages/client/src/augment.ts",
      'declare module "some-library" {\n  interface Options {\n    strict: true;\n  }\n}\nexport {};\n',
    );
    writePackage("packages/client", "@enduragent/client");
    expect(violationsFor(clientRule)).toBe(0);
  });

  it("passes a computed import in a test file and a template without a hole", () => {
    write(
      "packages/client/src/load.test.ts",
      "export const load = (name: string) => import(name);\n",
    );
    write("packages/client/src/local.ts", "export const local = null;\n");
    write("packages/client/src/ok.ts", "export const value = import(`./local.ts`);\n");
    writePackage("packages/client", "@enduragent/client");
    expect(violationsFor(clientRule)).toBe(0);
  });

  it("rejects an external runtime manifest dependency", () => {
    write("packages/client/src/ok.ts", `export const value = 1;\n`);
    writePackage("packages/client", "@enduragent/client", {
      dependencies: { "@enduragent/contract": "workspace:*", ws: "^8.20.0" },
    });
    const result = runRulesAgainst(tempDir, [clientRule]);
    expect(result.violations.map((violation) => violation.specifier)).toEqual(["ws"]);
  });

  it("allows only the Node builtins a row names", () => {
    const nodeRule: PackageDepRule = {
      ...clientRule,
      ruleId: "R-NODE",
      allowedNode: ["node:sqlite"],
    };
    write("packages/client/src/driver.ts", `import "node:sqlite";\nimport "node:fs";\n`);
    expect(runRulesAgainst(tempDir, [nodeRule]).violations).toEqual([
      expect.objectContaining({ ruleId: "R-NODE", specifier: "node:fs" }),
    ]);
  });

  it("checks devDependencies only where the row asks for it", () => {
    write("packages/client/src/ok.ts", `export const value = 1;\n`);
    writePackage("packages/client", "@enduragent/client", { devDependencies: { ws: "1.0.0" } });
    expect(violationsFor(clientRule)).toBe(0);
    expect(ruleIdsFor({ ...clientRule, governDevDependencies: true })).toEqual(["R-CLIENT"]);
    expect(violationsFor({ ...clientRule, governDevDependencies: true, devExternal: ["ws"] })).toBe(
      0,
    );
  });
});

describe("R7 names and private packages", () => {
  it("R7 flags an @enduragent package without private:true", () => {
    writeJson("packages/leaky/package.json", { name: "@enduragent/leaky" });
    expect(checkPrivatePackages(tempDir)).toHaveLength(1);
  });

  it("R7 passes an @enduragent package with private:true", () => {
    writeJson("packages/tight/package.json", { name: "@enduragent/tight", private: true });
    expect(checkPrivatePackages(tempDir)).toHaveLength(0);
  });

  it("R7 flags a workspace package without the @enduragent/ scope", () => {
    writeJson("packages/plain/package.json", { name: "plain-utils", private: true });
    expect(checkPrivatePackages(tempDir)).toEqual([
      expect.objectContaining({ ruleId: "R7", name: "plain-utils" }),
    ]);
  });
});

describe("built entries", () => {
  const catalogEntry: BuiltEntryRule = {
    dir: "packages/contract",
    entry: "dist/catalog.js",
    forbiddenPackages: ["@enduragent/legacy", "@enduragent/host"],
  };

  it("accepts a self-contained graph", () => {
    const entry = write(
      "packages/contract/dist/catalog.js",
      'import { provider } from "./provider.js";\nexport const catalog = provider;\n',
    );
    write("packages/contract/dist/provider.js", 'export const provider = "example";\n');
    expect(checkBuiltEntries(tempDir, [catalogEntry])).toEqual([]);
    expect(checkBuiltDependencyGraph({ entry, forbiddenPackages: [] }).scannedFileCount).toBe(2);
  });

  it.each(["node:fs", "fs", "@enduragent/legacy", "@enduragent/host/private", "missing"])(
    "rejects the runtime dependency %s",
    (specifier) => {
      write(
        "packages/contract/dist/catalog.js",
        `import value from "${specifier}";\nexport { value };\n`,
      );
      expect(checkBuiltEntries(tempDir, [catalogEntry])).toHaveLength(1);
    },
  );

  it("reports a missing build only when the package exists", () => {
    expect(checkBuiltEntries(tempDir, [catalogEntry])).toEqual([]);
    write("packages/contract/src/catalog.ts", "export const catalog = 1;\n");
    expect(checkBuiltEntries(tempDir, [catalogEntry])).toHaveLength(1);
  });
});

describe("skip-file marker", () => {
  it.each([
    `// package-deps-lint:skip-file\nimport { readFileSync } from "node:fs";\nexport const x = readFileSync;\n`,
    `export const marker = "package-deps-lint:skip-file";\nimport { readFileSync } from "node:fs";\nexport const x = readFileSync;\n`,
  ])("R1 scans a violating domain file that carries the old skip marker", (source) => {
    write("packages/domain/src/skipped.ts", source);
    expect(ruleIdsFor(rDomain)).toEqual(["R1"]);
  });
});

describe("matchers", () => {
  it("root entries allow subpaths; subpath entries never allow the root", () => {
    expect(matchesEntry("@enduragent/domain", "@enduragent/domain")).toBe(true);
    expect(matchesEntry("@enduragent/domain/foo", "@enduragent/domain")).toBe(true);
    expect(matchesEntry("@enduragent/host", "@enduragent/host/plugin")).toBe(false);
    expect(matchesEntry("@enduragent/host/plugin", "@enduragent/host/plugin")).toBe(true);
    expect(matchesEntry("@enduragent/plugin-x/migrate", "@enduragent/plugin-*")).toBe(true);
    expect(matchesEntry("@enduragent/plugins-foo", "@enduragent/plugin-*")).toBe(false);
  });

  it("packageRoot collapses a subpath to the @enduragent/<name> root", () => {
    expect(packageRoot("@enduragent/plugin-x/migrate")).toBe("@enduragent/plugin-x");
    expect(packageRoot("@enduragent/domain")).toBe("@enduragent/domain");
  });

  it("externalRoot names the package a specifier must be declared as", () => {
    expect(externalRoot("expo/fetch")).toBe("expo");
    expect(externalRoot("@react-native/metro-config/x")).toBe("@react-native/metro-config");
    expect(externalRoot("zod")).toBe("zod");
  });
});

describe("real repository", () => {
  it("the committed workspace is clean", { timeout: 15_000 }, () => {
    expect(main([])).toBe(0);
  });

  it("has no transitional edges", { timeout: 15_000 }, () => {
    expect(runRulesAgainst(".", RULES, ZONES).warnEdges).toEqual([]);
  });

  it("gives every workspace folder exactly one rule and scans it", { timeout: 15_000 }, () => {
    expect(checkCompleteness(".", RULES)).toEqual([]);
    expect(runRulesAgainst(".", RULES, ZONES).scannedFileCount).toBeGreaterThan(0);
  });
});
