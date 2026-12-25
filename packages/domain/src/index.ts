export const SPORTS = ["cycling"] as const;

export type Sport = (typeof SPORTS)[number];

export {
  afterWarmUp,
  coverageOf,
  passesGate,
  RECORDING_GATE,
  summarizeStream,
  type RecordingGate,
  type StreamSummary,
} from "./gaps.ts";

export {
  parseCyclingPower,
  parseHeartRate,
  parseIndoorBikePower,
  readSensor,
  SENSOR_SERVICE_UUIDS,
  sensorKindOf,
  shortUuid,
  type SensorKind,
  type SensorReading,
} from "./sensors.ts";

export {
  describeTrainerCommand,
  describeTrainerReply,
  describeTrainerStatus,
  encodeTrainerCommand,
  isTrainerControlPoint,
  isTrainerStatus,
  parseTrainerReply,
  parseTrainerStatus,
  type TrainerCommand,
  type TrainerReply,
  type TrainerStatus,
} from "./trainer-control.ts";
