# Rul MarkUp (.rmu): Specification

**Version:** 1.0.0

**Status:** implemented in the 1.0.0 release. See [`decisions.md`](./decisions.md) for implementation choices beyond this original draft.

**Runtime:** Bun (primary), Node ≥ 20 (secondary)

**Monorepo:** Bun workspaces

## 1. Overview

**Rul MarkUp (.rmu)** is an HTML-like templating language with Pug-like features: mixins, inline JavaScript, conditionals, loops, imports and interpolation. It keeps regular HTML syntax, compiles templates into JavaScript functions, and renders static HTML through a CLI or a VS Code extension.

### 1.1 Goals (v1)

- Keep syntax close to HTML so Emmet and HTML highlighting work out of the box in the IDE.
- Compile templates into JavaScript functions: `(data) => string`.
- Render statically with `render(source, data) => Promise<string>`.
- Support mixins, blocks (`<block>`), arbitrary JavaScript, conditionals, loops and imports.
- Report errors with line and column positions.
- Ship a VS Code extension with highlighting, snippets, Emmet, formatting and an LSP for diagnostics, completion, hover and Go to Definition.
- Cover critical paths with tests on Bun.

### 1.2 Non-goals (v1)

- Pug shorthand (`.foo` → `<div class="foo">`, `#bar` → `<div id="bar">`). Emmet handles this in the IDE.
- Dynamic tag names (`<#{tag}>`), which break static analysis.
- An SSR framework, streaming or partial hydration.
- Source maps, which are planned for v2.

---

## 2. Terminology

| Term | Meaning |
|---|---|
| **RMU** | Rul MarkUp, `.rmu` file extension |
| **Tag** | Element `<tag>...</tag>` |
| **Void element** | HTML element with no content (`<img>`, `<br>`, ...) |
| **Text node** | Text outside of tags |
| **Mixin** | Reusable template fragment with arguments and a slot |
| **Block / slot** | `<block />` inside a mixin: a placeholder for passed content |
| **Root** | Base directory for imports starting with `/` |
| **Flat import** | `<import path="…"/>`: symbols enter the current scope and are re-exported |
| **Namespace import** | `<import path="…" as="ns"/>`: reachable only through `ns.*`, not re-exported |

---

## 3. File format

- Extension: **`.rmu`**.
- Encoding: UTF-8.
- EOL: LF or CRLF. Both are accepted; the formatter normalizes to LF.
- MIME type for future use: `text/rulmarkup`.

---

## 4. Syntax

### 4.1 Comments

```rmu
// single-line comment (silent, stripped)
/* multi-line
   comment (silent) */
<!-- HTML comment (emitted into the output) -->
```

| Syntax | In HTML output? |
|---|---|
| `// ...` | no |
| `/* ... */` | no |
| `<!-- ... -->` | **yes**, as-is |

Inside `<!-- ... -->`, `#{}` / `!{}` interpolation is **not** performed
(this is a literal comment).

### 4.2 Tags, text, void elements

```rmu
<div class="box">text</div>
<img src="a.png" alt="a">     <!-- void, auto-self-close -->
<br>
<input type="text" name="q">

plain text without a tag

<b>bold <i>italic inside</i></b>
```

**Void elements** (auto self-close, paired closing tag is forbidden):
`area, base, br, col, embed, hr, img, input, link, meta, param, source,
track, wbr`.

A closing tag is required for all other tags. Mismatch → diagnostic at
the parsing stage.

**DOCTYPE and other `<!...>`** — pass through as literal:
```rmu
<!DOCTYPE html>
```

### 4.3 Interpolation

| Syntax | Escape HTML? |
|---|---|
| `#{expr}` | **yes** (escapes `<`, `>`, `&`, `"`, `'`) |
| `!{expr}` | **no** (raw) |

Works in text nodes and in string attributes:

```rmu
<p>Hello, #{user.name}!</p>
<p>Hello, !{user.bioHtml}!</p>
<div class="card #{size} #{active ? 'is-active' : ''}">…</div>
```

`expr` — any JS expression. The evaluation context is the current
template scope (see §4.9).

### 4.4 Attributes

**Static string:**
```rmu
<div class="box">
```

