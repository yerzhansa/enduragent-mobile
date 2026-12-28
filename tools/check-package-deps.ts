import { existsSync, readFileSync, readdirSync } from "node:fs";
import { isBuiltin } from "node:module";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import {
  SyntaxKind,
  isCallExpression,
  isClassDeclaration,
  isExportDeclaration,
  isExternalModuleReference,
  isFunctionDeclaration,
  isIdentifier,
  isImportDeclaration,
  isImportEqualsDeclaration,
  isImportTypeNode,
  isLiteralTypeNode,
  isModuleDeclaration,
  isStringLiteral,
  isStringLiteralLikeNode,
  isVariableStatement,
} from "typescript/ast";
import type { Node } from "typescript/ast";
import { ModuleKind } from "typescript/sync";
import type { ResolutionMode } from "typescript/sync";
import { BUILT_ENTRY_RULES, RULES, ZONES } from "./architecture.ts";
import type { BuiltEntryRule, PackageDepRule, ZoneRule } from "./architecture.ts";
import { TS_EXTS, collectFiles, ext, nonFlagArgs } from "./lint-fs.ts";
import {
  NO_ZONE_RULE,
  checkZoneImport,
  fileZone,
  importedFile,
  isAsset,
  isUnder,
  zoneRulesFor,
} from "./package-zones.ts";
import type { Zone } from "./package-zones.ts";
import {
  ABSENT_MANIFEST,
  isDeclared,
  isDirectory,
  isExported,
  readManifest,
  readWorkspaceFolders,
  readWorkspaceManifests,
} from "./package-manifests.ts";
import type { Manifest } from "./package-manifests.ts";
import {
  createRuntimeModuleResolver,
  parseSource,
  runCompilerGateCli,
} from "./typescript-compiler.ts";

export { BUILT_ENTRY_RULES, RULES, ZONES };
export type { BuiltEntryRule, PackageDepRule, ZoneRule };

export const COMPLETENESS_RULE = "R-ALL";
export const NAMING_RULE = "R7";
export const ESCAPE_RULE = "R-ESCAPE";
export const EXPORTS_RULE = "R-EXPORTS";
export const DECLARED_RULE = "R-DECLARED";
export const TEST_ONLY_RULE = "R-TESTONLY";
export const COMPUTED_RULE = "R-COMPUTED";
export const AMBIENT_RULE = "R-AMBIENT";

const WORKSPACE_SCOPE = "@enduragent/";
const ALIAS_PREFIX = "@/";
const NODE_PREFIX = "node:";
const TESTING_DIR = "testing";
const TESTING_SUBPATH = "./testing";
const COMPUTED_SPECIFIER = "(computed)";
const AMBIENT_SPECIFIER = "(declare)";
const GLOBAL_SCOPE = "global";
const TEST_FILE = /\.(?:test|spec)(?:\.[cm]?[jt]sx?)?$/u;

export interface PackageDepViolation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly ruleId: string;
  readonly specifier: string;
  readonly pkg: string;
  readonly message: string;
}

export interface TransitionalEdge {
  readonly dir: string;
  readonly target: string;
}

export interface RunResult {
  readonly violations: ReadonlyArray<PackageDepViolation>;
  readonly warnEdges: ReadonlyArray<TransitionalEdge>;
  readonly scannedFileCount: number;
  readonly notPresent: ReadonlyArray<string>;
}

interface SpecifierRef {
  readonly line: number;
  readonly column: number;
  readonly specifier: string;
  readonly resolutionMode: ResolutionMode;
}

function isNodeSpecifier(spec: string): boolean {
  return spec.startsWith(NODE_PREFIX) || isBuiltin(spec);
}

function isPathSpecifier(spec: string): boolean {
  return (
    spec === "." ||
    spec === ".." ||
    spec.startsWith("./") ||
    spec.startsWith("../") ||
    spec.startsWith("/") ||
    spec.startsWith(ALIAS_PREFIX)
  );
}

export function packageRoot(spec: string): string {
  return spec.split("/").slice(0, 2).join("/");
}

export function externalRoot(spec: string): string {
  return spec.startsWith("@") ? packageRoot(spec) : (spec.split("/")[0] ?? spec);
}

export function matchesEntry(spec: string, entry: string): boolean {
  if (entry.endsWith("*")) {
    const base = entry.slice(0, -1);
    return spec.startsWith(base) && spec.length > base.length;
  }
  return spec === entry || spec.startsWith(`${entry}/`);
}

