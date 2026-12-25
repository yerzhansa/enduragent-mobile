import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  evaluatePrPolicy,
  findMissionControlCheckConclusion,
  main,
  parseGitHubEventPr,
  parsePrTrailers,
  scanDeferralsAndFlakes,
} from "./check-pr-policy.ts";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const scriptPath = resolve(repositoryRoot, "tools/check-pr-policy.ts");
const tempDirs: Array<string> = [];

const DESKTOP_PR_1487_HEAD_SHA = "ba7bad27490c6be452c60e3baef95c24339f768f";

const DESKTOP_PR_1487_BODY = [
  "## Why",
  "",
  'ADR-0095 Slice 1 ("Open on Coach"). First launch used to show a full-screen setup gate until an AI and rides were both connected. Now the app opens on Coach: the athlete can type, browse Calendar and Activity review, and set up the AI and rides from a card in the conversation.',
  "",
  "## What changed",
  "",
  '- **One gate.** `SetupGate`, `completionRequired`, `finish()` and the `"required"` disposition are deleted.',
  "",
  "## Scope",
  "",
  "- **Not built here** (Slices 2-6): the ai-needed card, queue holds, key notices, the free model, the usage line and notice changes, and starters.",
  "",
  "## Tradeoffs",
  "",
  '- **No AI.** Answering a saved coach decision or a typed Plan change with no AI saved still reaches the daemon and fails with an error. Decision and plan blocks are outside the ADR model. The Queued messages "Remove" button stays disabled with no AI, because `QueuedMessages.tsx` belongs to Slice 3.',
  "",
  "## Blast Radius",
  "",
  "Every first launch, and every athlete who disconnects an AI or training data.",
  "",
  "## Verification",
  "",
  "- **Suites.**",
  "  - Full Vitest (1146 files, 18,063 tests): the first run, under load from a parallel E2E run, had 7 failures; all pass on rerun (`desktop-release-authorization`, `workout-change-sets`).",
  "  - Full desktop E2E (420 tests on the final rebased build): 419 passed locally. The one failure was a renderer launch timeout in `telegram-disclosure`, and it passed 4/4 on rerun. Both CI shards pass.",
  "",
  "### Where the build differs from the boards",
  "",
  "1. **Usage line** in the card footer (B1, B7c, B8): not built. It is Slice 2.",
].join("\n");

const PR_TEMPLATE_BODY = [
  "Project: PRJ-XXXX",
  "Slice: S<N>",
  "",
  "<!--",
  "Set `Project: PRJ-XXXX` and `Slice: S<N>` for project work.",
  "Set `Project: none` and remove `Slice:` for standalone changes.",
  "Keep the PR body to 40 lines at most and drop empty sections.",
  "-->",
  "",
  "## Why",
  "",
  "<!-- State the goal and the problem this PR solves. -->",
  "",
  "## What changed",
  "",
  "<!-- List the concrete code, config, or behavior changes. -->",
  "",
  "## Scope",
  "",
  "<!-- Name the changed areas and explicit exclusions. -->",
  "",
  "## Tradeoffs",
  "",
  "<!-- Note intentional limits, shortcuts, or follow-up work. -->",
  "",
  "## Blast Radius",
  "",
  "<!-- Name the affected packages, workflows, or user flows, and note the rollback path. -->",
  "",
  "## Verification",
  "",
  "<!-- List the commands run and observed results. Link long logs or tables from a PR comment. -->",
].join("\n");

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix = "pr-policy-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function ciJobLines(name: string): Array<string> {
  const workflow = readFileSync(join(repositoryRoot, ".github/workflows/ci.yml"), "utf8");
  const lines = workflow.split(/\r?\n/u);
  const start = lines.indexOf(`  ${name}:`);
  if (start === -1) {
    throw new Error(`ci.yml has no ${name} job`);
  }
  const body = lines.slice(start + 1);
  const end = body.findIndex((line) => /^ {0,2}\S/u.test(line));
  return end === -1 ? body : body.slice(0, end);
}

function firstRunScript(jobLines: ReadonlyArray<string>): string {
  const start = jobLines.indexOf("        run: |");
  if (start === -1) {
    throw new Error("the job has no multi-line run step");
  }
  const body = jobLines.slice(start + 1);
  const end = body.findIndex((line) => /^ {0,9}\S/u.test(line));
  return (end === -1 ? body : body.slice(0, end)).join("\n");
}