**Dynamic — curly braces (JS expression):**
```rmu
<if cond={a >= 10}>…</if>
<each of={arr} as="v">…</each>
<div data-id={user.id}>
```

**Mixed — interpolation inside a string:**
```rmu
<div class="box #{extra}">
```

**Class array / object:**
```rmu
<div class={["card", isActive && "is-active", { "is-big": big }]}>
```
- `false` / `null` / `undefined` / `""` — skipped.
- Numbers / strings — joined with a space.

**Boolean attributes** (standard HTML semantics):

| Value | Result |
|---|---|
| `{true}` | attribute without a value: `<button disabled>` |
| `{false}` | attribute omitted |
| `{null}` / `{undefined}` | attribute omitted |
| `"str"` / `{42}` / `{obj}` | `attr="stringified"` |

**Spread:**
```rmu
<div {...attrs}>
```
`attrs` — a `Record<string, unknown>` object; keys are applied per the
rules above (booleans, classes — as regular strings, not merged).

**Attribute order** in the output is preserved.

### 4.5 `<js>` blocks

Arbitrary JS inside the template. Can be a full block or an "open"
(Pug-style) block for wrapping:

```rmu
<js>
    const a = 10
    let text = ""
</js>

<js>for (const v of arr) {</js>
    <li>#{v}</li>
<js>}</js>
```

The contents of `<js>` are compiled as-is, without HTML escaping.
Top-level declarations are **implicitly exported** (see §4.9).

### 4.6 Conditionals

```rmu
<if cond={a >= 10}>
    …
</if>
<elif cond={a > 5}>
    …
</elif>
<else>
    …
</else>
```

- `cond` — a required expression attribute.
- `<elif>` is allowed only after `<if>` / another `<elif>`.
- `<else>` — only last in the chain.
- A standalone `<if>` without `elif`/`else` is valid.

### 4.7 Loops

**`<while>`:**
```rmu
<while cond={i != 0}>
    …
</while>
```

**`<each>` (for-of):**
```rmu
<each of={arr} as="v">          // variable v
    <li>#{v}</li>
</each>

<each of={arr}>                 // default name el
    <li>#{el}</li>
</each>
```
- `as` — optional, defaults to `el`.
- The variable name must be a valid JS identifier.

**`<for>`:**
```rmu
<for init={let i = 0} cond={i < 10} inc={i++}>
    …
</for>
```
All three attributes are optional (like JS `for(;;)`). `init` and `inc`
are JS code strings; `cond` is an expression.

### 4.8 Mixins and blocks

**Declaration:**
```rmu
<mixin name="json" args="obj, space = 2">
    <pre><code tg-language="json">#{JSON.stringify(obj, null, space)}</code></pre>
</mixin>

<mixin name="todo">
    TODO
</mixin>

<mixin name="heading">
    <h1><block /></h1>
</mixin>
```

- `name` — required identifier.
- `args` — optional string with a parameter list (JS-like syntax:
  identifiers, defaults, destructuring).
- `<block />` — a slot for passed content (see below).
- `<block name="header">…</block>` — a named slot with fallback content.

**Call:**
```rmu
<+json obj={obj} />
<+json obj={obj} space="4" />
<+todo />
<+heading>
    this will be wrapped in h1
</+heading>
```

- `<+name ... />` — a call without a block.
- `<+name ...>…</+name>` — a call with a block (available in `<block />`).
- Arguments: a string (`"4"`) or an expression (`{obj}`).
- Unknown mixin name — diagnostic.

**Fallback and named blocks:**
```rmu
<mixin name="layout">
    <header><block name="header">default header</block></header>
    <main><block /></main>
</mixin>

<+layout>
    <block name="header">My header</block>
    main content
</+layout>
```

`<block />` without `name` is the default (unnamed) slot. Named blocks
are passed as `<block name="…">…</block>` in the call body.

### 4.9 Imports, exports, scoping

**Syntax:**
```rmu
<import path="../utils/mixins.rmu" />
<import path="/utils/mixins.rmu" />          // root-relative
<import path="../utils/mixins.rmu" as="mixins" />
<import path="../utils/mixins.rmu" names="json,todo" />
```

