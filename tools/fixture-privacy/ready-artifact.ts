import { accessSync, constants, readFileSync, realpathSync, statSync } from "node:fs";
import { extname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  FIT_DATE_TIME_FLOOR_ISO,
  FIT_DATE_TIME_FLOOR_RAW,
  LOCAL_ENCODER_PACKAGE,
  LOCAL_ENCODER_VERSION,
  SYNTHETIC_FILE_ID_SERIAL_MAX,
  SYNTHETIC_FILE_ID_SERIAL_MIN,
  SYNTHETIC_GEO_ALGORITHM,
  SYNTHETIC_GEO_BOX,
  SYNTHETIC_GEO_CENTER,
  SYNTHETIC_GEO_EARTH_RADIUS_M,
  SYNTHETIC_GEO_LAPS,
  SYNTHETIC_GEO_MAX_CUMULATIVE_DIVERGENCE_RATIO,
  SYNTHETIC_GEO_QUANTIZATION,
} from "../synthetic-fixture-policy.ts";
import {
  Digest,
  NonnegativeInteger,
  PositiveInteger,
  canonicalJson,
  conformArtifact,
  sameJson,
  sha256,
} from "./artifact.ts";
import type { ParsedArtifact } from "./artifact.ts";
import { newHit, scalarCompare } from "./diagnostics.ts";
import type { Checked, PrivacyHit } from "./diagnostics.ts";
import { expectedEvidence, hasEvidenceShape } from "./fit-evidence.ts";
import { isWithin } from "./path-safety.ts";
import { FIT_QA_CELLS, FileIdSerial, coversFitQaMatrix, schemaFailure } from "./ride-manifest.ts";
import type { ManifestEntry } from "./ride-manifest.ts";

const SOURCE_KIND = "synthetic_from_scratch";
const MAX_FIT_DATE_TIME_RAW = 0xff_ff_ff_ff;

const MessageLoss = z.strictObject({
  message_type: z.string().min(1),
  count: PositiveInteger,
});

const FieldLoss = z.strictObject({
  message_type: z.string().min(1),
  field: z.string().min(1),
  count: PositiveInteger,
});

const ReadyEntrySchema = z
  .strictObject({
    path: z.string(),
    sha256: Digest,
    bytes: PositiveInteger,
    serial: FileIdSerial,
    qa_cell: z.enum(FIT_QA_CELLS),
    source_kind: z.literal(SOURCE_KIND),
    producer_recipe_sha256: Digest,
    evidence: z.json(),
    evidence_binding_sha256: Digest,
    validation: z.strictObject({
      sdk_decode_errors: NonnegativeInteger,
      sdk_redecode_errors: NonnegativeInteger,
      two_fresh_encodes_equal: z.boolean(),
      lossless_scope: z.boolean(),
      fit_file_parser_records: NonnegativeInteger,
      fit_file_parser_sessions: NonnegativeInteger,
      geo_box: z.boolean(),
      geo_max_cumulative_divergence_ratio: z.number(),
      minimum_raw_date_time: NonnegativeInteger,
      date_floor_and_roundtrip: z.boolean(),
      field_lifecycle: z.boolean(),
      exotic_family_parity: z.boolean(),
      record_assignment_exactly_once: z.boolean(),
      u10_exactly_once: z.boolean().nullable(),
    }),
    drops: z.strictObject({
      zero_enumerable_messages: z.array(MessageLoss),
      non_finite_numeric_values: z.array(FieldLoss),
      user_profile_messages: NonnegativeInteger,
    }),
  })
  .refine(({ path }) => extname(path).toLowerCase() === ".fit")
  .refine(({ qa_cell, evidence }) => hasEvidenceShape(qa_cell, evidence));
type ReadyEntry = z.infer<typeof ReadyEntrySchema>;

