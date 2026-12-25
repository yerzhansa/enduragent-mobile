const BLUETOOTH_BASE_UUID_SUFFIX = "-0000-1000-8000-00805f9b34fb";

export const SENSOR_SERVICE_UUIDS = ["180d", "1818", "1816", "1826"] as const;

const SENSOR_KIND_BY_CHARACTERISTIC = {
  "2a37": "hr",
  "2a63": "power",
  "2a5b": "csc",
  "2ad2": "trainer",
} as const;

type SensorCharacteristic = keyof typeof SENSOR_KIND_BY_CHARACTERISTIC;

export type SensorKind = (typeof SENSOR_KIND_BY_CHARACTERISTIC)[SensorCharacteristic];

export type SensorReading = {
  kind: SensorKind;
  value: number | null;
};

export function shortUuid(uuid: string): string {
  const lower = uuid.toLowerCase();
  const isSixteenBitAlias =
    lower.length === 36 && lower.startsWith("0000") && lower.endsWith(BLUETOOTH_BASE_UUID_SUFFIX);
  return isSixteenBitAlias ? lower.slice(4, 8) : lower;
}

function isSensorCharacteristic(uuid: string): uuid is SensorCharacteristic {
  return uuid in SENSOR_KIND_BY_CHARACTERISTIC;
}

export function sensorKindOf(characteristicUuid: string): SensorKind | null {
  const short = shortUuid(characteristicUuid);
  return isSensorCharacteristic(short) ? SENSOR_KIND_BY_CHARACTERISTIC[short] : null;
}

function uint16(bytes: ReadonlyArray<number>, offset: number): number | null {
  const low = bytes[offset];
  const high = bytes[offset + 1];
  return low === undefined || high === undefined ? null : low | (high << 8);
}

function sint16(bytes: ReadonlyArray<number>, offset: number): number | null {
  const unsigned = uint16(bytes, offset);
  if (unsigned === null) {
    return null;
  }
  return unsigned >= 0x80_00 ? unsigned - 0x1_00_00 : unsigned;
}

export function parseHeartRate(bytes: ReadonlyArray<number>): number | null {
  const flags = bytes[0];
  if (flags === undefined) {
    return null;
  }
  const isSixteenBit = (flags & 0x01) === 0x01;
  return isSixteenBit ? uint16(bytes, 1) : (bytes[1] ?? null);
}

export function parseCyclingPower(bytes: ReadonlyArray<number>): number | null {
  return sint16(bytes, 2);
}

const INDOOR_BIKE_FIELD_SIZES_BEFORE_POWER = [
  { flag: 0x00_02, size: 2 },
  { flag: 0x00_04, size: 2 },
  { flag: 0x00_08, size: 2 },
  { flag: 0x00_10, size: 3 },
  { flag: 0x00_20, size: 2 },
] as const;

export function parseIndoorBikePower(bytes: ReadonlyArray<number>): number | null {
  const flags = uint16(bytes, 0);
  if (flags === null || (flags & 0x00_40) === 0) {
    return null;
  }
  const hasInstantaneousSpeed = (flags & 0x00_01) === 0;
  let offset = hasInstantaneousSpeed ? 4 : 2;
  for (const field of INDOOR_BIKE_FIELD_SIZES_BEFORE_POWER) {
    if ((flags & field.flag) !== 0) {
      offset += field.size;
    }
  }
  return sint16(bytes, offset);
}

export function readSensor(
  characteristicUuid: string,
  bytes: ReadonlyArray<number>,
): SensorReading | null {
  const kind = sensorKindOf(characteristicUuid);
  switch (kind) {
    case null:
      return null;
    case "hr":
      return { kind, value: parseHeartRate(bytes) };
    case "power":
      return { kind, value: parseCyclingPower(bytes) };
    case "trainer":
      return { kind, value: parseIndoorBikePower(bytes) };
    case "csc":
      return { kind, value: null };
  }
}
