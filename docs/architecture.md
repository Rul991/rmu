# Architecture

The repository is a Bun workspace monorepo with four packages and a small set of scripts:

```text
packages/core/    @rulmarkup/core        — AST, lexer, parser, resolver, analyzer, codegen, runtime, formatters
packages/cli/     @rulmarkup/cli         — `rmu compile|render|check|fmt`
packages/lsp/     @rulmarkup/lsp         — stdio language server and TypeScript integration
packages/vscode/  rulmarkup-vscode — TextMate grammar, snippets, config, auto-close, LSP client
scripts/          build.ts, bench.ts, pack.ts, play.ts, smoke.ts
examples/         locales/ and phase2/ demos
```

The full specification is in [`SPEC.md`](./SPEC.md). Implementation choices are listed in [`decisions.md`](./decisions.md).

## Compilation pipeline (`@rulmarkup/core`)

```text
source .rmu
  → tokenize()      lexer.ts       flat token stream with 1-based line/col
  → parse()         parser.ts      AST (Program, Tag, If, Each, MixinDef, …)
  → resolveSourceSync() resolver.ts + analyzer.ts
                                   imports, re-exports, cycles, mixin bindings,
                                   argument/block checks
  → generate()      codegen.ts     layout pass + JS function body with loc chunks
  → new Function    runtime.ts     executes body; validates chunks; async detection
  → formatHtml      format.ts      optional pretty HTML
```

### Lexer and parser

- Input is UTF-8, LF or CRLF. Positions are 1-based lines and columns.
- JavaScript payloads (`{expr}`, `#{…}`, `!{…}`, `<js>`) are scanned with awareness of strings, template literals, comments and nested brackets. Regex literals containing braces are a known v1 limitation.
- `//` comments are silent only at the start of a line. `/* */` comments work anywhere in text. `<!-- -->` comments become literal output.
- `<script>` and `<style>` are raw text where interpolation still works. `<js>` contains verbatim JavaScript. Void elements render without a closing tag.
- Parsing is fail-fast and throws `RmuError` with `category: "parse"` and a `loc`.

### Resolver and analyzer

The resolver normalizes files to `file://` URIs, parses each imported module, collects top-level declarations from `<js>` blocks, and builds lexical scopes. `analyzer.ts` finds `const`/`let`/`var`/`function`/`class` names and records their exact positions.

- Flat imports copy bindings into the current scope and re-export them.
- `as="ns"` creates a namespace binding that points to the target module.
- `names="…"` imports only the listed symbols.
- Duplicate declarations from different files are errors. The same declaration reached twice merges quietly.
- Cycles, missing files, unknown mixins, unknown or missing arguments, and duplicate named blocks are reported during resolution.

`resolveSourceSync` is fail-fast for the compiler. The LSP also uses `resolveSourceSyncWithErrors`, which collects validation errors and still returns the resolved program so completion and TypeScript analysis keep working.

Every module is emitted as a sibling function so a mixin only sees its own file's imports and the shared `data`. Parameters and block thunks run in the caller's scope.

### Layout pass and codegen

Before code generation, standalone control constructs (`<if>`, `<each>`, `<for>`, `<while>`, `<js>`, `<import>`, `<mixin>`, `<block>`) are removed as layout-transparent nodes and their bodies are dedented one level. Inline constructs and raw elements (`pre`, `textarea`, `script`, `style`) keep their layout.

`generate()` returns a function body plus a list of `{ kind, code, loc }` chunks. `runtime.ts` validates every expression chunk against the JavaScript parser before creating the function, so an invalid interpolation reports the location of the offending chunk. If the synchronous body fails to parse and the template mentions `await`, the body is regenerated in async mode. `renderSync` and `compileSync` reject async templates with `async-template`.

`generateModule()` powers `rmu compile --js`. It returns an ES module that imports `runtime` from `@rulmarkup/core` and default-exports a render function.

### Runtime helpers

`runtime` handles escaping, attribute formatting (including recursive `class` flattening and spread attributes), indentation of mixin output, and `rest` collection for mixin parameters. Runtime exceptions are wrapped as `runtime-error` with the entry file location and the original `cause`.

## Formatters (`format.ts`)

