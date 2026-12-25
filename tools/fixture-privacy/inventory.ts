import { accessSync, constants, lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import type { Stats } from "node:fs";
import { extname, join, resolve } from "node:path";
import { collectFiles } from "../lint-fs.ts";
import { newHit, scalarCompare } from "./diagnostics.ts";
import type { PrivacyHit } from "./diagnostics.ts";
import {
  inspectInventoryPath,
  lexicalRelative,
  safeRepositoryPath,
  toPosix,
} from "./path-safety.ts";
import {
  DEFAULT_SCAN_PATHS,
  GENERATED_NATIVE_DIRECTORIES,
  WORKSPACE_ROOTS,
  isPackageFixturePath,
} from "./repository-layout.ts";

const RIDE_FILE_EXTS: ReadonlySet<string> = new Set([".fit", ".tcx", ".gpx"]);
const SIDECAR_RE = /\.(fit|tcx|gpx)\.sha256$/i;

export interface RideInventory {
  readonly rideFiles: ReadonlyArray<string>;
  readonly sidecarFiles: ReadonlyArray<string>;
  readonly hits: ReadonlyArray<PrivacyHit>;
}

function lstatOrUndefined(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
}

function statOrUndefined(path: string): Stats | undefined {
  try {
    return statSync(path);
  } catch {
    return undefined;
  }
}

function realPathOrUndefined(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

function isSkippedEntry(entry: string): boolean {
  return entry === "node_modules" || entry === "dist" || entry.startsWith(".");
}

export function collectRideInventory(rootDir: string): RideInventory {
  const rootAbsolute = resolve(rootDir);
  const rootReal = realPathOrUndefined(rootAbsolute);
  if (rootReal === undefined) {
    return {
      rideFiles: [],
      sidecarFiles: [],
      hits: [newHit("$", "$", "artifact.unsafe_path")],
    };
  }
  const rideFiles = new Set<string>();
  const sidecarFiles = new Set<string>();
  const hits: Array<PrivacyHit> = [];

  const visitFile = (lexicalPath: string): void => {
    const isRideFile = RIDE_FILE_EXTS.has(extname(lexicalPath).toLowerCase());
    if (!isRideFile && !SIDECAR_RE.test(lexicalPath)) {
      return;
    }
    const inspected = inspectInventoryPath(rootAbsolute, rootReal, lexicalPath);
    if (!inspected.ok) {
      hits.push(inspected.hit);
      return;
    }
    (isRideFile ? rideFiles : sidecarFiles).add(inspected.path);
  };

  const visit = (lexicalPath: string, isScanRoot: boolean): void => {
    if (GENERATED_NATIVE_DIRECTORIES.has(toPosix(lexicalPath))) {
      return;
    }
    const absolute = resolve(rootAbsolute, lexicalPath);
    const link = lstatOrUndefined(absolute);
    if (link === undefined) {
      return;
    }
    const target = statOrUndefined(absolute);
    if (link.isSymbolicLink() && (target === undefined || target.isDirectory())) {
      const display = safeRepositoryPath(rootAbsolute, lexicalPath) ?? toPosix(lexicalPath);
      hits.push(newHit(display, "$", "artifact.unsafe_path"));
      return;
    }
    if (target === undefined) {
      return;
    }
    if (!target.isDirectory()) {
      visitFile(lexicalPath);
      return;
    }
    for (const entry of readdirSync(absolute).sort(scalarCompare)) {
      if (isScanRoot || !isSkippedEntry(entry)) {
        visit(join(lexicalPath, entry), false);
      }
    }
  };

  for (const scanPath of DEFAULT_SCAN_PATHS) {
    visit(scanPath, true);
  }
  return {
    rideFiles: [...rideFiles].sort(scalarCompare),
    sidecarFiles: [...sidecarFiles].sort(scalarCompare),
    hits,
  };
}

export interface BundleInventory {
  readonly paths: ReadonlyArray<string>;
  readonly hits: ReadonlyArray<PrivacyHit>;
}

function isReadableRegularFile(path: string, stats: Stats): boolean {
  try {
    accessSync(path, constants.R_OK);
    return stats.isFile();
  } catch {
    return false;
  }
}

export function collectBundleInventory(bundlePath: string): BundleInventory {
  const paths: Array<string> = [];
  const hits: Array<PrivacyHit> = [];
  const visit = (absolute: string, relativePath: string): void => {
    const stats = lstatOrUndefined(absolute);
    if (stats?.isDirectory() === true) {
      for (const entry of readdirSync(absolute).sort(scalarCompare)) {
        visit(resolve(absolute, entry), relativePath === "" ? entry : `${relativePath}/${entry}`);
      }
      return;
    }
    if (stats === undefined || !isReadableRegularFile(absolute, stats)) {
      hits.push(newHit(relativePath || "$", "$", "artifact.inventory"));
      return;
    }
    paths.push(relativePath);
  };
  visit(bundlePath, "");
  return { paths: paths.sort(scalarCompare), hits };
}

export function collectSourceFiles(rootDir: string, paths: ReadonlyArray<string>): Array<string> {
  const files: Array<string> = [];
  for (const path of paths) {
    collectFiles(resolve(rootDir, path), files);
  }
  return [...new Set(files.map((file) => resolve(file)))];
}

export function collectFixtureFiles(rootDir: string): Array<string> {
  const rootAbsolute = resolve(rootDir);
  return collectSourceFiles(rootAbsolute, WORKSPACE_ROOTS).filter((file) =>
    isPackageFixturePath(lexicalRelative(rootAbsolute, file) ?? ""),
  );
}
