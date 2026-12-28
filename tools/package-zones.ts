import { statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { ZoneRule } from "./architecture.ts";

export const NO_ZONE_RULE = "Z-NONE";

const ENTRY_MARK = "#entry";
const ROOT_ZONE = ".";
const ANY_FOLDER = "*";
const CHILD_FOLDERS = "/*";
const EXACT_ZONE_RANK = 1000;
const MODULE_EXTENSION = /(?:\.d)?\.[cm]?[jt]sx?$/u;
const RESOLVED_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".d.ts", ".js", ".jsx", ".json"];

export interface Zone {
  readonly rule: ZoneRule;
  readonly root: string;
}

export interface ZoneFinding {
  readonly ruleId: string;
  readonly message: string;
}

export function isUnder(path: string, dir: string): boolean {
  return path === dir || path.startsWith(dir + sep);
}

function sourcePath(srcDir: string, path: string): string {
  return relative(srcDir, path).split(sep).join("/");
}

function rank({ zone }: ZoneRule): number {
  if (zone === ANY_FOLDER) {
    return 0;
  }
  const depth = zone.split("/").length;
  return zone.endsWith(CHILD_FOLDERS) ? depth : EXACT_ZONE_RANK + depth;
}

export function zoneRulesFor(zones: ReadonlyArray<ZoneRule>, pkg: string): Array<ZoneRule> {
  return zones.filter((zone) => zone.pkg === pkg).sort((a, b) => rank(b) - rank(a));
}

function startsWith(folders: ReadonlyArray<string>, prefix: ReadonlyArray<string>): boolean {
  return prefix.every((segment, index) => folders[index] === segment);
}

function zoneRoot(pattern: string, folders: ReadonlyArray<string>): string | undefined {
  if (pattern === ROOT_ZONE) {
    return folders.length === 0 ? ROOT_ZONE : undefined;
  }
  if (pattern === ANY_FOLDER) {
    return folders[0];
  }
  if (pattern.endsWith(CHILD_FOLDERS)) {
    const prefix = pattern.slice(0, -CHILD_FOLDERS.length).split("/");
    const child = folders[prefix.length];
    return child !== undefined && startsWith(folders, prefix)
      ? [...prefix, child].join("/")
      : undefined;
  }
  return startsWith(folders, pattern.split("/")) ? pattern : undefined;
}

export function zoneOf(path: string, rules: ReadonlyArray<ZoneRule>): Zone | undefined {
  const folders = path.split("/").slice(0, -1);
  for (const rule of rules) {
    const root = zoneRoot(rule.zone, folders);
    if (root !== undefined) {
      return { rule, root };
    }
  }
  return undefined;
}

function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() === true;
}

function isDirectory(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}

export function isAsset(path: string): boolean {
  return isFile(path) && !MODULE_EXTENSION.test(path);
}

export function importedFile(target: string): string {
  if (isFile(target) || RESOLVED_EXTENSIONS.some((extension) => isFile(target + extension))) {
    return target;
  }
  return isDirectory(target) ? join(target, "index") : target;
}

function modulePath(path: string): string {
  return path.replace(MODULE_EXTENSION, "");
}

function isEntryFile(path: string, { rule, root }: Zone): boolean {
  if (rule.entry === undefined) {
    return false;
  }
  const entry = root === ROOT_ZONE ? rule.entry : `${root}/${rule.entry}`;
  return modulePath(path) === modulePath(entry);
}

function names(entry: string, zone: Zone): boolean {
  const pattern = entry.endsWith(ENTRY_MARK) ? entry.slice(0, -ENTRY_MARK.length) : entry;
  return pattern === zone.rule.zone || pattern === zone.root;
}

function describe(zone: Zone): string {
  return zone.root === ROOT_ZONE ? "the files directly in src" : zone.root;
}

export function fileZone(
  rules: ReadonlyArray<ZoneRule>,
  srcDir: string,
  file: string,
): Zone | undefined {
  return isUnder(file, srcDir) ? zoneOf(sourcePath(srcDir, file), rules) : undefined;
}

export function checkZoneImport({
  rules,
  srcDir,
  from,
  target,
}: {
  readonly rules: ReadonlyArray<ZoneRule>;
  readonly srcDir: string;
  readonly from: Zone;
  readonly target: string;
}): ZoneFinding | undefined {
  const to = fileZone(rules, srcDir, target);
  if (to === undefined) {
    return { ruleId: NO_ZONE_RULE, message: "the import target is outside every zone" };
  }
  if (to.rule === from.rule && to.root === from.root) {
    return undefined;
  }
  const edges = from.rule.mayImport.filter((entry) => names(entry, to));
  if (edges.length === 0) {
    return {
      ruleId: from.rule.ruleId,
      message: `${describe(from)} may not import ${describe(to)}`,
    };
  }
  if (edges.some((entry) => !entry.endsWith(ENTRY_MARK))) {
    return undefined;
  }
  return isEntryFile(sourcePath(srcDir, target), to)
    ? undefined
    : {
        ruleId: from.rule.ruleId,
        message: `${describe(from)} may import ${describe(to)} only through ${to.rule.entry ?? "an entry file, and it has none"}`,
      };
}
