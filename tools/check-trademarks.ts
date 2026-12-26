// trademark-lint:skip-file
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import {
  SyntaxKind,
  getLeadingCommentRanges,
  getTrailingCommentRanges,
  isJsxText,
  isNoSubstitutionTemplateLiteral,
  isStringLiteral,
  isTemplateHead,
  isTemplateMiddle,
  isTemplateTail,
} from "typescript/ast";
import type {
  CommentRange,
  Node,
  SourceFile,
  StringLiteral,
  TemplateLiteralToken,
  TextRange,
} from "typescript/ast";
import { TS_EXTS, collectFiles, ext, nonFlagArgs } from "./lint-fs.ts";
import { parseSource, runCompilerGateCli } from "./typescript-compiler.ts";

export interface TrademarkHit {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly token: string;
}

interface TextSpan {
  readonly offset: number;
  readonly text: string;
}

export const FORBIDDEN_TOKENS: Readonly<Record<string, string>> = Object.freeze({
  CTL: "Fitness",
  ATL: "Fatigue",
  TSB: "Form",
  TSS: "Load",
  IF: "Intensity",
  NP: "weighted average power",
  "Normalized Power": "weighted average power",
  "norm power": "weighted avg power",
  "Norm power": "weighted avg power",
  "Norm Power": "weighted avg power",
});

const DEFAULT_SCAN_PATHS: ReadonlyArray<string> = [
  "packages",
  "apps",
  "tools",
  "README.md",
  "AGENTS.md",
];
const GENERATED_HISTORY_FILE = "CHANGELOG.md";

const SKIP_MARKER_WINDOW = 1024;
const TS_SKIP_MARKER = "// trademark-lint:skip-file";
const MARKDOWN_SKIP_MARKERS: ReadonlyMap<string, string> = new Map([
  [".md", "<!-- trademark-lint:skip-file -->"],
  [".mdx", "{/* trademark-lint:skip-file */}"],
]);
const SKIP_LINE_DIRECTIVE = "trademark-lint:skip-line";
const SKIP_NEXT_LINE_DIRECTIVE = "trademark-lint:skip-next-line";

function buildTokenRegex(): RegExp {
  const parts = Object.keys(FORBIDDEN_TOKENS).map((token) =>
    /\s/.test(token) ? token.replaceAll(/\s+/g, String.raw`\s+`) : `\\b${token}\\b`,
  );
  return new RegExp(parts.join("|"), "g");
}

const TOKEN_RE = buildTokenRegex();

function matchInText(span: TextSpan): Array<{ offset: number; token: string }> {
  return [...span.text.matchAll(TOKEN_RE)].map((match) => ({
    offset: span.offset + match.index,
    token: match[0].replaceAll(/\s+/g, " "),
  }));
}

function hasSkipMarker(source: string, marker: string): boolean {
  return source.slice(0, SKIP_MARKER_WINDOW).split(/\r?\n/).includes(marker);
}

function isStringToken(node: Node): node is StringLiteral | TemplateLiteralToken {
  return (
    isStringLiteral(node) ||
    isNoSubstitutionTemplateLiteral(node) ||
    isTemplateHead(node) ||
    isTemplateMiddle(node) ||
    isTemplateTail(node)
  );
}

function isJsDocNode(node: Node): boolean {
  return node.kind >= SyntaxKind.FirstJSDocNode && node.kind <= SyntaxKind.LastJSDocNode;
}

function collectVisibleText(sourceFile: SourceFile): Array<TextSpan> {
  const source = sourceFile.text;
  const strings: Array<TextSpan> = [];
  const comments = new Map<number, CommentRange>();
  const jsxTexts: Array<Node> = [];

  function visit(node: Node): void {
    const children = node.getChildren(sourceFile).filter((child) => !isJsDocNode(child));
    if (children.length > 0) {
      for (const child of children) {
        visit(child);
      }
      return;
    }
    if (isJsxText(node)) {
      jsxTexts.push(node);
      return;
    }
    if (isStringToken(node)) {
      strings.push({ offset: node.getStart(sourceFile) + 1, text: node.text });
    }
    const ranges = [
      ...(getLeadingCommentRanges(source, node.pos) ?? []),
      ...(getTrailingCommentRanges(source, node.end) ?? []),
    ];
    for (const range of ranges) {
      comments.set(range.pos, range);
    }
  }
  visit(sourceFile);

  const isJsxTextAt = (offset: number): boolean =>
    jsxTexts.some((text) => offset >= text.pos && offset < text.end);
  const spanOf = ({ pos, end }: TextRange): TextSpan => ({
    offset: pos,
    text: source.slice(pos, end),
  });
  return [
    ...strings,
    ...jsxTexts.map((text) => spanOf(text)),
    ...[...comments.values()].flatMap((range) => (isJsxTextAt(range.pos) ? [] : [spanOf(range)])),
  ];
}

