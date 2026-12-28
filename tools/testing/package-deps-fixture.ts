import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface FixtureManifest {
  readonly name: string;
  readonly private?: boolean;
  readonly exports?: Readonly<Record<string, string>>;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
}

export type FixtureFiles = Readonly<Record<string, string>>;
export type FixtureManifests = Readonly<Record<string, FixtureManifest>>;

const WORKSPACE = "workspace:*";
const VERSION = "1.0.0";
const ENTRY = { ".": "./src/index.ts" };
const ENTRY_AND_TESTING = { ...ENTRY, "./testing": "./src/testing/index.ts" };
const TEST_TOOLS = { typescript: VERSION, vitest: VERSION };

function code(...lines: ReadonlyArray<string>): string {
  return `${lines.join("\n")}\n`;
}

export const CLEAN_MANIFESTS: FixtureManifests = {
  "packages/contract": {
    name: "@enduragent/contract",
    private: true,
    exports: ENTRY,
    dependencies: { zod: VERSION },
    devDependencies: TEST_TOOLS,
  },
  "packages/domain": {
    name: "@enduragent/domain",
    private: true,
    exports: ENTRY_AND_TESTING,
    dependencies: { zod: VERSION },
    devDependencies: { ...TEST_TOOLS, "fast-check": VERSION },
  },
  "packages/recorder": {
    name: "@enduragent/recorder",
    private: true,
    exports: ENTRY,
    dependencies: { "@enduragent/domain": WORKSPACE, zod: VERSION },
    devDependencies: TEST_TOOLS,
  },
  "packages/coach": {
    name: "@enduragent/coach",
    private: true,
    exports: ENTRY,
    dependencies: { "@enduragent/domain": WORKSPACE, zod: VERSION },
    devDependencies: TEST_TOOLS,
  },
  "packages/storage": {
    name: "@enduragent/storage",
    private: true,
    exports: ENTRY,
    dependencies: {
      "@enduragent/coach": WORKSPACE,
      "@enduragent/domain": WORKSPACE,
      "@enduragent/recorder": WORKSPACE,
      zod: VERSION,
    },
    devDependencies: TEST_TOOLS,
  },
  "packages/storage-node": {
    name: "@enduragent/storage-node",
    private: true,
    exports: ENTRY,
    dependencies: { "@enduragent/domain": WORKSPACE, "@enduragent/storage": WORKSPACE },
    devDependencies: { ...TEST_TOOLS, "@types/node": VERSION },
  },
  "packages/remote": {
    name: "@enduragent/remote",
    private: true,
    exports: ENTRY,
    dependencies: {
      "@enduragent/coach": WORKSPACE,
      "@enduragent/contract": WORKSPACE,
      "@enduragent/domain": WORKSPACE,
      "intervals-icu-api": VERSION,
      zod: VERSION,
    },
    devDependencies: TEST_TOOLS,
  },
  "packages/i18n": {
    name: "@enduragent/i18n",
    private: true,
    exports: ENTRY,
    dependencies: { "@enduragent/domain": WORKSPACE, i18next: VERSION },
    devDependencies: TEST_TOOLS,
  },
  "packages/app-core": {
    name: "@enduragent/app-core",
    private: true,
    exports: ENTRY_AND_TESTING,
    dependencies: {
      "@enduragent/coach": WORKSPACE,
      "@enduragent/contract": WORKSPACE,
      "@enduragent/domain": WORKSPACE,
      "@enduragent/i18n": WORKSPACE,
      "@enduragent/recorder": WORKSPACE,
      "@enduragent/remote": WORKSPACE,
      "@enduragent/storage": WORKSPACE,
      zod: VERSION,
    },
    devDependencies: { ...TEST_TOOLS, "@enduragent/storage-node": WORKSPACE },
  },
  "packages/ui": {
    name: "@enduragent/mobile-ui",
    private: true,
    exports: ENTRY,
    peerDependencies: { react: VERSION, "react-native": VERSION },
    devDependencies: { typescript: VERSION, "@types/react": VERSION },
  },
  "apps/mobile": {
    name: "@enduragent/mobile",
    private: true,
    dependencies: {
      "@enduragent/app-core": WORKSPACE,
      "@enduragent/domain": WORKSPACE,
      "@enduragent/i18n": WORKSPACE,
      "@enduragent/mobile-ui": WORKSPACE,
      "@enduragent/recorder": WORKSPACE,
      "@enduragent/remote": WORKSPACE,
      "@enduragent/storage": WORKSPACE,
      expo: VERSION,
      "expo-router": VERSION,
      "expo-sqlite": VERSION,
      react: VERSION,
      "react-native": VERSION,
      "react-native-ble-manager": VERSION,
    },
    devDependencies: { typescript: VERSION, "@types/react": VERSION },
  },
};

