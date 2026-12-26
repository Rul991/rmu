# @rulmarkup/cli

Command-line compiler for **Rul MarkUp** (`.rmu`). The published bundle is self-contained and runs on Node 20+ or Bun.

```bash
# with bunx or npx, or after `bun link` as `rmu`
bunx @rulmarkup/cli render index.rmu --data data.json
bunx @rulmarkup/cli compile index.rmu --out dist
bunx @rulmarkup/cli compile src/ --out dist --format pretty
bunx @rulmarkup/cli compile index.rmu --js          # ES module using @rulmarkup/core runtime
bunx @rulmarkup/cli check src/
bunx @rulmarkup/cli fmt src/ --check
```

Flags:

- `--root <dir>`: base for `/` imports. Defaults to config or the file's directory.
- `--data <file.json>`: data for `render` and `compile`.
- `--out <dir>`: output directory for `compile`. Defaults to `dist`.
- `--format preserve|pretty`: output format. Defaults to `preserve`.
- `--indent <n>`: indentation for `pretty` and `fmt`. Defaults to 4.
- `--line-width <n>`: tag wrapping width for `fmt`. Defaults to 100.
- `--js`: emit an ES module exporting the render function.
- `--concurrency <n>`: number of files processed in parallel. Defaults to the CPU count.
- `--check`: in `fmt`, exit 1 when files are not formatted.

Configuration is read from `rulmarkup.config.ts`, `.js` or `.mjs` upward from the input file. Supported fields are `root`, `format`, `indent`, `lineWidth`, `out` and `data`; flags override the file. Exit codes: `0` success, `1` diagnostics, `2` I/O or usage.

See the repository README and [language guide](../../docs/guide.md).
