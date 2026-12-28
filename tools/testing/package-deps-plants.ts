import { CLEAN_MANIFESTS } from "./package-deps-fixture.ts";
import type { FixtureManifest, FixtureOverlay } from "./package-deps-fixture.ts";

export interface Plant {
  readonly name: string;
  readonly expected: ReadonlyArray<string>;
  readonly overlay: FixtureOverlay;
  readonly knownHole?: string;
}

const VERSION = "1.0.0";
const WORKSPACE = "workspace:*";
const ENTRY = { ".": "./src/index.ts" };

function manifest(dir: string): FixtureManifest {
  const found = CLEAN_MANIFESTS[dir];
  if (found === undefined) {
    throw new Error(`the clean tree has no ${dir}`);
  }
  return found;
}

function without(block: Readonly<Record<string, string>> | undefined, name: string) {
  return Object.fromEntries(Object.entries(block ?? {}).filter(([key]) => key !== name));
}

function oneFile(path: string, ...lines: ReadonlyArray<string>): FixtureOverlay {
  return { files: { [path]: `${lines.join("\n")}\n` } };
}

const HOME_STATE = "apps/mobile/src/features/home/state/leak.ts";
const HOME_UI = "apps/mobile/src/features/home/ui/leak.tsx";
const ROUTE = "apps/mobile/src/app/leak.tsx";
const SHARED = "apps/mobile/src/shared/leak.ts";
const DEVICE = "apps/mobile/src/device/leak.ts";
const COMPOSITION = "apps/mobile/src/composition/leak.ts";
const CORE_FEATURE = "packages/app-core/src/features/ride/leak.ts";
const TELEMETRY = "packages/app-core/src/telemetry/leak.ts";
const SUBJECT = "packages/domain/src/training/leak.ts";
const COACH = "packages/coach/src/leak.ts";

const COMPLETENESS_PLANTS: ReadonlyArray<Plant> = [
  {
    name: "a new package that no rule governs",
    knownHole: "ungoverned new package",
    expected: ["R-ALL"],
    overlay: {
      manifests: {
        "packages/sneaky": {
          name: "@enduragent/sneaky",
          private: true,
          dependencies: { "react-native": VERSION, "@enduragent/mobile": WORKSPACE },
        },
      },
      files: {
        "packages/sneaky/src/index.ts": [
          'import { Text } from "react-native";',
          'import { readFileSync } from "node:fs";',
          'import Home from "../../../apps/mobile/src/app/index.tsx";',
          "export const sneaky = [Text, readFileSync, Home];",
          "",
        ].join("\n"),
      },
    },
  },
  {
    name: "a workspace package without the @enduragent/ scope, imported by the app",
    knownHole: "unscoped package",
    expected: ["R-ALL", "R7", "R8"],
    overlay: {
      manifests: { "packages/unscoped": { name: "unscoped-utils", private: true, exports: ENTRY } },
      files: {
        "packages/unscoped/src/index.ts": "export const unscoped = 1;\n",
        [SHARED]: 'import { unscoped } from "unscoped-utils";\nexport const leak = unscoped;\n',
      },
    },
  },
  {
    name: "a package that is not private",
    expected: ["R7"],
    overlay: { manifests: { "packages/i18n": { private: false } } },
  },
  {
    name: "a folder under packages/ without a package.json",
    expected: ["R-ALL"],
    overlay: oneFile("packages/loose/src/index.ts", "export const loose = 1;"),
  },
  {
    name: "two packages with the same name",
    expected: ["R-ALL", "R-ALL", "R-ALL"],
    overlay: {
      manifests: {
        "packages/twin": { name: "@enduragent/contract", private: true, exports: ENTRY },
      },
      files: { "packages/twin/src/index.ts": "export const UsageEvent = 1;\n" },
    },
  },
];

