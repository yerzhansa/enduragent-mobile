export interface PackageDepRule {
  readonly ruleId: string;
  readonly dir: string;
  readonly srcOnly: boolean;
  readonly allowedWorkspace: ReadonlyArray<string>;
  readonly allowedManifestWorkspace?: ReadonlyArray<string>;
  readonly allowedExternal: ReadonlyArray<string>;
  readonly allowedNode?: ReadonlyArray<string>;
  readonly devWorkspace?: ReadonlyArray<string>;
  readonly devExternal?: ReadonlyArray<string>;
  readonly transitionalWorkspace: ReadonlyArray<string>;
  readonly forbidNode: boolean;
  readonly governDevDependencies: boolean;
}

export interface ZoneRule {
  readonly ruleId: string;
  readonly pkg: string;
  readonly zone: string;
  readonly entry?: string;
  readonly mayImport: ReadonlyArray<string>;
  readonly allowedWorkspace?: ReadonlyArray<string>;
  readonly allowedExternal?: ReadonlyArray<string>;
}

export interface BuiltEntryRule {
  readonly dir: string;
  readonly entry: string;
  readonly forbiddenPackages: ReadonlyArray<string>;
}

const CONTRACT = "@enduragent/contract";
const DOMAIN = "@enduragent/domain";
const RECORDER = "@enduragent/recorder";
const COACH = "@enduragent/coach";
const STORAGE = "@enduragent/storage";
const STORAGE_NODE = "@enduragent/storage-node";
const REMOTE = "@enduragent/remote";
const I18N = "@enduragent/i18n";
const APP_CORE = "@enduragent/app-core";
const MOBILE_UI = "@enduragent/mobile-ui";

const CLOSED = {
  srcOnly: true,
  transitionalWorkspace: [],
  forbidNode: true,
  governDevDependencies: true,
} as const;

const DEV_TOOLS = ["typescript", "@types/node", "vitest", "fast-check"];
const UI_DEV_TOOLS = ["typescript", "@types/react"];
const UI_LIBRARIES = [
  "react-native-gesture-handler",
  "react-native-reanimated",
  "react-native-safe-area-context",
];
const NATIVE = [
  "expo-sqlite",
  "expo-location",
  "expo-task-manager",
  "expo-secure-store",
  "react-native-ble-manager",
];
const APP_SHELL = [
  "expo",
  "expo-constants",
  "expo-linking",
  "expo-router",
  "expo-status-bar",
  "react",
  "react-dom",
  "react-native",
  "react-native-screens",
  "react-native-worklets",
];
const SCREEN_PACKAGES = [DOMAIN, APP_CORE, MOBILE_UI, I18N];

export const RULES: ReadonlyArray<PackageDepRule> = [
  {
    ruleId: "R0",
    dir: "packages/contract",
    ...CLOSED,
    allowedWorkspace: [],
    allowedExternal: ["zod"],
    devExternal: DEV_TOOLS,
  },
  {
    ruleId: "R1",
    dir: "packages/domain",
    ...CLOSED,
    allowedWorkspace: [],
    allowedExternal: ["zod"],
    devExternal: DEV_TOOLS,
  },
  {
    ruleId: "R2",
    dir: "packages/recorder",
    ...CLOSED,
    allowedWorkspace: [DOMAIN],
    allowedExternal: ["zod"],
    devExternal: DEV_TOOLS,
  },
  {
    ruleId: "R3",
    dir: "packages/coach",
    ...CLOSED,
    allowedWorkspace: [DOMAIN],
    allowedExternal: ["zod"],
    devExternal: DEV_TOOLS,
  },
  {
    ruleId: "R4",
    dir: "packages/storage",
    ...CLOSED,
    allowedWorkspace: [DOMAIN, COACH, RECORDER],
    allowedExternal: ["zod"],
    devExternal: DEV_TOOLS,
  },
  {
    ruleId: "R5",
    dir: "packages/storage-node",
    ...CLOSED,
    allowedWorkspace: [STORAGE, DOMAIN],
    allowedExternal: [],
    allowedNode: ["node:sqlite"],
    devExternal: DEV_TOOLS,
  },
  {
    ruleId: "R9",
    dir: "packages/remote",
    ...CLOSED,
    allowedWorkspace: [DOMAIN, COACH, CONTRACT],
    allowedExternal: ["zod", "intervals-icu-api"],
    devExternal: DEV_TOOLS,
  },
  {
    ruleId: "R10",
    dir: "packages/i18n",
    ...CLOSED,
    allowedWorkspace: [DOMAIN],
    allowedExternal: ["i18next"],
    devExternal: DEV_TOOLS,
  },
  {
    ruleId: "R11",
    dir: "packages/app-core",
    ...CLOSED,
    allowedWorkspace: [CONTRACT, DOMAIN, RECORDER, COACH, STORAGE, REMOTE, I18N],
    allowedExternal: ["zod"],
    devWorkspace: [STORAGE_NODE],
    devExternal: DEV_TOOLS,
  },
  {
    ruleId: "R12",
    dir: "packages/ui",
    ...CLOSED,
    allowedWorkspace: [],
    allowedExternal: ["react", "react-native", ...UI_LIBRARIES],
    devExternal: UI_DEV_TOOLS,
  },
  {
    ruleId: "R8",
    dir: "apps/mobile",
    ...CLOSED,
    allowedWorkspace: [
      CONTRACT,
      DOMAIN,
      RECORDER,
      COACH,
      STORAGE,
      REMOTE,
      I18N,
      APP_CORE,
      MOBILE_UI,
    ],
    allowedExternal: [...APP_SHELL, ...UI_LIBRARIES, ...NATIVE],
    devExternal: [...UI_DEV_TOOLS, "@react-native/metro-config"],
  },
];

