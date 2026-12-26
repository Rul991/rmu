# Rul MarkUp

Rul MarkUp (`.rmu`) is an HTML-like templating language that compiles templates into plain JavaScript functions. You keep regular HTML syntax and Emmet habits, then add mixins, imports, loops, conditionals and inline JavaScript. Compiled templates are ordinary functions with no framework runtime to ship. A CLI, a language server and a VS Code extension share the same compiler, so the terminal and editor agree about syntax, types and errors.

- **HTML-first syntax.** Tags, attributes and void elements look like HTML, and Emmet works in VS Code. Mixins, `<each>`, `<if>`, `<js>` and `<import>` extend the markup only where you need logic.
- **Plain JavaScript output.** `compile()` and `render()` return a render function. `rmu compile` writes static HTML, while `rmu compile --js` emits an ES module that imports the runtime from `@rulmarkup/core`.
- **Typed editor support.** An embedded TypeScript Language Service powers completion, hover, Go to Definition and diagnostics inside `<js>` blocks and `{}` / `#{}` / `!{}` expressions. Types flow through RMU imports, and `<each>` / `<for>` loop variables are inferred from their source.
- **Mixin-aware completion.** After `<+`, the language server suggests every mixin in scope. Accepting a suggestion inserts required arguments, turns mixins with `<block />` into paired tags, and creates named `<block name="…">` slots automatically.
- **Small core.** `@rulmarkup/core` has no npm dependencies. The published CLI is a self-contained ESM bundle for Node 20+.
- **Measured batch speed.** On Bun 1.4.5 / linux-x64, the benchmark compiled 1000 `.rmu` files in 491 ms (~2035 files/s), ran 2000 `renderSync` calls in 331 ms (~6048 ops/s), and 2000 formatter passes in 92 ms (~21 685 ops/s). Run `bun run bench` on your machine.
- **Tested across layers.** 270 Bun tests cover the lexer, parser, resolver, runtime, formatters, CLI and LSP protocol, plus TextMate grammar snapshots and a VS Code extension-host E2E suite.

```ts
import { renderSync } from "@rulmarkup/core";

renderSync("<p>Hello, #{name}!</p>", { name: "Ann" });
//=> "<p>Hello, Ann!</p>"
```

## Contents

