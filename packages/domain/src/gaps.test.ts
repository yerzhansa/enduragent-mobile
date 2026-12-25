import { expect, test } from "vitest";

import { afterWarmUp, coverageOf, passesGate, RECORDING_GATE, summarizeStream } from "./gaps.ts";

const everySecond = (fromMs: number, toMs: number) => {
  const timestamps: Array<number> = [];
  for (let at = fromMs; at < toMs; at += 1000) {
    timestamps.push(at);
  }
  return timestamps;
};

test("a steady 1 Hz stream is fully covered and passes", () => {
  const summary = summarizeStream({
    timestampsMs: everySecond(0, 60_000),
    startMs: 0,
    endMs: 60_000,
    gate: RECORDING_GATE,
  });

  expect(summary.samples).toBe(60);
  expect(summary.longestGapMs).toBe(1000);
  expect(summary.gapsOverThreshold).toBe(0);
  expect(coverageOf(summary)).toBe(1);
  expect(passesGate(summary, RECORDING_GATE)).toBe(true);
});

test("a hole in the middle is counted once and fails", () => {
  const summary = summarizeStream({
    timestampsMs: [...everySecond(0, 20_000), ...everySecond(50_000, 60_000)],
    startMs: 0,
    endMs: 60_000,
    gate: RECORDING_GATE,
  });

  expect(summary.longestGapMs).toBe(31_000);
  expect(summary.gapsOverThreshold).toBe(1);
  expect(summary.missingMs).toBe(29_000);
  expect(passesGate(summary, RECORDING_GATE)).toBe(false);
});

test("a stream that dies early shows as a gap up to the end", () => {
  const summary = summarizeStream({
    timestampsMs: everySecond(0, 10_000),
    startMs: 0,
    endMs: 3_600_000,
    gate: RECORDING_GATE,
  });

  expect(summary.longestGapMs).toBe(3_591_000);
  expect(passesGate(summary, RECORDING_GATE)).toBe(false);
});

test("a stream with no samples is one gap as long as the session", () => {
  const summary = summarizeStream({
    timestampsMs: [],
    startMs: 1000,
    endMs: 61_000,
    gate: RECORDING_GATE,
  });

  expect(summary.samples).toBe(0);
  expect(summary.longestGapMs).toBe(60_000);
  expect(summary.gapsOverThreshold).toBe(1);
  expect(coverageOf(summary)).toBe(0);
});

test("a fast stream with a short stall still passes", () => {
  const timestamps = [...everySecond(0, 30_000), ...everySecond(36_000, 600_000)];
  const summary = summarizeStream({
    timestampsMs: timestamps,
    startMs: 0,
    endMs: 600_000,
    gate: RECORDING_GATE,
  });

  expect(summary.longestGapMs).toBe(7000);
  expect(summary.gapsOverThreshold).toBe(1);
  expect(passesGate(summary, RECORDING_GATE)).toBe(true);
});

test("samples that jitter around the second boundary still count as full cover", () => {
  const summary = summarizeStream({
    timestampsMs: [980, 2010, 2990, 4020, 4980, 6010, 6990, 8020],
    startMs: 980,
    endMs: 8500,
    gate: RECORDING_GATE,
  });

  expect(summary.longestGapMs).toBe(1030);
  expect(coverageOf(summary)).toBe(1);
  expect(passesGate(summary, RECORDING_GATE)).toBe(true);
});

test("time before the first sample counts as missing", () => {
  const summary = summarizeStream({
    timestampsMs: everySecond(30_000, 60_000),
    startMs: 0,
    endMs: 60_000,
    gate: RECORDING_GATE,
  });

  expect(summary.missingMs).toBe(30_000);
  expect(coverageOf(summary)).toBe(0.5);
});

test("a slow start is skipped as warm-up, so a short steady run passes", () => {
  const timestamps = [30, 30, 50, 6050, 10_520, ...everySecond(11_700, 147_000)];
  const steady = afterWarmUp(timestamps, RECORDING_GATE.warmUpMs);
  const summary = summarizeStream({
    timestampsMs: steady,
    startMs: steady[0] ?? 0,
    endMs: 147_000,
    gate: RECORDING_GATE,
  });

  expect(steady[0]).toBe(15_700);
  expect(summary.longestGapMs).toBe(1000);
  expect(passesGate(summary, RECORDING_GATE)).toBe(true);
});

test("a stream that stops inside its warm-up has nothing to judge and fails", () => {
  const steady = afterWarmUp([0, 1000, 2000], RECORDING_GATE.warmUpMs);
  const summary = summarizeStream({
    timestampsMs: steady,
    startMs: 0,
    endMs: 60_000,
    gate: RECORDING_GATE,
  });

  expect(summary.samples).toBe(0);
  expect(passesGate(summary, RECORDING_GATE)).toBe(false);
});
