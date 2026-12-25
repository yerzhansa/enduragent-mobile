import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { isBuiltin } from "node:module";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { z } from "zod";
import { TS_EXTS, collectFiles, ext, makeSkipCheck, nonFlagArgs, runGateCli } from "./lint-fs.ts";

export interface PackageDepRule {
  readonly ruleId: string;
  readonly dir: string;
  readonly srcOnly: boolean;
  readonly allowedWorkspace: ReadonlyArray<string>;
  readonly allowedManifestWorkspace?: ReadonlyArray<string>;
  readonly allowedExternal?: ReadonlyArray<string>;
  readonly transitionalWorkspace: ReadonlyArray<string>;
  readonly forbidNode: boolean;
}

export const RULES: ReadonlyArray<PackageDepRule> = [
  {
    ruleId: "R1",
    dir: "packages/domain",
    srcOnly: true,
    allowedWorkspace: [],
    transitionalWorkspace: [],
    allowedExternal: ["zod", "typescript", "@types/node"],
    forbidNode: true,
  },
  {
    ruleId: "R8",
    dir: "apps/mobile",
    srcOnly: true,
    allowedWorkspace: ["@enduragent/domain"],
    transitionalWorkspace: [],
    forbidNode: false,
  },
];

export interface BuiltEntryRule {
  readonly dir: string;
  readonly entry: string;
  readonly forbiddenPackages: ReadonlyArray<string>;
}

export const BUILT_ENTRY_RULES: ReadonlyArray<BuiltEntryRule> = [];

const WORKSPACE_SCOPE = "@enduragent/";
const WORKSPACE_GROUPS = ["packages", "apps"] as const;
const SKIP_DIRECTIVE = "package-deps-lint:skip-file";
const isSkippedFile = makeSkipCheck(SKIP_DIRECTIVE);

export interface PackageDepViolation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly ruleId: string;
  readonly specifier: string;
  readonly pkg: string;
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
  readonly resolutionMode: ts.ResolutionMode;
}

function isNodeSpecifier(spec: string): boolean {
  return spec.startsWith("node:") || isBuiltin(spec);
}

function isColocatedTest(file: string): boolean {
  return /\.(?:test|spec)\.[cm]?tsx?$/u.test(file);
}

export function packageRoot(spec: string): string {
  return spec.split("/").slice(0, 2).join("/");
}

export function matchesEntry(spec: string, entry: string): boolean {
  if (entry.endsWith("*")) {
    const base = entry.slice(0, -1);
    return spec.startsWith(base) && spec.length > base.length;
  }
  return spec === entry || spec.startsWith(`${entry}/`);
}

function classifyWorkspace(
  spec: string,
  allowed: ReadonlyArray<string>,
  transitional: ReadonlyArray<string>,
): "allowed" | "transitional" | "violation" {
  if (allowed.some((entry) => matchesEntry(spec, entry))) {
    return "allowed";
  }
  if (transitional.some((entry) => matchesEntry(spec, entry))) {
    return "transitional";
  }
  return "violation";
}

function isAllowedExternal(spec: string, rule: PackageDepRule): boolean {
  return (
    rule.allowedExternal === undefined ||
    rule.allowedExternal.some((entry) => matchesEntry(spec, entry))
  );
}

