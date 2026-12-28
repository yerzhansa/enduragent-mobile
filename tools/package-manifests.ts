import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";

const WORKSPACE_GROUPS = ["packages", "apps"] as const;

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

export type Manifest = z.infer<typeof ManifestSchema>;

export const ABSENT_MANIFEST: Manifest = ManifestSchema.parse({});

export function readManifest(fsDir: string): Manifest | undefined {
  const manifestPath = join(fsDir, "package.json");
  return existsSync(manifestPath)
    ? ManifestSchema.parse(JSON.parse(readFileSync(manifestPath, "utf8")))
    : undefined;
}

function exportEntries({ exports }: Manifest): ReadonlyMap<string, ExportTarget> {
  return exports === null || typeof exports === "string" || Array.isArray(exports)
    ? new Map()
    : new Map(Object.entries(exports));
}

export function isExported(manifest: Manifest, subpath: string): boolean {
  const target = exportEntries(manifest).get(subpath);
  return target !== undefined && target !== null;
}

export function isDeclared(
  manifest: Manifest,
  name: string,
  countDevDependencies: boolean,
): boolean {
  return (
    name in manifest.dependencies ||
    name in manifest.peerDependencies ||
    (countDevDependencies && name in manifest.devDependencies)
  );
}

export function isDirectory(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}

export interface WorkspaceFolder {
  readonly dir: string;
  readonly fsDir: string;
  readonly manifest: Manifest | undefined;
}

export function readWorkspaceFolders(root: string): Array<WorkspaceFolder> {
  return WORKSPACE_GROUPS.flatMap((group) => {
    const parent = join(root, group);
    if (!isDirectory(parent)) {
      return [];
    }
    return readdirSync(parent)
      .sort()
      .flatMap((entry) => {
        const fsDir = resolve(parent, entry);
        return entry.startsWith(".") || !isDirectory(fsDir)
          ? []
          : [{ dir: join(group, entry), fsDir, manifest: readManifest(fsDir) }];
      });
  });
}

export function readWorkspaceManifests(root: string): ReadonlyMap<string, Manifest> {
  return new Map(
    readWorkspaceFolders(root).flatMap(({ manifest }) =>
      manifest === undefined ? [] : [[manifest.name, manifest] as const],
    ),
  );
}
