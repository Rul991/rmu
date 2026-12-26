# Implementation decisions

These notes record the choices behind the compiler, resolver, CLI, language server and VS Code extension, grouped by development phase.

## Phase 1 (parsing)

1. `//` is a silent comment only at the start of a line; `/* … */` anywhere in text.
2. A whole `//` comment line is removed with its indentation and newline.
3. `<script>` / `<style>` are raw text: `<` does not open a tag, silent comments are not
   stripped, but `#{}` / `!{}` still work.
4. `<js>` is taken verbatim up to `</js>`.
5. A bare attribute (`<input disabled>`) is `{ kind: "expr", expr: "true" }`.
6. `{...obj}` stores `expr: "obj"` (no leading `...`).
7. Self-closing syntax is allowed for non-void tags; void elements forbid a closing tag.
8. Whitespace between `</if>` and `<elif>`/`<else>` is dropped, otherwise preserved.
9. HTML tag names match case-insensitively; constructs and mixin names are case-sensitive.
10. Code attributes accept `{expr}` and `"code"`; `as`/`name`/`path`/`names`/`args` must be static.
11. `<import>` must be self-closing; `as` and `names` are mutually exclusive.
12. JS payloads are scanned with strings/templates/comments/brackets awareness. Regex literals
    containing braces are a known limitation (v2).
13. Parsing is fail-fast with `RmuError { code, message, loc }`.
14. Whitespace text nodes stay in the AST (`format: "preserve"` needs them).

## Phase 2 (codegen + runtime)

15. Scoping uses `with (data || {})` in a sloppy-mode function built by `new Function`.
    Templates are **trusted code**.
16. `await` detection is done by the engine (`Function` vs `AsyncFunction`).
17. `#{null}` / `#{undefined}` render as an empty string; `!{}` never escapes.
18. `class` expressions support arrays/objects recursively; an empty result omits the attribute.
19. Spread applies values as regular strings (including `class`, no merging) and keeps order.
20. Static/mixed attribute values are re-emitted with double quotes; text is otherwise preserved.
21. `<div />` renders as `<div></div>`; void elements render as `<br>`.
22. Invalid expressions are located per chunk; runtime errors are wrapped as `runtime-error`.
23. Control constructs are transparent for layout: standalone constructs leave no empty lines
    and their bodies are dedented one level; inline usage and raw elements are untouched.

## Phase 3 (resolver)

24. `reexport` attribute on `<import>` (default `true`), namespaces included.
25. Symbol collisions are hard errors, but the *same* declaration reached twice merges silently.
26. Mixin scope is lexical, enforced by emitting every file as a sibling IIFE. Arguments and
    blocks run in the caller's scope.
27. `<+ns.name />` is allowed; args are one object, object patterns destructure it, `...rest`
    collects the remainder; array patterns are rejected.
28. Blocks are thunks compiled at the call site; a whitespace-only body passes no block.
29. Imported files run their top-level `<js>` and define mixins; their markup is not rendered.
30. `<import>`/`<mixin>` must be top level; cycles and missing files are reported with a loc.
31. Static checks: `unknown-argument`, `missing-argument`, `duplicate-block`.
32. If any scope needs `await`, everything is regenerated async; `*Sync` reports `async-template`.
33. A mixin is a fragment: no trailing newline, re-indented to the call column; mixins with raw
    elements are inserted verbatim.
34. Constructs at file boundaries are layout-transparent too.

## Phase 4 (CLI + formatters)

35. `rmu compile` renders HTML by default; `--js` emits an ES module instantiating the body with
    `new Function` and importing `runtime` from `@rulmarkup/core`.
36. Two formatters: `formatSource` (.rmu) and `formatHtml` (`--format pretty`).
37. `formatHtml`: one node per line, short single-line text inline (≤ 80 chars), raw elements
    verbatim, doctype/comments kept, trailing newline.
38. `indent` is a `CompileOptions` field (default 4) shared by pretty output and `fmt`.
39. Config discovery walks up from the input file; a config that cannot be loaded is exit 2.
40. Parallelism is a bounded promise pool over files (no workers); profiling is phase 8.

## Phase 5 (VS Code)

41. The grammar mirrors the language rules, not generic HTML; `embeddedLanguages` maps the
    embedded scopes to `javascript`.
42. Dynamic auto-closing lives in the extension; the decision logic is a pure module
    (`auto-close.ts`) unit-tested with `bun test`; the edit merges into the same undo step and is
    cancelled when `/` is typed next.