const ESCAPE_PLANTS: ReadonlyArray<Plant> = [
  {
    name: "a relative import of another package's private file",
    knownHole: "relative import into another package's private file",
    expected: ["R-ESCAPE"],
    overlay: oneFile(
      HOME_STATE,
      'import { ok } from "../../../../../../packages/domain/src/kernel/result.ts";',
      "export const leak = ok;",
    ),
  },
  {
    name: "a relative import of another package's entry file",
    expected: ["R-ESCAPE"],
    overlay: oneFile(
      COACH,
      'import { ok } from "../../domain/src/index.ts";',
      "export const leak = ok;",
    ),
  },
  importPlant(
    "an image imported from another package by path",
    "R-ESCAPE",
    "apps/mobile/src/shared/leak.ts",
    "../../../../packages/ui/assets/logo.png",
  ),
  {
    name: "a relative import that leaves every package",
    knownHole: "import leaving every package",
    expected: ["R-ESCAPE"],
    overlay: oneFile(
      COACH,
      'import { ext } from "../../../tools/lint-fs.ts";',
      "export const leak = ext;",
    ),
  },
  {
    name: "an @/ alias import that leaves the app",
    knownHole: "alias escape",
    expected: ["R-ESCAPE"],
    overlay: oneFile(
      SHARED,
      'import { ok } from "@/../../../packages/domain/src/kernel/result.ts";',
      "export const leak = ok;",
    ),
  },
  {
    name: "an absolute path import",
    expected: ["R-ESCAPE"],
    overlay: oneFile(COACH, 'import hosts from "/etc/hosts";', "export const leak = hosts;"),
  },
  {
    name: "a test file that reaches into another package by path",
    expected: ["R-ESCAPE"],
    overlay: oneFile(
      "packages/coach/src/leak.test.ts",
      'import { step } from "../../recorder/src/step.ts";',
      "export const leak = step;",
    ),
  },
];

const EXPORTS_AND_DECLARED_PLANTS: ReadonlyArray<Plant> = [
  {
    name: "a bare deep import past the exports map",
    knownHole: "deep bare import",
    expected: ["R-EXPORTS"],
    overlay: oneFile(
      HOME_STATE,
      'import { ok } from "@enduragent/domain/src/kernel/result.ts";',
      "export const leak = ok;",
    ),
  },
  {
    name: "a test file that imports a workspace name no package has",
    expected: ["R-EXPORTS"],
    overlay: oneFile(
      "packages/coach/src/ghost.test.ts",
      'import { ghost } from "@enduragent/ghost";',
      "export const leak = ghost;",
    ),
  },
  {
    name: "an allowed external that the package does not declare",
    knownHole: "undeclared import (zod is installed only at the root)",
    expected: ["R-DECLARED"],
    overlay: {
      manifests: {
        "packages/coach": {
          dependencies: without(manifest("packages/coach").dependencies, "zod"),
        },
      },
    },
  },
  {
    name: "an allowed workspace package that the importer does not declare",
    expected: ["R-DECLARED", "R-DECLARED"],
    overlay: {
      manifests: {
        "packages/recorder": {
          dependencies: without(manifest("packages/recorder").dependencies, "@enduragent/domain"),
        },
      },
    },
  },
  {
    name: "a test file that imports a tool the package does not declare",
    knownHole: "undeclared import (fast-check and vitest in today's domain tests)",
    expected: ["R-DECLARED"],
    overlay: {
      manifests: {
        "packages/domain": {
          devDependencies: without(manifest("packages/domain").devDependencies, "fast-check"),
        },
      },
    },
  },
  {
    name: "a source file that imports a package declared only under devDependencies",
    expected: ["R-DECLARED"],
    overlay: {
      manifests: {
        "packages/contract": {
          dependencies: {},
          devDependencies: { ...manifest("packages/contract").devDependencies, zod: VERSION },
        },
      },
    },
  },
];