**Semantics:**

| Form | Scope | Re-export |
|---|---|---|
| `<import path="…"/>` | flat: all symbols in the current scope | **yes** |
| `<import path="…" as="ns"/>` | namespace: only via `ns.*` | no |
| `<import path="…" names="a,b"/>` | flat, only the listed symbols | **yes** |

**Re-export (transitivity):** with a flat import, symbols from file A
are available in the current file **and** are re-exported further. Example:

```
mixins.rmu  imports→  functions.rmu  imports→  emojies.rmu (const EMOJIES)
index.rmu   imports→  mixins.rmu     (flat)
```
In `index.rmu`, `EMOJIES` is directly available.

**Paths:**
- Relative (`./`, `../`) — from the current file.
- Absolute (`/...`) — from `root` (see §7 API, `root` option).

**What is exported from a file:**
- All top-level `<js>` declarations (`const`, `let`, `function`, `class`).
- All `<mixin>`.
- There is no explicit `export` in v1.

**Ordering:** imports must be at top level, but may appear anywhere in
the file; the compiler processes them before code generation
(lexical hoisting, like ESM).

**Cyclic imports:** a compilation error indicating the cycle.

---

## 5. Compilation pipeline

```
Source (.rmu)
   │
   ▼
[1] Lexer → tokens (tag-open, attr, text, interp, js-block, comment, …)
   │
   ▼
[2] Parser → AST (Program, TagNode, TextNode, MixinDef, IfChain, Loop, Import, JsBlock, …)
   │
   ▼
[3] Resolver → AST with resolved imports, cycle checks, scopes
   │
   ▼
[4] Codegen → JS module exporting a function `render(ctx): Promise<string>`
   │
   ▼
[5] Runtime → executes the function, serializes the output to a string
```

### 5.1 AST (draft types)

```ts
type Node =
  | TagNode          // <div a="1">…</div>
  | VoidTagNode      // <img>
  | TextNode         // plain text with interpolations
  | CommentNode      // <!-- --> (output)
  | DoctypeNode      // <!DOCTYPE …>
  | JsBlockNode      // <js>…</js>
  | IfNode           // <if>+<elif>*+<else>?
  | WhileNode
  | EachNode
  | ForNode
  | MixinDefNode
  | MixinCallNode    // <+name …>
  | BlockNode        // <block /> / <block name="…">
  | ImportNode
  | ProgramNode

interface TagNode {
  kind: "tag"
  name: string
  attrs: Attr[]
  children: Node[]
  loc: SourceLoc
}
type Attr =
  | { kind: "static"; name: string; value: string }
  | { kind: "expr";   name: string; expr: string }      // attr={expr}
  | { kind: "interp"; name: string; parts: InterpPart[] } // attr="a #{x}"
  | { kind: "spread"; expr: string }                     // {...obj}

interface SourceLoc { file: string; line: number; col: number }
```

### 5.2 Diagnostics

Format:
```
error: <message>
  ──> locales/ru/index.rmu:12:5
   │
12 │     <if cond={a >= }
   │                   ^ expected an expression
```

Categories:
- **Parse errors:** unclosed tag, mismatched closing tag, malformed attribute, invalid interpolation.
- **Semantic errors:** unknown mixin, import cycle, missing import file, duplicate mixin `name` in the same file.
- **Runtime errors:** exceptions in `<js>` code and expressions. They are bound to `loc` where possible; source maps are a v2 item.

---

## 6. Options

```ts
interface CompileOptions {
  /** Base folder for imports starting with "/". Defaults to dirname(source). */
  root?: string
  /** File name (for diagnostics). */
  filename?: string
  /** Output mode. "preserve" — as-is (default), "pretty" — with indentation. */
  format?: "preserve" | "pretty"
}
```

---

## 7. API (@rulmarkup/core)

```ts
// compile into a function
export function compile(source: string, opts?: CompileOptions): Promise<RenderFn>
export function compileSync(source: string, opts?: CompileOptions): RenderFn

// one-shot render
export function render(source: string, data?: object, opts?: CompileOptions): Promise<string>
export function renderSync(source: string, data?: object, opts?: CompileOptions): string

// compile a file with import resolution
export function compileFile(path: string, opts?: CompileOptions): Promise<RenderFn>
export function compileFileSync(path: string, opts?: CompileOptions): RenderFn

type RenderFn = (data?: object) => string
```

