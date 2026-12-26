# @rulmarkup/core

Compiler core for **Rul MarkUp** (`.rmu`), an HTML-like templating language with mixins, inline JavaScript, conditionals, loops and imports.

```bash
bun add @rulmarkup/core
# or: npm install @rulmarkup/core
```

```ts
import { compile, renderSync } from "@rulmarkup/core";

const html = renderSync("<p>Hello, #{name}!</p>", { name: "Ann" });
//=> "<p>Hello, Ann!</p>"

const render = await compile("<ul><each of={items}><li>#{el}</li></each></ul>");
console.log(await render({ items: [1, 2] }));
//=> "<ul><li>1</li><li>2</li></ul>"
```

Main exports: `compile`, `compileSync`, `render`, `renderSync`, `compileFile`, `compileFileSync`, `parse`, `tokenize`, `resolveSourceSync`, `resolveSourceSyncWithErrors`, `generate`, `generateCode`, `generateModule`, `formatSource`, `formatHtml`, `runtime`, `RmuError`, `isRmuError`, `formatRmuError`, `collectDeclarations`.

Options: `root`, `filename`, `format` (`preserve` or `pretty`), and `indent` (0 to 16, default 4). Templates are trusted code: the compiler creates functions with `new Function`.

The package has no dependencies. See the repository [language guide](../../docs/guide.md) and [architecture](../../docs/architecture.md) for the full syntax, API and pipeline.
