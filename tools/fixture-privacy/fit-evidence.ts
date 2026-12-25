import type { z } from "zod";
import { sameJson } from "./artifact.ts";
import { INGEST_PREFIX } from "./repository-layout.ts";
import { FIT_QA_CELLS } from "./ride-manifest.ts";
import type { FitQaCell } from "./ride-manifest.ts";

export type JsonValue = z.core.util.JSONType;

export function expectedEvidence(
  qaCell: FitQaCell,
  digestByCell: ReadonlyMap<FitQaCell, string>,
): JsonValue {
  switch (qaCell) {
    case "triathlon-multisport":
      return {
        kind: "triathlon_multisport",
        session_count: 5,
        session_tuples: [
          ["swimming", "open_water"],
          ["transition", "generic"],
          ["cycling", "generic"],
          ["transition", "generic"],
          ["running", "generic"],
        ],
        session_trigger_raw: [2, 2, 2, 2, 0],
        session_trigger_sdk: [
          "autoMultiSport",
          "autoMultiSport",
          "autoMultiSport",
          "autoMultiSport",
          "activityEnd",
        ],
        session_start_raw: [268_500_000, 268_500_003, 268_500_005, 268_500_009, 268_500_011],
        session_end_raw: [268_500_003, 268_500_005, 268_500_009, 268_500_011, 268_500_014],
        transition_indexes: [1, 3],
        shared_boundary_pairs: [
          [0, 1],
          [1, 2],
          [2, 3],
          [3, 4],
        ],
        markers: [
          {
            event: 38,
            event_type: "marker",
            data: 271,
            timestamp_raw: 268_500_002,
            role: "before_session_0_closing_lap_and_session",
          },
          {
            event: 38,
            event_type: "marker",
            data: 0,
            timestamp_raw: 268_500_013,
            role: "before_session_4_closing_lap_session_and_activity",
          },
        ],
        terminal_activity: {
          type: "auto_multi_sport",
          num_sessions: 5,
          event: "activity",
          event_type: "stop",
        },
        assignment_ranges: [
          "[start,end)",
          "[start,end)",
          "[start,end)",
          "[start,end)",
          "[start,end]",
        ],
        per_index_counts: [3, 2, 4, 2, 3],
        record_count: 14,
        unassigned_records: 0,
        ambiguous_records: 0,
        corrected_rerun_verdict: "KEEP",
      };
    case "duathlon-run-bike-run":
      return {
        kind: "duathlon_run_bike_run",
        session_count: 3,
        session_tuples: [
          ["running", "generic"],
          ["cycling", "generic"],
          ["running", "generic"],
        ],
        session_start_raw: [268_510_000, 268_510_003, 268_510_007],
        session_end_raw: [268_510_003, 268_510_007, 268_510_010],
        repeated_running_indexes: [0, 2],
        per_index_counts: [3, 4, 3],
        record_count: 10,
      };
    case "brick-cycling":
      return {
        kind: "brick_member",
        role: "earlier",
        counterpart_path: `${INGEST_PREFIX}brick-running.fit`,
        counterpart_sha256: digestByCell.get("brick-running") ?? "",
        sport: "cycling",
        start_raw: 268_520_000,
        end_raw: 268_522_400,
        counterpart_start_raw: 268_523_300,
        gap_s: 900,
      };
    case "brick-running":
      return {
        kind: "brick_member",
        role: "later",
        counterpart_path: `${INGEST_PREFIX}brick-cycling.fit`,
        counterpart_sha256: digestByCell.get("brick-cycling") ?? "",
        sport: "running",
        start_raw: 268_523_300,
        end_raw: 268_525_100,
        counterpart_end_raw: 268_522_400,
        gap_s: 900,
      };
    case "multisport-missing-generic-transition":
      return {
        kind: "missing_generic_transition",
        session_count: 4,
        session_tuples: [
          ["running", "generic"],
          ["transition", "generic"],
          ["cycling", "generic"],
          ["running", "generic"],
        ],
        session_start_raw: [268_530_000, 268_530_003, 268_530_005, 268_530_009],
        session_end_raw: [268_530_003, 268_530_005, 268_530_009, 268_530_012],
        generic_transition_indexes: [1],
        missing_transition_boundaries: [{ from_index: 2, to_index: 3 }],
        non_transition_session_indexes: [0, 2, 3],
      };
    case "pool-swim-drill-lengths":
      return {
        kind: "pool_swim_drill",
        session_count: 1,
        pool_length_m: 25,
        length_count: 4,
        active_length_count: 4,
        drill_length_index: 2,
        drill_raw_swim_stroke: 4,
        drill_length_type: "active",
        source_session_distance_m: 100,
      };
    case "pool-size-correction":
      return {
        kind: "pool_size_correction_ready",
        session_count: 1,
        length_count: 4,
        active_length_count: 4,
        source_session_distance_m: 100,
        original_pool_length_m: 25,
        proposed_correction_m: 50,
        expected_multiplier: 2,
        expected_active_length_distances_m: [50, 50, 50, 50],
        expected_corrected_session_distance_m: 200,
      };
    case "dual-developer-index":
      return {
        kind: "dual_developer_index",
        developer_data_ids: 2,
        field_descriptions: 28,
        duplicate_names: 14,
        native_message_types: [18, 19, 20],
        identity_slots: 178,
        identity_slots_by_family: { session: 12, lap: 6, record: 160 },
        duplicate_name: "currHemoPerc",
        duplicate_values: [
          { developer_data_index: 0, value: 62.099998474121094 },
          { developer_data_index: 1, value: 65.5999984741211 },
        ],
      };
  }
}

const PLACEHOLDER_DIGESTS: ReadonlyMap<FitQaCell, string> = new Map(
  FIT_QA_CELLS.map((cell) => [cell, "0".repeat(64)]),
);

function isJsonObject(value: JsonValue): value is { [key: string]: JsonValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function matchesShape(candidate: JsonValue | undefined, template: JsonValue | undefined): boolean {
  if (candidate === undefined || template === undefined) {
    return false;
  }
  if (candidate === null || template === null) {
    return candidate === template;
  }
  if (Array.isArray(template)) {
    return (
      Array.isArray(candidate) &&
      candidate.length === template.length &&
      candidate.every((item, index) => matchesShape(item, template[index]))
    );
  }
  if (isJsonObject(template)) {
    const keys = Object.keys(template);
    return (
      isJsonObject(candidate) &&
      sameJson(Object.keys(candidate), keys) &&
      keys.every((key) => matchesShape(candidate[key], template[key]))
    );
  }
  return typeof candidate === typeof template;
}

export function hasEvidenceShape(qaCell: FitQaCell, evidence: JsonValue): boolean {
  return matchesShape(evidence, expectedEvidence(qaCell, PLACEHOLDER_DIGESTS));
}
