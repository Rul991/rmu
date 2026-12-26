# Rul MarkUp for VS Code

Language support for **Rul MarkUp** (`.rmu`), an HTML-like templating language with mixins, inline JavaScript, conditionals, loops and imports.

## Features

- **Syntax highlighting** for tags, attributes, constructs, interpolations, comments and embedded JavaScript (`<js>`, `{…}`, `#{…}`, `!{…}`).
- **Snippets** for `if`, `elif`, `else`, `each`, `while`, `for`, `mixin`, `call`, `block`, `js`, `import`, `doctype`, `interp` and `raw`.
- **Emmet** mapped to HTML (`div.card>ul>li*3`).
- **Comment toggling, brackets, folding, indentation** and dynamic closing tags (`rulmarkup.autoCloseTags`; typing `/` before the inserted tag cancels it).
- **Formatting** (`Shift+Alt+F` or Format Document): indentation, attribute wrapping by line width and quote normalization.
- **Diagnostics** on save or change for parse and semantic errors, including imported files (missing imports, cycles, unknown mixins, bad arguments, duplicate blocks), plus TypeScript checks in `<js>` blocks and expressions.
- **IntelliSense**: tag and construct completion, construct attributes, mixin names with block-aware snippets (required arguments, paired calls for `<block />` mixins and pre-generated named `<block name="…">` slots, `ns.name` too), mixin parameters, import paths, scope identifiers in expressions, hover docs and MDN links, and Go to Definition for mixins, imports and identifiers through re-exports.
- **TypeScript Language Service**: type-aware completion, hover, Go to Definition and diagnostics inside `<js>` blocks and `{}` / `#{}` / `!{}` expressions. Types flow through RMU imports, and `<each>` / `<for>` loop variables are inferred from their source.

## Settings

| Setting | Default | Description |
|---|---|---|
| `rulmarkup.autoCloseTags` | `true` | Insert `</tag>` after typing `>` |
| `rulmarkup.root` | `null` | Root for `/` imports; `null` uses the nearest `rulmarkup.config.*` |
| `rulmarkup.indent` | `4` | Formatter indentation width |
| `rulmarkup.lineWidth` | `100` | Wrap opening tags longer than this |
| `rulmarkup.typescript` | `true` | Enable the TypeScript Language Service for `<js>` blocks and `{}` / `#{}` / `!{}` expressions |

Project configuration can also live in `rulmarkup.config.ts`, `.js` or `.mjs` with `root`, `format`, `indent`, `lineWidth`, `out` and `data` fields.

## Example

```rmu
<import path="./utils/mixins.rmu" />

<mixin name="badge" args="{ label, kind = 'info' }">
    <span class="badge #{kind}">#{label}</span>
</mixin>

<if cond={user.admin}>
    <+badge label="admin" kind="danger" />
</if>
<else>
    <+badge label="guest" />
</else>
```

See `docs/guide.md` in the repository for the complete syntax reference. The compiler core is published as `@rulmarkup/core`; the CLI is `@rulmarkup/cli`.

## License

MIT. See `LICENSE`.