describe("parsePrTrailers", () => {
  it("extracts normalized Project and Slice trailers on standalone lines", () => {
    const parsed = parsePrTrailers("project: prj-0001\nslice: s2a\n\n## Why\nFeature.\n");
    expect(parsed.project).toBe("PRJ-0001");
    expect(parsed.slice).toBe("S2a");
    expect(parsed.errors).toEqual([]);
  });

  it("accepts Project: none without Slice", () => {
    const parsed = parsePrTrailers("Project: NONE\n\n## Why\nMaintenance.\n");
    expect(parsed.project).toBe("none");
    expect(parsed.slice).toBeNull();
    expect(parsed.errors).toEqual([]);
  });

  it("rejects unedited template placeholders and malformed trailers", () => {
    const templateParsed = parsePrTrailers(PR_TEMPLATE_BODY);
    expect(templateParsed.project).toBeNull();
    expect(templateParsed.slice).toBeNull();
    expect(templateParsed.errors).toHaveLength(2);
    expect(templateParsed.errors[0]).toContain("Invalid Project trailer");
    expect(templateParsed.errors[1]).toContain("Invalid Slice trailer");

    const malformed = parsePrTrailers("Project: PRJ-12\nSlice: 2\n");
    expect(malformed.errors).toHaveLength(2);

    const wrongPrefix = parsePrTrailers("Project: EP-0001\n");
    expect(wrongPrefix.project).toBeNull();
    expect(wrongPrefix.errors).toHaveLength(1);
  });

  it("ignores trailers inside HTML comments and fenced code blocks", () => {
    const body = [
      "<!--",
      "Project: PRJ-9999",
      "Slice: S9",
      "-->",
      "```markdown",
      "Project: PRJ-8888",
      "Slice: S8",
      "```",
      "## Why",
      "No real trailer here.",
    ].join("\n");
    const parsed = parsePrTrailers(body);
    expect(parsed.project).toBeNull();
    expect(parsed.slice).toBeNull();
    expect(parsed.errors).toEqual([]);
  });
});

describe("scanDeferralsAndFlakes", () => {
  it("flags all deferral and flake lines in desktop PR #1487 across Tradeoffs and Verification", () => {
    const hits = scanDeferralsAndFlakes(DESKTOP_PR_1487_BODY);
    expect(hits.map((hit) => ({ section: hit.section, pattern: hit.pattern }))).toEqual([
      { section: "Tradeoffs", pattern: "stays-disabled" },
      { section: "Tradeoffs", pattern: "fails-with-an-error" },
      { section: "Verification", pattern: "pass-on-rerun" },
      { section: "Verification", pattern: "pass-on-rerun" },
    ]);
    for (const hit of hits) {
      expect(hit.line).toBeGreaterThan(0);
      expect(hit.excerpt.length).toBeGreaterThan(0);
    }
  });

  it("ignores HTML comments in the PR template and inline comment examples", () => {
    expect(scanDeferralsAndFlakes(PR_TEMPLATE_BODY)).toEqual([]);

    const commented = [
      "Project: none",
      "## Tradeoffs",
      "<!-- stays disabled, left disabled, deferred to slice 3, fails with an error -->",
      "No runtime tradeoffs.",
      "## Verification",
      "<!--",
      "all pass on rerun",
      "green on rerun",
      "retried flaky",
      "-->",
      "Vitest passed 42 of 42 tests.",
    ].join("\n");
    expect(scanDeferralsAndFlakes(commented)).toEqual([]);
  });

  it("detects every I4 deferral and flake marker inside Scope, Tradeoffs, and Verification only", () => {
    const body = [
      "## Why",
      "This PR fixes a button that stays disabled and fails with an error.",
      "## What changed",
      "Removed a flaky test and fixed what remains broken.",
      "## Blast Radius",
      "Previously left disabled in slice 1.",
      "## Scope",
      "- Secondary path left disabled, not built yet, and not wired yet.",
      "- Export deferred to follow-up.",
      "## Tradeoffs",
      "- Edge flow remains broken and will be fixed in slice 4.",
      "## Verification",
      "- Linux check was green on rerun after a flaky ci timeout; retried flaky shard.",
    ].join("\n");
    const hits = scanDeferralsAndFlakes(body);
    expect(hits.map((hit) => `${hit.section}:${hit.pattern}`)).toEqual([
      "Scope:left-disabled",
      "Scope:not-built-yet",
      "Scope:not-wired-yet",
      "Scope:deferred-to",
      "Tradeoffs:remains-broken",
      "Tradeoffs:will-be-fixed-in-slice",
      "Verification:green-on-rerun",
      "Verification:flaky-check",
      "Verification:retried-flaky",
    ]);
  });
});