**Behavior:**
- `data` is an object whose keys are available as top-level variables in expressions: `data.a` becomes `a`.
- Variables declared in `<js>` take precedence over `data`.

**Errors:** `RmuError` with fields `code`, `message`, `loc?: SourceLoc`.

---

## 8. CLI (@rulmarkup/cli)

```bash
rmu compile <input.rmu> --out <dir>        # static HTML
rmu render  <input.rmu> --data data.json   # render with data to stdout
rmu check   <input.rmu>                    # diagnostics only, exit 1 on errors
rmu fmt     <input.rmu>                    # format in-place
rmu fmt     --check <input.rmu>            # check formatting
```

**Flags:**
- `--root <dir>`: root for absolute imports (see §6).
- `--data <file.json>`: data for `render` and `compile`.
- `--format preserve|pretty`: output format.

**Exit codes:**
- `0`: success.
- `1`: compilation or diagnostic errors.
- `2`: I/O errors, such as a missing file.

**Performance:** `rmu compile` runs files in a bounded promise pool. The 1.0.0 benchmark compiles 1000 files in about half a second; see [`performance.md`](./performance.md).

---

## 9. VS Code extension (`rulmarkup-vscode`)

### 9.1 Features

| Feature | How it's implemented |
|---|---|
| Syntax highlighting | TextMate grammar (`syntaxes/rmu.tmLanguage.json`) |
| Snippets | `snippets/rmu.json` (see §9.2) |
| Emmet | `emmet` contributions for the `rmu` language |
| Language config | brackets, auto-closing, comments |
| Diagnostics | LSP server (inside `@rulmarkup/lsp`), including TypeScript inside `<js>` blocks and expressions |
| Completion | LSP: tags, attributes, mixins with argument/block snippets, expressions and JavaScript |
| Hover | LSP: docs for tags, attributes, mixins and bindings, plus TypeScript types |
| Goto-definition | LSP: mixins, imports, re-exported identifiers and local JS declarations |
| Formatting | LSP: `textDocument/formatting` via `@rulmarkup/core` |
| Rename | (v2) |
| Symbol outline | (v2) |

### 9.2 Snippets (minimum)

- `if`, `elif`, `else`
- `each`, `while`, `for`
- `mixin`, `call` (`<+name />`), `block`
- `js`, `import`
- `doctype` (`<!DOCTYPE html>`)
- `interp` (`#{}`), `raw` (`!{}`)

### 9.3 TextMate grammar — key rules

- Tags: `<tag`, `</tag>`, `/>`
- Attributes: name, `=`, value `"..."`, `{...}`
- Interpolation in text and strings: `#{}`, `!{}`
- Constructs: `<if>`, `<elif>`, `<else>`, `<each>`, `<while>`, `<for>`,
  `<mixin>`, `<+...>`, `<block>`, `<js>`, `<import>`
- Comments: `//`, `/* */`, `<!-- -->`
- Inline JS in `{...}` and `<js>` — inject the `source.js` scope where
  possible (for highlighting inside expressions)

### 9.4 Language configuration

- Comments: line `//` and block `/* */`. `<!-- -->` is a separate grammar rule; VS Code's toggle comment uses `//`.
- Brackets: `{`/`}`, `(`/`)`, `[`/`]`. Angle brackets are tag delimiters and JS comparison operators, so they stay out of bracket pairs to avoid false bracket colorization.
- Auto-closing pairs: dynamic `<tag>` → `</tag>`, plus `{`→`}`, `(`→`)` and quotes.
- Surrounding pairs: `<` and `>` around a selection, plus the usual brackets and quotes.
- Folding: by `<js>`, `/* */` and constructs such as `<if>`, `<each>` and `<mixin>`.

### 9.5 LSP (`@rulmarkup/lsp`)

**Transport:** stdio, or `--node-ipc` from VS Code. The implementation uses `vscode-languageserver` and has no dependency on the `vscode` API.

