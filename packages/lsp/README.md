# @rulmarkup/lsp

Language server for **Rul MarkUp** (`.rmu`). It runs standalone over stdio (`node dist/server.js`) or ships inside the VS Code extension.

Capabilities:

- `textDocument/publishDiagnostics`: parse errors publish immediately; semantic analysis is debounced. Imported-file diagnostics publish under the imported file's URI. TypeScript syntax and type diagnostics for `<js>` blocks and expressions use `source: "rmu-js"`.
- `textDocument/completion`: tags, constructs, construct attributes, mixin names with required-argument and block snippets, `ns.name` members, mixin parameters, import paths, and TypeScript-backed JavaScript completion inside `<js>` blocks and `{}` / `#{}` / `!{}` expressions. Completion is type-aware, including user objects, scope symbols, lib members, loop variables and types from RMU imports and re-exports.
- `textDocument/hover`: constructs, attributes, mixins, bindings, MDN links for HTML tags, and TypeScript quick info inside `<js>` blocks and expressions.
- `textDocument/definition`: mixin calls, imports, identifiers through re-exports, and local JS declarations inside `<js>` blocks and expressions.
- `textDocument/formatting`: whole-document formatting through `@rulmarkup/core`.
- `workspace/didChangeWatchedFiles`: invalidates caches for `.rmu` changes.

The TypeScript compiler runtime and its `lib.*.d.ts` files are copied into `dist/typescript/` at build time (`bun run build`), so the published package works offline without a `node_modules` directory.

The server has no dependency on the `vscode` API; `vscode` stays external only in the extension bundle. Project `root` comes from the nearest `rulmarkup.config.*` or the `rulmarkup.root` setting. Set `rulmarkup.typescript` to `false` to disable the TypeScript service for `<js>` blocks and expressions.