describe("evaluatePrPolicy", () => {
  it("fails desktop PR #1487 without mission-control ack and passes once acked on the exact head_sha", () => {
    const raw1487 = evaluatePrPolicy({
      prNumber: 1487,
      title: "feat(desktop): open on Coach with no setup gate (ADR-0095 Slice 1)",
      body: DESKTOP_PR_1487_BODY,
      headSha: DESKTOP_PR_1487_HEAD_SHA,
      headRef: "feature/nbo-open-on-coach",
      authorLogin: "example-author",
      isBot: false,
    });
    expect(raw1487.ok).toBe(false);
    expect(raw1487.needsOperatorAck).toBe(true);
    expect(raw1487.hits.length).toBeGreaterThanOrEqual(4);
    expect(raw1487.reasons.some((reason) => reason.includes("Project"))).toBe(true);
    expect(raw1487.reasons.some((reason) => reason.includes(DESKTOP_PR_1487_HEAD_SHA))).toBe(true);

    const withTrailers = `Project: PRJ-0001\nSlice: S1\n\n${DESKTOP_PR_1487_BODY}`;
    const unacked = evaluatePrPolicy({
      prNumber: 1487,
      title: "feat(desktop): open on Coach with no setup gate (ADR-0095 Slice 1)",
      body: withTrailers,
      headSha: DESKTOP_PR_1487_HEAD_SHA,
      headRef: "feature/nbo-open-on-coach",
      authorLogin: "example-author",
      isBot: false,
      missionControlCheckConclusion: "action_required",
    });
    expect(unacked.ok).toBe(false);
    expect(unacked.needsOperatorAck).toBe(true);
    expect(unacked.reasons).toHaveLength(1);
    expect(unacked.reasons[0]).toContain("mc approve");

    const acked = evaluatePrPolicy({
      prNumber: 1487,
      title: "feat(desktop): open on Coach with no setup gate (ADR-0095 Slice 1)",
      body: withTrailers,
      headSha: DESKTOP_PR_1487_HEAD_SHA,
      headRef: "feature/nbo-open-on-coach",
      authorLogin: "example-author",
      isBot: false,
      missionControlCheckConclusion: "success",
    });
    expect(acked.ok).toBe(true);
    expect(acked.operatorAcked).toBe(true);
    expect(acked.needsOperatorAck).toBe(false);
    expect(acked.notices.some((notice) => notice.includes(DESKTOP_PR_1487_HEAD_SHA))).toBe(true);
  });

  it("passes clean project PR with Project and Slice trailers autonomously", () => {
    const result = evaluatePrPolicy({
      prNumber: 1501,
      title: "feat(desktop): send usage events from first launch (ADR-0095 Slice 2)",
      body: [
        "Project: PRJ-0001",
        "Slice: S2",
        "",
        "## Why",
        "Emit usage telemetry after onboarding loads.",
        "",
        "## Verification",
        "- Vitest passed 120 of 120 tests on the first run.",
      ].join("\n"),
      headSha: "a".repeat(40),
      headRef: "feature/nbo-usage-first-launch",
      authorLogin: "example-author",
      isBot: false,
    });
    expect(result.ok).toBe(true);
    expect(result.trailers.project).toBe("PRJ-0001");
    expect(result.trailers.slice).toBe("S2");
    expect(result.warnings).toEqual([]);
    expect(result.hits).toEqual([]);
  });

  it("passes clean standalone PR with Project: none autonomously", () => {
    const result = evaluatePrPolicy({
      prNumber: 1502,
      title: "ci(policy): add policy-gate",
      body: "Project: none\n\n## Why\nEnforce PR trailers.\n\n## Verification\n- All checks passed.\n",
      headSha: "b".repeat(40),
      headRef: "ci/policy-gate-i4-i5",
      authorLogin: "example-author",
      isBot: false,
    });
    expect(result.ok).toBe(true);
    expect(result.trailers.project).toBe("none");
    expect(result.hits).toEqual([]);
  });

  it("warns when a slice is mentioned with a Project trailer but no Slice trailer", () => {
    const result = evaluatePrPolicy({
      prNumber: 1503,
      title: "feat(desktop): implement ADR-0095 Slice 2",
      body: "Project: PRJ-0001\n\n## Why\nImplement Slice 2.\n",
      headSha: "c".repeat(40),
      headRef: "feature/nbo-slice-2",
      authorLogin: "example-author",
      isBot: false,
    });
    expect(result.ok).toBe(true);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain("Slice: S<N>");
  });

  it("fails non-bot PR missing Project trailer", () => {
    const result = evaluatePrPolicy({
      prNumber: 1504,
      title: "fix(core): tighten retry timeout",
      body: "## Why\nTighten timeout.\n\n## Verification\n- All tests passed.\n",
      headSha: "d".repeat(40),
      headRef: "bugfix/retry-timeout",
      authorLogin: "example-author",
      isBot: false,
    });
    expect(result.ok).toBe(false);
    expect(result.exemptFromI5).toBe(false);
    expect(result.reasons[0]).toContain("Missing required Project trailer");
  });

  it.each([
    {
      label: "dependabot[bot]",
      authorLogin: "dependabot[bot]",
      headRef: "dependabot/npm/foo",
      isBot: false,
    },
    {
      label: "github-actions[bot]",
      authorLogin: "github-actions[bot]",
      headRef: "chore/auto",
      isBot: false,
    },
    { label: "renovate[bot]", authorLogin: "renovate[bot]", headRef: "renovate/all", isBot: false },
    { label: "isBot flag", authorLogin: "custom-app[bot]", headRef: "chore/bot", isBot: true },
  ])("exempts $label from I5 Project trailer requirement", ({ authorLogin, headRef, isBot }) => {
    const result = evaluatePrPolicy({
      prNumber: 1505,
      title: "chore(deps): bump the runtime group",
      body: "Bumps the runtime group with 2 updates.",
      headSha: "e".repeat(40),
      headRef,
      authorLogin,
      isBot,
    });
    expect(result.ok).toBe(true);
    expect(result.exemptFromI5).toBe(true);
  });

  it("does not exempt a person because of the branch name", () => {
    const result = evaluatePrPolicy({
      prNumber: 1506,
      title: "chore(deps): bump the runtime group",
      body: "Bumps the runtime group with 2 updates.",
      headSha: "e".repeat(40),
      headRef: "dependabot/npm/foo",
      authorLogin: "example-author",
      isBot: false,
    });
    expect(result.ok).toBe(false);
    expect(result.exemptFromI5).toBe(false);
  });

  it("still requires the operator ack for deferrals in a bot PR", () => {
    const result = evaluatePrPolicy({
      prNumber: 1507,
      title: "chore(deps): bump the runtime group",
      body: "## Scope\n- Export is not wired yet.\n",
      headSha: "e".repeat(40),
      headRef: "dependabot/npm/foo",
      authorLogin: "dependabot[bot]",
      isBot: true,
    });
    expect(result.exemptFromI5).toBe(true);
    expect(result.needsOperatorAck).toBe(true);
    expect(result.ok).toBe(false);
  });
});

