# Changelog

## 1.0.2 — 2026-12-27

### Fixed

- Conditional mixins no longer add a trailing newline, so inline mixin calls keep surrounding text on one line.

## 1.0.1 — 2026-12-27

### Fixed

- Local declarations inside functions and mixin `<js>` blocks are no longer treated as module exports, fixing false `duplicate-symbol` diagnostics in files that import helpers.

## 1.0.0 — 2026-12-26

First stable release.

- Language support for `.rmu`: TextMate grammar, snippets, Emmet, language configuration, comment toggling, folding and dynamic closing-tag insertion.
- Formatting through the bundled language server (`Shift+Alt+F`).
- Live parse, semantic and TypeScript diagnostics, completion, hover and Go to Definition.
- Mixin completion with required-argument and block scaffolds, plus TypeScript-powered completion, hover, definition and diagnostics inside `<js>` blocks and `{}` / `#{}` / `!{}` expressions.
- Settings: `rulmarkup.autoCloseTags`, `rulmarkup.root`, `rulmarkup.indent`, `rulmarkup.lineWidth`, `rulmarkup.typescript`.
