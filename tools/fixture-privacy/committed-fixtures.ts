import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { currentPolicyHash, readArtifact, sha256 } from "./artifact.ts";
import { firstFailureClass, newHit } from "./diagnostics.ts";
import type { PrivacyHit } from "./diagnostics.ts";
import { inspectInventoryPath } from "./path-safety.ts";
import { COMMITTED_MANIFEST_PATH } from "./repository-layout.ts";
import { findEntryCollectionHits, parseManifest, sidecarFailure } from "./ride-manifest.ts";
import type { ManifestEntry } from "./ride-manifest.ts";
import { findDateHits, findIdHits } from "./source-rules.ts";
import { validateXmlFixtureBytes } from "./xml-rules.ts";

export interface BinaryPrivacyOptions {
  readonly rootDir: string;
}

export interface FixturePrivacyInputs {
  readonly sourceFiles: ReadonlyArray<string>;
  readonly fixtureFiles: ReadonlyArray<string>;
  readonly rideFiles: ReadonlyArray<string>;
  readonly sidecarFiles: ReadonlyArray<string>;
}

interface InspectedPaths {
  readonly paths: ReadonlySet<string>;
  readonly hits: ReadonlyArray<PrivacyHit>;
}

function inspectPaths(rootAbsolute: string, lexicalPaths: ReadonlyArray<string>): InspectedPaths {
  const rootReal = realpathSync(rootAbsolute);
  const paths = new Set<string>();
  const hits: Array<PrivacyHit> = [];
  for (const lexicalPath of new Set(lexicalPaths)) {
    const inspected = inspectInventoryPath(rootAbsolute, rootReal, lexicalPath);
    if (inspected.ok) {
      paths.add(inspected.path);
    } else {
      hits.push(inspected.hit);
    }
  }
  return { paths, hits };
}

function findInventoryHits(
  entries: ReadonlyArray<ManifestEntry>,
  rideFiles: ReadonlySet<string>,
): Array<PrivacyHit> {
  const manifestPaths = new Set(entries.map((entry) => entry.path));
  return [
    ...[...rideFiles].flatMap((path) =>
      manifestPaths.has(path) ? [] : [newHit(path, "$", "binary.unmanifested")],
    ),
    ...entries.flatMap(({ path }, index) =>
      rideFiles.has(path)
        ? []
        : [newHit(path, `$.files[${index}].path`, "binary.manifest_missing_file")],
    ),
  ];
}

function findOrphanSidecarHits(
  rideFiles: ReadonlySet<string>,
  sidecarFiles: ReadonlySet<string>,
): Array<PrivacyHit> {
  return [...sidecarFiles].flatMap((sidecar) => {
    const rideFile = sidecar.replace(/\.sha256$/i, "");
    return rideFiles.has(rideFile) && sidecar === `${rideFile}.sha256`
      ? []
      : [newHit(sidecar, "$", "binary.sidecar_orphan")];
  });
}

function readSidecar(path: string): Buffer | undefined {
  try {
    return readFileSync(path);
  } catch {
    return undefined;
  }
}

function findSidecarHits(
  rootAbsolute: string,
  entry: ManifestEntry,
  digest: string,
  sidecarFiles: ReadonlySet<string>,
): Array<PrivacyHit> {
  const path = `${entry.path}.sha256`;
  const sidecar = sidecarFiles.has(path) ? readSidecar(resolve(rootAbsolute, path)) : undefined;
  if (sidecar === undefined) {
    return [newHit(path, "$", "binary.sidecar_missing")];
  }
  const failure = sidecarFailure(sidecar, entry.path, digest, entry.sha256);
  return failure === undefined ? [] : [newHit(path, "$", failure)];
}

function findContentHits(
  rootAbsolute: string,
  entries: ReadonlyArray<ManifestEntry>,
  sidecarFiles: ReadonlySet<string>,
): Array<PrivacyHit> {
  const hits: Array<PrivacyHit> = [];
  for (const [index, entry] of entries.entries()) {
    const bytes = readFileSync(resolve(rootAbsolute, entry.path));
    const digest = sha256(bytes);
    if (bytes.length !== entry.bytes) {
      hits.push(newHit(entry.path, `$.files[${index}].bytes`, "binary.byte_count"));
    }
    if (digest !== entry.sha256) {
      hits.push(newHit(entry.path, `$.files[${index}].sha256`, "binary.hash"));
    }
    hits.push(...findSidecarHits(rootAbsolute, entry, digest, sidecarFiles));
    if (entry.kind !== "fit") {
      hits.push(...validateXmlFixtureBytes(bytes, entry.path));
    }
  }
  return hits;
}

export function findBinaryFixtureHits(
  rideFiles: ReadonlyArray<string>,
  sidecarFiles: ReadonlyArray<string>,
  options: BinaryPrivacyOptions,
): Array<PrivacyHit> {
  const rootAbsolute = resolve(options.rootDir);
  const manifestPath = resolve(rootAbsolute, COMMITTED_MANIFEST_PATH);
  const artifact = readArtifact(manifestPath, COMMITTED_MANIFEST_PATH);
  if (!artifact.ok) {
    return [...artifact.hits];
  }
  const manifest = parseManifest(artifact.value);
  if (!manifest.ok) {
    return [...manifest.hits];
  }
  const { files, policy_sha256: policyHash } = manifest.value;
  const collectionHits = findEntryCollectionHits(files, COMMITTED_MANIFEST_PATH);
  if (collectionHits.length > 0) {
    return firstFailureClass(collectionHits);
  }
  const rides = inspectPaths(rootAbsolute, rideFiles);
  const sidecars = inspectPaths(rootAbsolute, sidecarFiles);
  const containmentHits = [...rides.hits, ...sidecars.hits];
  if (containmentHits.length > 0) {
    return firstFailureClass(containmentHits);
  }
  const inventoryHits = findInventoryHits(files, rides.paths);
  if (inventoryHits.length > 0) {
    return firstFailureClass(inventoryHits);
  }
  if (policyHash !== currentPolicyHash()) {
    return [newHit(COMMITTED_MANIFEST_PATH, "$.policy_sha256", "artifact.policy_hash")];
  }
  return firstFailureClass([
    ...findOrphanSidecarHits(rides.paths, sidecars.paths),
    ...findContentHits(rootAbsolute, files, sidecars.paths),
  ]);
}

export function findFixturePrivacyHits(
  inputs: FixturePrivacyInputs,
  options: BinaryPrivacyOptions,
): Array<PrivacyHit> {
  return firstFailureClass([
    ...findBinaryFixtureHits(inputs.rideFiles, inputs.sidecarFiles, options),
    ...findIdHits(inputs.sourceFiles),
    ...findDateHits(inputs.fixtureFiles),
  ]);
}
