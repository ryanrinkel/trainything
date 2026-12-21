# Contributing

Issues and pull requests are welcome.

## Before a pull request

```
pnpm install
pnpm typecheck
pnpm test
pnpm build && pnpm test:e2e && pnpm test:e2e:modes
pnpm test:ui        # needs Chromium: npx playwright-core install chromium
```

CI runs the same commands. Node 22.5 or newer.

For anything larger than a fix, open an issue first so we can agree on the shape.

## Licence of contributions

TrainyThing is released under the [Functional Source License](LICENSE.md). By
opening a pull request you agree that your contribution is licensed to the
project under those terms, and that the project owner may also offer it under
other licence terms.