function matchesAny(spec: string, entries: ReadonlyArray<string>): boolean {
  return entries.some((entry) => matchesEntry(spec, entry));
}

function classifyWorkspace(
  spec: string,
  allowed: ReadonlyArray<string>,
  transitional: ReadonlyArray<string>,
): "allowed" | "transitional" | "violation" {
  if (matchesAny(spec, allowed)) {
    return "allowed";
  }
  return matchesAny(spec, transitional) ? "transitional" : "violation";
}

function isAmbientValue(node: Node): boolean {
  const declared =
    isVariableStatement(node) ||
    isFunctionDeclaration(node) ||
    isClassDeclaration(node) ||
    (isModuleDeclaration(node) && isIdentifier(node.name) && node.name.text === GLOBAL_SCOPE);
  return (
    declared &&
    node.modifiers?.some((modifier) => modifier.kind === SyntaxKind.DeclareKeyword) === true
  );
}

function collectSpecifiers(file: string, asSource = false): Array<SpecifierRef> {
  const sf = parseSource(file, readFileSync(file, "utf8"));
  const refs: Array<SpecifierRef> = [];

  function record(
    node: Node,
    specifier: string,
    resolutionMode: ResolutionMode = ModuleKind.ESNext,
  ): void {
    const lc = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    refs.push({ line: lc.line + 1, column: lc.character + 1, specifier, resolutionMode });
  }

  function visit(node: Node): void {
    if (
      node.kind !== SyntaxKind.JSImportDeclaration &&
      isImportDeclaration(node) &&
      isStringLiteral(node.moduleSpecifier)
    ) {
      record(node.moduleSpecifier, node.moduleSpecifier.text);
    } else if (
      isExportDeclaration(node) &&
      node.moduleSpecifier &&
      isStringLiteral(node.moduleSpecifier)
    ) {
      record(node.moduleSpecifier, node.moduleSpecifier.text);
    } else if (
      isImportEqualsDeclaration(node) &&
      isExternalModuleReference(node.moduleReference) &&
      isStringLiteral(node.moduleReference.expression)
    ) {
      record(node.moduleReference.expression, node.moduleReference.expression.text);
    } else if (
      isImportTypeNode(node) &&
      isLiteralTypeNode(node.argument) &&
      isStringLiteral(node.argument.literal)
    ) {
      record(node.argument.literal, node.argument.literal.text);
    } else if (isCallExpression(node)) {
      const isDynamicImport = node.expression.kind === SyntaxKind.ImportKeyword;
      const isRequire = isIdentifier(node.expression) && node.expression.text === "require";
      const arg = node.arguments[0];
      if ((isDynamicImport || isRequire) && arg !== undefined && isStringLiteralLikeNode(arg)) {
        record(arg, arg.text, isRequire ? ModuleKind.CommonJS : ModuleKind.ESNext);
      } else if ((isDynamicImport || isRequire) && arg !== undefined && asSource) {
        record(arg, COMPUTED_SPECIFIER);
      }
    } else if (asSource && isAmbientValue(node)) {
      record(node, AMBIENT_SPECIFIER);
    }
    node.forEachChild(visit);
  }
  visit(sf);
  return refs;
}

export interface BuiltDependencyViolation extends SpecifierRef {
  readonly file: string;
  readonly message: string;
}

export function checkBuiltDependencyGraph({
  entry,
  forbiddenPackages,
}: {
  readonly entry: string;
  readonly forbiddenPackages: ReadonlyArray<string>;
}): { violations: Array<BuiltDependencyViolation>; scannedFileCount: number } {
  const violations: Array<BuiltDependencyViolation> = [];
  const visited = new Set<string>();
  const pending = [resolve(entry)];

  if (!existsSync(entry)) {
    return {
      violations: [
        {
          file: entry,
          line: 1,
          column: 1,
          specifier: entry,
          resolutionMode: ModuleKind.ESNext,
          message: "Missing built entry; build the package before checking dependencies",
        },
      ],
      scannedFileCount: 0,
    };
  }

  const resolver = createRuntimeModuleResolver();
  while (pending.length > 0) {
    const file = pending.pop();
    if (file === undefined || visited.has(file)) {
      continue;
    }
    visited.add(file);
    if (ext(file) === ".json") {
      continue;
    }
    for (const ref of collectSpecifiers(file)) {
      if (isNodeSpecifier(ref.specifier) || matchesAny(ref.specifier, forbiddenPackages)) {
        violations.push({ ...ref, file, message: `Forbidden dependency reached from ${entry}` });
        continue;
      }
      const target = resolver.resolveModuleName(
        ref.specifier,
        dirname(file),
        ref.resolutionMode,
      ).resolvedModule;
      if (target === undefined) {
        violations.push({ ...ref, file, message: `Unresolved runtime dependency from ${entry}` });
        continue;
      }
      pending.push(target.resolvedFileName);
    }
  }
  resolver.dispose();
  return { violations, scannedFileCount: visited.size };
}