const CLOSED_LIST_PLANTS: ReadonlyArray<Plant> = [
  {
    name: "an external that is not on the app's list",
    knownHole: "undeclared external (left-pad)",
    expected: ["R8"],
    overlay: oneFile(HOME_STATE, 'import leftPad from "left-pad";', "export const leak = leftPad;"),
  },
  {
    name: "a Node builtin in the app",
    knownHole: "node:fs in the app",
    expected: ["R8"],
    overlay: oneFile(
      COMPOSITION,
      'import { readFileSync } from "node:fs";',
      "export const leak = readFileSync;",
    ),
  },
  {
    name: "a dependency in the app's package.json that is not on its list",
    expected: ["R8"],
    overlay: {
      manifests: {
        "apps/mobile": {
          dependencies: { ...manifest("apps/mobile").dependencies, lodash: VERSION },
        },
      },
    },
  },
  {
    name: "a devDependency in the app's package.json that is not on its list",
    knownHole: "devDependencies checked only for R1",
    expected: ["R8"],
    overlay: {
      manifests: {
        "apps/mobile": {
          devDependencies: { ...manifest("apps/mobile").devDependencies, "left-pad": VERSION },
        },
      },
    },
  },
  {
    name: "a workspace devDependency outside the row's lists",
    knownHole: "devDependencies checked only for R1",
    expected: ["R3"],
    overlay: {
      manifests: {
        "packages/coach": {
          devDependencies: {
            ...manifest("packages/coach").devDependencies,
            "@enduragent/recorder": WORKSPACE,
          },
        },
      },
    },
  },
  {
    name: "the skip marker in a comment",
    expected: ["R1"],
    overlay: oneFile(
      "packages/domain/src/training/skipped.ts",
      "// package-deps-lint:skip-file",
      'import { readFileSync } from "node:fs";',
      "export const leak = readFileSync;",
    ),
  },
  {
    name: "the skip marker as a string",
    knownHole: "skip marker as a string",
    expected: ["R1", "R1"],
    overlay: oneFile(
      "packages/domain/src/training/skipped.ts",
      'import { readFileSync } from "node:fs";',
      'import { Text } from "react-native";',
      'export const marker = "package-deps-lint:skip-file";',
      "export const leak = [readFileSync, Text];",
    ),
  },
  {
    name: "a type-only import() of a UI library in a pure package",
    expected: ["R1"],
    overlay: oneFile(SUBJECT, 'export type Leak = import("react-native").ViewProps;'),
  },
  {
    name: "an import() whose module name is computed",
    expected: ["R-COMPUTED"],
    overlay: oneFile(SUBJECT, "export const load = (name: string) => import(name);"),
  },
  {
    name: "a declare statement that names a host global in a pure package",
    expected: ["R-AMBIENT"],
    overlay: oneFile(
      SUBJECT,
      "declare const fetch: (url: string) => Promise<number>;",
      'export const leak = fetch("https://example.invalid");',
    ),
  },
  {
    name: "an import-equals require of a Node builtin in a pure package",
    expected: ["R1"],
    overlay: oneFile(SUBJECT, 'import fs = require("node:fs");', "export const leak = fs;"),
  },
];

function importPlant(
  name: string,
  expected: string,
  file: string,
  specifier: string,
  knownHole?: string,
): Plant {
  const overlay = oneFile(file, `import * as leak from "${specifier}";`, "export { leak };");
  return knownHole === undefined
    ? { name, expected: [expected], overlay }
    : { name, expected: [expected], overlay, knownHole };
}

const PACKAGE = (name: string): string => `packages/${name}/src/leak.ts`;

