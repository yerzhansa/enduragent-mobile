import { array, assert, integer, property } from "fast-check";
import { expect, test } from "vitest";

import { parseCyclingPower, parseHeartRate, parseIndoorBikePower } from "./sensors.ts";

const byte = integer({ max: 255, min: 0 });
const packet = array(byte, { maxLength: 40 });
const watts = integer({ max: 32_767, min: -32_768 });

function isIntegerWithin(value: number | null, min: number, max: number): boolean {
  return value === null || (Number.isInteger(value) && value >= min && value <= max);
}

function littleEndian16(value: number): [number, number] {
  const unsigned = value < 0 ? value + 65_536 : value;
  return [unsigned & 0xff, unsigned >> 8];
}

test("every parser returns null or an in-range integer for any packet", async () => {
  await assert(
    property(packet, (bytes) => {
      expect(isIntegerWithin(parseHeartRate(bytes), 0, 65_535)).toBe(true);
      expect(isIntegerWithin(parseCyclingPower(bytes), -32_768, 32_767)).toBe(true);
      expect(isIntegerWithin(parseIndoorBikePower(bytes), -32_768, 32_767)).toBe(true);
    }),
  );
});

test("parseCyclingPower reads back any power a sensor can send", async () => {
  await assert(
    property(byte, byte, watts, packet, (flagsLow, flagsHigh, power, tail) => {
      const bytes = [flagsLow, flagsHigh, ...littleEndian16(power), ...tail];
      expect(parseCyclingPower(bytes)).toBe(power);
    }),
  );
});

test("parseHeartRate reads back any heart rate in both encodings", async () => {
  await assert(
    property(byte, integer({ max: 65_535, min: 0 }), packet, (flags, bpm, tail) => {
      const wide = [flags | 0x01, ...littleEndian16(bpm), ...tail];
      const narrow = [flags & 0xfe, bpm & 0xff, ...tail];
      expect(parseHeartRate(wide)).toBe(bpm);
      expect(parseHeartRate(narrow)).toBe(bpm & 0xff);
    }),
  );
});

test("parseIndoorBikePower reads power when only the power field is present", async () => {
  await assert(
    property(watts, packet, (power, tail) => {
      const bytes = [0x41, 0x00, ...littleEndian16(power), ...tail];
      expect(parseIndoorBikePower(bytes)).toBe(power);
    }),
  );
});