const CONTRACT_FILES: FixtureFiles = {
  "packages/contract/src/index.ts": code('export { UsageEvent } from "./usage-events.ts";'),
  "packages/contract/src/usage-events.ts": code(
    'import { z } from "zod";',
    "export const UsageEvent = z.object({ name: z.string() });",
    "export type UsageEvent = z.infer<typeof UsageEvent>;",
  ),
};

const DOMAIN_FILES: FixtureFiles = {
  "packages/domain/src/index.ts": code(
    'export { fail, ok } from "./kernel/index.ts";',
    'export type { Result } from "./kernel/index.ts";',
    'export type { Clock } from "./ports/index.ts";',
    'export { zoneFor } from "./training/index.ts";',
  ),
  "packages/domain/src/kernel/index.ts": code(
    'export { fail, ok } from "./result.ts";',
    'export type { Result } from "./result.ts";',
  ),
  "packages/domain/src/kernel/result.ts": code(
    "export type Result<T> =",
    "  | { readonly ok: true; readonly value: T }",
    "  | { readonly ok: false; readonly reason: string };",
    "export function ok<T>(value: T): Result<T> {",
    "  return { ok: true, value };",
    "}",
    "export function fail(reason: string): Result<never> {",
    "  return { ok: false, reason };",
    "}",
  ),
  "packages/domain/src/kernel/result.test.ts": code(
    'import { expect, test } from "vitest";',
    'import { ok } from "./result.ts";',
    'test("ok wraps a value", () => {',
    "  expect(ok(1)).toEqual({ ok: true, value: 1 });",
    "});",
  ),
  "packages/domain/src/ports/index.ts": code('export type { Clock } from "./clock.ts";'),
  "packages/domain/src/ports/clock.ts": code(
    'import type { Result } from "../kernel/index.ts";',
    "export interface Clock {",
    "  now(): Result<number>;",
    "}",
  ),
  "packages/domain/src/training/index.ts": code('export { zoneFor } from "./zones.ts";'),
  "packages/domain/src/training/zones.ts": code(
    'import { z } from "zod";',
    'import { fail, ok } from "../kernel/index.ts";',
    'import type { Result } from "../kernel/index.ts";',
    'import type { Clock } from "../ports/index.ts";',
    "const Watts = z.number().nonnegative();",
    "export function zoneFor(watts: number, threshold: number, clock: Clock): Result<number> {",
    "  const parsed = Watts.safeParse(watts);",
    "  if (!parsed.success || !clock.now().ok) {",
    '    return fail("bad input");',
    "  }",
    "  return ok(Math.min(7, Math.floor((parsed.data / threshold) * 4) + 1));",
    "}",
  ),
  "packages/domain/src/training/zones.property.test.ts": code(
    'import { assert, integer, property } from "fast-check";',
    'import { expect, test } from "vitest";',
    'import { fixedClock } from "../testing/index.ts";',
    'import { zoneFor } from "./zones.ts";',
    'test("a zone is between 1 and 7", () => {',
    "  assert(",
    "    property(integer({ min: 0, max: 2000 }), (watts) => {",
    "      expect(zoneFor(watts, 250, fixedClock(0)).ok).toBe(true);",
    "    }),",
    "  );",
    "});",
  ),
  "packages/domain/src/testing/index.ts": code('export { fixedClock } from "./fixed-clock.ts";'),
  "packages/domain/src/testing/fixed-clock.ts": code(
    'import { ok } from "../kernel/index.ts";',
    'import type { Clock } from "../ports/index.ts";',
    "export function fixedClock(at: number): Clock {",
    "  return { now: () => ok(at) };",
    "}",
  ),
};

