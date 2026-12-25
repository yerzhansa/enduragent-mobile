import { expect, test } from "vitest";

import {
  describeTrainerCommand,
  describeTrainerReply,
  describeTrainerStatus,
  encodeTrainerCommand,
  isTrainerControlPoint,
  isTrainerStatus,
  parseTrainerReply,
  parseTrainerStatus,
} from "./trainer-control.ts";

test("the control point is recognised in short and long form", () => {
  expect(isTrainerControlPoint("2AD9")).toBe(true);
  expect(isTrainerControlPoint("00002ad9-0000-1000-8000-00805f9b34fb")).toBe(true);
  expect(isTrainerControlPoint("2ad2")).toBe(false);
});

test("commands encode to the fitness machine opcodes", () => {
  expect(encodeTrainerCommand({ kind: "takeControl" })).toStrictEqual([0x00]);
  expect(encodeTrainerCommand({ kind: "reset" })).toStrictEqual([0x01]);
  expect(encodeTrainerCommand({ kind: "targetPower", watts: 100 })).toStrictEqual([0x05, 100, 0]);
  expect(encodeTrainerCommand({ kind: "targetPower", watts: 300 })).toStrictEqual([
    0x05, 0x2c, 0x01,
  ]);
});

test("a reply names the command it answers and the outcome", () => {
  expect(parseTrainerReply([0x80, 0x05, 0x01])).toStrictEqual({
    command: "targetPower",
    outcome: "accepted",
  });
  expect(parseTrainerReply([0x80, 0x00, 0x05])).toStrictEqual({
    command: "takeControl",
    outcome: "notPermitted",
  });
  expect(parseTrainerReply([0x80, 0x11, 0x02])).toStrictEqual({
    command: "other",
    outcome: "notSupported",
  });
  expect(parseTrainerReply([0x80, 0x05, 0x63])).toStrictEqual({
    command: "targetPower",
    outcome: "unknown",
  });
});

test("bytes that are not a reply are ignored", () => {
  expect(parseTrainerReply([0x05, 100, 0])).toBe(null);
  expect(parseTrainerReply([0x80, 0x05])).toBe(null);
  expect(parseTrainerReply([])).toBe(null);
});

test("commands and replies read as plain words", () => {
  expect(describeTrainerCommand({ kind: "targetPower", watts: 200 })).toBe("target power 200 W");
  expect(describeTrainerCommand({ kind: "takeControl" })).toBe("take control");
  expect(describeTrainerReply({ command: "targetPower", outcome: "accepted" })).toBe(
    "target power accepted",
  );
});

test("the trainer's status tells the target it now holds", () => {
  expect(isTrainerStatus("2ADA")).toBe(true);
  expect(parseTrainerStatus([0x08, 200, 0])).toStrictEqual({ kind: "targetPower", watts: 200 });
  expect(parseTrainerStatus([0x08, 0x2c, 0x01])).toStrictEqual({ kind: "targetPower", watts: 300 });
  expect(parseTrainerStatus([0x01])).toStrictEqual({ kind: "reset" });
  expect(parseTrainerStatus([0xff])).toStrictEqual({ kind: "controlLost" });
  expect(parseTrainerStatus([0x12, 0, 0])).toStrictEqual({ kind: "other" });
  expect(parseTrainerStatus([])).toBe(null);
  expect(describeTrainerStatus({ kind: "targetPower", watts: 200 })).toBe("target power now 200 W");
});
