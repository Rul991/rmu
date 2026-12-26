import { compile } from "@rulmarkup/core";
import type { ParsedArgs } from "../args";
import { numberFlag } from "../args";
import type { ConfigContext } from "../config";
import { defaultConcurrency, expandPaths, processFiles } from "../files";
import { optionsFor } from "../options";

/** Parses, resolves and compiles — without executing the template. */
export async function checkCommand(args: ParsedArgs, ctx: ConfigContext): Promise<number> {
  const paths = await expandPaths(args.positional);
  const limit = numberFlag(args, "concurrency") ?? defaultConcurrency();
  return processFiles(paths, limit, async ({ path, source }) => {
    await compile(source, optionsFor(args, ctx, path));
  });
}