const LAYER_PLANTS: ReadonlyArray<Plant> = [
  importPlant("contract imports domain", "R0", PACKAGE("contract"), "@enduragent/domain"),
  importPlant("domain imports a UI library", "R1", SUBJECT, "react-native"),
  importPlant("domain imports a workspace package", "R1", SUBJECT, "@enduragent/contract"),
  importPlant("recorder imports coach", "R2", PACKAGE("recorder"), "@enduragent/coach"),
  importPlant("coach imports recorder", "R3", COACH, "@enduragent/recorder"),
  importPlant("storage imports remote", "R4", PACKAGE("storage"), "@enduragent/remote"),
  importPlant(
    "storage-node imports a Node builtin other than node:sqlite",
    "R5",
    PACKAGE("storage-node"),
    "node:fs",
  ),
  importPlant("the app imports storage-node", "R8", COMPOSITION, "@enduragent/storage-node"),
  importPlant("remote imports storage", "R9", PACKAGE("remote"), "@enduragent/storage"),
  importPlant("i18n imports coach", "R10", PACKAGE("i18n"), "@enduragent/coach"),
  importPlant(
    "an app-core source file imports storage-node",
    "R11",
    CORE_FEATURE,
    "@enduragent/storage-node",
  ),
  importPlant("the design system imports domain", "R12", PACKAGE("ui"), "@enduragent/domain"),
];

const TEST_ONLY_PLANTS: ReadonlyArray<Plant> = [
  importPlant(
    "a source file imports another package's ./testing export",
    "R-TESTONLY",
    CORE_FEATURE,
    "@enduragent/domain/testing",
  ),
  importPlant(
    "a source file imports its own package's testing folder",
    "R-TESTONLY",
    CORE_FEATURE,
    "../../testing/index.ts",
  ),
  importPlant("a source file imports a test file", "R-TESTONLY", COACH, "./turn.test.ts"),
];

const APP_ZONE_PLANTS: ReadonlyArray<Plant> = [
  importPlant(
    "a feature imports another feature's inner file",
    "Z-FEATURE",
    HOME_UI,
    "../../ride/ui/record-screen.tsx",
    "folder-to-folder import inside the app",
  ),
  importPlant(
    "a feature imports another feature's inner file through the alias",
    "Z-FEATURE",
    HOME_UI,
    "@/features/ride/ui/record-screen",
    "alias import of a feature's inner file",
  ),
  importPlant("a feature imports another feature's entry", "Z-FEATURE", HOME_UI, "@/features/ride"),
  importPlant(
    "a feature reaches another feature by a path that goes up and down again",
    "Z-FEATURE",
    HOME_UI,
    "../../../features/ride/ui/record-screen.tsx",
  ),
  importPlant("a feature imports device", "Z-FEATURE", HOME_STATE, "@/device/clock.ts"),
  importPlant(
    "a feature imports composition",
    "Z-FEATURE",
    HOME_STATE,
    "../../../composition/index.ts",
  ),
  importPlant("a feature imports a native library", "Z-FEATURE", HOME_STATE, "expo-sqlite"),
  importPlant("a feature imports storage", "Z-FEATURE", HOME_STATE, "@enduragent/storage"),
  importPlant("a feature imports coach", "Z-FEATURE", HOME_STATE, "@enduragent/coach"),
  importPlant(
    "a route imports a feature's inner file",
    "Z-ROUTE",
    ROUTE,
    "../features/home/ui/home-screen.tsx",
    "route file imports a feature's inner file",
  ),
  importPlant("a route imports react-native", "Z-ROUTE", ROUTE, "react-native"),
  importPlant("a route imports domain", "Z-ROUTE", ROUTE, "@enduragent/domain"),
  importPlant(
    "a route imports composition past its entry",
    "Z-ROUTE",
    ROUTE,
    "../composition/container.ts",
  ),
  importPlant("a route imports shared", "Z-ROUTE", ROUTE, "@/shared/use-app.ts"),
  importPlant("shared imports a feature", "Z-SHARED", SHARED, "../features/home/index.ts"),
  importPlant("shared imports a native library", "Z-SHARED", SHARED, "react-native-ble-manager"),
  importPlant("shared imports remote", "Z-SHARED", SHARED, "@enduragent/remote"),
  importPlant("device imports storage", "Z-DEVICE", DEVICE, "@enduragent/storage"),
  importPlant("device imports shared", "Z-DEVICE", DEVICE, "../shared/use-app.ts"),
  importPlant(
    "composition imports a feature",
    "Z-COMPOSITION",
    COMPOSITION,
    "../features/home/index.ts",
  ),
  importPlant("composition imports a native library", "Z-COMPOSITION", COMPOSITION, "expo-sqlite"),
  {
    name: "a file in a folder that is not a zone",
    expected: ["Z-NONE"],
    overlay: oneFile("apps/mobile/src/utils/helper.ts", "export const helper = 1;"),
  },
  {
    name: "a file directly in features/",
    expected: ["Z-NONE"],
    overlay: oneFile("apps/mobile/src/features/loose.ts", "export const loose = 1;"),
  },
  {
    name: "an import of a file of the app that is outside every zone",
    expected: ["Z-NONE"],
    overlay: {
      files: {
        "apps/mobile/app.config.ts": "export default { name: 'Enduragent' };\n",
        [SHARED]: 'import config from "../../app.config.ts";\nexport const leak = config;\n',
      },
    },
  },
];