const PURE_PACKAGE_FILES: FixtureFiles = {
  "packages/recorder/src/index.ts": code('export { step } from "./step.ts";'),
  "packages/recorder/src/step.ts": code(
    'import { ok } from "@enduragent/domain";',
    'import type { Clock, Result } from "@enduragent/domain";',
    'import { z } from "zod";',
    "const Sample = z.object({ watts: z.number() });",
    "export function step(raw: unknown, clock: Clock): Result<number> {",
    "  const at = clock.now();",
    "  return at.ok ? ok(Sample.parse(raw).watts) : at;",
    "}",
  ),
  "packages/coach/src/index.ts": code(
    'export { runTurn } from "./turn.ts";',
    'export type { ModelClient } from "./turn.ts";',
  ),
  "packages/coach/src/turn.ts": code(
    'import { ok } from "@enduragent/domain";',
    'import type { Result } from "@enduragent/domain";',
    'import { z } from "zod";',
    "export interface ModelClient {",
    "  complete(prompt: string): Promise<string>;",
    "}",
    "const Reply = z.string().min(1);",
    "export async function runTurn(model: ModelClient, prompt: string): Promise<Result<string>> {",
    "  return ok(Reply.parse(await model.complete(prompt)));",
    "}",
  ),
  "packages/coach/src/turn.test.ts": code(
    'import { fixedClock } from "@enduragent/domain/testing";',
    'import { expect, test } from "vitest";',
    'import { runTurn } from "./turn.ts";',
    'test("a turn returns the reply", async () => {',
    '  const reply = await runTurn({ complete: async () => "ride easy" }, "plan");',
    "  expect(reply.ok && fixedClock(1).now().ok).toBe(true);",
    "});",
  ),
  "packages/storage/src/index.ts": code(
    'export { migrate } from "./migrator.ts";',
    'export type { SqlDriver } from "./migrator.ts";',
  ),
  "packages/storage/src/migrator.ts": code(
    'import type { ModelClient } from "@enduragent/coach";',
    'import { ok } from "@enduragent/domain";',
    'import type { Result } from "@enduragent/domain";',
    'import { step } from "@enduragent/recorder";',
    'import { z } from "zod";',
    "export interface SqlDriver {",
    "  run(sql: string): void;",
    "}",
    "const Version = z.number().int();",
    "export function migrate(driver: SqlDriver, to: number): Result<number> {",
    '  driver.run("create table if not exists ride (id text primary key)");',
    "  return ok(Version.parse(to));",
    "}",
    "export type Stored = { readonly model: ModelClient; readonly step: typeof step };",
  ),
  "packages/storage-node/src/index.ts": code(
    'import { DatabaseSync } from "node:sqlite";',
    'import { ok } from "@enduragent/domain";',
    'import type { Result } from "@enduragent/domain";',
    'import type { SqlDriver } from "@enduragent/storage";',
    "export function openMemoryDriver(): Result<SqlDriver> {",
    '  const database = new DatabaseSync(":memory:");',
    "  return ok({ run: (sql) => database.exec(sql) });",
    "}",
  ),
  "packages/remote/src/index.ts": code('export { directModelClient } from "./model-client.ts";'),
  "packages/remote/src/model-client.ts": code(
    'import type { ModelClient } from "@enduragent/coach";',
    'import { UsageEvent } from "@enduragent/contract";',
    'import type { Clock } from "@enduragent/domain";',
    'import { IntervalsClient } from "intervals-icu-api";',
    'import { z } from "zod";',
    "const Body = z.object({ text: z.string() });",
    "export function directModelClient(http: typeof fetch, clock: Clock): ModelClient {",
    "  return {",
    "    complete: async (prompt) => {",
    '      const response = await http("https://example.invalid", { method: "POST", body: prompt });',
    "      return Body.parse(await response.json()).text;",
    "    },",
    "  };",
    "}",
    "export const used = [UsageEvent, IntervalsClient];",
  ),
  "packages/i18n/src/index.ts": code(
    'import type { Result } from "@enduragent/domain";',
    'import { t } from "i18next";',
    "export function failureMessage(result: Result<unknown>): string {",
    '  return result.ok ? "" : t(result.reason);',
    "}",
  ),
  "packages/ui/src/index.ts": code('export { Button } from "./button.tsx";'),
  "packages/ui/src/button.tsx": code(
    'import type { ReactNode } from "react";',
    'import { Pressable, Text } from "react-native";',
    "export function Button({ label, onPress }: { label: string; onPress: () => void }): ReactNode {",
    "  return (",
    "    <Pressable onPress={onPress}>",
    "      <Text>{label}</Text>",
    "    </Pressable>",
    "  );",
    "}",
  ),
};