- [Getting started](#getting-started)
- [CLI](#cli)
- [Language overview](#language-overview)
- [VS Code extension](#vs-code-extension)
- [API](#api)
- [Development](#development)
- [Project layout](#project-layout)
- [Documentation](#documentation)
- [License](#license)

## Getting started

Requirements: Bun 1.4+ for development and tests, or Node 20+ to run published packages.

### Use the core library

```bash
bun add @rulmarkup/core
# or: npm install @rulmarkup/core
```

```ts
import { compile, renderSync } from "@rulmarkup/core";

const html = renderSync("<ul><each of={items}><li>#{el}</li></each></ul>", {
  items: ["one", "two"],
});
//=> "<ul><li>one</li><li>two</li></ul>"

const render = await compile("<p>Hello, #{name}!</p>");
console.log(await render({ name: "Ann" }));
```

### Use the CLI

```bash
bunx @rulmarkup/cli render index.rmu --data data.json
npx @rulmarkup/cli compile src/ --out dist
```

### Work from a clone

```bash
bun install
bun test
bun run build
bun run rmu render examples/locales/ru/index.rmu --data examples/data.json
```

## CLI

```bash
rmu render  <file.rmu> [--data file.json] [--format pretty] [--indent 2]
rmu compile <paths...> [--out dist] [--data file.json] [--js] [--format pretty]
rmu check   <paths...>
rmu fmt     <paths...> [--check] [--line-width 100]
```

- `compile` writes HTML by default. `--js` emits an ES module that default-exports a render function and imports `runtime` from `@rulmarkup/core`. Output paths keep their position relative to the current directory inside `--out`.
- `rulmarkup.config.ts`, `.mjs` or `.js` is read from the input file's directory upward. It can set `root`, `format`, `indent`, `lineWidth`, `out` and `data`; command-line flags override it.
- Directories are walked recursively for `.rmu` files. Files are processed with a bounded promise pool (`--concurrency`, default: CPU count).
- Exit codes: `0` success, `1` diagnostics, `2` I/O or usage.
- Errors show the source line and a caret, including errors inside imported files.

`bun run build` produces a self-contained ESM CLI bundle with a `#!/usr/bin/env node` shebang and executable permissions. A `.ts` config needs Bun or Node with type stripping; use `rulmarkup.config.js` on plain Node. Run `cd packages/cli && bun link` if you want a bare `rmu` command locally.

## Language overview

```rmu
<mixin name="badge" args="label, kind = 'info'">
    <span class="badge #{kind}">#{label}</span>
</mixin>

<if cond={user.admin}>
    <+badge label="admin" kind="danger" />
</if>
<else>
    <+badge label={user.name} />
</else>

<ul>
    <each of={items} as="item">
        <li>#{item}</li>
    </each>
</ul>
```

- **Interpolation:** `#{expr}` escapes HTML; `!{expr}` inserts raw HTML. Both work in text and quoted attribute strings.
- **Attributes:** static strings, `{expr}` expressions, mixed strings, `{...spread}`, boolean attributes and recursive `class` arrays/objects.
- **Control flow:** `<if>` / `<elif>` / `<else>`, `<each of={…} as="…">`, `<while cond={…}>`, `<for init={…} cond={…} inc={…}>`.
- **JavaScript:** `<js>…</js>` blocks, including open blocks that wrap markup. Top-level declarations are exported from the file. Templates that use top-level `await` compile as async.
- **Mixins and blocks:** arguments with defaults, destructuring and `...rest`; default `<block />` and named `<block name="header">` slots with fallback content.
- **Imports:** relative and `/` root paths; flat imports re-export transitively, plus `as="ns"` and `names="a,b"`.

The complete syntax, option tables and error codes are in [docs/guide.md](docs/guide.md).

## VS Code extension

Install the extension from the Marketplace after release:

```bash
code --install-extension rul991.rulmarkup
```

Or run it from this repository:

```bash
bun install
bun run build
code --extensionDevelopmentPath="$PWD/packages/vscode" --new-window examples/locales/ru/index.rmu
```

You can also open `packages/vscode` in VS Code and press **F5** to launch an Extension Development Host.

Features:

- TextMate highlighting for tags, attributes, constructs, comments and embedded JavaScript, plus snippets, Emmet, comment toggling, folding and dynamic closing tags (`rulmarkup.autoCloseTags`).
- Formatting (`Shift+Alt+F`) that reflows long opening tags and normalizes quotes and indentation.
- Live parse, semantic and TypeScript diagnostics, including errors in imported files.
- Completion for tags, constructs, attributes, mixin names, parameters, import paths, expressions and JavaScript. Mixin completions insert required arguments and block scaffolds.
- Hover documentation for constructs, attributes, mixins, HTML tags (MDN links), bindings and JS types.
- Go to Definition for mixins, imports, re-exported identifiers and local JS declarations.

Settings:

| Setting | Default | Description |
|---|---|---|
| `rulmarkup.autoCloseTags` | `true` | Insert `</tag>` after typing `>` |
| `rulmarkup.root` | `null` | Root for `/` imports; `null` uses the nearest `rulmarkup.config.*` |
| `rulmarkup.indent` | `4` | Formatter indentation width |
| `rulmarkup.lineWidth` | `100` | Wrap opening tags longer than this |
| `rulmarkup.typescript` | `true` | Enable the bundled TypeScript Language Service for `<js>` blocks and `{}` / `#{}` / `!{}` expressions |

## API

`@rulmarkup/core` exports the compiler pipeline and formatters:

```ts
import {
  compile, compileSync,
  render, renderSync,
  compileFile, compileFileSync,
  parse, tokenize,
  generate, generateCode, generateModule,
  formatSource, formatHtml,
  RmuError, isRmuError, formatRmuError,
} from "@rulmarkup/core";
```

`CompileOptions` accepts `root`, `filename`, `format` (`"preserve"` or `"pretty"`) and `indent` (0 to 16, default 4). Templates are trusted code: the compiler builds functions with `new Function` and evaluates expressions with `with (data || {})`.

## Development

```bash
bun install
bun test                    # unit and protocol tests
bun check                   # Bun 1.4+ type check
bun run build               # packages/<name>/dist and extension bundles
bun run scripts/build.ts --check
bun run test:grammar        # TextMate token snapshots
bun run test:e2e            # VS Code extension-host suite
bun run bench               # render, format and 1000-file CLI compile
bun run pack                # release/ tarballs and VSIX
```

`bun run test:e2e` downloads stable VS Code into `.vscode-test/` unless `VSCODE_EXECUTABLE_PATH` points to an existing desktop executable. Set `VSCODE_VERSION` to pin a version. Development details and CI setup are in [docs/development.md](docs/development.md).

## Project layout

```text
packages/core/    @rulmarkup/core        — lexer, parser, resolver, codegen, runtime, formatters
packages/cli/     @rulmarkup/cli         — rmu compile, render, check and fmt
packages/lsp/     @rulmarkup/lsp         — language server and TypeScript integration
packages/vscode/  rulmarkup-vscode — grammar, snippets, config, auto-close, LSP client
scripts/          build.ts, bench.ts, pack.ts, play.ts, smoke.ts
examples/         locales/ and phase2/ demos
docs/             guide, architecture, development, performance, publishing, decisions, SPEC
```

## Documentation

- [Language guide](docs/guide.md)
- [Architecture](docs/architecture.md)
- [Development guide](docs/development.md)
- [Performance notes](docs/performance.md)
- [Publishing checklist](docs/publishing.md)
- [Implementation decisions](docs/decisions.md)
- [Original specification](docs/SPEC.md)
- [Changelog](CHANGELOG.md)

## License

MIT. See [LICENSE](LICENSE).