export function checkBuiltEntries(
  root: string,
  rules: ReadonlyArray<BuiltEntryRule>,
): Array<BuiltDependencyViolation> {
  return rules.flatMap(({ dir, entry, forbiddenPackages }) =>
    existsSync(join(root, dir))
      ? checkBuiltDependencyGraph({ entry: join(root, dir, entry), forbiddenPackages }).violations
      : [],
  );
}

interface ConcreteDir {
  readonly dir: string;
  readonly fsDir: string;
}

function expandRuleDirs(root: string, rule: PackageDepRule): Array<ConcreteDir> {
  if (!rule.dir.includes("*")) {
    const fsDir = join(root, rule.dir);
    return existsSync(fsDir) ? [{ dir: rule.dir, fsDir }] : [];
  }
  const parent = dirname(rule.dir);
  const prefix = basename(rule.dir).slice(0, -1);
  const fsParent = join(root, parent);
  if (!existsSync(fsParent)) {
    return [];
  }
  return readdirSync(fsParent)
    .flatMap((entry) => {
      const fsDir = join(fsParent, entry);
      return entry.startsWith(prefix) && isDirectory(fsDir)
        ? [{ dir: join(parent, entry), fsDir }]
        : [];
    })
    .sort((a, b) => a.dir.localeCompare(b.dir));
}

interface PackageScan {
  readonly rule: PackageDepRule;
  readonly dir: string;
  readonly fsDir: string;
  readonly srcDir: string;
  readonly manifest: Manifest;
  readonly zones: ReadonlyArray<ZoneRule>;
  readonly workspace: ReadonlyMap<string, Manifest>;
}

interface FileScan {
  readonly file: string;
  readonly testSide: boolean;
  readonly zone: Zone | undefined;
}

interface Finding {
  readonly ruleId: string;
  readonly message: string;
}

type Verdict = Finding | { readonly transitional: string } | undefined;

function isTestSupport(path: string, srcDir: string): boolean {
  return isUnder(path, join(srcDir, TESTING_DIR));
}

function isTestSide(path: string, srcDir: string): boolean {
  return TEST_FILE.test(path) || isTestSupport(path, srcDir);
}

function allowedText(pkg: PackageScan): string {
  const allowed = [...pkg.rule.allowedWorkspace, ...pkg.rule.transitionalWorkspace];
  const workspace = allowed.length > 0 ? allowed.join(", ") : "(nothing from the workspace)";
  const external =
    pkg.rule.allowedExternal.length > 0
      ? pkg.rule.allowedExternal.join(", ")
      : "(nothing from outside)";
  return `${pkg.dir} may import only: ${workspace}; from outside: ${external}`;
}

function judgePath(pkg: PackageScan, scan: FileScan, spec: string): Verdict {
  const target = spec.startsWith(ALIAS_PREFIX)
    ? resolve(pkg.srcDir, spec.slice(ALIAS_PREFIX.length))
    : resolve(dirname(scan.file), spec);
  if (!isUnder(target, pkg.fsDir)) {
    return {
      ruleId: ESCAPE_RULE,
      message: `"${spec}" leaves ${pkg.dir}; import another package by its name`,
    };
  }
  if (scan.testSide) {
    return undefined;
  }
  const file = importedFile(target);
  if (isTestSide(file, pkg.srcDir)) {
    return { ruleId: TEST_ONLY_RULE, message: `"${spec}" is test code; only test files import it` };
  }
  if (scan.zone === undefined || isAsset(file)) {
    return undefined;
  }
  const finding = checkZoneImport({
    rules: pkg.zones,
    srcDir: pkg.srcDir,
    from: scan.zone,
    target: file,
  });
  return finding === undefined
    ? undefined
    : { ruleId: finding.ruleId, message: `"${spec}": ${finding.message}` };
}

