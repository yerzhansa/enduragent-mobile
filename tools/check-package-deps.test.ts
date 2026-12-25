import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  RULES,
  checkBuiltDependencyGraph,
  checkBuiltEntries,
  checkPrivatePackages,
  main,
  matchesEntry,
  packageRoot,
  runRulesAgainst,
} from "./check-package-deps.ts";
import type { BuiltEntryRule, PackageDepRule } from "./check-package-deps.ts";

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

function ruleForDir(dir: string): PackageDepRule {
  const r = RULES.find((x) => x.dir === dir);
  if (!r) {
    throw new Error(`no rule for ${dir}`);
  }
  return r;
}

function violationsFor(rule: PackageDepRule): number {
  return runRulesAgainst(tempDir, [rule]).violations.length;
}

const rDomain = ruleForDir("packages/domain");
const rMobile = ruleForDir("apps/mobile");

const hostRule: PackageDepRule = {
  ruleId: "R-HOST",
  dir: "packages/host",
  srcOnly: true,
  allowedWorkspace: ["@enduragent/contract", "@enduragent/plugin-*"],
  transitionalWorkspace: [],
  forbidNode: false,
};

const pluginRule: PackageDepRule = {
  ruleId: "R-PLUGIN",
  dir: "packages/plugin-*",
  srcOnly: true,
  allowedWorkspace: ["@enduragent/shared", "@enduragent/host/plugin"],
  allowedManifestWorkspace: ["@enduragent/shared", "@enduragent/host"],
  transitionalWorkspace: [],
  forbidNode: false,
};

const legacyRule: PackageDepRule = {
  ruleId: "R-LEGACY",
  dir: "packages/legacy",
  srcOnly: true,
  allowedWorkspace: ["@enduragent/contract"],
  transitionalWorkspace: ["@enduragent/host", "@enduragent/shared"],
  forbidNode: false,
};

const clientRule: PackageDepRule = {
  ruleId: "R-CLIENT",
  dir: "packages/client",
  srcOnly: true,
  allowedWorkspace: ["@enduragent/contract"],
  transitionalWorkspace: [],
  allowedExternal: [],
  forbidNode: true,
};

describe("relative workspace imports", () => {
  it.each([
    'import { value } from "../../../apps/mobile/src/index.ts";',
    'import "../../../apps/mobile/src/index.ts";',
    'export { value } from "../../../apps/mobile/src/index.ts";',
    'export * from "../../../apps/mobile/src/index.ts";',
    'export const value = import("../../../apps/mobile/src/index.ts");',
    'export const value = require("../../../apps/mobile/src/index.ts");',
  ])("rejects a forbidden relative edge: %s", (source) => {
    writeJson("apps/mobile/package.json", { name: "@enduragent/mobile", private: true });
    write("apps/mobile/src/index.ts", "export const value = 1;");
    const file = write("packages/domain/src/bad.ts", source);
    expect(runRulesAgainst(tempDir, [rDomain]).violations).toEqual([
      expect.objectContaining({
        file,
        specifier: "../../../apps/mobile/src/index.ts",
        ruleId: "R1",
      }),
    ]);
    expect(main([tempDir])).toBe(1);
  });

  it("preserves same-package, shared-file, and allowed workspace imports", () => {
    writeJson("packages/domain/package.json", { name: "@enduragent/domain", private: true });
    write("packages/domain/src/index.ts", "export const value = 1;");
    writeJson("apps/mobile/package.json", { name: "@enduragent/mobile", private: true });
    write(
      "apps/mobile/src/ok.ts",
      [
        'import "./helper.ts";',
        'import "../test/helper.ts";',
        'import "../../../tools/helper.ts";',
        'import "../../../packages/domain/src/index.ts";',
      ].join("\n"),
    );
    expect(violationsFor(rMobile)).toBe(0);
    expect(main([tempDir])).toBe(0);
  });

  it("preserves transitional warnings for relative imports", () => {
    writeJson("packages/host/package.json", { name: "@enduragent/host", private: true });
    write("packages/legacy/src/shim.ts", 'export * from "../../host/src/index.ts";');
    const result = runRulesAgainst(tempDir, [legacyRule]);
    expect(result.violations).toHaveLength(0);
    expect(result.warnEdges).toEqual([{ dir: "packages/legacy", target: "@enduragent/host" }]);
  });

  it("resolves imports across workspace groups and normalizes parent segments", () => {
    writeJson("apps/mobile/package.json", { name: "@enduragent/mobile", private: true });
    write(
      "packages/domain/src/bad.tsx",
      'import "../../../packages/other/../../apps/mobile/src/index.ts";',
    );
    expect(violationsFor(rDomain)).toBe(1);
  });

  it.each([
    "src/contracts/plugin",
    "src/contracts/plugin/index.ts",
    "dist/contracts/plugin/index.js",
  ])("maps declared export targets independently of their file name: %s", (target) => {
    writeJson("packages/host/package.json", {
      name: "@enduragent/host",
      private: true,
      exports: { "./plugin": "./dist/contracts/plugin/index.js" },
    });
    write("packages/plugin-x/src/ok.ts", `export * from "../../host/${target}";`);
    expect(violationsFor(pluginRule)).toBe(0);
  });

  it("does not infer an allowed plugin export from a private file's name", () => {
    writeJson("packages/host/package.json", {
      name: "@enduragent/host",
      private: true,
      exports: { "./plugin": "./dist/contracts/plugin.js" },
    });
    write("packages/plugin-x/src/bad.ts", 'export * from "../../host/src/plugin.ts";');
    expect(violationsFor(pluginRule)).toBe(1);
  });

  it.each(["src/plugin.ts", "src/plugin.js", "dist/plugin.js"])(
    "allows the declared host plugin entry through %s",
    (target) => {
      writeJson("packages/host/package.json", {
        name: "@enduragent/host",
        private: true,
        exports: { "./plugin": { types: "./dist/plugin.d.ts", import: "./dist/plugin.js" } },
      });
      write("packages/plugin-x/src/ok.ts", `export * from "../../host/${target}";`);
      expect(violationsFor(pluginRule)).toBe(0);
    },
  );

  it.each([
    "src/index.ts",
    "src/runtime.ts",
    "src/plugin-internal.ts",
    "src/plugin/private.ts",
    "src/plugin/index.ts",
  ])("rejects host imports outside its declared plugin entry: %s", (target) => {
    writeJson("packages/host/package.json", {
      name: "@enduragent/host",
      private: true,
      exports: { "./plugin": "./dist/plugin.js" },
    });
    write("packages/plugin-x/src/bad.ts", `export * from "../../host/${target}";`);
    expect(violationsFor(pluginRule)).toBe(1);
  });
});