43. `<import>` never gets a closing tag; void elements are skipped.
44. Grammar tests are token snapshots via `vscode-tmgrammar-snap`, kept out of `bun test`.
45. The extension is bundled as CommonJS with `vscode` external; `engines.vscode` is `^1.85.0`.

## Phase 6 (formatting via LSP)

46. `@rulmarkup/lsp` exposes `textDocument/formatting`; the edit is a single whole-document replacement
    produced by `formatSource`; nothing is applied when the document is already formatted.
47. The formatting indent comes from the editor (`params.options.tabSize`), overridable by
    `rulmarkup.indent`; the wrap width is `rulmarkup.lineWidth` (default 100).
48. `.rmu` reflow: an opening tag longer than `lineWidth` wraps one attribute per line with `>`
    aligned to the tag's indent; author line breaks inside a tag are preserved; quotes and
    spacing around `=` normalize; blank-line runs collapse; raw regions stay untouched.
49. Config discovery walks up from the input file; a config that cannot be loaded is exit 2.
50. The server is dependency-free from the `vscode` API (§11.1), bundled as CJS and copied into
    the extension's `dist/`; `vscode-languageserver` is inlined (Bun treats `external` entries as
    prefixes, so listing it left a dangling `require` in the shipped bundle).

## Phase 7 (IntelliSense)

51. Diagnostics: parse errors publish immediately on change, and semantic analysis is debounced
    by 200 ms. One semantic diagnostic is published at a time, matching `rmu check`. Diagnostics
    whose loc points into an imported file publish under that file's URI and clear when they
    disappear.
52. Imported files are read from disk for analysis. Saved changes reach open documents through
    `workspace/didChangeWatchedFiles` (the client watches `**/*.rmu`). Overlaying unsaved
    documents is a v2 refinement.
53. Completion is scoped by a pure scanner (`contextAt`): tag names (HTML and construct
    snippets), construct attribute names, mixin parameters, mixin names after `<+` (including
    `ns.` members and block-aware snippets), import paths from directory listings, scope
    identifiers in expressions, and TypeScript-backed JavaScript completion inside `<js>` and
    `{}` / `#{}` / `!{}`. Render `data` keys are not completed.
54. Hover shows the docs table for constructs and attributes, mixin signatures and declaring
    files, binding info for identifiers, MDN links for plain HTML tags, and TypeScript types.
    Definition jumps from mixin calls to declarations through re-exports, from import paths to
    files, and from identifiers to their original declarations or local JS declarations.
55. LSP integration tests speak the protocol to the bundled server (diagnostics, completion,
    hover, definition). The `@vscode/test-electron` suite runs separately through `test:e2e` in
    CI.

## Phase 8 (polish and release)

56. Diagnostics: `formatRmuError` renders readable paths (relative to cwd, no `file://`),
   expands tabs and aligns the caret; CLI reads the source of an imported file when a diagnostic
   points outside the entry file. Expression chunks are validated before instantiation, so
   invalid expressions report the actual chunk location.
57. `analyzer.ts` scans `<js>` code tokens for `const`/`let`/`var`/`function`/`class` and records
   the declaration name's exact line/column for go-to-definition.
58. `runtime` is exported from `@rulmarkup/core`; `generateModule` emits an ES module importing it,
   supports async templates, and `compileSync`/`renderSync` enforce sync mode consistently.
59. `bun check` (Bun 1.4+ built-in) is the project type check; the root `check` script was
   intentionally removed in favour of it. `scripts/build.ts --check` still verifies bundling.
60. Documentation lives in `docs/` (guide, architecture, development, performance, publishing);
   package-level READMEs feed npm and the VS Code Marketplace.
61. Perf: `bun run bench` measures render, format and 1000-file CLI compile; results are recorded
   in `docs/performance.md` (no optimization needed at current scale).
62. E2E: `bun run test:e2e` bundles the extension-host suite and runs it via
   `@vscode/test-electron` (CI-ready; local override via `VSCODE_EXECUTABLE_PATH`).
63. Packaging: `bun run pack` checks version parity, builds, packs `@rulmarkup/core`, `@rulmarkup/cli`,
   `@rulmarkup/lsp` tarballs and the VSIX into `release/`; publication is a documented manual/CI step
   requiring credentials.