**Capabilities (v1):**
- `textDocument/publishDiagnostics`: parse errors immediately; semantic analysis debounced. Diagnostics for imported files publish under their own URI. TypeScript diagnostics inside `<js>` blocks and expressions are included.
- `textDocument/completion`: tags, attributes, mixin names with required-argument and block snippets, mixin parameters, import paths, expressions, and TypeScript-backed JavaScript completion in `<js>` and `{}` / `#{}` / `!{}`.
- `textDocument/hover`: tag, attribute, construct, mixin, binding and TypeScript type information.
- `textDocument/definition`: from `<+mixin>` to its declaration, from `<import path="...">` to the file, and from identifiers to their declarations, including local JS declarations inside `<js>` and expressions.
- `textDocument/formatting`: whole-document formatting through `@rulmarkup/core`.
- `workspace/didChangeWatchedFiles`: recompute diagnostics when imported files change.

**Project config:** the LSP reads `root` from `rulmarkup.config.*` if present. The `rulmarkup.root` setting takes precedence. The TypeScript service can be disabled with `rulmarkup.typescript`.

---

## 10. Testing

### 10.1 Levels

| Level | Tool | What it covers |
|---|---|---|
| Lexer | `bun test` | tokens, edge cases (quotes, escaping) |
| Parser | `bun test` | AST snapshots (`.snap`), parse errors |
| Resolver | `bun test` | imports, re-export, cycles, scopes |
| Codegen + Runtime | `bun test` | end-to-end: source → HTML, feature matrix |
| CLI | `bun test` + `Bun.spawn` | exit codes, stdout/stderr, `--data`, `--root` |
| Grammar | `vscode-tmgrammar-test` | highlighting (token snapshot tests) |
| Extension (LSP) | `@vscode/test-electron` | diagnostics, completion, goto-def |

### 10.2 Mandatory end-to-end scenarios (core)

- [x] Text and nested tags, void elements
- [x] `#{}` escape, `!{}` raw
- [x] Attributes: static / expr / mixed / class-array / boolean / spread
- [x] `<js>` full and "open"
- [x] `<if>` / `<elif>` / `<else>`, including without `elif`
- [x] `<while>`, `<each>` (with and without `as`), `<for>`
- [x] `<mixin>` with args (defaults), without args, with `<block />`, with named block and fallback
- [x] `<import>` flat (transitive re-export), `as`, `names`, root-relative
- [x] Errors: unclosed tag, mismatch, unknown mixin, import cycle
- [x] Async: `await` in `<js>` → `render` returns a Promise
- [x] `format: "preserve"` (default) vs `"pretty"`

### 10.3 Commands

```bash
bun test                           # all Bun tests (core, cli, lsp, vscode)
bun test packages/core             # core only
bun check                          # built-in Bun type check across all packages
bun run build                      # build all packages
bun run scripts/build.ts --check   # bundle check without artifacts
bun run test:grammar               # TextMate grammar snapshots
bun run test:e2e                   # VS Code extension-host suite
```

> The choice of code formatter (Biome vs dprint vs prettier) is to be
> finalized in phase 1. Default: **Biome** (faster, single binary, covers
> fmt + lint).

---

## 11. Monorepo layout

```
rulmarkup/
├── package.json                  # workspaces: ["packages/*"]
├── bunfig.toml
├── biome.json
├── tsconfig.base.json
├── packages/
│   ├── core/                     # @rulmarkup/core
│   │   ├── src/
│   │   │   ├── lexer.ts
│   │   │   ├── parser.ts
│   │   │   ├── ast.ts
│   │   │   ├── resolver.ts
│   │   │   ├── codegen.ts
│   │   │   ├── runtime.ts
│   │   │   ├── errors.ts
│   │   │   ├── options.ts
│   │   │   └── index.ts
│   │   └── test/
│   │       ├── lexer.test.ts
│   │       ├── parser.test.ts
│   │       ├── resolver.test.ts
│   │       ├── render.test.ts
│   │       └── fixtures/
│   ├── cli/                      # @rulmarkup/cli
│   │   ├── src/
│   │   │   ├── index.ts
│   │   │   ├── commands/{compile,render,check,fmt}.ts
│   │   └── test/
│   ├── lsp/                      # @rulmarkup/lsp
│   │   ├── src/server.ts
│   │   └── test/
│   └── vscode/                   # rulmarkup-vscode
│       ├── package.json
│       ├── syntaxes/rmu.tmLanguage.json
│       ├── snippets/rmu.json
│       ├── language-configuration.json
│       └── src/extension.ts
└── examples/
    ├── locales/
    │   ├── utils/mixins.rmu
    │   └── ru/index.rmu
    └── rulmarkup.config.ts
```

