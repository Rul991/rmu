# Rul MarkUp language guide

Rul MarkUp (`.rmu`) is a small HTML-like templating language. It combines regular HTML syntax with interpolations, JavaScript blocks, conditionals, loops, mixins and imports. A template compiles into a render function `(data) => string`.

```rmu
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <title>#{title}</title>
</head>
<body>
    <js>
        const items = ["one", "two"]
    </js>
    <ul>
        <each of={items} as="item">
            <li>#{item}</li>
        </each>
    </ul>
</body>
</html>
```

## Comments

| Syntax | Output |
|---|---|
| `// line comment` | stripped; silent comments work at the start of a line |
| `/* block comment */` | stripped |
| `<!-- html comment -->` | emitted verbatim; no interpolation inside |

## Tags, text and void elements

Tags are plain HTML: `<div class="box">text</div>`, `<b>bold <i>x</i></b>`. HTML tag names are case-insensitive. Every tag needs a closing tag except the void elements:

`area, base, br, col, embed, hr, img, input, link, meta, param, source, track, wbr`

Void elements never take a closing tag. Self-closing syntax such as `<div />` works on any other element and renders as `<div></div>`. Declarations like `<!DOCTYPE html>` pass through unchanged.

## Interpolation

| Syntax | Escaped? |
|---|---|
| `#{expr}` | yes (`& < > " '`) |
| `!{expr}` | no (raw HTML) |

Interpolation works in text and inside quoted attribute strings:

```rmu
<p>Hello, #{user.name}!</p>
<p>!{user.bioHtml}</p>
<div class="card #{size} #{active ? "is-active" : ""}">…</div>
```

`null` and `undefined` render as an empty string. Expressions are JavaScript and can read the render `data` plus declarations from the template (SPEC.md §4.9).

## Attributes

```rmu
<div class="box" title="static">…</div>
<div data-id={user.id}>…</div>
<button disabled={isAdmin} hidden={false}>Save</button>
<div {...extraAttrs}>…</div>
```

- **Static** values are written in double quotes.
- **Expression** values `{expr}` are escaped for `"` and follow HTML boolean rules: `true` renders a bare attribute, while `false`, `null` and `undefined` omit it.
- **Bare attributes** such as `<input disabled>` behave as `true`.
- **`class`** accepts strings, numbers, arrays and objects recursively. Falsy entries are skipped, and an empty result omits the attribute.
- **Spread** `{...obj}` inserts keys in object order using the same rules. Values are converted to strings and `class` is not merged.

## `<js>` blocks

A normal `<js>` block runs JavaScript without rendering anything. Top-level declarations (`const`, `let`, `var`, `function`, `class`) become file symbols and are exported from the file.

```rmu
<js>
    const count = items.length
    function label(n) {
        return n === 1 ? "item" : "items"
    }
</js>
<p>#{count} #{label(count)}</p>
```

In the editor, `<js>` blocks and RMU expressions (`{}` attributes, `#{}` and `!{}` interpolations) use an embedded TypeScript Language Service. It provides type-aware completion (including properties of user objects and DOM/ES libraries), hover types and docs, Go to Definition for local declarations, and diagnostics for malformed JavaScript or type errors. RMU scope symbols (imports, top-level declarations, mixins) complete inside them too. References to render `data`, loop variables and mixin parameters are not flagged as unknown.

`<each>` loop variables are typed from their iterable expression. With `const rows = ["a", "b"]`, `row` is a `string` inside `#{row}`. `<for>` init variables are typed as well. Types also flow through RMU imports and re-exports: an object declared in `<js>` keeps its shape after `<import>` and through namespace imports. Turn the service off with the `rulmarkup.typescript` VS Code setting.

An **open** `<js>` block wraps markup like a Pug block:

```rmu
<ul>
<js>for (const item of items) {</js>
    <li>#{item}</li>
<js>}</js>
</ul>
```

If any template scope uses top-level `await`, the whole template compiles as async. Use `render()` or `compile()`. The synchronous variants report `async-template`.

## Conditionals

```rmu
<if cond={user.admin}>
    <p class="badge">admin</p>
</if>
<elif cond={user.role === "editor"}>
    <p class="badge">editor</p>
</elif>
<else>
    <p>guest</p>
</else>
```

`cond` is a required JavaScript expression. `<elif>` is valid only after `<if>` or `<elif>`, and `<else>` must be the last branch.

## Loops

```rmu
<while cond={i > 0}>
    <b>#{i}</b>
    <js>i--</js>
</while>

<each of={items} as="item">
    <li>#{item}</li>
</each>

<each of={items}>          <!-- default loop variable is `el` -->
    <li>#{el}</li>
</each>

<for init={let i = 0} cond={i < 10} inc={i++}>
    <span>#{i}</span>
</for>
```