64. IntelliSense inside `<js>…</js>` bodies (`contextAt` returns `kind: "js"`): `@rulmarkup/lsp`
   embeds the TypeScript Language Service over a virtual `.js` document of identical length and
   line layout (markup blanked to spaces; RMU scope symbols/mixins appended after the original
   text so offsets never shift). Completion is type-aware (user object properties, DOM/ES libs),
   and hover, same-file go-to-definition and JS syntactic/semantic diagnostics use the same
   service; diagnostics are restricted to `<js>` ranges and ignore template-data `Cannot find
   name` / Node-global noise. Keywords/globals/members are still synthesized as a fallback when
   TypeScript or a document projection is unavailable. JS strings/comments suppress suggestions;
   `<js>` inside HTML/silent comments or raw `<script>`/`<style>` is ignored.
65. The TypeScript runtime (`typescript.js` + `lib.*.d.ts`) is copied by `scripts/build.ts` into
   `dist/typescript/` next to both `@rulmarkup/lsp` and the extension's server bundle, and loaded at
   runtime from `__dirname` (not bundled into `server.js`). This keeps offline lib resolution
   working inside the VSIX and the npm tarball without shipping a `node_modules` tree.
66. The same TypeScript service also powers RMU expression contexts `{}` (attributes), `#{}` and
   `!{}` (interpolations in text and strings): each expression is appended to the virtual file
   as a parenthesized `const` fragment (or an async function statement for `for` `init`/`inc`
   code) with an offset map back to the RMU source. Completion, hover, definition and diagnostics
   are mapped to source ranges; diagnostics still ignore unknown template data/loop/mixin locals.
   Expressions inside `<each>` bodies get loop-variable declarations inferred from the iterable
   via a generic `__rmu_item` helper (`const row = __rmu_item(rows)`), and `<for>` bodies get the
   `init` declarations, so loop variables are typed (e.g. `row: string`) rather than `any`.
67. Setting `rulmarkup.typescript` (boolean, default `true`) enables/disables the TypeScript
   service for `<js>` blocks and expressions; when disabled, `<js>` falls back to the static
   keyword/global/member tables and expressions fall back to RMU scope identifiers. The server
   reads it from `workspace/configuration` (`rulmarkup`) and reacts to `didChangeConfiguration`.
68. Language configuration does not list `<`/`>` as brackets or auto-closing pairs: they are tag
   delimiters and JS comparison operators (`cond={a > b}`). Treating `>` as a bracket made
   VS Code's bracket colorizer mark `{`, `}`, `>` inside construct attributes as unexpected
   (red); `<` also auto-inserted `>` when typing comparisons. Tag auto-closing remains handled
   by the extension's dynamic `autoCloseTags` logic.
69. The TypeScript projection mirrors the RMU import graph: every resolved dependency becomes a
   virtual `.dep.js` module (masked `<js>` bodies, mixin stubs, appended ES imports/exports for
   its scope), and the entry/dependency files import those modules with ES imports. Imported and
   transitively re-exported symbols keep their inferred types instead of being `any` (e.g.
   `EMOJIES` stays an object with `fire`/`wave`/`check`, namespace imports stay typed modules).
70. Mixin completion after `<+` lists every mixin in scope (local, flat-imported, and `ns.`
   members) as snippets. Required parameters get placeholders first. Mixins without `<block>`
   slots stay self-closing (`name arg={$1} $0/>`); a mixin with a default `<block />` becomes
   paired (`name>$0</+name>`); named slots are pre-populated as
   `<block name="…">$n</block>` lines, and when a default slot also exists it gets the final
   `$0` content line before `</+name>`. Defaults/optional parameters are left for manual typing.
71. LSP analysis uses the lenient `resolveSourceSyncWithErrors` resolver: validation errors
   (missing/unknown argument, unknown mixin, duplicate block, duplicate/unknown import) are
   published as the semantic diagnostic while the resolved program is retained for completion,
   hover, definition and the TypeScript projection. This keeps mixin completion working during a
   missing-argument error and avoids cascading `rmu-js` errors such as shorthand `EMOJIES` 18004.
   The core `resolveSourceSync` used by the compiler stays fail-fast.

## Notes

- Mixin arguments keep their type: `space="4"` passes the **string** `"4"`, so
  `JSON.stringify(obj, null, space)` would use `"4"` as an indent *string*. The spec example uses
  `space={4}` for a numeric indent — that is the §4.8 string/expression distinction.