function judgeNode(pkg: PackageScan, scan: FileScan, spec: string): Verdict {
  const name = spec.slice(spec.startsWith(NODE_PREFIX) ? NODE_PREFIX.length : 0);
  const allowed = (pkg.rule.allowedNode ?? []).some(
    (entry) => entry === name || entry === NODE_PREFIX + name,
  );
  return scan.testSide || !pkg.rule.forbidNode || allowed
    ? undefined
    : { ruleId: pkg.rule.ruleId, message: `host builtin "${spec}" is not allowed in ${pkg.dir}` };
}

function narrowed(scan: FileScan, spec: string, kind: "allowedWorkspace" | "allowedExternal") {
  const entries = scan.zone?.rule[kind];
  return entries === undefined || scan.zone === undefined || matchesAny(spec, entries)
    ? undefined
    : {
        ruleId: scan.zone.rule.ruleId,
        message: `"${spec}" is not on the list of ${scan.zone.root}: ${entries.join(", ") || "(empty)"}`,
      };
}

function judgeWorkspace(pkg: PackageScan, scan: FileScan, spec: string): Verdict {
  const name = packageRoot(spec);
  const subpath = `.${spec.slice(name.length)}`;
  if (name === pkg.manifest.name) {
    return spec !== name && isExported(pkg.manifest, subpath)
      ? undefined
      : {
          ruleId: pkg.rule.ruleId,
          message: `"${spec}" is not a public subpath of its own package`,
        };
  }
  let transitional = false;
  if (!scan.testSide) {
    if (subpath === TESTING_SUBPATH || subpath.startsWith(`${TESTING_SUBPATH}/`)) {
      return {
        ruleId: TEST_ONLY_RULE,
        message: `"${spec}" is test code; only test files import it`,
      };
    }
    const verdict = classifyWorkspace(
      spec,
      pkg.rule.allowedWorkspace,
      pkg.rule.transitionalWorkspace,
    );
    if (verdict === "violation") {
      return {
        ruleId: pkg.rule.ruleId,
        message: `forbidden import "${spec}"; ${allowedText(pkg)}`,
      };
    }
    const finding = narrowed(scan, spec, "allowedWorkspace");
    if (finding !== undefined) {
      return finding;
    }
    transitional = verdict === "transitional";
  }
  const owner = pkg.workspace.get(name);
  if (owner === undefined) {
    return { ruleId: EXPORTS_RULE, message: `no workspace package is named ${name}` };
  }
  if (!isExported(owner, subpath)) {
    return {
      ruleId: EXPORTS_RULE,
      message: `"${spec}" is not a key of the exports map of ${name}`,
    };
  }
  if (!isDeclared(pkg.manifest, name, scan.testSide)) {
    return { ruleId: DECLARED_RULE, message: `${name} is not declared in ${pkg.dir}/package.json` };
  }
  return transitional ? { transitional: name } : undefined;
}

function judgeExternal(pkg: PackageScan, scan: FileScan, spec: string): Verdict {
  if (!scan.testSide) {
    if (!matchesAny(spec, pkg.rule.allowedExternal)) {
      return {
        ruleId: pkg.rule.ruleId,
        message: `forbidden import "${spec}"; ${allowedText(pkg)}`,
      };
    }
    const finding = narrowed(scan, spec, "allowedExternal");
    if (finding !== undefined) {
      return finding;
    }
  }
  const name = externalRoot(spec);
  return isDeclared(pkg.manifest, name, scan.testSide)
    ? undefined
    : { ruleId: DECLARED_RULE, message: `${name} is not declared in ${pkg.dir}/package.json` };
}

function judge(pkg: PackageScan, scan: FileScan, spec: string): Verdict {
  if (spec === COMPUTED_SPECIFIER) {
    return {
      ruleId: COMPUTED_RULE,
      message: "the module name is computed, so no rule can check it; write it as a string",
    };
  }
  if (spec === AMBIENT_SPECIFIER) {
    return {
      ruleId: AMBIENT_RULE,
      message: "a declare statement names a host global past every check; take it as an argument",
    };
  }
  if (isPathSpecifier(spec)) {
    return judgePath(pkg, scan, spec);
  }
  if (isNodeSpecifier(spec)) {
    return judgeNode(pkg, scan, spec);
  }
  return spec.startsWith(WORKSPACE_SCOPE)
    ? judgeWorkspace(pkg, scan, spec)
    : judgeExternal(pkg, scan, spec);
}

