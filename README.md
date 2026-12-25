# Enduragent Mobile

Enduragent for iPhone and Android, built as one Expo app. This is early work: nothing is released yet.

## Layout

| Path              | What it holds                                               |
| ----------------- | ----------------------------------------------------------- |
| `apps/mobile`     | The Expo app                                                |
| `packages/domain` | Plain TypeScript logic with no React Native or Node imports |
| `tools/`          | The checks that `pnpm check` and CI run                     |

## Requirements

- Node 24 or later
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

## Licence

[MIT](LICENSE)
