# Enduragent Mobile

Enduragent for iPhone and Android, built as one Expo app. This is early work: nothing is released yet.

## Layout

| Path              | What it holds                                               |
| ----------------- | ----------------------------------------------------------- |
| `apps/mobile`     | The Expo app                                                |
| `packages/domain` | Plain TypeScript logic with no React Native or Node imports |
| `tools/`          | The checks that `pnpm check` and CI run                     |

## Requirements

- Node 26 or later
- pnpm 12

## Commands

```bash
pnpm install
pnpm check
pnpm test
pnpm mobile ios
pnpm mobile android
```

`pnpm check` runs the type checks, the tests, lint, formatting and the repository's own checks. CI runs the same command.

## Merging

Add the `merge-train` label to a pull request that is ready for review. The train updates its branch when needed, waits for CI, and squash-merges it. If CI fails or the branch has conflicts, the train removes the label and leaves a comment.

## Licence

[MIT](LICENSE)