const ReadySchema = z.strictObject({
  schema_version: z.literal(1),
  producer_recipe_version: z.literal("w2-fit-producer-v1"),
  policy_sha256: Digest,
  encoder: z.strictObject({
    package: z.literal(LOCAL_ENCODER_PACKAGE),
    version: z.literal(LOCAL_ENCODER_VERSION),
    coordinate: z.string(),
  }),
  policy: z.strictObject({
    geo_algorithm: z.string(),
    earth_radius_m: z.number(),
    center: z.strictObject({ lat: z.number(), lon: z.number() }),
    box: z.strictObject({
      minLat: z.number(),
      maxLat: z.number(),
      minLon: z.number(),
      maxLon: z.number(),
    }),
    laps: NonnegativeInteger,
    quantization: z.string(),
    max_cumulative_divergence_ratio: z.number(),
    fit_date_time_floor_raw: NonnegativeInteger,
    fit_date_time_floor_iso: z.string(),
    serial_min: NonnegativeInteger,
    serial_max: NonnegativeInteger,
  }),
  operator_attestation: z.strictObject({
    attestation_version: z.literal(1),
    attestor_role: z.literal("capable_operator"),
    statement: z.literal(
      "Every listed FIT fixture was synthesized from scratch without using an athlete recording as input.",
    ),
    source_kind: z.literal(SOURCE_KIND),
    producer_recipe_sha256: Digest,
    files: z
      .array(
        z.strictObject({
          path: z.string(),
          sha256: Digest,
          source_kind: z.literal(SOURCE_KIND),
          producer_recipe_sha256: Digest,
          evidence_binding_sha256: Digest,
        }),
      )
      .length(FIT_QA_CELLS.length),
    attestation_sha256: Digest,
  }),
  files: z.array(ReadyEntrySchema).length(FIT_QA_CELLS.length),
});
export type ReadyArtifact = z.infer<typeof ReadySchema>;

const EncoderPackage = z.object({
  name: z.literal(LOCAL_ENCODER_PACKAGE),
  version: z.literal(LOCAL_ENCODER_VERSION),
});

const EXPECTED_POLICY: ReadyArtifact["policy"] = {
  geo_algorithm: SYNTHETIC_GEO_ALGORITHM,
  earth_radius_m: SYNTHETIC_GEO_EARTH_RADIUS_M,
  center: { lat: SYNTHETIC_GEO_CENTER.lat, lon: SYNTHETIC_GEO_CENTER.lon },
  box: {
    minLat: SYNTHETIC_GEO_BOX.minLat,
    maxLat: SYNTHETIC_GEO_BOX.maxLat,
    minLon: SYNTHETIC_GEO_BOX.minLon,
    maxLon: SYNTHETIC_GEO_BOX.maxLon,
  },
  laps: SYNTHETIC_GEO_LAPS,
  quantization: SYNTHETIC_GEO_QUANTIZATION,
  max_cumulative_divergence_ratio: SYNTHETIC_GEO_MAX_CUMULATIVE_DIVERGENCE_RATIO,
  fit_date_time_floor_raw: FIT_DATE_TIME_FLOOR_RAW,
  fit_date_time_floor_iso: FIT_DATE_TIME_FLOOR_ISO,
  serial_min: SYNTHETIC_FILE_ID_SERIAL_MIN,
  serial_max: SYNTHETIC_FILE_ID_SERIAL_MAX,
};

export function parseReady(artifact: ParsedArtifact): Checked<ReadyArtifact> {
  const ready = conformArtifact(artifact, ReadySchema);
  if (ready === undefined) {
    return schemaFailure(artifact.file, "$");
  }
  return coversFitQaMatrix(ready.files)
    ? { ok: true, value: ready }
    : schemaFailure(artifact.file, "$.files");
}

export function toManifestEntry(entry: ReadyEntry): ManifestEntry {
  return {
    path: entry.path,
    sha256: entry.sha256,
    bytes: entry.bytes,
    kind: "fit",
    serial: entry.serial,
    qa_cell: entry.qa_cell,
  };
}

export function findPolicySnapshotHits(ready: ReadyArtifact, file: string): Array<PrivacyHit> {
  return sameJson(ready.policy, EXPECTED_POLICY)
    ? []
    : [newHit(file, "$.policy", "artifact.policy_snapshot")];
}

function isPinnedEncoder(coordinate: string, rootDir: string): boolean {
  try {
    const url = new URL(coordinate);
    if (
      url.protocol !== "file:" ||
      url.hostname !== "" ||
      url.search !== "" ||
      url.hash !== "" ||
      url.username !== "" ||
      url.password !== ""
    ) {
      return false;
    }
    const packagePath = realpathSync(fileURLToPath(url));
    if (
      isWithin(realpathSync(rootDir), packagePath) ||
      !statSync(packagePath).isFile() ||
      !packagePath.split(sep).join("/").endsWith("/node_modules/@garmin/fitsdk/package.json")
    ) {
      return false;
    }
    accessSync(packagePath, constants.R_OK);
    const text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(packagePath));
    return EncoderPackage.safeParse(JSON.parse(text)).success;
  } catch {
    return false;
  }
}