export const ZONES: ReadonlyArray<ZoneRule> = [
  {
    ruleId: "Z-ROUTE",
    pkg: "apps/mobile",
    zone: "app",
    mayImport: ["features/*#entry", "composition#entry"],
    allowedWorkspace: [],
    allowedExternal: ["react", "expo-router"],
  },
  {
    ruleId: "Z-FEATURE",
    pkg: "apps/mobile",
    zone: "features/*",
    entry: "index.ts",
    mayImport: ["shared"],
    allowedWorkspace: SCREEN_PACKAGES,
    allowedExternal: ["react", "react-native", "expo-router"],
  },
  {
    ruleId: "Z-SHARED",
    pkg: "apps/mobile",
    zone: "shared",
    mayImport: [],
    allowedWorkspace: SCREEN_PACKAGES,
    allowedExternal: ["react", "react-native"],
  },
  {
    ruleId: "Z-DEVICE",
    pkg: "apps/mobile",
    zone: "device",
    mayImport: [],
    allowedWorkspace: [DOMAIN, RECORDER],
    allowedExternal: ["expo", "react-native", ...NATIVE],
  },
  {
    ruleId: "Z-COMPOSITION",
    pkg: "apps/mobile",
    zone: "composition",
    entry: "index.ts",
    mayImport: ["shared", "device"],
    allowedExternal: ["react", "expo"],
  },
  {
    ruleId: "Z-CORE-ROOT",
    pkg: "packages/app-core",
    zone: ".",
    mayImport: ["features/*#entry", "runtime#entry", "telemetry#entry"],
  },
  {
    ruleId: "Z-CORE-FEATURE",
    pkg: "packages/app-core",
    zone: "features/*",
    entry: "index.ts",
    mayImport: ["runtime#entry", "telemetry#entry"],
  },
  {
    ruleId: "Z-CORE-RUNTIME",
    pkg: "packages/app-core",
    zone: "runtime",
    entry: "index.ts",
    mayImport: [],
    allowedWorkspace: [DOMAIN],
  },
  {
    ruleId: "Z-TELEMETRY",
    pkg: "packages/app-core",
    zone: "telemetry",
    entry: "index.ts",
    mayImport: [],
    allowedWorkspace: [CONTRACT],
    allowedExternal: [],
  },
  {
    ruleId: "Z-DOMAIN-ROOT",
    pkg: "packages/domain",
    zone: ".",
    mayImport: ["kernel#entry", "ports#entry", "*#entry"],
  },
  {
    ruleId: "Z-KERNEL",
    pkg: "packages/domain",
    zone: "kernel",
    entry: "index.ts",
    mayImport: [],
  },
  {
    ruleId: "Z-PORTS",
    pkg: "packages/domain",
    zone: "ports",
    entry: "index.ts",
    mayImport: ["kernel#entry"],
  },
  {
    ruleId: "Z-SUBJECT",
    pkg: "packages/domain",
    zone: "*",
    entry: "index.ts",
    mayImport: ["kernel#entry", "ports#entry"],
  },
];

export const BUILT_ENTRY_RULES: ReadonlyArray<BuiltEntryRule> = [];
