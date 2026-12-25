import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { isAbsolute, posix, relative, resolve, sep } from "node:path";
import { newHit } from "./diagnostics.ts";
import type { PrivacyHit } from "./diagnostics.ts";

export function isSafePath(path: string): boolean {
  if (!/^[A-Za-z0-9._/-]+$/.test(path) || path.startsWith("/")) {
    return false;
  }
  return (
    path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..") &&
    posix.normalize(path) === path
  );
}

export function isWithin(directory: string, candidate: string): boolean {
  return candidate === directory || candidate.startsWith(`${directory}${sep}`);
}

export function toPosix(path: string): string {
  return path.split(sep).join("/");
}

export function lexicalRelative(rootAbsolute: string, lexicalPath: string): string | undefined {
  const relativePath = relative(rootAbsolute, resolve(rootAbsolute, lexicalPath));
  if (
    relativePath === "" ||
    relativePath === ".." ||
    relativePath.startsWith(`..${sep}`) ||
    isAbsolute(relativePath)
  ) {
    return undefined;
  }
  return toPosix(relativePath);
}

export function safeRepositoryPath(rootAbsolute: string, lexicalPath: string): string | undefined {
  const repositoryPath = lexicalRelative(rootAbsolute, lexicalPath);
  return repositoryPath !== undefined && isSafePath(repositoryPath) ? repositoryPath : undefined;
}

export type InspectedPath =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly hit: PrivacyHit };

function isReadableFileWithin(rootReal: string, absolute: string): boolean {
  try {
    const targetReal = realpathSync(absolute);
    accessSync(targetReal, constants.R_OK);
    return isWithin(rootReal, targetReal) && statSync(targetReal).isFile();
  } catch {
    return false;
  }
}

export function inspectInventoryPath(
  rootAbsolute: string,
  rootReal: string,
  lexicalPath: string,
): InspectedPath {
  const path = safeRepositoryPath(rootAbsolute, lexicalPath);
  if (path === undefined) {
    const display = toPosix(relative(rootAbsolute, resolve(rootAbsolute, lexicalPath)));
    return { ok: false, hit: newHit(display || "$", "$", "artifact.unsafe_path") };
  }
  return isReadableFileWithin(rootReal, resolve(rootAbsolute, lexicalPath))
    ? { ok: true, path }
    : { ok: false, hit: newHit(path, "$", "artifact.unsafe_path") };
}