- `formatSource` re-indents `.rmu` source and reflows opening tags longer than `lineWidth`, placing one attribute per line. Authored line breaks inside tags are preserved. Quotes and spacing around `=` are normalized, blank-line runs collapse, and raw regions and comments stay byte-for-byte intact.
- `formatHtml` pretty-prints rendered HTML for `format: "pretty"`. It puts one node per line, keeps short text inline, and preserves raw elements.

## CLI (`@rulmarkup/cli`)

`src/index.ts` parses arguments, loads `rulmarkup.config.{ts,mjs,js}` upward from the first input, and dispatches to `commands/`. Flags override config values. Inputs can be files or directories; directory walks collect `.rmu` files and skip `node_modules` and dot directories.

`compile` writes HTML by default or JavaScript with `--js`. Output paths keep the path relative to the current directory inside `--out` (default `dist`). A bounded promise pool limits concurrency. The published CLI is a self-contained ESM bundle with a Node shebang.

## LSP (`@rulmarkup/lsp`)

`server.ts` speaks JSON-RPC over stdio, or `--node-ipc` when launched by VS Code. It uses `vscode-languageserver` internally but does not depend on the `vscode` API, so it builds as CJS and is copied into the extension's `dist/`.

- Parse diagnostics publish immediately on change.
- Semantic analysis is debounced by 200 ms. The LSP uses the lenient `resolveSourceSyncWithErrors` variant so validation errors still leave a resolved program for IntelliSense; the compiler stays fail-fast.
- Diagnostics for imported files publish under the imported file's URI.
- `didChangeWatchedFiles` invalidates config caches when `.rmu` files or configs change.
- Completion, hover and definition come from `analysis.ts` (cursor-context scanner, including `<js>` and member access) and `intelligence.ts` (tags, attributes, mixins, imports, expressions). Mixin completions insert required parameters and block scaffolds.
- Inside `<js>` blocks and expressions (`{}`, `#{}`, `!{}`), `js-service.ts` runs a TypeScript Language Service over a virtual JS projection. `<js>` bodies stay at their original offsets with markup blanked to spaces. RMU scope symbols and mixins are appended after the source, and expressions are appended as mapped fragments (or async function statements for `for` `init`/`inc`). This provides type-aware completion, hover, same-file definition and syntactic/semantic diagnostics mapped back to RMU ranges, with static keyword/global/member tables as fallback.
- Resolved RMU dependencies become virtual `.dep.js` ES modules, so types flow through flat imports, re-exports and namespace imports.
- The `rulmarkup.typescript` setting toggles the TypeScript service.
- The TypeScript runtime (`typescript.js` and `lib.*.d.ts`) is loaded at runtime from `dist/typescript/`, copied by the build next to the bundled server. Default lib files resolve offline without `node_modules`.
- Formatting is a whole-document replacement produced by `formatSource`.
- Project `root` comes from the nearest `rulmarkup.config.*`; the `rulmarkup.root` setting takes precedence.

## VS Code extension (`rulmarkup-vscode`)

- `syntaxes/rmu.tmLanguage.json`, `snippets/rmu.json` and `language-configuration.json` provide highlighting, snippets, Emmet mapping, comment toggling, brackets and folding.
- `auto-close.ts` decides when typing `>` should insert `</tag>`. `extension.ts` applies the edit in the same undo step and cancels it when `/` is typed next.
- The extension starts the bundled LSP server through `vscode-languageclient` and forwards `rulmarkup.*` settings (auto-close, root, indent, line width, TypeScript).

## Build system

Bun bundles each package with `Bun.build`. There is no `tsc` build step; `tsconfig*.json` files configure editor IntelliSense and `bun check` type checking.

- `core` and `cli` build as ESM for Node.
- `lsp` and `vscode` build as CJS with only `vscode` external. The LSP bundle is inlined into the extension's `dist/server.js`. The TypeScript runtime and its default `lib.*.d.ts` files are copied to `<dist>/typescript/` for both packages.
- CLI binaries get a `#!/usr/bin/env node` shebang and executable permissions.
- `scripts/build.ts --check` builds into a temporary directory and leaves no artifacts.

See [`development.md`](./development.md) for commands and testing, and [`publishing.md`](./publishing.md) for the release checklist.
