import { type CompileOptions, generateModule, render } from "@rulmarkup/core";
import { type ParsedArgs, boolFlag, numberFlag, stringFlag } from "../args";
import type { ConfigContext } from "../config";
import {
  defaultConcurrency,
  expandPaths,
  outputPath,
  processFiles,
  readJson,
  writeText,
} from "../files";
import { optionsFor } from "../options";

/** `rmu compile` — static HTML by default, a JS module with `--js` (§8). */
export async function compileCommand(args: ParsedArgs, ctx: ConfigContext): Promise<number> {
  const paths = await expandPaths(args.positional);
  const asJs = boolFlag(args, "js");
  const outDir = stringFlag(args, "out") ?? ctx.config.out ?? "dist";
  const dataPath = stringFlag(args, "data") ?? ctx.config.data;
  const data = dataPath === undefined ? undefined : await readJson(dataPath);
  const limit = numberFlag(args, "concurrency") ?? defaultConcurrency();

  return processFiles(paths, limit, async ({ path, source }) => {
    const opts: CompileOptions = optionsFor(args, ctx, path);
    const target = outputPath(path, outDir, asJs ? ".js" : ".html");
    const output = asJs ? generateModule(source, opts) : await render(source, data, opts);
    await writeText(target, output);
    console.log(`→ ${target}`);
  });
}