const APP_CORE_FILES: FixtureFiles = {
  "packages/app-core/src/index.ts": code(
    'export { createApp } from "./create-app.ts";',
    'export type { App } from "./create-app.ts";',
  ),
  "packages/app-core/src/create-app.ts": code(
    'import type { Clock } from "@enduragent/domain";',
    'import { directModelClient } from "@enduragent/remote";',
    'import { migrate } from "@enduragent/storage";',
    'import type { SqlDriver } from "@enduragent/storage";',
    'import { askCoach } from "./features/coach/index.ts";',
    'import { startRide } from "./features/ride/index.ts";',
    'import { createStore } from "./runtime/index.ts";',
    'import { track } from "./telemetry/index.ts";',
    "export interface App {",
    "  readonly startRide: () => void;",
    "  readonly askCoach: (prompt: string) => Promise<string>;",
    "}",
    "export function createApp(ports: { clock: Clock; sql: SqlDriver; http: typeof fetch }): App {",
    "  migrate(ports.sql, 1);",
    "  const store = createStore(0);",
    "  const model = directModelClient(ports.http, ports.clock);",
    '  track({ name: "app-started" });',
    "  return {",
    "    startRide: () => startRide(store, ports.clock),",
    "    askCoach: (prompt) => askCoach(model, prompt),",
    "  };",
    "}",
  ),
  "packages/app-core/src/runtime/index.ts": code(
    'export { createStore } from "./store.ts";',
    'export type { Store } from "./store.ts";',
  ),
  "packages/app-core/src/runtime/store.ts": code(
    'import type { Result } from "@enduragent/domain";',
    "export interface Store<T> {",
    "  read(): T;",
    "  write(next: T): void;",
    "}",
    "export function createStore<T>(initial: T): Store<T> {",
    "  let value = initial;",
    "  return { read: () => value, write: (next) => void (value = next) };",
    "}",
    "export type Outcome = Result<void>;",
  ),
  "packages/app-core/src/telemetry/index.ts": code(
    'import type { UsageEvent } from "@enduragent/contract";',
    "const sent: Array<UsageEvent> = [];",
    "export function track(event: UsageEvent): void {",
    "  sent.push(event);",
    "}",
  ),
  "packages/app-core/src/features/ride/index.ts": code(
    'export { startRide } from "./commands.ts";',
  ),
  "packages/app-core/src/features/ride/commands.ts": code(
    'import type { Clock } from "@enduragent/domain";',
    'import { step } from "@enduragent/recorder";',
    'import type { Store } from "../../runtime/index.ts";',
    'import { track } from "../../telemetry/index.ts";',
    "export function startRide(store: Store<number>, clock: Clock): void {",
    "  const sample = step({ watts: 200 }, clock);",
    "  store.write(sample.ok ? sample.value : 0);",
    '  track({ name: "ride-started" });',
    "}",
  ),
  "packages/app-core/src/features/ride/commands.test.ts": code(
    'import { expect, test } from "vitest";',
    'import { createSim } from "../../testing/index.ts";',
    'test("a ride starts in the sim", () => {',
    "  const sim = createSim();",
    "  sim.app.startRide();",
    "  expect(sim.app).toBeDefined();",
    "});",
  ),
  "packages/app-core/src/features/coach/index.ts": code(
    'export { askCoach } from "./commands.ts";',
  ),
  "packages/app-core/src/features/coach/commands.ts": code(
    'import { runTurn } from "@enduragent/coach";',
    'import type { ModelClient } from "@enduragent/coach";',
    'import { failureMessage } from "@enduragent/i18n";',
    'import { track } from "../../telemetry/index.ts";',
    "export async function askCoach(model: ModelClient, prompt: string): Promise<string> {",
    "  const reply = await runTurn(model, prompt);",
    '  track({ name: "coach-asked" });',
    "  return reply.ok ? reply.value : failureMessage(reply);",
    "}",
  ),
  "packages/app-core/src/testing/index.ts": code(
    'import { fixedClock } from "@enduragent/domain/testing";',
    'import { openMemoryDriver } from "@enduragent/storage-node";',
    'import { createApp } from "../create-app.ts";',
    'import type { App } from "../create-app.ts";',
    "export function createSim(): { app: App } {",
    "  const driver = openMemoryDriver();",
    "  if (!driver.ok) {",
    "    throw new Error(driver.reason);",
    "  }",
    '  const http: typeof fetch = async () => Response.json({ text: "ride easy" });',
    "  return { app: createApp({ clock: fixedClock(0), sql: driver.value, http }) };",
    "}",
  ),
};

