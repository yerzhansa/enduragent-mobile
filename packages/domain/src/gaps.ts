export type StreamSummary = {
  samples: number;
  longestGapMs: number;
  gapsOverThreshold: number;
  missingMs: number;
  totalMs: number;
};

export type RecordingGate = {
  gapThresholdMs: number;
  maxLongestGapMs: number;
  sampleCoversMs: number;
  minCoverage: number;
  warmUpMs: number;
};

export const RECORDING_GATE: RecordingGate = {
  gapThresholdMs: 5000,
  maxLongestGapMs: 10_000,
  sampleCoversMs: 2000,
  minCoverage: 0.98,
  warmUpMs: 15_000,
};

export function afterWarmUp(
  timestampsMs: ReadonlyArray<number>,
  warmUpMs: number,
): ReadonlyArray<number> {
  const first = timestampsMs[0];
  if (first === undefined) {
    return timestampsMs;
  }
  return timestampsMs.filter((timestampMs) => timestampMs >= first + warmUpMs);
}

export function summarizeStream(input: {
  timestampsMs: ReadonlyArray<number>;
  startMs: number;
  endMs: number;
  gate: RecordingGate;
}): StreamSummary {
  const { timestampsMs, startMs, endMs, gate } = input;
  let longestGapMs = 0;
  let gapsOverThreshold = 0;
  let missingMs = 0;
  let previousMs = startMs;
  let coveredMs = 0;

  const closeGap = (untilMs: number) => {
    const gapMs = Math.max(0, untilMs - previousMs);
    longestGapMs = Math.max(longestGapMs, gapMs);
    missingMs += Math.max(0, gapMs - coveredMs);
    if (gapMs > gate.gapThresholdMs) {
      gapsOverThreshold += 1;
    }
    previousMs = untilMs;
  };

  for (const timestampMs of timestampsMs) {
    closeGap(timestampMs);
    coveredMs = gate.sampleCoversMs;
  }
  closeGap(endMs);

  return {
    samples: timestampsMs.length,
    longestGapMs,
    gapsOverThreshold,
    missingMs,
    totalMs: Math.max(1, endMs - startMs),
  };
}

export function coverageOf(summary: StreamSummary): number {
  return 1 - summary.missingMs / summary.totalMs;
}

export function passesGate(summary: StreamSummary, gate: RecordingGate): boolean {
  return summary.longestGapMs <= gate.maxLongestGapMs && coverageOf(summary) >= gate.minCoverage;
}
