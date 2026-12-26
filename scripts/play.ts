#!/usr/bin/env bun
/**
 * Manual inspection tool — render a template or dump its internals.
 *
 *   bun run play examples/phase2/demo.rmu --data examples/phase2/data.json
 *   bun run play examples/locales/ru/index.rmu --root examples/locales --data examples/data.json
 *   bun run play file.rmu --js | --ast | --tokens
 *   bun run play --code '<b>#{x}</b>' --data '{"x":1}'
 *   bun run play file.rmu --out out.html
 *
 * Exit codes: 0 ok, 1 diagnostics, 2 I/O / usage.
 */
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { formatRmuError, generateCode, isRmuError, parse, render, tokenize } from "@rulmarkup/core";

const USAGE = `rmu play — inspect a template

  bun run play <file.rmu> [--data <file.json|'{...}'>] [--root <dir>] [--out <file>]
  bun run play --code '<div>#{x}</div>' [--data '{"x":1}']
  modes: --js | --ast | --tokens   (default: render HTML)`;

type Mode = "html" | "js" | "ast" | "tokens";

const args = process.argv.slice(2);
let input: string | null = null;
let inline: string | null = null;
let dataArg: string | null = null;
let rootArg: string | null = null;
let out: string | null = null;
let mode: Mode = "html";

for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === "--data") {
    dataArg = args[++i] ?? null;
    continue;
  }
  if (arg === "--code") {
    inline = args[++i] ?? null;
    continue;
  }
  if (arg === "--root") {
    rootArg = args[++i] ?? null;
    continue;
  }
  if (arg === "--out") {
    out = args[++i] ?? null;
    continue;
  }
  if (arg === "--js" || arg === "--ast" || arg === "--tokens") {
    mode = arg.slice(2) as Mode;
    continue;
  }
  if (arg === "--help" || arg === "-h") {
    console.log(USAGE);
    process.exit(0);
  }
  if (arg.startsWith("--")) {
    console.error(`unknown flag '${arg}'\n\n${USAGE}`);
    process.exit(2);
  }
  input = arg;
}

if (inline === null && input === null) {
  console.error(USAGE);
  process.exit(2);
}

const filename = input === null ? "<anonymous>" : resolve(input);
const opts = rootArg === null ? { filename } : { filename, root: resolve(rootArg) };
let source = "";

try {
  source = inline !== null ? inline : await Bun.file(input ?? "").text();
  let data: object | undefined;
  if (dataArg !== null) {
    const raw = dataArg.trim().startsWith("{") ? dataArg : await Bun.file(dataArg).text();
    data = JSON.parse(raw) as object;
  }

  let output: string;
  if (mode === "tokens") output = JSON.stringify(tokenize(source, { filename }), null, 2);
  else if (mode === "ast") output = JSON.stringify(parse(source, { filename }), null, 2);
  else if (mode === "js") output = generateCode(source, opts);
  else output = await render(source, data, opts);

  if (out !== null) {
    await writeFile(out, output, "utf8");
    console.error(`written ${out} (${output.length} bytes)`);
  } else {
    console.log(output);
  }
} catch (error) {
  if (isRmuError(error)) {
    console.error(formatRmuError(error, source));
    process.exit(1);
  }
  console.error(error instanceof Error ? error.message : error);
  process.exit(2);
}