describe("findMissionControlCheckConclusion", () => {
  it("filters by check name, completed status, app id/slug, and chooses the newest run", () => {
    const payload = {
      check_runs: [
        {
          id: 10,
          name: "other-check",
          status: "completed",
          conclusion: "success",
          completed_at: "2026-12-10T06:00:00Z",
          app: { id: 999, slug: "other-app" },
        },
        {
          id: 11,
          name: "mission-control",
          status: "completed",
          conclusion: "action_required",
          completed_at: "2026-12-10T05:00:00Z",
          app: { id: 4242, slug: "enduragent-mission-control" },
        },
        {
          id: 12,
          name: "mission-control",
          status: "completed",
          conclusion: "success",
          completed_at: "2026-12-10T05:30:00Z",
          app: { id: 4242, slug: "enduragent-mission-control" },
        },
        {
          id: 13,
          name: "mission-control",
          status: "in_progress",
          conclusion: null,
          started_at: "2026-12-10T05:45:00Z",
          app: { id: 4242, slug: "enduragent-mission-control" },
        },
        {
          id: 14,
          name: "mission-control",
          status: "completed",
          conclusion: "failure",
          completed_at: "2026-12-10T06:00:00Z",
          app: { id: 1111, slug: "spoofed-app" },
        },
      ],
    };

    expect(findMissionControlCheckConclusion(payload, { expectedAppId: 4242 })).toBe("success");
    expect(
      findMissionControlCheckConclusion(payload, { expectedAppSlug: "enduragent-mission-control" }),
    ).toBe("success");
    expect(findMissionControlCheckConclusion(payload, { expectedAppId: 7777 })).toBeNull();
    expect(findMissionControlCheckConclusion(payload)).toBe("failure");
  });
});

