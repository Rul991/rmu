# Changelog

All notable changes to Rul MarkUp are documented here.

## 1.0.2 — 2026-12-27

### Fixed

- `@rulmarkup/core`: mixins with standalone control constructs (`<if>`/`<else>`, loops) no longer return a trailing newline, so inline `<+mixin />` calls keep surrounding text on the same line.

## 1.0.1 — 2026-12-27

### Fixed

- `@rulmarkup/core`: only declarations at the top level of top-level `<js>` blocks become file symbols. Local `const`/`let`/`var`/`function`/`class` declarations inside functions, blocks and mixin `<js>` bodies no longer leak into module exports or trigger false `duplicate-symbol` diagnostics when two files use the same local name.

## 1.0.0 — 2026-12-26

First stable release.

### Added

- `@rulmarkup/core`: lexer, parser with AST snapshots, resolver with imports/mixins and lexical scopes, codegen with layout-transparent control constructs, sync and async runtime, and `.rmu`/HTML formatters.
- `@rulmarkup/cli`: `compile`, `render`, `check` and `fmt` commands; config discovery (`rulmarkup.config.*`), bounded parallel processing, HTML and JS output.
- `@rulmarkup/lsp`: diagnostics, completion, hover, definition, formatting and watched-file invalidation over stdio; self-contained CJS bundle.
- `rulmarkup-vscode`: TextMate grammar, snippets, Emmet, language configuration, auto-close logic, LSP client and packaged VSIX.
- TypeScript Language Service integration for `<js>` blocks and `{}` / `#{}` / `!{}` expressions: type-aware completion, hover, definitions, diagnostics, typed loop variables, imported/re-exported types and namespace imports. Toggle with `rulmarkup.typescript`.
- Mixin completion after `<+` with all mixins in scope, required-argument snippets, paired `<+name>…</+name>` snippets for `<block />` mixins and automatic named block entries. LSP uses lenient resolution so validation errors do not disable IntelliSense or cause cascading TypeScript shorthand errors.
- Source-framed diagnostics with accurate expression locations and readable paths, including errors in imported files.
- Performance benchmark (`bun run bench`), VS Code extension-host E2E suite (`bun run test:e2e`), packaging script (`bun run pack`), documentation, LICENSE and CI workflows.
- Fixed false-red bracket highlighting of `{`, `}`, `>` in expressions by removing angle brackets from bracket pairs and auto-closing pairs in the language configuration.
