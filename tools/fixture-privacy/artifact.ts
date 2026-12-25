import { createHash } from "node:crypto";
import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { z } from "zod";
import { newHit } from "./diagnostics.ts";
import type { Checked, FailureCode } from "./diagnostics.ts";
import { formatOrderedJson, parseOrderedJson } from "./ordered-json.ts";
import type { OrderedJson } from "./ordered-json.ts";
import { POLICY_PATH } from "./repository-layout.ts";

const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

export const Digest = z.string().regex(/^[0-9a-f]{64}$/);
export const PositiveInteger = z.int().positive();
export const NonnegativeInteger = z.int().nonnegative();

export interface ParsedArtifact {
  readonly file: string;
  readonly text: string;
  readonly value: unknown;
}

export function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function currentPolicyHash(): string {
  return sha256(readFileSync(POLICY_PATH));
}

export function canonicalJson<T>(value: T): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export function sameJson<L, R>(left: L, right: R): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function readRegularFile(path: string): Buffer | undefined {
  try {
    accessSync(path, constants.R_OK);
    return statSync(path).isFile() ? readFileSync(path) : undefined;
  } catch {
    return undefined;
  }
}

function decodeUtf8(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

function scanValidJson(text: string): OrderedJson {
  try {
    return parseOrderedJson(text);
  } catch (error) {
    throw new Error("JSON scanner disagreed with JSON.parse", { cause: error });
  }
}

export function readArtifact(path: string, file: string): Checked<ParsedArtifact> {
  const failure = (code: FailureCode): Checked<ParsedArtifact> => ({
    ok: false,
    hits: [newHit(file, "$", code)],
  });
  const bytes = readRegularFile(path);
  if (bytes === undefined) {
    return failure("artifact.missing");
  }
  const text = decodeUtf8(bytes);
  if (text === undefined) {
    return failure("artifact.invalid_utf8");
  }
  if (bytes.subarray(0, UTF8_BOM.length).equals(UTF8_BOM)) {
    return failure("artifact.noncanonical");
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return failure("artifact.invalid_json");
  }
  return `${formatOrderedJson(scanValidJson(text))}\n` === text
    ? { ok: true, value: { file, text, value } }
    : failure("artifact.noncanonical");
}

export function conformArtifact<T>(artifact: ParsedArtifact, schema: z.ZodType<T>): T | undefined {
  const parsed = schema.safeParse(artifact.value);
  return parsed.success && canonicalJson(parsed.data) === artifact.text ? parsed.data : undefined;
}
