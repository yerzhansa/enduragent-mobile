import { expect, test } from "vitest";

import {
  parseCyclingPower,
  parseHeartRate,
  parseIndoorBikePower,
  readSensor,
  sensorKindOf,
  shortUuid,
} from "./sensors.ts";

test("shortUuid reduces a 128-bit Bluetooth alias to its 16-bit form", () => {
  expect(shortUuid("0000180D-0000-1000-8000-00805F9B34FB")).toBe("180d");
  expect(shortUuid("180D")).toBe("180d");
  expect(shortUuid("6E400001-B5A3-F393-E0A9-E50E24DCCA9E")).toBe(
    "6e400001-b5a3-f393-e0a9-e50e24dcca9e",
  );
});

test("sensorKindOf recognises the four sensor characteristics on both platforms", () => {
  expect(sensorKindOf("2A37")).toBe("hr");
  expect(sensorKindOf("00002a63-0000-1000-8000-00805f9b34fb")).toBe("power");
  expect(sensorKindOf("2a5b")).toBe("csc");
  expect(sensorKindOf("2AD2")).toBe("trainer");
  expect(sensorKindOf("2a19")).toBe(null);
});

test("parseHeartRate reads 8-bit and 16-bit values", () => {
  expect(parseHeartRate([0x00, 142])).toBe(142);
  expect(parseHeartRate([0x01, 0x2c, 0x01])).toBe(300);
  expect(parseHeartRate([0x10, 61, 0xe8, 0x03])).toBe(61);
  expect(parseHeartRate([])).toBe(null);
});

test("parseCyclingPower reads signed watts after the flags", () => {
  expect(parseCyclingPower([0x20, 0x00, 0xfa, 0x00, 0x10, 0x00, 0x00, 0x04])).toBe(250);
  expect(parseCyclingPower([0x00, 0x00, 0xff, 0xff])).toBe(-1);
  expect(parseCyclingPower([0x00, 0x00, 0xfa])).toBe(null);
});

test("parseIndoorBikePower skips the optional fields before power", () => {
  const speedCadencePower = [0x44, 0x00, 0x10, 0x0e, 0xb4, 0x00, 0xc8, 0x00];
  expect(parseIndoorBikePower(speedCadencePower)).toBe(200);

  const moreDataDistancePower = [0x51, 0x00, 0x01, 0x02, 0x03, 0x2c, 0x01];
  expect(parseIndoorBikePower(moreDataDistancePower)).toBe(300);

  const speedOnly = [0x00, 0x00, 0x10, 0x0e];
  expect(parseIndoorBikePower(speedOnly)).toBe(null);
});

test("readSensor maps a notification to a reading, or null for other characteristics", () => {
  expect(readSensor("2A37", [0x00, 150])).toStrictEqual({ kind: "hr", value: 150 });
  expect(readSensor("2a5b", [0x02, 0x10, 0x00, 0x00, 0x04])).toStrictEqual({
    kind: "csc",
    value: null,
  });
  expect(readSensor("2a19", [90])).toBe(null);
});
