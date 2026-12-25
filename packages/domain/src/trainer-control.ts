import { shortUuid } from "./sensors.ts";

const CONTROL_POINT = "2ad9";
const STATUS = "2ada";
const STATUS_RESET = 0x01;
const STATUS_TARGET_POWER = 0x08;
const STATUS_CONTROL_LOST = 0xff;
const RESPONSE = 0x80;

const OPCODE_BY_COMMAND = {
  takeControl: 0x00,
  reset: 0x01,
  targetPower: 0x05,
} as const;

const OUTCOME_BY_RESULT = {
  1: "accepted",
  2: "notSupported",
  3: "invalidValue",
  4: "failed",
  5: "notPermitted",
} as const;

type CommandKind = keyof typeof OPCODE_BY_COMMAND;

export type TrainerCommand =
  | { kind: "takeControl" }
  | { kind: "reset" }
  | { kind: "targetPower"; watts: number };

export type TrainerOutcome = (typeof OUTCOME_BY_RESULT)[keyof typeof OUTCOME_BY_RESULT] | "unknown";

export type TrainerReply = {
  command: CommandKind | "other";
  outcome: TrainerOutcome;
};

export type TrainerStatus =
  | { kind: "targetPower"; watts: number }
  | { kind: "reset" }
  | { kind: "controlLost" }
  | { kind: "other" };

export function isTrainerStatus(characteristicUuid: string): boolean {
  return shortUuid(characteristicUuid) === STATUS;
}

export function parseTrainerStatus(bytes: ReadonlyArray<number>): TrainerStatus | null {
  const [opcode, low, high] = bytes;
  if (opcode === undefined) {
    return null;
  }
  if (opcode === STATUS_RESET) {
    return { kind: "reset" };
  }
  if (opcode === STATUS_CONTROL_LOST) {
    return { kind: "controlLost" };
  }
  if (opcode === STATUS_TARGET_POWER && low !== undefined && high !== undefined) {
    const unsigned = low | (high << 8);
    return { kind: "targetPower", watts: unsigned >= 0x80_00 ? unsigned - 0x1_00_00 : unsigned };
  }
  return { kind: "other" };
}

export function describeTrainerStatus(status: TrainerStatus): string {
  switch (status.kind) {
    case "targetPower":
      return `target power now ${status.watts} W`;
    case "reset":
      return "reset to its default";
    case "controlLost":
      return "took control back";
    case "other":
      return "reported another change";
  }
}

export function isTrainerControlPoint(characteristicUuid: string): boolean {
  return shortUuid(characteristicUuid) === CONTROL_POINT;
}

export function encodeTrainerCommand(command: TrainerCommand): Array<number> {
  const opcode = OPCODE_BY_COMMAND[command.kind];
  if (command.kind !== "targetPower") {
    return [opcode];
  }
  const watts = Math.round(command.watts) & 0xff_ff;
  return [opcode, watts & 0xff, watts >> 8];
}

function commandOf(opcode: number | undefined): CommandKind | "other" {
  const kinds: ReadonlyArray<CommandKind> = ["takeControl", "reset", "targetPower"];
  return kinds.find((kind) => OPCODE_BY_COMMAND[kind] === opcode) ?? "other";
}

function isKnownResult(result: number): result is keyof typeof OUTCOME_BY_RESULT {
  return result in OUTCOME_BY_RESULT;
}

export function parseTrainerReply(bytes: ReadonlyArray<number>): TrainerReply | null {
  const [marker, opcode, result] = bytes;
  if (marker !== RESPONSE || result === undefined) {
    return null;
  }
  return {
    command: commandOf(opcode),
    outcome: isKnownResult(result) ? OUTCOME_BY_RESULT[result] : "unknown",
  };
}

const COMMAND_WORDS = {
  takeControl: "take control",
  reset: "reset",
  targetPower: "target power",
  other: "another command",
} as const;

const OUTCOME_WORDS = {
  accepted: "accepted",
  notSupported: "not supported",
  invalidValue: "refused the value",
  failed: "failed",
  notPermitted: "not permitted",
  unknown: "gave an unknown answer",
} as const;

export function describeTrainerCommand(command: TrainerCommand): string {
  return command.kind === "targetPower"
    ? `target power ${Math.round(command.watts)} W`
    : COMMAND_WORDS[command.kind];
}

export function describeTrainerReply(reply: TrainerReply): string {
  return `${COMMAND_WORDS[reply.command]} ${OUTCOME_WORDS[reply.outcome]}`;
}