describe("R1 domain purity", () => {
  it("R1 flags a node: prefixed import", () => {
    write("packages/domain/src/bad.ts", `import { readFileSync } from "node:fs";\n`);
    expect(violationsFor(rDomain)).toBe(1);
  });

  it("R1 flags a bare Node builtin import", () => {
    write("packages/domain/src/bad.ts", `import fs from "fs";\n`);
    expect(violationsFor(rDomain)).toBe(1);
  });

  it("R1 flags a require() of a builtin", () => {
    write(
      "packages/domain/src/bad.ts",
      `declare const require: (m: string) => unknown;\nconst fs = require("node:fs");\nexport const x = fs;\n`,
    );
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
    expect(violationsFor(rDomain)).toBe(1);
  });

  it.each(["dependencies", "peerDependencies", "devDependencies"])(
    "R1 flags an @enduragent dependency in the manifest: %s",
    (block) => {
      write("packages/domain/src/clean.ts", `export const x = 1;\n`);
      writeJson("packages/domain/package.json", {
        name: "@enduragent/domain",
        private: true,
        [block]: { "@enduragent/mobile": "workspace:*" },
      });
      expect(violationsFor(rDomain)).toBe(1);
    },
  );

  it("R1 passes a clean domain (zod + relative imports)", () => {
    write(
      "packages/domain/src/clean.ts",
      `import { z } from "zod";\nimport { helper } from "./helper.ts";\nexport const x = z ?? helper;\n`,
    );
    write("packages/domain/src/helper.ts", `export const helper = 1;\n`);
    writeJson("packages/domain/package.json", {
      name: "@enduragent/domain",
      private: true,
      dependencies: { zod: "1.0.0" },
      devDependencies: { "@types/node": "1.0.0", typescript: "1.0.0" },
    });
    expect(violationsFor(rDomain)).toBe(0);
  });

  it.each([
    "react",
    "react-native",
    "expo",
    "expo-router",
    "expo-constants",
    "react-native-safe-area-context",
  ])("R1 rejects a UI framework package in the manifest and the source: %s", (dependency) => {
    writeJson("packages/domain/package.json", {
      name: "@enduragent/domain",
      private: true,
      dependencies: { [dependency]: "1.0.0" },
    });
    expect(violationsFor(rDomain)).toBe(1);
    write("packages/domain/src/bad.ts", `import "${dependency}";`);
    expect(violationsFor(rDomain)).toBe(2);
  });

  it("R1 leaves co-located test files outside the scan", () => {
    write(
      "packages/domain/src/clean.test.ts",
      `import { expect } from "vitest";\nimport { readFileSync } from "node:fs";\nexport const x = expect ?? readFileSync;\n`,
    );
    const result = runRulesAgainst(tempDir, [rDomain]);
    expect(result.violations).toEqual([]);
    expect(result.scannedFileCount).toBe(0);
  });
});

