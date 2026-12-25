import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { validateBranchName, validateCommitSubject } from "./check-git-conventions.ts";

const scriptPath = fileURLToPath(new URL("./check-git-conventions.ts", import.meta.url));
const tempDirs: Array<string> = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function runOnMessage(message: string) {
  const dir = mkdtempSync(join(tmpdir(), "git-conventions-"));
  tempDirs.push(dir);
  const messagePath = join(dir, "COMMIT_EDITMSG");
  writeFileSync(messagePath, message, "utf8");
  return spawnSync(process.execPath, [scriptPath, "--commit-msg-file", messagePath], {
    encoding: "utf8",
  });
}

describe("validateBranchName", () => {
  it("accepts valid full-word branch names and exempt branches", () => {
    expect(validateBranchName("main")).toBeNull();
    expect(validateBranchName("feature/date-helpers-extraction")).toBeNull();
    expect(validateBranchName("bugfix/telegram-html-escape")).toBeNull();
    expect(validateBranchName("chore/audit-agent-docs")).toBeNull();
    expect(validateBranchName("project/ride-recording")).toBeNull();
    expect(validateBranchName("dependabot/npm_and_yarn/typescript-7.0.2")).toBeNull();
  });

  it("rejects abbreviated prefixes, uppercase slugs, and overly long slugs", () => {
    expect(validateBranchName("feat/my-thing")?.rule).toBe("branch-name");
    expect(validateBranchName("fix/my-thing")?.rule).toBe("branch-name");
    expect(validateBranchName("feature/MyThing")?.rule).toBe("branch-name");
    expect(validateBranchName(`feature/${"a".repeat(50)}`)?.rule).toBe("branch-name");
  });

  it("rejects branch names that only the desktop repo exempts", () => {
    expect(validateBranchName("desktop")?.rule).toBe("branch-name");
    expect(validateBranchName("changeset-release/main")?.rule).toBe("branch-name");
  });
});

describe("validateCommitSubject", () => {
  it("accepts Conventional Commits and exempt merge commits", () => {
    expect(validateCommitSubject("feat(domain): add rate limit retry with backoff")).toBeNull();
    expect(validateCommitSubject("chore: update baseline")).toBeNull();
    expect(validateCommitSubject("Merge pull request #1 from user/branch")).toBeNull();
  });

  it("rejects non-conventional or capitalized subjects", () => {
    expect(validateCommitSubject("Fixed the bug")?.rule).toBe("commit-subject");
    expect(validateCommitSubject("feat(domain): Add uppercase")?.rule).toBe("commit-subject");
    expect(validateCommitSubject("feature(domain): wrong type")?.rule).toBe("commit-subject");
    expect(validateCommitSubject("Version Packages (#1387)")?.rule).toBe("commit-subject");
  });
});

describe("the commit-msg command", () => {
  it("exits 0 for a valid message and 1 for an invalid one", () => {
    const valid = runOnMessage("# comment\nfix(mobile): keep the ride after a restart\n");
    expect(valid.status, valid.stderr).toBe(0);
    expect(valid.stdout).toContain("check-git-conventions: clean.");

    const invalid = runOnMessage("Fixed the bug\n");
    expect(invalid.status).toBe(1);
    expect(invalid.stderr).toContain("does not match Conventional Commits");
  });
});
