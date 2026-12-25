import { basename, extname } from "node:path";
import { z } from "zod";
import {
  SYNTHETIC_FILE_ID_SERIAL_MAX,
  SYNTHETIC_FILE_ID_SERIAL_MIN,
} from "../synthetic-fixture-policy.ts";
import { Digest, PositiveInteger, conformArtifact } from "./artifact.ts";
import type { ParsedArtifact } from "./artifact.ts";
import { newHit, scalarCompare } from "./diagnostics.ts";
import type { Checked, FailureCode, PrivacyHit } from "./diagnostics.ts";
import { isSafePath } from "./path-safety.ts";
import { INGEST_PREFIX } from "./repository-layout.ts";

export const FIT_QA_CELLS = [
  "triathlon-multisport",
  "duathlon-run-bike-run",
  "brick-cycling",
  "brick-running",
  "multisport-missing-generic-transition",
  "pool-swim-drill-lengths",
  "pool-size-correction",
  "dual-developer-index",
] as const;
export type FitQaCell = (typeof FIT_QA_CELLS)[number];

const QA_CELLS = [...FIT_QA_CELLS, "fallback-cycling-tcx", "fallback-cycling-gpx"] as const;

export const FileIdSerial = z
  .int()
  .min(SYNTHETIC_FILE_ID_SERIAL_MIN)
  .max(SYNTHETIC_FILE_ID_SERIAL_MAX);

const ManifestEntrySchema = z
  .strictObject({
    path: z.string(),
    sha256: Digest,
    bytes: PositiveInteger,
    kind: z.enum(["fit", "tcx", "gpx"]),
    serial: FileIdSerial.nullable(),
    qa_cell: z.enum(QA_CELLS),
  })
  .refine(({ path, kind }) => extname(path).toLowerCase() === `.${kind}`)
  .refine(({ kind, serial, qa_cell }) =>
    kind === "fit"
      ? serial !== null && FIT_QA_CELLS.some((cell) => cell === qa_cell)
      : serial === null && qa_cell === `fallback-cycling-${kind}`,
  );
export type ManifestEntry = z.infer<typeof ManifestEntrySchema>;

const ManifestSchema = z.strictObject({
  schema_version: z.literal(1),
  hash_algorithm: z.literal("sha256"),
  policy_sha256: Digest,
  files: z
    .array(ManifestEntrySchema)
    .refine((files) => files.length === 0 || files.length === QA_CELLS.length),
});
export type Manifest = z.infer<typeof ManifestSchema>;

const FragmentSchema = z.strictObject({
  schema_version: z.literal(1),
  policy_sha256: Digest,
  files: z.array(ManifestEntrySchema).length(FIT_QA_CELLS.length),
});
export type Fragment = z.infer<typeof FragmentSchema>;

interface QaEntry {
  readonly serial: number | null;
  readonly qa_cell: string;
}

function coversExactly<T>(actual: ReadonlyArray<T>, expected: ReadonlyArray<T>): boolean {
  return (
    actual.length === expected.length &&
    new Set(actual).size === expected.length &&
    expected.every((item) => actual.includes(item))
  );
}

export function coversFitQaMatrix(entries: ReadonlyArray<QaEntry>): boolean {
  return (
    coversExactly<string>(
      entries.map((entry) => entry.qa_cell),
      FIT_QA_CELLS,
    ) &&
    coversExactly<number | null>(
      entries.map((entry) => entry.serial),
      FIT_QA_CELLS.map((_, index) => SYNTHETIC_FILE_ID_SERIAL_MIN + index),
    )
  );
}

function isFit(entry: ManifestEntry): boolean {
  return entry.kind === "fit";
}

export function schemaFailure(file: string, path: string): Checked<never> {
  return { ok: false, hits: [newHit(file, path, "artifact.schema")] };
}

export function parseManifest(artifact: ParsedArtifact): Checked<Manifest> {
  const manifest = conformArtifact(artifact, ManifestSchema);
  if (manifest === undefined) {
    return schemaFailure(artifact.file, "$");
  }
  const { files } = manifest;
  const isComplete =
    coversFitQaMatrix(files.filter(isFit)) &&
    coversExactly<string>(
      files.map((entry) => entry.qa_cell),
      QA_CELLS,
    );
  return files.length === 0 || isComplete
    ? { ok: true, value: manifest }
    : schemaFailure(artifact.file, "$.files");
}

export function parseFragment(artifact: ParsedArtifact): Checked<Fragment> {
  const fragment = conformArtifact(artifact, FragmentSchema);
  if (fragment === undefined) {
    return schemaFailure(artifact.file, "$");
  }
  return fragment.files.every(isFit) && coversFitQaMatrix(fragment.files)
    ? { ok: true, value: fragment }
    : schemaFailure(artifact.file, "$.files");
}

export function findEntryCollectionHits(
  entries: ReadonlyArray<{ readonly path: string; readonly sha256: string }>,
  file: string,
): Array<PrivacyHit> {
  const hits: Array<PrivacyHit> = [];
  const paths = new Set<string>();
  const foldedPaths = new Set<string>();
  const digests = new Set<string>();
  let previousPath: string | undefined;
  for (const [index, { path, sha256 }] of entries.entries()) {
    const entryPath = `$.files[${index}].path`;
    if (!isSafePath(path) || !path.startsWith(INGEST_PREFIX)) {
      hits.push(newHit(file, entryPath, "artifact.unsafe_path"));
    }
    if (previousPath !== undefined && scalarCompare(previousPath, path) > 0) {
      hits.push(newHit(file, "$.files", "artifact.unsorted"));
    }
    const foldedPath = path.replaceAll(/[A-Z]/g, (letter) => letter.toLowerCase());
    if (paths.has(path)) {
      hits.push(newHit(file, entryPath, "artifact.duplicate_path"));
    } else if (foldedPaths.has(foldedPath)) {
      hits.push(newHit(file, entryPath, "artifact.case_collision"));
    }
    if (digests.has(sha256)) {
      hits.push(newHit(file, `$.files[${index}].sha256`, "artifact.duplicate_digest"));
    }
    paths.add(path);
    foldedPaths.add(foldedPath);
    digests.add(sha256);
    previousPath = path;
  }
  return hits;
}

const SIDECAR_BYTES_RE = /^[0-9a-f]{64} {2}[A-Za-z0-9._-]+\n$/;

export function sidecarFailure(
  sidecar: Buffer,
  ridePath: string,
  digest: string,
  manifestDigest: string,
): FailureCode | undefined {
  if (!SIDECAR_BYTES_RE.test(sidecar.toString("latin1"))) {
    return "binary.sidecar_format";
  }
  const expected = `${digest}  ${basename(ridePath)}\n`;
  return sidecar.toString("utf8") !== expected || digest !== manifestDigest
    ? "binary.sidecar_mismatch"
    : undefined;
}
