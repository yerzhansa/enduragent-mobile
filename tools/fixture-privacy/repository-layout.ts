import { fileURLToPath } from "node:url";

export const DEFAULT_SCAN_PATHS: ReadonlyArray<string> = [
  "packages",
  "apps",
  "tools",
  "README.md",
  "AGENTS.md",
];

export const WORKSPACE_ROOTS: ReadonlyArray<string> = ["packages", "apps"];

export const GENERATED_NATIVE_DIRECTORIES: ReadonlySet<string> = new Set([
  "apps/mobile/ios",
  "apps/mobile/android",
]);

const FIXTURE_DIRECTORY_RE = /^(?:packages|apps)\/[^/]+\/(?:tests|src)\/(?:[^/]+\/)*fixtures\//;

export function isPackageFixturePath(repositoryPath: string): boolean {
  return FIXTURE_DIRECTORY_RE.test(repositoryPath);
}

export const INGEST_PREFIX = "packages/domain/tests/fixtures/ingest/";
export const COMMITTED_MANIFEST_PATH = `${INGEST_PREFIX}manifest.json`;

export const POLICY_PATH = fileURLToPath(
  new URL("../synthetic-fixture-policy.ts", import.meta.url),
);