### 11.1 Package names

- `@rulmarkup/core`: compiler, parser, runtime and API.
- `@rulmarkup/cli`: CLI binary `rmu`.
- `@rulmarkup/lsp`: LSP server with no dependency on `vscode`.
- `rulmarkup-vscode`: VS Code extension that uses the bundled LSP and compiler.

---

## 12. Milestones

Each phase ends with a green `bun test` run and a **user review**. The
next phase does not begin without a "go-ahead".

### Phase 1 — Core: lexer + parser + AST

- [x] AST types (§5.1).
- [x] Lexer: all tokens, including nested `{}` and strings in attributes.
- [x] Parser: all constructs from §4.
- [x] Parse diagnostics with line/col.
- [x] AST snapshots and error tests.
- [x] `bun test` green.
- **Review:** inspect AST snapshots for the example from the spec.

### Phase 2 — Codegen + Runtime

- [x] Generation of the JS function.
- [x] Runtime: escape, attributes (all forms), interpolation.
- [x] `compile` / `compileSync` / `render` / `renderSync`.
- [x] Sync vs async (static analysis of `await`).
- [x] End-to-end tests source→HTML.
- **Review:** render the example from the spec.

### Phase 3 — Resolver: imports, mixins, scopes

- [x] Path resolution (relative + root).
- [x] Flat / `as` / `names`; transitive re-export.
- [x] Cycle detection.
- [x] Mixins: args (defaults, destructuring), `<block />`, named blocks, fallback.
- [x] Resolver tests + integration.
- **Review:** the `locales/{utils,ru}` example from the spec.

### Phase 4 — CLI

- [x] `rmu compile`, `render`, `check`, `fmt` + flags.
- [x] Exit codes, pretty output, `--data`.
- [x] Formatter (`format: "pretty"`).
- [x] CLI tests via `Bun.spawn`.
- **Review:** run `rmu compile examples/locales/ru/index.rmu`.

### Phase 5 — VS Code: grammar + snippets + language config

- [x] TextMate grammar + `language-configuration.json`.
- [x] Snippets (§9.2).
- [x] Emmet contribution.
- [x] Grammar tests (`vscode-tmgrammar-test`).
- **Review:** open a `.rmu` in VS Code — highlighting, Emmet, snippets.

### Phase 6 — VS Code: formatter

- [x] LSP: `textDocument/formatting`.
- [x] "pretty" format for `.rmu` (indentation, line breaks).
- **Review:** `Shift+Alt+F` in the editor.

### Phase 7 — VS Code: LSP (diagnostics, completion, hover, goto-def)

- [x] Server on `vscode-languageserver`.
- [x] Diagnostics (parse + semantic) on the fly.
- [x] Completion: tags, attributes, `<+mixin>`, constructs.
- [x] Hover: tag/attribute/mixin.
- [x] Definition: mixin, import, identifier.
- [x] `didChangeWatchedFiles` → recompute.
- [x] Integration tests with `@vscode/test-electron`.
- **Review:** check IntelliSense in the editor.

### Phase 8 — Polish and release

- [x] Documentation (`docs/`), README with examples.
- [x] Error messages: improved formatting (§5.2).
- [x] Perf run, profiling.
- [ ] Publishing: npm `@rulmarkup/*`, VS Code Marketplace `rulmarkup-vscode` (artifacts and workflow are ready; credentials needed).
- **Review:** final run + install from the marketplace.

---

## 13. Open questions (v2+)

- Source maps for runtime errors.
- Extended `rulmarkup.config.ts` options for paths, aliases and plugins.
- Rename and symbol outline in the LSP.
- Plugins and hooks at the code generation stage.
- Streaming rendering.