export function findEncoderHits(
  ready: ReadyArtifact,
  file: string,
  rootDir: string,
): Array<PrivacyHit> {
  return isPinnedEncoder(ready.encoder.coordinate, rootDir)
    ? []
    : [newHit(file, "$.encoder.coordinate", "artifact.encoder_coordinate")];
}

function isPassingValidation({ validation, qa_cell }: ReadyEntry): boolean {
  return (
    validation.sdk_decode_errors === 0 &&
    validation.sdk_redecode_errors === 0 &&
    validation.two_fresh_encodes_equal &&
    validation.lossless_scope &&
    validation.fit_file_parser_records > 0 &&
    validation.fit_file_parser_sessions > 0 &&
    validation.geo_box &&
    validation.geo_max_cumulative_divergence_ratio >= 0 &&
    validation.geo_max_cumulative_divergence_ratio <=
      SYNTHETIC_GEO_MAX_CUMULATIVE_DIVERGENCE_RATIO &&
    validation.minimum_raw_date_time >= FIT_DATE_TIME_FLOOR_RAW &&
    validation.minimum_raw_date_time <= MAX_FIT_DATE_TIME_RAW &&
    validation.date_floor_and_roundtrip &&
    validation.field_lifecycle &&
    validation.exotic_family_parity &&
    validation.record_assignment_exactly_once &&
    validation.u10_exactly_once === (qa_cell === "triathlon-multisport" ? true : null)
  );
}

function tupleCompare(a: ReadonlyArray<string>, b: ReadonlyArray<string>): number {
  for (const [index, left] of a.entries()) {
    const comparison = scalarCompare(left, b[index] ?? "");
    if (comparison !== 0) {
      return comparison;
    }
  }
  return 0;
}

function areTrimmedAndStrictlySorted(tuples: ReadonlyArray<ReadonlyArray<string>>): boolean {
  let previous: ReadonlyArray<string> | undefined;
  for (const tuple of tuples) {
    if (
      tuple.some((text) => text.trim() !== text) ||
      (previous !== undefined && tupleCompare(previous, tuple) >= 0)
    ) {
      return false;
    }
    previous = tuple;
  }
  return true;
}

function hasValidDrops({ drops }: ReadyEntry): boolean {
  return (
    areTrimmedAndStrictlySorted(
      drops.zero_enumerable_messages.map((loss) => [loss.message_type]),
    ) &&
    areTrimmedAndStrictlySorted(
      drops.non_finite_numeric_values.map((loss) => [loss.message_type, loss.field]),
    )
  );
}

export function findReadySemanticHits(ready: ReadyArtifact, file: string): Array<PrivacyHit> {
  const hits: Array<PrivacyHit> = [];
  const { attestation_sha256: attestationDigest, ...attestation } = ready.operator_attestation;
  const digestByCell = new Map(ready.files.map((entry) => [entry.qa_cell, entry.sha256]));
  for (const [index, entry] of ready.files.entries()) {
    const entryPath = `$.files[${index}]`;
    if (entry.producer_recipe_sha256 !== attestation.producer_recipe_sha256) {
      hits.push(newHit(file, `${entryPath}.producer_recipe_sha256`, "artifact.provenance"));
    }
    if (!sameJson(entry.evidence, expectedEvidence(entry.qa_cell, digestByCell))) {
      hits.push(newHit(file, `${entryPath}.evidence`, "artifact.evidence"));
    }
    const binding = canonicalJson({
      fixture_sha256: entry.sha256,
      qa_cell: entry.qa_cell,
      evidence: entry.evidence,
    });
    if (entry.evidence_binding_sha256 !== sha256(binding)) {
      hits.push(newHit(file, `${entryPath}.evidence_binding_sha256`, "artifact.evidence_binding"));
    }
    if (!isPassingValidation(entry) || !hasValidDrops(entry)) {
      hits.push(newHit(file, `${entryPath}.validation`, "artifact.validation"));
    }
    const attested = {
      path: entry.path,
      sha256: entry.sha256,
      source_kind: entry.source_kind,
      producer_recipe_sha256: entry.producer_recipe_sha256,
      evidence_binding_sha256: entry.evidence_binding_sha256,
    };
    if (!sameJson(attestation.files[index], attested)) {
      hits.push(newHit(file, `$.operator_attestation.files[${index}]`, "artifact.attestation"));
    }
  }
  if (attestationDigest !== sha256(canonicalJson(attestation))) {
    hits.push(newHit(file, "$.operator_attestation.attestation_sha256", "artifact.attestation"));
  }
  return hits;
}