describe("parseGitHubEventPr", () => {
  it("parses pull_request webhook events with null body and gh pr view JSON", () => {
    const webhook = parseGitHubEventPr({
      pull_request: {
        number: 1499,
        title: "chore: empty body",
        body: null,
        head: { sha: "f".repeat(40), ref: "chore/test" },
        user: { login: "dependabot[bot]", type: "Bot" },
      },
    });
    expect(webhook).toEqual({
      prNumber: 1499,
      title: "chore: empty body",
      body: "",
      headSha: "f".repeat(40),
      headRef: "chore/test",
      authorLogin: "dependabot[bot]",
      isBot: true,
    });

    const ghView = parseGitHubEventPr({
      number: 1487,
      title: "feat(desktop): open on Coach",
      body: DESKTOP_PR_1487_BODY,
      headRefOid: DESKTOP_PR_1487_HEAD_SHA,
      headRefName: "feature/nbo-open-on-coach",
      author: { login: "example-author", is_bot: false },
    });
    expect(ghView.prNumber).toBe(1487);
    expect(ghView.headSha).toBe(DESKTOP_PR_1487_HEAD_SHA);
    expect(ghView.authorLogin).toBe("example-author");
    expect(ghView.isBot).toBe(false);
  });
});

describe("main CLI and Node native TypeScript execution", () => {
  it("queries mission-control check-run only on I4 hits and respects operator ack", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const dir = makeTempDir();
    const cleanEventPath = join(dir, "clean-event.json");
    const deferredEventPath = join(dir, "deferred-event.json");

    writeFileSync(
      cleanEventPath,
      JSON.stringify({
        pull_request: {
          number: 1500,
          title: "ci(policy): clean PR",
          body: "Project: none\n\n## Verification\n- All suites passed.\n",
          head: { sha: "1".repeat(40), ref: "ci/clean" },
          user: { login: "example-author", type: "User" },
        },
      }),
    );

    const queryClean = vi.fn(() => ({ ok: true as const, conclusion: "success" }));
    expect(
      main(
        [],
        {
          GITHUB_EVENT_PATH: cleanEventPath,
          GITHUB_REPOSITORY: "example-org/example-repo",
          GH_TOKEN: "token",
        },
        { queryCheckRun: queryClean },
      ),
    ).toBe(0);
    expect(queryClean).not.toHaveBeenCalled();

    writeFileSync(
      deferredEventPath,
      JSON.stringify({
        pull_request: {
          number: 1487,
          title: "feat(desktop): open on Coach (ADR-0095 Slice 1)",
          body: `Project: PRJ-0001\nSlice: S1\n\n${DESKTOP_PR_1487_BODY}`,
          head: { sha: DESKTOP_PR_1487_HEAD_SHA, ref: "feature/nbo-open-on-coach" },
          user: { login: "example-author", type: "User" },
        },
      }),
    );

    const queryApproved = vi.fn(() => ({ ok: true as const, conclusion: "success" }));
    expect(
      main(
        [],
        {
          GITHUB_EVENT_PATH: deferredEventPath,
          GITHUB_REPOSITORY: "example-org/example-repo",
          GH_TOKEN: "token",
          MISSION_CONTROL_APP_ID: "4242",
        },
        { queryCheckRun: queryApproved },
      ),
    ).toBe(0);
    expect(queryApproved).toHaveBeenCalledWith(
      "example-org/example-repo",
      DESKTOP_PR_1487_HEAD_SHA,
      "token",
      {
        expectedAppId: 4242,
        expectedAppSlug: undefined,
      },
    );
    expect(logSpy.mock.calls.flat().join("\n")).toContain("Operator ack verified");

    errSpy.mockClear();
    const queryUnacked = vi.fn(() => ({ ok: true as const, conclusion: null }));
    expect(
      main(
        [],
        {
          GITHUB_EVENT_PATH: deferredEventPath,
          GITHUB_REPOSITORY: "example-org/example-repo",
          GH_TOKEN: "token",
        },
        { queryCheckRun: queryUnacked },
      ),
    ).toBe(1);
    expect(errSpy.mock.calls.flat().join("\n")).toContain("stays-disabled");

    errSpy.mockClear();
    const queryError = vi.fn(() => ({ ok: false as const, error: "HTTP 500" }));
    expect(
      main(
        [],
        {
          GITHUB_EVENT_PATH: deferredEventPath,
          GITHUB_REPOSITORY: "example-org/example-repo",
          GH_TOKEN: "token",
        },
        { queryCheckRun: queryError },
      ),
    ).toBe(1);
    expect(errSpy.mock.calls.flat().join("\n")).toContain("HTTP 500");

    errSpy.mockClear();
    expect(
      main(
        [],
        {
          GITHUB_EVENT_PATH: deferredEventPath,
          GITHUB_REPOSITORY: "example-org/example-repo",
          GH_TOKEN: "token",
          MISSION_CONTROL_APP_ID: "not-a-number",
        },
        { queryCheckRun: queryApproved },
      ),
    ).toBe(1);
    expect(errSpy.mock.calls.flat().join("\n")).toContain("MISSION_CONTROL_APP_ID");
  });

  it("executes directly with Node native TypeScript support including via symlink", () => {
    const dir = makeTempDir("pr-policy-node-");
    const childEnv = { PATH: process.env.PATH };
    mkdirSync(join(dir, "tools"), { recursive: true });
    symlinkSync(scriptPath, join(dir, "tools/check-pr-policy.ts"));

    const cleanBodyPath = join(dir, "clean.md");
    writeFileSync(
      cleanBodyPath,
      "Project: none\n\n## Verification\n- All checks passed.\n",
      "utf8",
    );
    const clean = spawnSync(
      process.execPath,
      ["tools/check-pr-policy.ts", "--body-file", cleanBodyPath, "--author", "example-author"],
      { cwd: dir, encoding: "utf8", env: childEnv },
    );
    expect(clean.status, clean.stderr).toBe(0);
    expect(clean.stdout).toContain("check-pr-policy: pass");

    const pr1487JsonPath = join(dir, "pr1487.json");
    writeFileSync(
      pr1487JsonPath,
      JSON.stringify({
        number: 1487,
        title: "feat(desktop): open on Coach (ADR-0095 Slice 1)",
        body: `Project: PRJ-0001\nSlice: S1\n\n${DESKTOP_PR_1487_BODY}`,
        headRefOid: DESKTOP_PR_1487_HEAD_SHA,
        headRefName: "feature/nbo-open-on-coach",
        author: { login: "example-author", is_bot: false },
      }),
      "utf8",
    );

    const blocked = spawnSync(
      process.execPath,
      ["tools/check-pr-policy.ts", "--body-file", pr1487JsonPath],
      { cwd: dir, encoding: "utf8", env: childEnv },
    );
    expect(blocked.status).toBe(1);
    expect(blocked.stderr).toContain("stays-disabled");
    expect(blocked.stderr).toContain("pass-on-rerun");

    const acked = spawnSync(
      process.execPath,
      ["tools/check-pr-policy.ts", "--body-file", pr1487JsonPath, "--check-run-status", "success"],
      { cwd: dir, encoding: "utf8", env: childEnv },
    );
    expect(acked.status, acked.stderr).toBe(0);
    expect(acked.stdout).toContain("Operator ack verified");
  });

  it("prints a slice warning as an annotation in GitHub Actions and as stderr elsewhere", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const bodyPath = join(makeTempDir(), "slice.md");
    writeFileSync(bodyPath, "Project: PRJ-0001\n\n## Why\nImplement Slice 2.\n", "utf8");

    expect(main(["--body-file", bodyPath], { GITHUB_ACTIONS: "true" })).toBe(0);
    expect(logSpy.mock.calls.flat().join("\n")).toContain(
      "::warning::PR references a slice alongside PRJ-0001",
    );
    expect(warnSpy).not.toHaveBeenCalled();

    expect(main(["--body-file", bodyPath], {})).toBe(0);
    expect(warnSpy.mock.calls.flat().join("\n")).toContain("PR references a slice");
  });

  it("has no flag that turns a failure into a pass", () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const bodyPath = join(makeTempDir(), "missing-trailer.md");
    writeFileSync(bodyPath, "## Why\nNo trailer.\n", "utf8");
    expect(main(["--body-file", bodyPath], {})).toBe(1);
    expect(main(["--warn-only", "--body-file", bodyPath], {})).toBe(1);
    expect(errSpy.mock.calls.flat().join("\n")).toContain("unknown argument: --warn-only");
  });

  it("exits 1 when inputs are missing or CLI flags are invalid", () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(main([], {})).toBe(1);
    expect(main(["--unknown"], {})).toBe(1);
    expect(main(["--body-file"], {})).toBe(1);
    expect(main(["--pr-number", "abc"], {})).toBe(1);
    expect(main(["--is-bot=maybe"], {})).toBe(1);
    expect(errSpy).toHaveBeenCalled();
  });
});

