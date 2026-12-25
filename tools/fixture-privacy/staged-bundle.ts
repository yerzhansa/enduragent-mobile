import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { currentPolicyHash, readArtifact, sameJson, sha256 } from "./artifact.ts";
import { firstFailureClass, hitsOf, newHit, scalarCompare } from "./diagnostics.ts";
import type { FailureCode, PrivacyHit } from "./diagnostics.ts";
import { collectBundleInventory } from "./inventory.ts";
import { isWithin } from "./path-safety.ts";
import {
  findEncoderHits,
  findPolicySnapshotHits,
  findReadySemanticHits,
  parseReady,
  toManifestEntry,
} from "./ready-artifact.ts";
import type { ReadyArtifact } from "./ready-artifact.ts";
import { COMMITTED_MANIFEST_PATH } from "./repository-layout.ts";
import {
  findEntryCollectionHits,
  parseFragment,
  parseManifest,
  sidecarFailure,
} from "./ride-manifest.ts";
import type { Fragment, Manifest, ManifestEntry } from "./ride-manifest.ts";

interface StagedBundle {
  readonly rootAbsolute: string;
  readonly bundleAbsolute: string;
  readonly bundleFile: string;
  readonly readyFile: string;
  readonly fragmentFile: string;
  readonly ready: ReadyArtifact;
  readonly fragment: Fragment;
  readonly manifest: Manifest;
}

function isDirectoryInside(rootAbsolute: string, directory: string): boolean {
  try {
    const rootReal = realpathSync(rootAbsolute);
    const directoryReal = realpathSync(directory);
    return (
      directoryReal !== rootReal &&
      isWithin(rootReal, directoryReal) &&
      statSync(directoryReal).isDirectory()
    );
  } catch {
    return false;
  }
}

function findUnsortedAttestationHits(bundle: StagedBundle): Array<PrivacyHit> {
  const paths = bundle.ready.operator_attestation.files.map((entry) => entry.path);
  return paths
    .slice(1)
    .flatMap((path, index) =>
      scalarCompare(paths[index] ?? "", path) >= 0
        ? [newHit(bundle.readyFile, "$.operator_attestation.files", "artifact.unsorted")]
        : [],
    );
}

function findCollectionHits(bundle: StagedBundle): Array<PrivacyHit> {
  const { ready, fragment, manifest } = bundle;
  return [
    ...findEntryCollectionHits(fragment.files, bundle.fragmentFile),
    ...findEntryCollectionHits(ready.files, bundle.readyFile),
    ...findEntryCollectionHits(ready.operator_attestation.files, bundle.readyFile),
    ...findEntryCollectionHits(manifest.files, COMMITTED_MANIFEST_PATH),
    ...findUnsortedAttestationHits(bundle),
    ...(isDirectoryInside(bundle.rootAbsolute, bundle.bundleAbsolute)
      ? []
      : [newHit(bundle.bundleFile, "$", "artifact.unsafe_path")]),
  ];
}

function findBundleInventoryHits(bundle: StagedBundle): Array<PrivacyHit> {
  const inventory = collectBundleInventory(bundle.bundleAbsolute);
  const expected = [
    "READY.json",
    "manifest-fragment.json",
    ...bundle.ready.files.flatMap(({ path }) => [`files/${path}`, `files/${path}.sha256`]),
  ].sort(scalarCompare);
  return inventory.hits.length > 0 || !sameJson(inventory.paths, expected)
    ? [...inventory.hits, newHit(bundle.bundleFile, "$", "artifact.inventory")]
    : [];
}

function findPolicyHits(bundle: StagedBundle): Array<PrivacyHit> {
  const { ready, fragment, manifest, readyFile } = bundle;
  const policyHash = currentPolicyHash();
  const bindings = [
    { file: readyFile, digest: ready.policy_sha256 },
    { file: bundle.fragmentFile, digest: fragment.policy_sha256 },
    { file: COMMITTED_MANIFEST_PATH, digest: manifest.policy_sha256 },
  ];
  return [
    ...bindings.flatMap(({ file, digest }) =>
      digest === policyHash ? [] : [newHit(file, "$.policy_sha256", "artifact.policy_hash")],
    ),
    ...findPolicySnapshotHits(ready, readyFile),
    ...findEncoderHits(ready, readyFile, bundle.rootAbsolute),
  ];
}

type DestinationState = "missing" | "regular" | "irregular";

function destinationState(path: string): DestinationState {
  try {
    return lstatSync(path).isFile() ? "regular" : "irregular";
  } catch {
    return "missing";
  }
}

interface StagedRide {
  readonly path: string;
  readonly ride: Buffer;
  readonly sidecar: Buffer;
  readonly fragmentEntry: ManifestEntry | undefined;
}