function collectSpecifiers(file: string, honorSkipDirective = true): Array<SpecifierRef> {
  const source = readFileSync(file, "utf8");
  if (honorSkipDirective && isSkippedFile(source)) {
    return [];
  }
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.ESNext, true);
  const refs: Array<SpecifierRef> = [];

  function record(
    node: ts.Node,
    specifier: string,
    resolutionMode: ts.ResolutionMode = ts.ModuleKind.ESNext,
  ): void {
    const lc = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    refs.push({ line: lc.line + 1, column: lc.character + 1, specifier, resolutionMode });
  }

  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      record(node.moduleSpecifier, node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      record(node.moduleSpecifier, node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node)) {
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === "require";
      const arg = node.arguments[0];
      if ((isDynamicImport || isRequire) && arg !== undefined && ts.isStringLiteralLike(arg)) {
        record(arg, arg.text, isRequire ? ts.ModuleKind.CommonJS : ts.ModuleKind.ESNext);
      }
    }
    ts.forEachChild(node, visit);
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
  const options: ts.CompilerOptions = {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    allowJs: true,
    resolveJsonModule: true,
  };
  const host: ts.ModuleResolutionHost = {
    ...ts.sys,
    fileExists: (file) => !/\.[cm]?tsx?$/.test(file) && ts.sys.fileExists(file),
  };
  const cache = ts.createModuleResolutionCache(dirname(resolve(entry)), (file) => file, options);

  if (!existsSync(entry)) {
    return {
      violations: [
        {
          file: entry,
          line: 1,
          column: 1,
          specifier: entry,
          resolutionMode: ts.ModuleKind.ESNext,
          message: "Missing built entry; build the package before checking dependencies",
        },
      ],
      scannedFileCount: 0,
    };
  }

  while (pending.length > 0) {
    const file = pending.pop();
    if (file === undefined || visited.has(file)) {
      continue;
    }
    visited.add(file);
    if (ext(file) === ".json") {
      continue;
    }
    for (const ref of collectSpecifiers(file, false)) {
      if (
        isNodeSpecifier(ref.specifier) ||
        forbiddenPackages.some((name) => matchesEntry(ref.specifier, name))
      ) {
        violations.push({ ...ref, file, message: `Forbidden dependency reached from ${entry}` });
        continue;
      }
      const target = ts.resolveModuleName(
        ref.specifier,
        file,
        options,
        host,
        cache,
        undefined,
        ref.resolutionMode,
      ).resolvedModule;
      if (target === undefined) {
        violations.push({ ...ref, file, message: `Unresolved runtime dependency from ${entry}` });
        continue;
      }
      pending.push(target.resolvedFileName);
    }
  }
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

type ExportTarget =
  | string
  | null
  | ReadonlyArray<ExportTarget>
  | { readonly [condition: string]: ExportTarget };

const ExportTargetSchema: z.ZodType<ExportTarget> = z.lazy(() =>
  z.union([
    z.string(),
    z.null(),
    z.array(ExportTargetSchema),
    z.record(z.string(), ExportTargetSchema),
  ]),
);

const DependencyBlockSchema = z.record(z.string(), z.string()).default({});

const ManifestSchema = z.object({
  name: z.string().default(""),
  private: z.boolean().default(false),
  exports: ExportTargetSchema.default(null),
  dependencies: DependencyBlockSchema,
  peerDependencies: DependencyBlockSchema,
  devDependencies: DependencyBlockSchema,
});

type Manifest = z.infer<typeof ManifestSchema>;

const ABSENT_MANIFEST: Manifest = ManifestSchema.parse({});

function readManifest(fsDir: string): Manifest | undefined {
  const manifestPath = join(fsDir, "package.json");
  return existsSync(manifestPath)
    ? ManifestSchema.parse(JSON.parse(readFileSync(manifestPath, "utf8")))
    : undefined;
}

function governedDependencies(manifest: Manifest, ruleId: string): Array<string> {
  const blocks = [manifest.dependencies, manifest.peerDependencies];
  if (ruleId === "R1") {
    blocks.push(manifest.devDependencies);
  }
  return blocks.flatMap((block) => Object.keys(block));
}

function exportEntries({ exports }: Manifest): ReadonlyMap<string, ExportTarget> {
  return exports === null || typeof exports === "string" || Array.isArray(exports)
    ? new Map()
    : new Map(Object.entries(exports));
}

interface WorkspaceManifest {
  readonly dir: string;
  readonly fsDir: string;
  readonly manifest: Manifest;
}

function readWorkspaceManifests(root: string): Array<WorkspaceManifest> {
  return WORKSPACE_GROUPS.flatMap((group) => {
    const parent = join(root, group);
    if (!existsSync(parent)) {
      return [];
    }
    return readdirSync(parent)
      .sort()
      .flatMap((entry) => {
        const fsDir = resolve(parent, entry);
        const manifest = readManifest(fsDir);
        return manifest === undefined ? [] : [{ dir: join(group, entry), fsDir, manifest }];
      });
  });
}