describe("ci.yml policy-gate workflow wiring", () => {
  it("reruns CI when a pull request description is edited", () => {
    const workflow = readFileSync(join(repositoryRoot, ".github/workflows/ci.yml"), "utf8");
    expect(workflow).toContain("    types: [opened, synchronize, reopened, edited]");
  });

  it("runs a blocking policy-gate on pull requests and dispatched branch runs without an install", () => {
    const gate = ciJobLines("policy-gate");
    expect(gate).toContain("      github.event_name == 'pull_request' ||");
    expect(gate).toContain(
      "      (github.event_name == 'workflow_dispatch' && github.ref != 'refs/heads/main')",
    );
    expect(gate).toContain("    runs-on: ubuntu-latest");
    const permissions = gate.slice(
      gate.indexOf("    permissions:") + 1,
      gate.indexOf("    steps:"),
    );
    expect(permissions).toEqual([
      "      contents: read",
      "      checks: read",
      "      pull-requests: read",
    ]);
    expect(gate).toContain('        run: node tools/check-pr-policy.ts --event-path "$EVENT_PATH"');
    expect(gate).toContain(
      "          EVENT_PATH: ${{ steps.dispatched.outputs.event_path || github.event_path }}",
    );
    expect(gate).toContain("          GH_TOKEN: ${{ github.token }}");
    expect(gate).toContain("          MISSION_CONTROL_APP_ID: ${{ vars.MISSION_CONTROL_APP_ID }}");
    expect(gate.join("\n")).not.toContain("pnpm install");
    expect(gate.join("\n")).not.toContain("continue-on-error");
  });

  it("wires policy-gate into the test job and handles pull_request success vs non-PR skipped", () => {
    const testJob = ciJobLines("test");
    expect(testJob).toContain("    needs: [check, policy-gate]");
    expect(testJob).toContain("    if: ${{ always() }}");
    expect(testJob).toContain("          POLICY_GATE_RESULT: ${{ needs.policy-gate.result }}");
    expect(testJob).toContain("          EVENT_NAME: ${{ github.event_name }}");
    const script = firstRunScript(testJob);

    const runShell = (eventName: string, policyGateResult: string, checkResult = "success") =>
      spawnSync("sh", ["-eu", "-c", script], {
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          EVENT_NAME: eventName,
          CHECK_RESULT: checkResult,
          POLICY_GATE_RESULT: policyGateResult,
        },
      }).status;

    expect(runShell("pull_request", "success")).toBe(0);
    expect(runShell("pull_request", "failure")).toBe(1);
    expect(runShell("pull_request", "skipped")).toBe(1);
    expect(runShell("push", "skipped")).toBe(0);
    expect(runShell("workflow_dispatch", "skipped")).toBe(0);
    expect(runShell("push", "success")).toBe(0);
    expect(runShell("push", "failure")).toBe(1);
    expect(runShell("pull_request", "success", "failure")).toBe(1);
    expect(runShell("push", "skipped", "failure")).toBe(1);
  });
});
