import { formatSource } from "@rulmarkup/core";
import type { ParsedArgs } from "../args";
import { boolFlag, numberFlag } from "../args";
import type { ConfigContext } from "../config";
import { defaultConcurrency, expandPaths, processFiles, writeText } from "../files";
import { indentFor } from "../options";

export async function fmtCommand(args: ParsedArgs, ctx: ConfigContext): Promise<number> {
  const paths = await expandPaths(args.positional);
  const checkOnly = boolFlag(args, "check");
  const indent = indentFor(args, ctx);
  const lineWidth = numberFlag(args, "line-width") ?? ctx.config.lineWidth ?? 100;
  const limit = numberFlag(args, "concurrency") ?? defaultConcurrency();
  let unformatted = 0;

  const code = await processFiles(paths, limit, async ({ path, source }) => {
    const formatted = formatSource(source, { indent, lineWidth });
    if (formatted === source) return;
    if (checkOnly) {
      unformatted++;
      console.log(path);
      return;
    }
    await writeText(path, formatted);
    console.log(`formatted ${path}`);
  });

  if (code !== 0) return code;
  return checkOnly && unformatted > 0 ? 1 : 0;
}