interface ManifestBlock {
  readonly names: ReadonlyArray<string>;
  readonly workspace: ReadonlyArray<string>;
  readonly external: ReadonlyArray<string>;
}

function manifestBlocks(
  { dependencies, peerDependencies, devDependencies }: Manifest,
  rule: PackageDepRule,
) {
  const workspace = rule.allowedManifestWorkspace ?? rule.allowedWorkspace;
  const blocks: Array<ManifestBlock> = [
    {
      names: [...Object.keys(dependencies), ...Object.keys(peerDependencies)],
      workspace,
      external: rule.allowedExternal,
    },
  ];
  if (rule.governDevDependencies) {
    blocks.push({
      names: Object.keys(devDependencies),
      workspace: [...workspace, ...(rule.devWorkspace ?? [])],
      external: [...rule.allowedExternal, ...(rule.devExternal ?? [])],
    });
  }
  return blocks;
}

function judgeManifest(pkg: PackageScan, name: string, block: ManifestBlock): Verdict {
  const forbidden = {
    ruleId: pkg.rule.ruleId,
    message: `forbidden dependency "${name}" in package.json; ${allowedText(pkg)}`,
  };
  if (!name.startsWith(WORKSPACE_SCOPE)) {
    return matchesAny(name, block.external) ? undefined : forbidden;
  }
  const verdict = classifyWorkspace(name, block.workspace, pkg.rule.transitionalWorkspace);
  if (verdict === "transitional") {
    return { transitional: packageRoot(name) };
  }
  return verdict === "violation" ? forbidden : undefined;
}

export function runRulesAgainst(
  root: string,
  rules: ReadonlyArray<PackageDepRule>,
  zones: ReadonlyArray<ZoneRule> = [],
): RunResult {
  const violations: Array<PackageDepViolation> = [];
  const warnSet = new Map<string, TransitionalEdge>();
  const notPresent: Array<string> = [];
  let scannedFileCount = 0;
  const workspace = readWorkspaceManifests(root);

  const settle = (
    verdict: Verdict,
    pkg: PackageScan,
    at: Pick<PackageDepViolation, "file" | "line" | "column" | "specifier">,
  ): void => {
    if (verdict === undefined) {
      return;
    }
    if ("transitional" in verdict) {
      warnSet.set(`${pkg.dir} -> ${verdict.transitional}`, {
        dir: pkg.dir,
        target: verdict.transitional,
      });
      return;
    }
    violations.push({ ...at, ...verdict, pkg: pkg.dir });
  };

  for (const rule of rules) {
    const concrete = expandRuleDirs(root, rule);
    if (concrete.length === 0) {
      notPresent.push(rule.dir);
      continue;
    }
    for (const { dir, fsDir } of concrete) {
      const pkg: PackageScan = {
        rule,
        dir,
        fsDir: resolve(fsDir),
        srcDir: resolve(fsDir, "src"),
        manifest: readManifest(fsDir) ?? ABSENT_MANIFEST,
        zones: zoneRulesFor(zones, rule.dir),
        workspace,
      };
      const files: Array<string> = [];
      collectFiles(rule.srcOnly ? join(fsDir, "src") : fsDir, files);
      for (const file of files) {
        if (!TS_EXTS.has(ext(file))) {
          continue;
        }
        scannedFileCount++;
        const path = resolve(file);
        const zone = fileZone(pkg.zones, pkg.srcDir, path);
        const scan: FileScan = { file: path, testSide: isTestSide(path, pkg.srcDir), zone };
        if (pkg.zones.length > 0 && zone === undefined && !isTestSupport(path, pkg.srcDir)) {
          settle(
            { ruleId: NO_ZONE_RULE, message: `the file is outside every zone of ${dir}` },
            pkg,
            { file, line: 1, column: 1, specifier: relative(fsDir, file).split(sep).join("/") },
          );
        }
        for (const { line, column, specifier } of collectSpecifiers(file, !scan.testSide)) {
          settle(judge(pkg, scan, specifier), pkg, { file, line, column, specifier });
        }
      }
      for (const block of manifestBlocks(pkg.manifest, rule)) {
        for (const name of block.names) {
          settle(judgeManifest(pkg, name, block), pkg, {
            file: join(dir, "package.json"),
            line: 1,
            column: 1,
            specifier: name,
          });
        }
      }
    }
  }

  const warnEdges = [...warnSet.values()].sort((a, b) =>
    `${a.dir} -> ${a.target}`.localeCompare(`${b.dir} -> ${b.target}`),
  );
  return { violations, warnEdges, scannedFileCount, notPresent };
}