function findHitsInTsFile(file: string): Array<TrademarkHit> {
  const source = readFileSync(file, "utf8");
  if (hasSkipMarker(source, TS_SKIP_MARKER)) {
    return [];
  }
  const sourceFile = parseSource(file, source);
  return collectVisibleText(sourceFile)
    .flatMap(matchInText)
    .map(({ offset, token }) => {
      const position = sourceFile.getLineAndCharacterOfPosition(offset);
      return { file, line: position.line + 1, column: position.character + 1, token };
    });
}

function markdownSkippedLines(source: string): ReadonlySet<number> {
  const skipped = new Set<number>();
  for (const [index, line] of source.split("\n").entries()) {
    const lineNumber = index + 1;
    if (line.includes(SKIP_LINE_DIRECTIVE)) {
      skipped.add(lineNumber);
    }
    if (line.includes(SKIP_NEXT_LINE_DIRECTIVE)) {
      skipped.add(lineNumber + 1);
    }
  }
  return skipped;
}

function blankFencedCode(source: string): string {
  return source.replaceAll(/```[\s\S]*?```/g, (block) => block.replaceAll(/[^\n]/g, " "));
}

function findHitsInMarkdownFile(file: string, skipMarker: string): Array<TrademarkHit> {
  const source = readFileSync(file, "utf8");
  if (hasSkipMarker(source, skipMarker)) {
    return [];
  }
  const prose = blankFencedCode(source);
  const skippedLines = markdownSkippedLines(source);
  return matchInText({ offset: 0, text: prose })
    .map(({ offset, token }) => {
      const before = prose.slice(0, offset);
      return {
        file,
        line: before.split("\n").length,
        column: offset - before.lastIndexOf("\n"),
        token,
      };
    })
    .filter((hit) => !skippedLines.has(hit.line));
}

export function findTrademarkHits(files: ReadonlyArray<string>): Array<TrademarkHit> {
  return files.flatMap((file) => {
    const fileExt = ext(file);
    if (TS_EXTS.has(fileExt)) {
      return findHitsInTsFile(file);
    }
    const markdownSkipMarker = MARKDOWN_SKIP_MARKERS.get(fileExt);
    return markdownSkipMarker === undefined ? [] : findHitsInMarkdownFile(file, markdownSkipMarker);
  });
}

function formatHit(hit: TrademarkHit): string {
  const substitute = FORBIDDEN_TOKENS[hit.token];
  return `${hit.file}:${hit.line}:${hit.column}  forbidden token "${hit.token}" — use "${substitute}" instead`;
}

export function main(argv: ReadonlyArray<string>): number {
  const args = nonFlagArgs(argv);
  const collected: Array<string> = [];
  for (const path of args.length > 0 ? args : DEFAULT_SCAN_PATHS) {
    collectFiles(path, collected);
  }
  const files = collected.filter((file) => basename(file) !== GENERATED_HISTORY_FILE);

  if (files.length === 0) {
    console.log("check-trademarks: no lintable files in scope.");
    return 0;
  }
  const hits = findTrademarkHits(files);
  if (hits.length === 0) {
    console.log(`check-trademarks: ${files.length} file(s) clean.`);
    return 0;
  }
  console.error(`check-trademarks: ${hits.length} forbidden trademark token(s) found:`);
  for (const hit of hits) {
    console.error("  " + formatHit(hit));
  }
  console.error(
    "\nUse plain-English names instead " +
      "(Fitness, Fatigue, Form, Load, Intensity, weighted average power).",
  );
  return 1;
}

runCompilerGateCli(import.meta.url, main);