const APP_FILES: FixtureFiles = {
  "apps/mobile/src/app/_layout.tsx": code(
    'import { Stack } from "expo-router";',
    'import type { ReactNode } from "react";',
    'import { AppProvider } from "@/composition";',
    "export default function RootLayout(): ReactNode {",
    "  return (",
    "    <AppProvider>",
    "      <Stack screenOptions={{ headerShown: false }} />",
    "    </AppProvider>",
    "  );",
    "}",
  ),
  "apps/mobile/src/app/index.tsx": code(
    'import { HomeScreen } from "@/features/home";',
    "export default HomeScreen;",
  ),
  "apps/mobile/src/app/ride/record.tsx": code(
    'import { RecordScreen } from "../../features/ride/index.ts";',
    "export default RecordScreen;",
  ),
  "apps/mobile/src/features/home/index.ts": code(
    'export { HomeScreen } from "./ui/home-screen.tsx";',
  ),
  "apps/mobile/src/features/home/ui/home-screen.tsx": code(
    'import { zoneFor } from "@enduragent/domain";',
    'import { failureMessage } from "@enduragent/i18n";',
    'import { Button } from "@enduragent/mobile-ui";',
    'import type { ReactNode } from "react";',
    'import { Text, View } from "react-native";',
    'import { useApp } from "@/shared/use-app.ts";',
    'import { useHome } from "../state/use-home.ts";',
    "export function HomeScreen(): ReactNode {",
    "  const app = useApp();",
    "  const home = useHome();",
    "  return (",
    "    <View>",
    "      <Text>{home.title}</Text>",
    "      <Text>{failureMessage(zoneFor(200, 250, home.clock))}</Text>",
    '      <Button label="Start" onPress={app.startRide} />',
    "    </View>",
    "  );",
    "}",
  ),
  "apps/mobile/src/features/home/state/use-home.ts": code(
    'import type { Clock } from "@enduragent/domain";',
    'import { useReadable } from "../../../shared/use-readable.ts";',
    "export function useHome(): { title: string; clock: Clock } {",
    '  return useReadable({ title: "Enduragent", clock: { now: () => ({ ok: true, value: 0 }) } });',
    "}",
  ),
  "apps/mobile/src/features/ride/index.ts": code(
    'export { RecordScreen } from "./ui/record-screen.tsx";',
  ),
  "apps/mobile/src/features/ride/ui/record-screen.tsx": code(
    'import { Button } from "@enduragent/mobile-ui";',
    'import { useRouter } from "expo-router";',
    'import type { ReactNode } from "react";',
    'import { useApp } from "@/shared/use-app.ts";',
    "export function RecordScreen(): ReactNode {",
    "  const app = useApp();",
    "  const router = useRouter();",
    "  return (",
    "    <Button",
    '      label="Record"',
    "      onPress={() => {",
    "        app.startRide();",
    "        router.back();",
    "      }}",
    "    />",
    "  );",
    "}",
  ),
  "apps/mobile/src/shared/logo.ts": code(
    'import logo from "../../assets/logo.png";',
    "export const appLogo: unknown = logo;",
  ),
  "apps/mobile/src/shared/use-app.ts": code(
    'import type { App } from "@enduragent/app-core";',
    'import { createContext, useContext } from "react";',
    "export const AppContext = createContext<App | null>(null);",
    "export function useApp(): App {",
    "  const app = useContext(AppContext);",
    "  if (app === null) {",
    '    throw new Error("the app is not ready");',
    "  }",
    "  return app;",
    "}",
  ),
  "apps/mobile/src/shared/use-readable.ts": code(
    'import { useState } from "react";',
    "export function useReadable<T>(initial: T): T {",
    "  const [value] = useState(initial);",
    "  return value;",
    "}",
  ),
  "apps/mobile/src/device/sqlite-driver.ts": code(
    'import { ok } from "@enduragent/domain";',
    'import type { Result } from "@enduragent/domain";',
    'import { openDatabaseSync } from "expo-sqlite";',
    "export function openDriver(name: string): Result<{ run(sql: string): void }> {",
    "  const database = openDatabaseSync(name);",
    "  return ok({ run: (sql) => database.execSync(sql) });",
    "}",
  ),
  "apps/mobile/src/device/ble.ts": code(
    'import { step } from "@enduragent/recorder";',
    'import BleManager from "react-native-ble-manager";',
    "export async function startSensors(): Promise<typeof step> {",
    "  await BleManager.start();",
    "  return step;",
    "}",
  ),
  "apps/mobile/src/device/clock.ts": code(
    'import { ok } from "@enduragent/domain";',
    'import type { Clock } from "@enduragent/domain";',
    "export const systemClock: Clock = { now: () => ok(Date.now()) };",
  ),
  "apps/mobile/src/composition/index.ts": code('export { AppProvider } from "./provider.tsx";'),
  "apps/mobile/src/composition/provider.tsx": code(
    'import type { ReactNode } from "react";',
    'import { AppContext } from "../shared/use-app.ts";',
    'import { app } from "./container.ts";',
    "export function AppProvider({ children }: { children: ReactNode }): ReactNode {",
    "  return <AppContext value={app}>{children}</AppContext>;",
    "}",
  ),
  "apps/mobile/src/composition/container.ts": code(
    'import { createApp } from "@enduragent/app-core";',
    'import { directModelClient } from "@enduragent/remote";',
    'import { migrate } from "@enduragent/storage";',
    'import { fetch } from "expo/fetch";',
    'import { startSensors } from "@/device/ble.ts";',
    'import { systemClock } from "../device/clock.ts";',
    'import { openDriver } from "../device/sqlite-driver.ts";',
    'const driver = openDriver("enduragent.db");',
    "if (!driver.ok) {",
    "  throw new Error(driver.reason);",
    "}",
    "export const app = createApp({ clock: systemClock, sql: driver.value, http: fetch });",
    "export const wiring = [directModelClient, migrate, startSensors];",
  ),
};