const CORE = (path: string): string => `packages/app-core/src/${path}`;
const DOMAIN = (path: string): string => `packages/domain/src/${path}`;

const PACKAGE_ZONE_PLANTS: ReadonlyArray<Plant> = [
  importPlant(
    "an app-core feature imports another feature",
    "Z-CORE-FEATURE",
    CORE_FEATURE,
    "../coach/index.ts",
  ),
  importPlant(
    "an app-core feature imports runtime past its entry",
    "Z-CORE-FEATURE",
    CORE_FEATURE,
    "../../runtime/store.ts",
  ),
  importPlant("telemetry imports domain", "Z-TELEMETRY", TELEMETRY, "@enduragent/domain"),
  importPlant("telemetry imports zod", "Z-TELEMETRY", TELEMETRY, "zod"),
  importPlant("telemetry imports runtime", "Z-TELEMETRY", TELEMETRY, "../runtime/index.ts"),
  importPlant(
    "an app-core root file imports a feature's inner file",
    "Z-CORE-ROOT",
    CORE("leak.ts"),
    "./features/ride/commands.ts",
  ),
  importPlant(
    "runtime imports a feature",
    "Z-CORE-RUNTIME",
    CORE("runtime/leak.ts"),
    "../features/ride/index.ts",
  ),
  importPlant(
    "runtime imports storage",
    "Z-CORE-RUNTIME",
    CORE("runtime/leak.ts"),
    "@enduragent/storage",
  ),
  importPlant(
    "a domain subject imports another subject",
    "Z-SUBJECT",
    DOMAIN("planning/leak.ts"),
    "../training/index.ts",
  ),
  importPlant(
    "a domain subject imports kernel past its entry",
    "Z-SUBJECT",
    SUBJECT,
    "../kernel/result.ts",
  ),
  importPlant("kernel imports ports", "Z-KERNEL", DOMAIN("kernel/leak.ts"), "../ports/index.ts"),
  importPlant(
    "ports imports a subject",
    "Z-PORTS",
    DOMAIN("ports/leak.ts"),
    "../training/index.ts",
  ),
  importPlant(
    "a domain root file imports a subject's inner file",
    "Z-DOMAIN-ROOT",
    DOMAIN("leak.ts"),
    "./training/zones.ts",
  ),
];

export const PLANTS: ReadonlyArray<Plant> = [
  ...COMPLETENESS_PLANTS,
  ...ESCAPE_PLANTS,
  ...EXPORTS_AND_DECLARED_PLANTS,
  ...CLOSED_LIST_PLANTS,
  ...LAYER_PLANTS,
  ...TEST_ONLY_PLANTS,
  ...APP_ZONE_PLANTS,
  ...PACKAGE_ZONE_PLANTS,
];
