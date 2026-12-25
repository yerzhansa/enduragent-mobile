# Enduragent Mobile

Monorepo for the Enduragent app on iPhone and Android: one Expo app (`apps/mobile`), plain TypeScript logic (`packages/domain`), and the check scripts (`tools/`).

## Irreducible rules (not enforceable by CI)

- Branch off latest `origin/main`; one PR = one concern = one squash commit; open PRs as draft.
- Put a `Project: PRJ-0001` line (the project's id) or `Project: none` in every PR description.
- Require explicit operator approval in chat before merging any release or workflow PR.
- Never create GitHub issues (`gh issue create`), and never close a GitHub issue without explicit operator approval. Store local issues under `docs/issues/<NNN>-<kebab-slug>.md`.
- Keep `docs/` and `specs/` on disk only. Both are gitignored: never `git add -f` them or open a PR for them.
- Run `pnpm check` and focused tests (`pnpm test <path>`) before finishing. Every step of `pnpm check` fails the command, here and in CI.
- When a check fails, fix the code. Do not change the check, its baseline or the workflow to get to green; if the check is wrong, ask the operator.
- Build on this machine (`pnpm mobile ios`, `pnpm mobile android`). Do not use Expo's cloud build, submit or update services without the operator's approval: they bill for usage.
- Do not add a `CLAUDE.md` file: agents that read it would stop reading this file.