export const CLEAN_FILES: FixtureFiles = {
  ...CONTRACT_FILES,
  ...DOMAIN_FILES,
  ...PURE_PACKAGE_FILES,
  ...APP_CORE_FILES,
  ...APP_FILES,
};

export const CLEAN_ASSETS: FixtureFiles = {
  "apps/mobile/assets/logo.png": "a stand-in for an image\n",
};

export interface FixtureOverlay {
  readonly files?: FixtureFiles;
  readonly manifests?: Readonly<Record<string, Partial<FixtureManifest>>>;
}

export function writeFixtureFile(root: string, path: string, contents: string): string {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents, "utf8");
  return file;
}

export function writeFixtureTree(root: string, overlay: FixtureOverlay = {}): void {
  const manifests: Record<string, Partial<FixtureManifest>> = { ...CLEAN_MANIFESTS };
  for (const [dir, patch] of Object.entries(overlay.manifests ?? {})) {
    manifests[dir] = { ...manifests[dir], ...patch };
  }
  for (const [dir, manifest] of Object.entries(manifests)) {
    writeFixtureFile(root, join(dir, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  }
  for (const [path, contents] of Object.entries({
    ...CLEAN_ASSETS,
    ...CLEAN_FILES,
    ...overlay.files,
  })) {
    writeFixtureFile(root, path, contents);
  }
}
