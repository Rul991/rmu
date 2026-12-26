#!/usr/bin/env node
/**
 * @rulmarkup/cli — SPEC.md §8.
 *
 * Runs on Bun and on Node ≥ 20 (published as a self-contained ESM bundle, so
 * `bunx @rulmarkup/cli …` / `npx @rulmarkup/cli …` work without extra dependencies).
 *
 * Exit codes: 0 success, 1 compilation/diagnostic errors, 2 I/O or usage.
 */
import { dirname, resolve } from "node:path";
import { formatRmuError, isRmuError } from "@rulmarkup/core";
import { parseArgs } from "./args";
import { checkCommand } from "./commands/check";
import { compileCommand } from "./commands/compile";
import { fmtCommand } from "./commands/fmt";
import { renderCommand } from "./commands/render";
import { loadConfig } from "./config";
import { sourceForError } from "./files";

const VERSION = "1.0.1";

const USAGE = `rmu ${VERSION} — Rul MarkUp compiler

  rmu compile <paths...> [--out dir] [--data file.json] [--js]
  rmu render  <file.rmu> [--data file.json]
  rmu check   <paths...>
  rmu fmt     <paths...> [--check]

  --root <dir>       root for "/" imports (default: config, else the file's dir)
  --data <file>      JSON data for render / compile
  --out <dir>        output directory (default: dist)
  --format <mode>    preserve (default) | pretty
  --indent <n>       indentation for pretty output and fmt (default: 4)
  --line-width <n>   fmt: wrap opening tags longer than n chars (default: 100)
  --js               compile: emit a JS module instead of HTML
  --static           accepted alias: HTML is the default
  --check            fmt: exit 1 if files are not formatted
  --concurrency <n>  parallel files (default: CPU count)
  -h, --help         this help
  -v, --version      version

Exit codes: 0 ok, 1 diagnostics, 2 I/O / usage.`;

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  if (args.flags.has("version")) {
    console.log(VERSION);
    return 0;
  }
  if (args.flags.has("help") || args.command === null) {
    console.log(USAGE);
    return args.command === null && !args.flags.has("help") ? 2 : 0;
  }
  if (!["compile", "render", "check", "fmt"].includes(args.command)) {
    console.error(`unknown command '${args.command}'\n\n${USAGE}`);
    return 2;
  }
  if (args.positional.length === 0) {
    console.error(`rmu ${args.command} expects at least one path\n\n${USAGE}`);
    return 2;
  }

  const start = resolve(args.positional[0]);
  const ctx = await loadConfig(dirname(start));

  switch (args.command) {
    case "compile":
      return await compileCommand(args, ctx);
    case "render":
      return await renderCommand(args, ctx);
    case "check":
      return await checkCommand(args, ctx);
    default:
      return await fmtCommand(args, ctx);
  }
}

try {
  process.exit(await main());
} catch (error) {
  if (isRmuError(error)) {
    console.error(formatRmuError(error, sourceForError(error, "")));
    process.exit(error.category === "io" ? 2 : 1);
  }
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(2);
}
