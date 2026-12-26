import { formatRmuError, isRmuError, render } from "@rulmarkup/core";
import { type ParsedArgs, stringFlag } from "../args";
import type { ConfigContext } from "../config";
import { expandPaths, readJson, readText, sourceForError } from "../files";
import { optionsFor } from "../options";

/** `rmu render` — one file, HTML to stdout (§8). */
export async function renderCommand(args: ParsedArgs, ctx: ConfigContext): Promise<number> {
  const paths = await expandPaths(args.positional);
  if (paths.length !== 1) {
    console.error("rmu render expects exactly one .rmu file");
    return 2;
  }
  const path = paths[0];
  const dataPath = stringFlag(args, "data") ?? ctx.config.data;
  const data = dataPath === undefined ? undefined : await readJson(dataPath);
  const source = await readText(path);
  try {
    const html = await render(source, data, optionsFor(args, ctx, path));
    process.stdout.write(html.endsWith("\n") ? html : `${html}\n`);
    return 0;
  } catch (error) {
    if (isRmuError(error)) {
      console.error(formatRmuError(error, sourceForError(error, source)));
      return error.category === "io" ? 2 : 1;
    }
    throw error;
  }
}
