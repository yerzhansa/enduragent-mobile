import { readFileSync } from "node:fs";
import { basename } from "node:path";
import {
  LanguageVariant,
  SyntaxKind,
  createScanner,
  isNoSubstitutionTemplateLiteral,
  isStringLiteral,
  isTemplateHead,
  isTemplateMiddle,
  isTemplateTail,
} from "typescript/ast";
import type { Node, Scanner, SourceFile } from "typescript/ast";
import { TS_EXTS, ext, makeSkipCheck } from "../lint-fs.ts";
import { parseSource } from "../typescript-compiler.ts";
import type { PrivacyHit } from "./diagnostics.ts";

const INTERVALS_ID_RE = /\bi\d{8,9}\b/g;

export const SYNTHETIC_INTERVALS_ID_ALLOWLIST: ReadonlySet<string> = new Set([
  "i12345678",
  "i12345679",
]);

const CURRENT_ERA_CUTOFF_YEAR = 2015;
const ISO_DATE_HEAD_RE = /^(\d{4})-\d{2}-\d{2}/;

export const SYNTHETIC_FIXTURE_ALLOWLIST: ReadonlySet<string> = new Set<string>();

const JSON_EXT = ".json";
const MD_EXTS: ReadonlySet<string> = new Set([".md", ".mdx"]);

const isSkippedFile = makeSkipCheck("fixture-privacy-lint:skip-file");

export function currentEraYear(text: string): number | undefined {
  const match = ISO_DATE_HEAD_RE.exec(text);
  const year = Number(match?.[1]);
  return year >= CURRENT_ERA_CUTOFF_YEAR ? year : undefined;
}

interface IdMatch {
  readonly offset: number;
  readonly value: string;
}

function matchIntervalsIds(text: string, baseOffset: number): Array<IdMatch> {
  return [...text.matchAll(INTERVALS_ID_RE)].flatMap(({ 0: value, index }) =>
    SYNTHETIC_INTERVALS_ID_ALLOWLIST.has(value) ? [] : [{ offset: baseOffset + index, value }],
  );
}

function idHit(file: string, line: number, column: number, detail: string): PrivacyHit {
  return {
    file,
    line,
    column,
    path: "$",
    rule: "intervals-id",
    code: "source.intervals_id",
    detail,
  };
}

function matchIdsInLiterals(sourceFile: SourceFile): Array<IdMatch> {
  const matches: Array<IdMatch> = [];
  function visit(node: Node): void {
    if (
      isStringLiteral(node) ||
      isNoSubstitutionTemplateLiteral(node) ||
      isTemplateHead(node) ||
      isTemplateMiddle(node) ||
      isTemplateTail(node)
    ) {
      matches.push(...matchIntervalsIds(node.text, node.getStart(sourceFile) + 1));
    }
    node.forEachChild(visit);
  }
  visit(sourceFile);
  return matches;
}

function scanPastBareHash(scanner: Scanner): SyntaxKind {
  const kind = scanner.scan();
  if (kind === SyntaxKind.PrivateIdentifier && scanner.getTokenEnd() === scanner.getTokenStart()) {
    const bareHashEnd = scanner.getTokenStart() + 1;
    scanner.resetTokenState(bareHashEnd);
  }
  return kind;
}

function matchIdsInComments(source: string): Array<IdMatch> {
  const matches: Array<IdMatch> = [];
  const skipTrivia = false;
  const scanner = createScanner(skipTrivia, LanguageVariant.Standard, source);
  let kind = scanPastBareHash(scanner);
  while (kind !== SyntaxKind.EndOfFile) {
    if (kind === SyntaxKind.SingleLineCommentTrivia || kind === SyntaxKind.MultiLineCommentTrivia) {
      matches.push(...matchIntervalsIds(scanner.getTokenText(), scanner.getTokenStart()));
    }
    kind = scanPastBareHash(scanner);
  }
  return matches;
}

