import { dirname } from "node:path";
import { type CompileOptions, type OutputFormat, RmuError } from "@rulmarkup/core";
import { type ParsedArgs, numberFlag, stringFlag } from "./args";
import type { ConfigContext } from "./config";

/** Precedence: flags > rulmarkup.config > defaults (SPEC.md §6). */
export function optionsFor(args: ParsedArgs, ctx: ConfigContext, file: string): CompileOptions {
  const format = (stringFlag(args, "format") ?? ctx.config.format ?? "preserve") as OutputFormat;
  if (format !== "preserve" && format !== "pretty") {
    throw new RmuError({
      code: "usage-error",
      category: "io",
      message: `Unknown --format '${format}': expected preserve or pretty`,
    });
  }
  return {
    filename: file,
    root: stringFlag(args, "root") ?? ctx.config.root ?? dirname(file),
    format,
    indent: numberFlag(args, "indent") ?? ctx.config.indent ?? 4,
  };
}

export function indentFor(args: ParsedArgs, ctx: ConfigContext): number {
  return numberFlag(args, "indent") ?? ctx.config.indent ?? 4;
}