describe("R8 composition root", () => {
  it("R8 flags importing a workspace package outside the allowlist", () => {
    write(
      "apps/mobile/src/bad.ts",
      `import { z } from "@enduragent/other";\nexport const x = z;\n`,
    );
    expect(violationsFor(rMobile)).toBe(1);
  });

  it("R8 passes importing the domain, the app framework, and node:fs", () => {
    write(
      "apps/mobile/src/ok.tsx",
      `import { SPORTS } from "@enduragent/domain";\nimport { Text } from "react-native";\nimport { Stack } from "expo-router";\nimport { readFileSync } from "node:fs";\nexport const x = [SPORTS, Text, Stack, readFileSync];\n`,
    );
    writeJson("apps/mobile/package.json", {
      name: "@enduragent/mobile",
      private: true,
      dependencies: { "@enduragent/domain": "workspace:*", "react-native": "1.0.0" },
    });
    expect(violationsFor(rMobile)).toBe(0);
  });

  it("R8 passes an exact declared public owning-package self-subpath", () => {
    writeJson("apps/mobile/package.json", {
      name: "@enduragent/mobile",
      private: true,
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
    writeJson("apps/mobile/package.json", {
      name: "@enduragent/mobile",
      private: true,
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
    write(
      "packages/host/src/ok.ts",
      `import { a } from "@enduragent/contract";\nimport { b } from "@enduragent/plugin-x";\nexport const y = a ?? b;\n`,
    );
    expect(violationsFor(hostRule)).toBe(0);
  });

  it.each(["@enduragent/host", "@enduragent/shared"])(
    "passes a transitional source edge but surfaces the WARN: %s",
    (target) => {
      write("packages/legacy/src/shim.ts", `import { e } from "${target}";\nexport const y = e;\n`);
      const result = runRulesAgainst(tempDir, [legacyRule]);
      expect(result.violations).toHaveLength(0);
      expect(result.warnEdges).toEqual([{ dir: "packages/legacy", target }]);
    },
  );

  it("surfaces a transitional manifest edge once", () => {
    write("packages/legacy/src/shim.ts", 'export * from "@enduragent/host";');
    writeJson("packages/legacy/package.json", {
      name: "@enduragent/legacy",
      private: true,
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
    writeJson("packages/plugin-x/package.json", {
      name: "@enduragent/plugin-x",
      private: true,
      dependencies: { "@enduragent/host": "workspace:*" },
    });
    write(
      "packages/plugin-x/src/ok.ts",
      `import { e } from "@enduragent/host/plugin";\nexport const y = e;\n`,
    );
    expect(violationsFor(pluginRule)).toBe(0);
  });

  it("passes a plugin importing an exact workspace entry", () => {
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
    write(
      "packages/client/src/ok.ts",
      `import type { Contract } from "@enduragent/contract";\nimport { local } from "./local.ts";\nexport const socket: WebSocket | null = null;\nexport const signal: AbortSignal | null = null;\nexport const timer = setTimeout;\nexport const value: Contract | null = local;\n`,
    );
    write("packages/client/src/local.ts", `export const local = null;\n`);
    writeJson("packages/client/package.json", {
      name: "@enduragent/client",
      private: true,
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
    [
      `declare const require: (name: string) => unknown;\nexport const value = require('other-external');\n`,
      "other-external",
    ],
    [`import { readFileSync } from "node:fs";\nexport { readFileSync };\n`, "node:fs"],
    [`import fs from 'fs';\nexport { fs };\n`, "fs"],
  ])("rejects closed source import form for %s", (source, specifier) => {
    write("packages/client/src/bad.ts", source);
    writeJson("packages/client/package.json", { name: "@enduragent/client", private: true });
    const result = runRulesAgainst(tempDir, [clientRule]);
    expect(result.violations.map((violation) => violation.specifier)).toEqual([specifier]);
  });

  it("rejects an external runtime manifest dependency", () => {
    write("packages/client/src/ok.ts", `export const value = 1;\n`);
    writeJson("packages/client/package.json", {
      name: "@enduragent/client",
      private: true,
      dependencies: { "@enduragent/contract": "workspace:*", ws: "^8.20.0" },
    });
    const result = runRulesAgainst(tempDir, [clientRule]);
    expect(result.violations.map((violation) => violation.specifier)).toEqual(["ws"]);
  });
});

describe("R7 private-package check", () => {
  it("R7 flags an @enduragent package without private:true", () => {
    writeJson("packages/leaky/package.json", { name: "@enduragent/leaky" });
    expect(checkPrivatePackages(tempDir)).toHaveLength(1);
  });

  it("R7 passes an @enduragent package with private:true", () => {
    writeJson("packages/tight/package.json", { name: "@enduragent/tight", private: true });
    expect(checkPrivatePackages(tempDir)).toHaveLength(0);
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

describe("skip-file directive", () => {
  it("R1 skips a violating domain file carrying the skip marker", () => {
    write(
      "packages/domain/src/skipped.ts",
      `// package-deps-lint:skip-file\nimport { readFileSync } from "node:fs";\nexport const x = readFileSync;\n`,
    );
    expect(violationsFor(rDomain)).toBe(0);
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
});

describe("real repository", () => {
  it("the committed workspace is clean", { timeout: 15_000 }, () => {
    expect(main([])).toBe(0);
  });

  it("has no transitional edges", { timeout: 15_000 }, () => {
    expect(runRulesAgainst(".", RULES).warnEdges).toEqual([]);
  });

  it("scans every package in the table", { timeout: 15_000 }, () => {
    const result = runRulesAgainst(".", RULES);
    expect(result.notPresent).toEqual([]);
    expect(result.scannedFileCount).toBeGreaterThan(0);
  });
});