export interface StructureViolation {
  readonly file: string;
  readonly ruleId: string;
  readonly name: string;
  readonly message: string;
}

export function checkCompleteness(
  root: string,
  rules: ReadonlyArray<PackageDepRule>,
): Array<StructureViolation> {
  const governed = rules.flatMap((rule) => expandRuleDirs(root, rule).map(({ dir }) => dir));
  const folders = readWorkspaceFolders(root);
  const names = folders.flatMap(({ manifest }) => (manifest === undefined ? [] : [manifest.name]));
  return folders.flatMap(({ dir, manifest }) => {
    const file = join(dir, "package.json");
    const problem = (message: string): StructureViolation => ({
      file,
      ruleId: COMPLETENESS_RULE,
      name: manifest?.name ?? dir,
      message,
    });
    if (manifest === undefined) {
      return [problem(`${dir} has no package.json, so no rule can govern it`)];
    }
    const rows = governed.filter((entry) => entry === dir).length;
    const problems: Array<StructureViolation> = [];
    if (rows !== 1) {
      problems.push(problem(`${dir} is governed by ${rows} rules; it needs exactly one`));
    }
    if (names.filter((name) => name === manifest.name).length > 1) {
      problems.push(problem(`the name ${manifest.name} is used by more than one package`));
    }
    return problems;
  });
}

export function checkPrivatePackages(root: string): Array<StructureViolation> {
  return readWorkspaceFolders(root).flatMap(({ dir, manifest }) => {
    if (manifest === undefined) {
      return [];
    }
    const file = join(dir, "package.json");
    const { name } = manifest;
    const problems: Array<StructureViolation> = [];
    if (!name.startsWith(WORKSPACE_SCOPE)) {
      problems.push({
        file,
        ruleId: NAMING_RULE,
        name,
        message: `"${name}" is not named @enduragent/*`,
      });
    }
    if (!manifest.private) {
      problems.push({ file, ruleId: NAMING_RULE, name, message: `${name} is not "private": true` });
    }
    return problems;
  });
}

export function main(argv: ReadonlyArray<string>): number {
  const root = nonFlagArgs(argv)[0] ?? ".";

  const result = runRulesAgainst(root, RULES, ZONES);
  const structureViolations = [...checkCompleteness(root, RULES), ...checkPrivatePackages(root)];
  const builtViolations = checkBuiltEntries(root, BUILT_ENTRY_RULES);

  for (const dir of result.notPresent) {
    console.log(`check-package-deps: ${dir} (not present yet)`);
  }
  for (const edge of result.warnEdges) {
    console.error(
      `WARN: transitional workspace edge: ${edge.dir} -> ${edge.target} (allowlisted transitional dependency)`,
    );
  }

  if (result.scannedFileCount === 0) {
    console.error(
      `check-package-deps: no source file was scanned under ${root}; run it from the repository root.`,
    );
    return 1;
  }

  const problemCount =
    result.violations.length + structureViolations.length + builtViolations.length;
  if (problemCount === 0) {
    console.log(
      `check-package-deps: ${result.scannedFileCount} source file(s) across the governed package graph clean.`,
    );
    return 0;
  }

  console.error(`check-package-deps: ${problemCount} forbidden package edge(s) found:`);
  for (const v of result.violations) {
    console.error(`  ${v.file}:${v.line}:${v.column}  ${v.ruleId}: ${v.message}`);
  }
  for (const violation of structureViolations) {
    console.error(`  ${violation.file}:1:1  ${violation.ruleId}: ${violation.message}`);
  }
  for (const violation of builtViolations) {
    console.error(
      `  ${violation.file}:${violation.line}:${violation.column}  R6: ${violation.message}: "${violation.specifier}"`,
    );
  }
  console.error(
    "check-package-deps: the rules are the tables in tools/architecture.ts. Move the code or the import to a place its rule allows. Adding or changing a rule needs the operator's yes.",
  );
  return 1;
}

runCompilerGateCli(import.meta.url, main);
