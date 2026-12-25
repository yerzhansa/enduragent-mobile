import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const TS_EXTS: ReadonlySet<string> = new Set([".ts", ".tsx", ".cts", ".mts"]);

const SKIP_DIRECTIVE_WINDOW = 1024;
const GENERATED_NATIVE_DIR = /\/apps\/mobile\/(?:ios|android)$/u;

export function ext(file: string): string {
  return extname(file);
}

function isSkippedEntry(directory: string, entry: string): boolean {
  return (
    entry === "node_modules" ||
    entry === "dist" ||
    entry.startsWith(".") ||
    GENERATED_NATIVE_DIR.test(resolve(directory, entry).replaceAll("\\", "/"))
  );
}

export function collectFiles(path: string, out: Array<string>): void {
  const stats = statSync(path, { throwIfNoEntry: false });
  if (stats === undefined) {
    return;
  }
  if (stats.isFile()) {
    out.push(path);
    return;
  }
  if (!stats.isDirectory()) {
    return;
  }
  for (const entry of readdirSync(path)) {
    if (!isSkippedEntry(path, entry)) {
      collectFiles(join(path, entry), out);
    }
  }
}

export function makeSkipCheck(directive: string): (source: string) => boolean {
  return (source: string) => source.slice(0, SKIP_DIRECTIVE_WINDOW).includes(directive);
}

export function isCliEntry(metaUrl: string): boolean {
  const entry = process.argv[1];
  return (
    entry !== undefined && existsSync(entry) && metaUrl === pathToFileURL(realpathSync(entry)).href
  );
}

export function nonFlagArgs(argv: ReadonlyArray<string>): Array<string> {
  return argv.filter((a) => !a.startsWith("-"));
}

export function runGateCli(metaUrl: string, main: (argv: ReadonlyArray<string>) => number): void {
  if (isCliEntry(metaUrl)) {
    process.exit(main(process.argv.slice(2)));
  }
}
