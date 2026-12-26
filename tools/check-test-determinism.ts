import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import {
  SyntaxKind,
  isCallExpression,
  isIdentifier,
  isImportDeclaration,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isStringLiteralLikeNode,
} from "typescript/ast";
import type { CallExpression, Node, SourceFile } from "typescript/ast";
import { TS_EXTS, collectFiles, ext, nonFlagArgs } from "./lint-fs.ts";
import { parseSource, runCompilerGateCli } from "./typescript-compiler.ts";

export type TestDeterminismRule = "unrestored-fake-timers" | "vitest-isolation-weakened";

export interface TestDeterminismHit {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly rule: TestDeterminismRule;
  readonly detail: string;
  readonly fix: string;
}

const SCAN_ROOTS = ["packages", "apps", "tools"] as const;
const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;

function normalizedRel(root: string, file: string): string {
  return relative(root, file).replaceAll("\\", "/");
}

function lineCol(sf: SourceFile, node: Node): { line: number; column: number } {
  const lc = sf.getLineAndCharacterOfPosition(node.getStart(sf));
  return { line: lc.line + 1, column: lc.character + 1 };
}

function isViCall(node: CallExpression, method: string): boolean {
  return (
    isPropertyAccessExpression(node.expression) &&
    isIdentifier(node.expression.expression) &&
    node.expression.expression.text === "vi" &&
    node.expression.name.text === method
  );
}

function resolveRelativeTsFile(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) {
    return null;
  }
  const cleaned = specifier.replace(/\.[cm]?js$/u, "");
  const base = resolve(dirname(fromFile), cleaned);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")]) {
    if (existsSync(candidate) && TS_EXTS.has(ext(candidate))) {
      return candidate;
    }
  }
  return null;
}

function fileCallsUseRealTimers(file: string, visited: Set<string>): boolean {
  if (visited.has(file)) {
    return false;
  }
  visited.add(file);
  const source = readFileSync(file, "utf8");
  if (!source.includes("useRealTimers")) {
    const sf = parseSource(file, source);
    let foundInImport = false;
    function scanImports(node: Node): void {
      if (foundInImport) {
        return;
      }
      if (isImportDeclaration(node) && isStringLiteralLikeNode(node.moduleSpecifier)) {
        const target = resolveRelativeTsFile(file, node.moduleSpecifier.text);
        if (target !== null && fileCallsUseRealTimers(target, visited)) {
          foundInImport = true;
        }
      }
      node.forEachChild(scanImports);
    }
    scanImports(sf);
    return foundInImport;
  }

  const sf = parseSource(file, source);
  let hasCall = false;
  function visit(node: Node): void {
    if (hasCall) {
      return;
    }
    if (isCallExpression(node) && isViCall(node, "useRealTimers")) {
      hasCall = true;
      return;
    }
    node.forEachChild(visit);
  }
  visit(sf);
  return hasCall;
}

export function findFakeTimerHits(
  root: string,
  files: ReadonlyArray<string>,
): Array<TestDeterminismHit> {
  const hits: Array<TestDeterminismHit> = [];
  for (const file of files) {
    if (!TEST_FILE_RE.test(file) || !TS_EXTS.has(ext(file))) {
      continue;
    }
    const source = readFileSync(file, "utf8");
    if (!source.includes("useFakeTimers")) {
      continue;
    }
    const sf = parseSource(file, source);
    let firstFakePos: { line: number; column: number } | undefined;
    let hasDirectRestore = false;

    function visit(node: Node): void {
      if (isCallExpression(node)) {
        if (isViCall(node, "useFakeTimers") && firstFakePos === undefined) {
          firstFakePos = lineCol(sf, node);
        } else if (isViCall(node, "useRealTimers")) {
          hasDirectRestore = true;
        }
      }
      node.forEachChild(visit);
    }
    visit(sf);

    if (firstFakePos !== undefined && !hasDirectRestore) {
      const restoredByHelper = fileCallsUseRealTimers(file, new Set<string>());
      if (!restoredByHelper) {
        hits.push({
          file: normalizedRel(root, file),
          line: firstFakePos.line,
          column: firstFakePos.column,
          rule: "unrestored-fake-timers",
          detail: "test calls vi.useFakeTimers() without restoring real timers",
          fix: "call vi.useRealTimers() in afterEach or a finally block",
        });
      }
    }
  }
  return hits;
}

export function findVitestConfigHits(
  root: string,
  configFiles: ReadonlyArray<string>,
): Array<TestDeterminismHit> {
  const hits: Array<TestDeterminismHit> = [];
  for (const file of configFiles) {
    if (!existsSync(file)) {
      continue;
    }
    const rel = normalizedRel(root, file);
    const source = readFileSync(file, "utf8");
    const sf = parseSource(file, source);
    let hasForksPool = false;
    let hasIsolateTrue = false;

    function visit(node: Node): void {
      if (isPropertyAssignment(node) && isIdentifier(node.name)) {
        const key = node.name.text;
        if (key === "isolate") {
          if (node.initializer.kind === SyntaxKind.FalseKeyword) {
            const pos = lineCol(sf, node);
            hits.push({
              file: rel,
              line: pos.line,
              column: pos.column,
              rule: "vitest-isolation-weakened",
              detail:
                "vitest config sets isolate: false, which leaks fake timers and module singletons across files",
              fix: 'pin isolate: true and pool: "forks"',
            });
          } else if (node.initializer.kind === SyntaxKind.TrueKeyword) {
            hasIsolateTrue = true;
          }
        } else if (key === "pool" && isStringLiteralLikeNode(node.initializer)) {
          if (node.initializer.text === "forks") {
            hasForksPool = true;
          }
        }
      }
      node.forEachChild(visit);
    }
    visit(sf);

    if (!hasForksPool || !hasIsolateTrue) {
      hits.push({
        file: rel,
        line: 1,
        column: 1,
        rule: "vitest-isolation-weakened",
        detail: 'vitest config must pin pool: "forks" and isolate: true',
        fix: 'set pool: "forks" and isolate: true in test config',
      });
    }
  }
  return hits;
}

export function main(argv: ReadonlyArray<string>): number {
  const root = nonFlagArgs(argv)[0] ?? ".";
  const files: Array<string> = [];
  for (const sub of SCAN_ROOTS) {
    const dir = join(root, sub);
    if (existsSync(dir)) {
      collectFiles(dir, files);
    }
  }
  const testFiles = files.filter((file) => TEST_FILE_RE.test(file) && TS_EXTS.has(ext(file)));
  const vitestConfigs = [
    join(root, "vitest.config.ts"),
    ...files.filter((file) => /(?:^|\/)vitest(?:\.[^/]+)?\.config\.[cm]?[jt]s$/u.test(file)),
  ].filter((file) => existsSync(file));

  const hits = [
    ...findFakeTimerHits(root, testFiles),
    ...findVitestConfigHits(root, vitestConfigs),
  ];

  if (hits.length === 0) {
    console.log(
      `check-test-determinism: ${testFiles.length} test file(s) and ${vitestConfigs.length} vitest config(s) clean.`,
    );
    return 0;
  }

  console.error(`check-test-determinism: ${hits.length} violation(s) found:`);
  for (const hit of hits) {
    console.error(
      `  ${hit.file}:${hit.line}:${hit.column}  [${hit.rule}] ${hit.detail} — ${hit.fix}`,
    );
  }
  return 1;
}

runCompilerGateCli(import.meta.url, main);
