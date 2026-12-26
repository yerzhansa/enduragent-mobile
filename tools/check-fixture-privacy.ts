import { existsSync, realpathSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { findFixturePrivacyHits } from "./fixture-privacy/committed-fixtures.ts";
import { FAILURE_DETAIL, firstFailureClass } from "./fixture-privacy/diagnostics.ts";
import type { PrivacyHit } from "./fixture-privacy/diagnostics.ts";
import {
  collectFixtureFiles,
  collectRideInventory,
  collectSourceFiles,
} from "./fixture-privacy/inventory.ts";
import { isSafePath, isWithin, lexicalRelative } from "./fixture-privacy/path-safety.ts";
import { DEFAULT_SCAN_PATHS } from "./fixture-privacy/repository-layout.ts";
import { findStagedBundleHits } from "./fixture-privacy/staged-bundle.ts";
import { runCompilerGateCli } from "./typescript-compiler.ts";

export { findBinaryFixtureHits } from "./fixture-privacy/committed-fixtures.ts";
export { fixturePrivacyDiagnosticForTest } from "./fixture-privacy/diagnostics.ts";
export type { PrivacyHit } from "./fixture-privacy/diagnostics.ts";
export { DEFAULT_SCAN_PATHS } from "./fixture-privacy/repository-layout.ts";
export { findDateHits, findIdHits } from "./fixture-privacy/source-rules.ts";
export { findStagedBundleHits } from "./fixture-privacy/staged-bundle.ts";
export { guardXmlDocument, validateXmlFixtureBytes } from "./fixture-privacy/xml-rules.ts";

const ROOT_FLAG = "--root";
const STAGED_BUNDLE_FLAG = "--staged-bundle";

type Command =
  | { readonly kind: "scan"; readonly rootDir: string; readonly paths: ReadonlyArray<string> }
  | { readonly kind: "staged-bundle"; readonly rootDir: string; readonly bundle: string };

interface ScanResult {
  readonly hits: ReadonlyArray<PrivacyHit>;
  readonly sourceCount: number;
  readonly fixtureCount: number;
}

function isOutside(directory: string, candidate: string): boolean {
  if (isWithin(directory, candidate)) {
    return false;
  }
  return !existsSync(candidate) || !isWithin(realpathSync(directory), realpathSync(candidate));
}

function parseCommand(argv: ReadonlyArray<string>, cwd: string): Command | undefined {
  if (!argv.some((arg) => arg.startsWith("-"))) {
    return { kind: "scan", rootDir: cwd, paths: argv.length > 0 ? argv : DEFAULT_SCAN_PATHS };
  }
  const [flag, value] = argv;
  if (argv.length !== 2 || value === undefined || value.startsWith("-")) {
    return undefined;
  }
  if (flag === STAGED_BUNDLE_FLAG) {
    return isSafePath(value) ? { kind: "staged-bundle", rootDir: cwd, bundle: value } : undefined;
  }
  return flag === ROOT_FLAG && isAbsolute(value) && isOutside(cwd, resolve(value))
    ? { kind: "scan", rootDir: resolve(value), paths: DEFAULT_SCAN_PATHS }
    : undefined;
}

function scan(rootDir: string, paths: ReadonlyArray<string>): ScanResult {
  const inventory = collectRideInventory(rootDir);
  if (inventory.hits.length > 0) {
    return { hits: firstFailureClass(inventory.hits), sourceCount: 0, fixtureCount: 0 };
  }
  const { rideFiles, sidecarFiles } = inventory;
  const sourceFiles = collectSourceFiles(rootDir, paths);
  const fixtureFiles = collectFixtureFiles(rootDir);
  return {
    hits: findFixturePrivacyHits(
      { sourceFiles, fixtureFiles, rideFiles, sidecarFiles },
      { rootDir },
    ),
    sourceCount: sourceFiles.length,
    fixtureCount: fixtureFiles.length,
  };
}

function runCommand(command: Command): ScanResult {
  return command.kind === "scan"
    ? scan(command.rootDir, command.paths)
    : {
        hits: findStagedBundleHits(command.bundle, command.rootDir),
        sourceCount: 0,
        fixtureCount: 0,
      };
}

function formatHit(hit: PrivacyHit, rootDir: string): string {
  const file = isAbsolute(hit.file) ? (lexicalRelative(rootDir, hit.file) ?? hit.file) : hit.file;
  const location = hit.line > 0 ? `${file}:${hit.line}:${hit.column}` : file;
  return `  ${location}  [${hit.code}] ${hit.path} ${hit.detail}`;
}

export function main(argv: ReadonlyArray<string>): number {
  const command = parseCommand(argv, resolve(process.cwd()));
  if (command === undefined) {
    console.error(`check-fixture-privacy: ${FAILURE_DETAIL["cli.usage"]}`);
    return 2;
  }
  const { hits, sourceCount, fixtureCount } = runCommand(command);
  if (hits.length === 0) {
    console.log(
      `check-fixture-privacy: ${sourceCount} source file(s) + ${fixtureCount} package fixture(s) clean.`,
    );
    return 0;
  }
  console.error(`check-fixture-privacy: ${hits.length} privacy violation(s) found:`);
  for (const hit of hits) {
    console.error(formatHit(hit, command.rootDir));
  }
  return 1;
}

runCompilerGateCli(import.meta.url, main);
