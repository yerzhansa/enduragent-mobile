export type PrivacyRule = "intervals-id" | "current-era-date" | "binary-manifest" | "xml-privacy";

export interface PrivacyHit {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly path: string;
  readonly rule: PrivacyRule;
  readonly code: string;
  readonly detail: string;
}

export type Checked<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly hits: ReadonlyArray<PrivacyHit> };

export const FAILURE_DETAIL = Object.freeze({
  "artifact.missing": "Required artifact is missing, unreadable, or not a regular file.",
  "artifact.invalid_utf8": "Artifact is not valid UTF-8.",
  "artifact.invalid_json": "Artifact is not valid JSON.",
  "artifact.noncanonical": "Artifact bytes are not canonical JSON.",
  "artifact.schema": "Artifact schema, key order, or value range is invalid.",
  "artifact.unsafe_path": "Path is not a safe physically contained repository path.",
  "artifact.unsorted": "Artifact entries are not in required order.",
  "artifact.duplicate_path": "Artifact contains a duplicate path.",
  "artifact.case_collision": "Artifact contains an ASCII-case path collision.",
  "artifact.duplicate_digest": "Artifact contains a duplicate fixture digest.",
  "artifact.inventory": "Staged artifact inventory is not exact.",
  "binary.unmanifested": "Activity fixture is not present in the committed manifest.",
  "binary.manifest_missing_file": "Manifest entry has no matching activity fixture.",
  "artifact.policy_hash": "Artifact policy digest does not match the current policy source.",
  "artifact.policy_snapshot": "Artifact policy snapshot does not match the current policy.",
  "artifact.encoder_coordinate":
    "Artifact encoder coordinate is invalid or does not match the pinned package.",
  "binary.byte_count": "Activity fixture byte count does not match the manifest.",
  "binary.hash": "Activity fixture digest does not match the manifest.",
  "binary.sidecar_missing": "Activity fixture sidecar is missing or unreadable.",
  "binary.sidecar_format": "Activity fixture sidecar bytes are not canonical.",
  "binary.sidecar_mismatch": "Activity fixture sidecar does not match the fixture and manifest.",
  "binary.sidecar_orphan": "Activity fixture sidecar has no matching activity fixture.",
  "binary.stage_destination_conflict":
    "Staged fixture conflicts with its destination or committed manifest entry.",
  "artifact.provenance": "Artifact provenance or recipe binding is invalid.",
  "artifact.attestation": "Artifact operator attestation is invalid.",
  "artifact.evidence": "Artifact QA evidence is invalid.",
  "artifact.evidence_binding": "Artifact evidence digest binding is invalid.",
  "artifact.validation": "Artifact validation or drop metadata is invalid.",
  "xml.invalid_utf8": "XML fixture is not valid UTF-8.",
  "xml.doctype_forbidden": "XML document type or entity declaration is forbidden.",
  "xml.processing_instruction_forbidden": "XML processing instructions are forbidden.",
  "xml.parse": "XML fixture is not a well-formed recover-free document.",
  "xml.namespace": "XML root namespace, local name, or version is invalid.",
  "xml.missing_required": "XML fixture is missing a required paired value.",
  "xml.invalid_number": "XML fixture contains an invalid numeric value.",
  "xml.invalid_time": "XML fixture contains an invalid or unzoned required time.",
  "xml.invalid_coordinate": "XML fixture contains a coordinate outside synthetic bounds.",
  "xml.current_era_date": "XML fixture contains a current-era date-shaped value.",
  "cli.usage": "Invalid command-line usage.",
} as const);

export type FailureCode = keyof typeof FAILURE_DETAIL;

const FAILURE_CLASS: Readonly<Record<string, number>> = Object.freeze({
  "artifact.missing": 1,
  "artifact.invalid_utf8": 1,
  "artifact.invalid_json": 1,
  "artifact.noncanonical": 1,
  "artifact.schema": 2,
  "artifact.unsafe_path": 3,
  "artifact.unsorted": 3,
  "artifact.duplicate_path": 3,
  "artifact.case_collision": 3,
  "artifact.duplicate_digest": 3,
  "artifact.inventory": 4,
  "binary.unmanifested": 4,
  "binary.manifest_missing_file": 4,
  "artifact.policy_hash": 5,
  "artifact.policy_snapshot": 5,
  "artifact.encoder_coordinate": 5,
  "binary.byte_count": 6,
  "binary.hash": 6,
  "binary.sidecar_missing": 6,
  "binary.sidecar_format": 6,
  "binary.sidecar_mismatch": 6,
  "binary.sidecar_orphan": 6,
  "binary.stage_destination_conflict": 6,
  "artifact.provenance": 7,
  "artifact.attestation": 7,
  "artifact.evidence": 7,
  "artifact.evidence_binding": 7,
  "artifact.validation": 7,
  "xml.invalid_utf8": 8,
  "xml.doctype_forbidden": 8,
  "xml.processing_instruction_forbidden": 8,
  "xml.parse": 8,
  "xml.namespace": 8,
  "xml.missing_required": 8,
  "xml.invalid_number": 8,
  "xml.invalid_time": 8,
  "xml.invalid_coordinate": 8,
  "xml.current_era_date": 8,
  "source.intervals_id": 9,
  "source.current_era_date": 9,
});

const UNCLASSIFIED = 99;

function failureClassOf(hit: PrivacyHit): number {
  return FAILURE_CLASS[hit.code] ?? UNCLASSIFIED;
}

function codePoints(text: string): Array<number> {
  return Array.from(text, (character) => character.codePointAt(0) ?? 0);
}

export function scalarCompare(a: string, b: string): number {
  const left = codePoints(a);
  const right = codePoints(b);
  for (const [index, leftPoint] of left.entries()) {
    const rightPoint = right[index];
    if (rightPoint === undefined) {
      break;
    }
    if (leftPoint !== rightPoint) {
      return leftPoint - rightPoint;
    }
  }
  return left.length - right.length;
}

export function sortHits(hits: ReadonlyArray<PrivacyHit>): Array<PrivacyHit> {
  return [...hits].sort(
    (a, b) =>
      scalarCompare(a.file, b.file) ||
      scalarCompare(a.code, b.code) ||
      scalarCompare(a.path, b.path) ||
      scalarCompare(a.rule, b.rule) ||
      a.line - b.line ||
      a.column - b.column ||
      scalarCompare(a.detail, b.detail),
  );
}

export function firstFailureClass(hits: ReadonlyArray<PrivacyHit>): Array<PrivacyHit> {
  if (hits.length === 0) {
    return [];
  }
  const first = Math.min(...hits.map(failureClassOf));
  return sortHits(hits.filter((hit) => failureClassOf(hit) === first));
}

export function newHit(
  file: string,
  path: string,
  code: FailureCode,
  rule: PrivacyRule = "binary-manifest",
): PrivacyHit {
  return { file, line: 0, column: 0, path, rule, code, detail: FAILURE_DETAIL[code] };
}

export function hitsOf(checked: Checked<unknown>): ReadonlyArray<PrivacyHit> {
  return checked.ok ? [] : checked.hits;
}

export function fixturePrivacyDiagnosticForTest(
  code: FailureCode,
  file = "fixture",
  path = "$",
  rule: PrivacyRule = code.startsWith("xml.") ? "xml-privacy" : "binary-manifest",
): PrivacyHit {
  return newHit(file, path, code, rule);
}
