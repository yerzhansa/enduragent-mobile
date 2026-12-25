import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findTrackedIgnoredFiles, main } from "./check-tracked-ignored.ts";

const TOOLS_DIR = import.meta.dirname;
const REPO_ROOT = resolve(TOOLS_DIR, "..");
const SCRIPT = "check-tracked-ignored.ts";

let tempDir: string;

function git(cwd: string, ...args: Array<string>): string {
  return execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=/dev/null",
      ...args,
    ],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
}

function write(relativePath: string, contents: string): void {
  const path = join(tempDir, relativePath);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents, "utf8");
}

function commit(files: Readonly<Record<string, string>>, force = false): void {
  const paths = Object.keys(files);
  for (const [relativePath, contents] of Object.entries(files)) {
    write(relativePath, contents);
  }
  const addArgs = force ? ["add", "-f", "--", ...paths] : ["add", "--", ...paths];
  git(tempDir, ...addArgs);
  git(tempDir, "commit", "-qm", "chore(test): fixture");
}

function runMain(argv: ReadonlyArray<string> = [tempDir]): {
  readonly code: number;
  readonly logs: Array<string>;
  readonly errors: Array<string>;
} {
  const logs: Array<string> = [];
  const errors: Array<string> = [];
  const logSpy = vi.spyOn(console, "log").mockImplementation((...args: Array<unknown>) => {
    logs.push(args.map(String).join(" "));
  });
  const errorSpy = vi.spyOn(console, "error").mockImplementation((...args: Array<unknown>) => {
    errors.push(args.map(String).join(" "));
  });
  try {
    return { code: main(argv), logs, errors };
  } finally {
    logSpy.mockRestore();
    errorSpy.mockRestore();
  }
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "check-tracked-ignored-"));
  git(tempDir, "init", "-q", "-b", "main");
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("findTrackedIgnoredFiles", () => {
  it("passes when tracked files are not ignored and docs/ and specs/ stay untracked", () => {
    commit({
      ".gitignore": "docs/\nspecs/\n.env\npreviews/*\n!previews/baseline.json\n",
      "README.md": "# Repo\n",
      "previews/baseline.json": "{}\n",
    });
    write("docs/adr/0001-local.md", "# Local ADR\n");
    write("specs/001-local/spec.md", "# Local spec\n");
    write(".env", "SECRET=1\n");

    expect(findTrackedIgnoredFiles(tempDir)).toEqual([]);
    const result = runMain();
    expect(result.code).toBe(0);
    expect(result.errors).toEqual([]);
    expect(result.logs).toEqual([
      "check-tracked-ignored: clean (0 tracked docs/, specs/ or gitignored files).",
    ]);
  });

  it.each([
    { dir: "docs", file: "docs/adr/0001-example.md" },
    { dir: "specs", file: "specs/001-example/spec.md" },
  ])("fails when a file under $dir/ is force-added", ({ dir, file }) => {
    commit({ ".gitignore": `${dir}/\n`, "README.md": "# Repo\n" });
    commit({ [file]: "# Local\n" }, true);

    expect(findTrackedIgnoredFiles(tempDir)).toEqual([{ file, reason: "local-docs" }]);
    const result = runMain();
    expect(result.code).toBe(1);
    expect(result.errors.join("\n")).toContain(file);
    expect(result.errors.join("\n")).toContain("[local-docs]");
  });

  it.each([
    { dir: "docs", file: "docs/notes with spaces.md" },
    { dir: "specs", file: "specs/notes with spaces.md" },
  ])("still blocks $dir/ even when $dir/ is missing from .gitignore", ({ file }) => {
    commit({ "README.md": "# Repo\n", [file]: "# Note\n" });

    expect(findTrackedIgnoredFiles(tempDir)).toEqual([{ file, reason: "local-docs" }]);
    expect(runMain().code).toBe(1);
  });

  it("fails when any other gitignored file is force-added, including nested .gitignore", () => {
    commit({
      ".gitignore": ".env\n",
      "packages/demo/.gitignore": "*.secret\n",
    });
    commit({ ".env": "KEY=1\n", "packages/demo/token.secret": "abc\n" }, true);

    expect(findTrackedIgnoredFiles(tempDir)).toEqual([
      { file: ".env", reason: "gitignored" },
      { file: "packages/demo/token.secret", reason: "gitignored" },
    ]);
    const result = runMain();
    expect(result.code).toBe(1);
    expect(result.errors.join("\n")).toContain("[gitignored]");
  });

  it("ignores local .git/info/exclude and core.excludesFile so results stay identical to CI", () => {
    commit({ ".gitignore": "docs/\nspecs/\n", "README.md": "# Repo\n" });
    write(".git/info/exclude", "README.md\n");
    const globalExclude = join(tempDir, ".git", "global-ignore");
    writeFileSync(globalExclude, "README.md\n", "utf8");
    git(tempDir, "config", "core.excludesFile", globalExclude);

    expect(findTrackedIgnoredFiles(tempDir)).toEqual([]);
  });

  it("passes on this repository", () => {
    expect(findTrackedIgnoredFiles(REPO_ROOT)).toEqual([]);
  });
});

describe("plain node entry", () => {
  it.each([
    { how: "from the tools folder", toolsDir: () => TOOLS_DIR },
    {
      how: "through a symlinked folder",
      toolsDir: () => {
        const linked = join(tempDir, "linked-tools");
        symlinkSync(TOOLS_DIR, linked, "dir");
        return linked;
      },
    },
    {
      how: "from a folder with a space in its name",
      toolsDir: () => {
        const spaced = join(tempDir, "spaced tools");
        mkdirSync(spaced);
        for (const file of [SCRIPT, "lint-fs.ts"]) {
          copyFileSync(join(TOOLS_DIR, file), join(spaced, file));
        }
        return spaced;
      },
    },
  ])("reports violations when run $how", ({ toolsDir }) => {
    commit({ "docs/note.md": "# Note\n" });

    const result = spawnSync(process.execPath, [join(toolsDir(), SCRIPT), tempDir], {
      encoding: "utf8",
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("docs/note.md");
  });
});
