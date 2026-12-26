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

The train merges with the `MERGE_TRAIN_TOKEN` secret, so merges count as the owner's own. It is a fine-grained token for this repository only, with read and write access to Contents, Pull requests and Workflows. When it expires, the Merge Train run fails and the pull request stays open. Create a new token, then run:

```bash
gh secret set MERGE_TRAIN_TOKEN -R yerzhansa/enduragent-mobile
```

Without the secret, the train merges as `github-actions[bot]`.

## Licence

[MIT](LICENSE)
