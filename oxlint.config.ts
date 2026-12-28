import cloudflare from "@cloudflare/oxlint-config";
import { defineConfig } from "oxlint";
import type { OxlintOverride } from "oxlint";

const TYPESCRIPT_FILES = ["**/*.{ts,tsx,mts,cts}"];
const TEST_FILES = [
  "**/*.test.*",
  "**/*.spec.*",
  "**/tests/**",
  "**/test/**",
  "**/e2e/**",
  "**/fixtures/**",
];

const PURE_PACKAGES = ["packages/{contract,domain,recorder,coach,storage,remote,i18n,app-core}/**"];
const UI_FILES = [
  "apps/mobile/src/app/**",
  "apps/mobile/src/features/**",
  "apps/mobile/src/shared/**",
  "packages/ui/**",
];

const NETWORK_MESSAGE =
  "Read state through a controller or store; UI components do not call the network.";
const TIMER_MESSAGE = "Read state through a controller or store; UI components do not own timers.";
const PURE_NETWORK_MESSAGE =
  "Take the Http port as an argument; a pure package does not call the network.";
const PURE_TIMER_MESSAGE =
  "Take the Scheduler port as an argument; a pure package does not own timers.";
const AMBIENT_MESSAGE =
  "Take the Clock, Random or Ids port as an argument, so a test can replay it.";
const HOST_OBJECT_MESSAGE = "A pure package does not reach the host through its global object.";

function banned(names: ReadonlyArray<string>, message: string) {
  return names.map((name) => ({ name, message }));
}

const PURE_GLOBALS = [
  ...banned(["fetch", "XMLHttpRequest", "WebSocket"], PURE_NETWORK_MESSAGE),
  ...banned(
    ["setTimeout", "setInterval", "setImmediate", "requestAnimationFrame"],
    PURE_TIMER_MESSAGE,
  ),
  ...banned(["performance", "crypto"], AMBIENT_MESSAGE),
  ...banned(
    ["globalThis", "window", "self", "global", "process", "navigator"],
    HOST_OBJECT_MESSAGE,
  ),
];

const ARCHITECTURE_OVERRIDES: Array<OxlintOverride> = [
  {
    files: PURE_PACKAGES,
    excludeFiles: TEST_FILES,
    rules: {
      "no-restricted-globals": ["error", ...PURE_GLOBALS],
      "no-restricted-properties": [
        "error",
        { object: "Date", property: "now", message: AMBIENT_MESSAGE },
        { object: "Math", property: "random", message: AMBIENT_MESSAGE },
        { object: "AbortSignal", property: "timeout", message: PURE_TIMER_MESSAGE },
      ],
      "typescript/triple-slash-reference": [
        "error",
        { lib: "never", path: "never", types: "never" },
      ],
    },
  },
  {
    files: UI_FILES,
    rules: {
      "no-restricted-globals": [
        "error",
        { name: "fetch", message: NETWORK_MESSAGE },
        { name: "setTimeout", message: TIMER_MESSAGE },
        { name: "setInterval", message: TIMER_MESSAGE },
      ],
      "no-restricted-properties": [
        "error",
        { object: "window", property: "fetch", message: NETWORK_MESSAGE },
        { object: "window", property: "setTimeout", message: TIMER_MESSAGE },
        { object: "window", property: "setInterval", message: TIMER_MESSAGE },
        { object: "globalThis", property: "fetch", message: NETWORK_MESSAGE },
      ],
    },
  },
];

export default defineConfig({
  extends: [cloudflare],
  env: cloudflare.env,
  ignorePatterns: [...cloudflare.ignorePatterns, "**/.expo/**", "**/dist/**"],
  options: { typeCheck: false },
  rules: {
    "no-empty-function": "error",
    "no-warning-comments": ["error", { terms: ["@nocommit", "todo", "fixme", "hack", "xxx"] }],
  },
  overrides: [
    {
      files: TYPESCRIPT_FILES,
      rules: { "typescript/no-explicit-any": "error" },
    },
    {
      files: TYPESCRIPT_FILES,
      excludeFiles: TEST_FILES,
      rules: { "typescript/no-non-null-assertion": "error" },
    },
    {
      files: TEST_FILES,
      rules: { "no-empty-function": "off" },
    },
    ...ARCHITECTURE_OVERRIDES,
  ],
});