function conflictsWithDestination(bundle: StagedBundle, staged: StagedRide): boolean {
  const destination = resolve(bundle.rootAbsolute, staged.path);
  const destinationSidecar = `${destination}.sha256`;
  const states = [destinationState(destination), destinationState(destinationSidecar)];
  if (states.every((state) => state === "missing")) {
    return false;
  }
  if (states.some((state) => state !== "regular")) {
    return true;
  }
  const committed = bundle.manifest.files.find((entry) => entry.path === staged.path);
  return (
    committed === undefined ||
    !sameJson(committed, staged.fragmentEntry) ||
    !readFileSync(destination).equals(staged.ride) ||
    !readFileSync(destinationSidecar).equals(staged.sidecar)
  );
}

function findStagedContentHits(bundle: StagedBundle): Array<PrivacyHit> {
  const hits: Array<PrivacyHit> = [];
  const report = (file: string, path: string, code: FailureCode): void => {
    hits.push(newHit(file, path, code));
  };
  for (const [index, entry] of bundle.ready.files.entries()) {
    const { path } = entry;
    const stagedFile = `files/${path}`;
    const entryPath = `$.files[${index}]`;
    const fragmentEntry = bundle.fragment.files[index];
    const ride = readFileSync(resolve(bundle.bundleAbsolute, stagedFile));
    const sidecar = readFileSync(resolve(bundle.bundleAbsolute, `${stagedFile}.sha256`));
    const digest = sha256(ride);
    if (ride.length !== entry.bytes) {
      report(stagedFile, `${entryPath}.bytes`, "binary.byte_count");
    }
    if (digest !== entry.sha256) {
      report(stagedFile, `${entryPath}.sha256`, "binary.hash");
    }
    if (ride.length !== fragmentEntry?.bytes) {
      report(bundle.fragmentFile, `${entryPath}.bytes`, "binary.byte_count");
    }
    if (digest !== fragmentEntry?.sha256) {
      report(bundle.fragmentFile, `${entryPath}.sha256`, "binary.hash");
    }
    const failure = sidecarFailure(sidecar, path, digest, entry.sha256);
    if (failure !== undefined) {
      report(`${stagedFile}.sha256`, "$", failure);
    }
    if (conflictsWithDestination(bundle, { path, ride, sidecar, fragmentEntry })) {
      report(path, "$", "binary.stage_destination_conflict");
    }
  }
  return hits;
}

function findProvenanceHits(bundle: StagedBundle): Array<PrivacyHit> {
  return [
    ...findReadySemanticHits(bundle.ready, bundle.readyFile),
    ...bundle.ready.files.flatMap((entry, index) =>
      sameJson(toManifestEntry(entry), bundle.fragment.files[index])
        ? []
        : [newHit(bundle.readyFile, `$.files[${index}]`, "artifact.provenance")],
    ),
  ];
}

const ORDERED_CHECKS: ReadonlyArray<(bundle: StagedBundle) => Array<PrivacyHit>> = [
  findCollectionHits,
  findBundleInventoryHits,
  findPolicyHits,
  findStagedContentHits,
  findProvenanceHits,
];

export function findStagedBundleHits(stagedBundle: string, rootDir: string): Array<PrivacyHit> {
  const rootAbsolute = resolve(rootDir);
  const bundleAbsolute = resolve(rootAbsolute, stagedBundle);
  const readyFile = `${stagedBundle}/READY.json`;
  const fragmentFile = `${stagedBundle}/manifest-fragment.json`;
  const artifacts = {
    ready: readArtifact(resolve(rootAbsolute, readyFile), readyFile),
    fragment: readArtifact(resolve(rootAbsolute, fragmentFile), fragmentFile),
    manifest: readArtifact(resolve(rootAbsolute, COMMITTED_MANIFEST_PATH), COMMITTED_MANIFEST_PATH),
  };
  if (!artifacts.ready.ok || !artifacts.fragment.ok || !artifacts.manifest.ok) {
    return firstFailureClass(Object.values(artifacts).flatMap(hitsOf));
  }
  const parsed = {
    ready: parseReady(artifacts.ready.value),
    fragment: parseFragment(artifacts.fragment.value),
    manifest: parseManifest(artifacts.manifest.value),
  };
  if (!parsed.ready.ok || !parsed.fragment.ok || !parsed.manifest.ok) {
    return firstFailureClass(Object.values(parsed).flatMap(hitsOf));
  }
  const bundle: StagedBundle = {
    rootAbsolute,
    bundleAbsolute,
    bundleFile: stagedBundle,
    readyFile,
    fragmentFile,
    ready: parsed.ready.value,
    fragment: parsed.fragment.value,
    manifest: parsed.manifest.value,
  };
  for (const findHits of ORDERED_CHECKS) {
    const hits = findHits(bundle);
    if (hits.length > 0) {
      return firstFailureClass(hits);
    }
  }
  return [];
}
