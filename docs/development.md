# Development guide

Requirements: Bun 1.4+ for development and tests, and Node 20+ for running published artifacts.

```bash
bun install
bun test                           # all Bun tests (core, cli, lsp, vscode pure tests)
bun check                          # built-in Bun type check across the workspace
bun run scripts/build.ts --check   # bundle every package into a temp dir
bun run build                      # write packages/<name>/dist
bun run smoke                      # render examples and report expected failures
```

Useful commands while working:

```bash
bun run rmu render examples/locales/ru/index.rmu --data examples/data.json
bun run rmu compile examples/locales --out dist
bun run rmu fmt examples/locales --check
bun run play examples/phase2/demo.rmu --data examples/phase2/data.json
bun run play file.rmu --ast          # or --tokens / --js
bun test --watch
bun test --coverage
```

## Test suites

| Path | What it covers |
|---|---|
| `packages/core/test` | lexer, parser snapshots, resolver/scopes, codegen/layout, render API, formatter, diagnostics |
| `packages/cli/test` | CLI via `Bun.spawn`: exit codes, stdout/stderr, config discovery, compile/fmt/check |
| `packages/lsp/test` | bundled server over JSON-RPC stdio plus pure analysis, format and TypeScript-service helpers |
| `packages/vscode/test` | manifest, grammar and snippets checks, auto-close logic, token snapshots |
| `packages/vscode/test/e2e` | real VS Code extension host: activation, completion, hover, definition, formatting, diagnostics |

### Grammar snapshots

```bash
bun run test:grammar          # compare against test/grammar/cases/*.snap
bun run test:grammar:update   # rewrite snapshots after intentional grammar changes
```

### End-to-end extension tests

```bash
bun run test:e2e
```

The runner (`packages/vscode/test/e2e/runTest.ts`) bundles the extension-host suite into a temporary directory and starts VS Code with `@vscode/test-electron`. By default it downloads a stable VS Code build into `.vscode-test/` (gitignored). To reuse an existing install:

```bash
VSCODE_EXECUTABLE_PATH=/path/to/code bun run test:e2e
VSCODE_VERSION=1.85.0 bun run test:e2e
```

`VSCODE_EXECUTABLE_PATH` must point to the desktop executable that stays in the foreground until the window closes, not a CLI wrapper that detaches immediately. On Linux without a display, wrap the command in `xvfb-run`.

The suite opens `test/e2e/fixtures/main.rmu`, checks completion after `<+`, hover and definition on a mixin imported from another file, formatting of a second file, a parse diagnostic on `broken.rmu`, and TypeScript completion inside `<js>`. `test:e2e` runs `bun run build` first.

## Benchmarks

```bash
bun run bench                        # 2000 render/format iterations + 1000-file CLI compile
bun run bench -- --files 2000 --iterations 5000 --json
```

Recorded numbers and profiling notes are in [`performance.md`](./performance.md).

## Implementation notes

- The root `package.json` has no `check` script. `bun check` is a built-in Bun 1.4+ command. Package-level `check` scripts still call `scripts/build.ts --only <pkg> --check`.
- Tests should not need network access. `test:e2e` downloads VS Code only when `VSCODE_EXECUTABLE_PATH` is not set.
- `dist/` directories and `.vsix` files are build artifacts and are gitignored. `bun run build` also regenerates `dist/typescript/`, the runtime TypeScript compiler and lib declarations copied from `packages/lsp/node_modules/typescript/lib` for the LSP bundle.
- The LSP bundle must stay self-contained. `scripts/build.ts` keeps only `vscode` external and inlines `vscode-languageserver`.

## CI

`.github/workflows/ci.yml` runs type checking, unit tests, grammar snapshots, the build check, and smoke tests on pushes and pull requests. It also runs the extension-host E2E suite under `xvfb-run`.

`.github/workflows/release.yml` packages artifacts and publishes them when a `v*` tag is pushed. See [`publishing.md`](./publishing.md).