function modulePath(path: string): string {
  return path
    .replaceAll(sep, "/")
    .replace(/^\.\//, "")
    .replace(/^(?:src|dist)\//, "")
    .replace(/(?:\.d)?\.[cm]?[jt]sx?$/, "");
}

function exportTargets(value: ExportTarget): Array<string> {
  if (typeof value === "string") {
    return [value];
  }
  return value === null ? [] : Object.values(value).flatMap(exportTargets);
}

function relativeWorkspaceSpecifier(
  file: string,
  specifier: string,
  ownerDir: string,
  packages: ReadonlyArray<WorkspaceManifest>,
): string | undefined {
  const target = resolve(dirname(file), specifier);
  const owner = packages.find((pkg) => target === pkg.fsDir || target.startsWith(pkg.fsDir + sep));
  if (!owner || owner.fsDir === resolve(ownerDir)) {
    return undefined;
  }
  const targetPath = modulePath(relative(owner.fsDir, target));
  for (const [key, value] of exportEntries(owner.manifest)) {
    if (!key.startsWith("./")) {
      continue;
    }
    if (
      exportTargets(value).some((entry) => {
        const entryPath = modulePath(entry);
        return (
          entryPath === targetPath || (ext(target) === "" && entryPath === `${targetPath}/index`)
        );
      })
    ) {
      return owner.manifest.name + key.slice(1);
    }
  }
  return owner.manifest.name;
}

interface ConcreteDir {
  readonly dir: string;
  readonly fsDir: string;
}

function isDirectory(path: string): boolean {
  return existsSync(path) && statSync(path).isDirectory();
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

export function runRulesAgainst(root: string, rules: ReadonlyArray<PackageDepRule>): RunResult {
  const violations: Array<PackageDepViolation> = [];
  const warnSet = new Map<string, TransitionalEdge>();
  const notPresent: Array<string> = [];
  let scannedFileCount = 0;
  const packages = readWorkspaceManifests(root).filter(({ manifest }) =>
    manifest.name.startsWith(WORKSPACE_SCOPE),
  );

  const recordWarn = (dir: string, target: string): void => {
    const key = `${dir} -> ${target}`;
    if (!warnSet.has(key)) {
      warnSet.set(key, { dir, target });
    }
  };

  for (const rule of rules) {
    const concrete = expandRuleDirs(root, rule);
    if (concrete.length === 0) {
      notPresent.push(rule.dir);
      continue;
    }
    for (const { dir, fsDir } of concrete) {
      const manifest = readManifest(fsDir) ?? ABSENT_MANIFEST;
      const packageExports = exportEntries(manifest);

      const scanRoot = rule.srcOnly ? join(fsDir, "src") : fsDir;
      const files: Array<string> = [];
      collectFiles(scanRoot, files);
      for (const file of files) {
        if (!TS_EXTS.has(ext(file)) || (rule.srcOnly && isColocatedTest(file))) {
          continue;
        }
        scannedFileCount++;
        for (const { line, column, specifier } of collectSpecifiers(file)) {
          const isRelative = specifier.startsWith("./") || specifier.startsWith("../");
          const spec = isRelative
            ? relativeWorkspaceSpecifier(file, specifier, fsDir, packages)
            : specifier;
          if (spec === undefined) {
            continue;
          }
          const violation = { file, line, column, ruleId: rule.ruleId, specifier, pkg: dir };
          if (isNodeSpecifier(spec)) {
            if (rule.forbidNode) {
              violations.push(violation);
            }
            continue;
          }
          if (!spec.startsWith(WORKSPACE_SCOPE)) {
            if (!isAllowedExternal(spec, rule)) {
              violations.push(violation);
            }
            continue;
          }
          if (packageRoot(spec) === manifest.name) {
            const exported = packageExports.get(`.${spec.slice(manifest.name.length)}`);
            if (spec === manifest.name || exported === undefined || exported === null) {
              violations.push(violation);
            }
            continue;
          }
          const verdict = classifyWorkspace(
            spec,
            rule.allowedWorkspace,
            rule.transitionalWorkspace,
          );
          if (verdict === "transitional") {
            recordWarn(dir, packageRoot(spec));
          } else if (verdict === "violation") {
            violations.push(violation);
          }
        }
      }

      for (const name of governedDependencies(manifest, rule.ruleId)) {
        const violation = {
          file: join(dir, "package.json"),
          line: 1,
          column: 1,
          ruleId: rule.ruleId,
          specifier: name,
          pkg: dir,
        };
        if (!name.startsWith(WORKSPACE_SCOPE)) {
          if (!isAllowedExternal(name, rule)) {
            violations.push(violation);
          }
          continue;
        }
        const verdict = classifyWorkspace(
          name,
          rule.allowedManifestWorkspace ?? rule.allowedWorkspace,
          rule.transitionalWorkspace,
        );
        if (verdict === "transitional") {
          recordWarn(dir, packageRoot(name));
        } else if (verdict === "violation") {
          violations.push(violation);
        }
      }
    }
  }

  const warnEdges = [...warnSet.values()].sort((a, b) =>
    `${a.dir} -> ${a.target}`.localeCompare(`${b.dir} -> ${b.target}`),
  );
  return { violations, warnEdges, scannedFileCount, notPresent };
}

export interface PrivateViolation {
  readonly file: string;
  readonly name: string;
}

export function checkPrivatePackages(root: string): Array<PrivateViolation> {
  return readWorkspaceManifests(root).flatMap(({ dir, manifest }) =>
    manifest.name.startsWith(WORKSPACE_SCOPE) && !manifest.private
      ? [{ file: join(dir, "package.json"), name: manifest.name }]
      : [],
  );
}

function remediation(v: PackageDepViolation): string {
  const rule = RULES.find((r) => r.dir === v.pkg || (r.dir.includes("*") && r.ruleId === v.ruleId));
  const allowed = rule ? [...rule.allowedWorkspace, ...rule.transitionalWorkspace] : [];
  const allowedText = allowed.length > 0 ? allowed.join(", ") : "(nothing from the workspace)";
  const nodeText = rule?.forbidNode ? " and no host builtins (node:* / bare builtins)" : "";
  return `  ${v.pkg} may import only: ${allowedText}${nodeText}.`;
}

export function main(argv: ReadonlyArray<string>): number {
  const root = nonFlagArgs(argv)[0] ?? ".";

  const result = runRulesAgainst(root, RULES);
  const privateViolations = checkPrivatePackages(root);
  const builtViolations = checkBuiltEntries(root, BUILT_ENTRY_RULES);

  for (const dir of result.notPresent) {
    console.log(`check-package-deps: ${dir} (not present yet)`);
  }
  for (const edge of result.warnEdges) {
    console.error(
      `WARN: transitional workspace edge: ${edge.dir} -> ${edge.target} (allowlisted transitional dependency)`,
    );
  }

  const problemCount = result.violations.length + privateViolations.length + builtViolations.length;
  if (problemCount === 0) {
    console.log(
      `check-package-deps: ${result.scannedFileCount} source file(s) across the governed package graph clean.`,
    );
    return 0;
  }

  console.error(`check-package-deps: ${problemCount} forbidden package edge(s) found:`);
  for (const v of result.violations) {
    console.error(
      `  ${v.file}:${v.line}:${v.column}  ${v.ruleId}: forbidden import "${v.specifier}" from ${v.pkg}`,
    );
    console.error(remediation(v));
  }
  for (const pv of privateViolations) {
    console.error(
      `  ${pv.file}:1:1  R7: ${pv.name} is @enduragent/*-named but not "private": true`,
    );
  }
  for (const violation of builtViolations) {
    console.error(
      `  ${violation.file}:${violation.line}:${violation.column}  R6: ${violation.message}: "${violation.specifier}"`,
    );
  }
  return 1;
}

runGateCli(import.meta.url, main);