function findIdHitsInTsFile(file: string, source: string): Array<PrivacyHit> {
  const sourceFile = parseSource(file, source);
  return [...matchIdsInLiterals(sourceFile), ...matchIdsInComments(source)].map(
    ({ offset, value }) => {
      const position = sourceFile.getLineAndCharacterOfPosition(offset);
      return idHit(
        file,
        position.line + 1,
        position.character + 1,
        `real intervals.icu id shape "${value}" — use a synthetic placeholder (<= 7 digits) or add to SYNTHETIC_INTERVALS_ID_ALLOWLIST`,
      );
    },
  );
}

function findIdHitsInText(file: string, source: string, location: string): Array<PrivacyHit> {
  return matchIntervalsIds(source, 0).map(({ offset, value }) => {
    const linesBefore = source.slice(0, offset).split("\n");
    return idHit(
      file,
      linesBefore.length,
      (linesBefore.at(-1) ?? "").length + 1,
      `real intervals.icu id shape "${value}" in ${location}`,
    );
  });
}

function findIdHitsInFile(file: string): Array<PrivacyHit> {
  const extension = ext(file);
  const isTypeScript = TS_EXTS.has(extension);
  const isJson = extension === JSON_EXT;
  if (!isTypeScript && !isJson && !MD_EXTS.has(extension)) {
    return [];
  }
  const source = readFileSync(file, "utf8");
  if (isSkippedFile(source)) {
    return [];
  }
  return isTypeScript
    ? findIdHitsInTsFile(file, source)
    : findIdHitsInText(file, source, isJson ? "committed JSON" : "Markdown");
}

export function findIdHits(files: ReadonlyArray<string>): Array<PrivacyHit> {
  return files.flatMap(findIdHitsInFile);
}

interface DateMatch {
  readonly path: string;
  readonly year: number;
}

function matchCurrentEraDates(value: unknown, path: string): Array<DateMatch> {
  if (typeof value === "string") {
    const year = currentEraYear(value);
    return year === undefined ? [] : [{ path, year }];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => matchCurrentEraDates(item, `${path}[${index}]`));
  }
  if (typeof value !== "object" || value === null) {
    return [];
  }
  const members: ReadonlyArray<readonly [string, unknown]> = Object.entries(value);
  return members.flatMap(([key, member]) => {
    const year = currentEraYear(key);
    const keyMatches = year === undefined ? [] : [{ path: `${path}.<key:${key}>`, year }];
    return [...keyMatches, ...matchCurrentEraDates(member, `${path}.${key}`)];
  });
}

function findDateHitsInFixture(
  file: string,
  syntheticFixtures: ReadonlySet<string>,
): Array<PrivacyHit> {
  const name = basename(file);
  if (syntheticFixtures.has(name)) {
    return [];
  }
  const source = readFileSync(file, "utf8");
  if (isSkippedFile(source)) {
    return [];
  }
  let fixture: unknown;
  try {
    fixture = JSON.parse(source);
  } catch {
    return [];
  }
  return matchCurrentEraDates(fixture, name).map(({ path, year }) => ({
    file,
    line: 0,
    column: 0,
    path: "$",
    rule: "current-era-date",
    code: "source.current_era_date",
    detail:
      `current-era ISO date (year ${year} >= ${CURRENT_ERA_CUTOFF_YEAR}) at ${path} — ` +
      `shift every date back one full 28-year Gregorian cycle (the synthetic epoch) before committing, ` +
      `or add a fully synthetic fixture to SYNTHETIC_FIXTURE_ALLOWLIST`,
  }));
}

export function findDateHits(
  fixtureFiles: ReadonlyArray<string>,
  syntheticFixtures: ReadonlySet<string> = SYNTHETIC_FIXTURE_ALLOWLIST,
): Array<PrivacyHit> {
  return fixtureFiles
    .filter((file) => ext(file) === JSON_EXT)
    .flatMap((file) => findDateHitsInFixture(file, syntheticFixtures));
}
