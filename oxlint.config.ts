import cloudflare from "@cloudflare/oxlint-config";
import { defineConfig } from "oxlint";

const NETWORK_MESSAGE =
  "Read state through a controller or store; UI components do not call the network.";
const TIMER_MESSAGE = "Read state through a controller or store; UI components do not own timers.";

const TYPESCRIPT_FILES = ["**/*.{ts,tsx,mts,cts}"];
const TEST_FILES = [
  "**/*.test.*",
  "**/*.spec.*",
  "**/tests/**",
  "**/test/**",
  "**/e2e/**",
  "**/fixtures/**",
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
    {
      files: ["apps/mobile/src/app/**", "packages/ui/**"],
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
  ],
});