All `<for>` clauses are optional, like JavaScript `for (;;)`. `<each>` requires `of`. `as` must be a valid identifier and defaults to `el`.

## Mixins and blocks

```rmu
<mixin name="json" args="obj, space = 2">
    <pre><code>#{JSON.stringify(obj, null, space)}</code></pre>
</mixin>

<mixin name="card" args="{ title, mod = '' }">
    <section class="card #{mod}">
        <h2>#{title}</h2>
        <block />
    </section>
</mixin>

<+json obj={data} space={4} />
<+card title="Hello" mod="compact">
    <p>body content goes into the default block</p>
</+card>
```

- `name` is required. `args` is a JavaScript-like parameter list that supports defaults, object destructuring and `...rest`. In the editor, completion after `<+` suggests every mixin in scope. Accepting a suggestion inserts required arguments as a snippet. Mixins that use `<block />` get a paired `<+name>…</+name>` snippet. Named blocks such as `<block name="header">` are generated automatically, and the default slot receives the final cursor placeholder.
- A call with a body (`<+name>…</+name>`) passes a block. A self-closing call (`<+name />`) passes none. A whitespace-only body counts as no block.
- `<block />` is the default slot. `<block name="header">fallback</block>` declares a named slot with fallback content. In a call body, supply named blocks as `<block name="header">…</block>`.
- Mixin scope is lexical: an imported mixin sees its own file's imports, not the caller's locals. Arguments and block contents still run with the caller's scope and data.

Note the difference between `space="4"` (the string `"4"`) and `space={4}` (the number `4`). `JSON.stringify` treats them differently.

## Imports and exports

```rmu
<import path="./utils/mixins.rmu" />
<import path="/utils/mixins.rmu" />
<import path="../utils/mixins.rmu" as="mixins" />
<import path="../utils/mixins.rmu" names="json,todo" />
<import path="./lib.rmu" reexport="false" />
```

| Form | Scope | Re-exported |
|---|---|---|
| flat (`path` only) | all exported symbols in scope | yes |
| `as="ns"` | only via `ns.*` | yes |
| `names="a,b"` | flat, listed symbols only | yes |
| `reexport="false"` | local import only | no |

- Relative paths (`./`, `../`) resolve from the current file. `/…` resolves from the `root` option set in config, CLI flags or VS Code settings.
- A file exports its top-level `<js>` declarations and every `<mixin>`.
- Flat imports are transitive: if `mixins.rmu` imports `functions.rmu`, a file that imports `mixins.rmu` sees symbols from both.
- Imports and mixin declarations must be top-level. Cycles, missing files and duplicate symbols from different files are diagnostics.

## Diagnostics

Errors are `RmuError` values with `code`, `category` (`parse`, `semantic`, `runtime` or `io`), optional `loc` (`file`, `line`, `col`) and optional `hint`. The CLI and editor render a source frame:

```text
error: Invalid expression 'a >=': Unexpected token ')'
  ──> examples/phase2/broken.rmu:2:9
   │
 2 │     <if cond={a >= }>broken</if>
   │         ^ Expected a JavaScript expression
```

Common error codes: `unclosed-tag`, `mismatched-closing-tag`, `invalid-js`, `empty-expression`, `unknown-mixin`, `import-cycle`, `import-not-found`, `unknown-export`, `duplicate-symbol`, `unknown-argument`, `missing-argument`, `duplicate-block`, `block-outside-mixin`, `async-template`, `invalid-expression`, `runtime-error`, `invalid-option`.

## API (`@rulmarkup/core`)

```ts
import {
  compile, compileSync,
  render, renderSync,
  compileFile, compileFileSync,
  generateCode, generateModule,
  formatSource, formatHtml,
  parse, tokenize,
  RmuError, isRmuError, formatRmuError,
} from "@rulmarkup/core";

const html = renderSync("<p>#{name}</p>", { name: "Ann" });
const fn = await compile("<p>#{name}</p>");
console.log(await fn({ name: "Ann" }));
```

Options:

```ts
interface CompileOptions {
  root?: string;                    // base for /-imports (default: file's dir)
  filename?: string;                // used in diagnostics and import resolution
  format?: "preserve" | "pretty";   // rendered HTML layout (default: preserve)
  indent?: number;                  // 0..16, default 4 (pretty output + fmt)
}
```

Templates are trusted code. The compiler builds functions with `new Function` and scopes them with `with (data || {})`.
