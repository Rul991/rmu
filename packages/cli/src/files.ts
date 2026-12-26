import { readFileSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { RmuError, formatRmuError, isRmuError } from "@rulmarkup/core";

export async function readText(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch (cause) {
    throw new RmuError({ code: "io-error", category: "io", message: `Cannot read '${path}'`, cause });
  }
}

export async function writeText(path: string, text: string): Promise<void> {
  try {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text, "utf8");
  } catch (cause) {
    throw new RmuError({ code: "io-error", category: "io", message: `Cannot write '${path}'`, cause });
  }
}

export async function readJson(path: string): Promise<object> {
  const text = await readText(path);
  try {
    return JSON.parse(text) as object;
  } catch (cause) {
    throw new RmuError({
      code: "io-error",
      category: "io",
      message: `Invalid JSON in '${path}'`,
      cause,
    });
  }
}

/** Files are taken as-is, directories are walked for `.rmu` files. */
export async function expandPaths(inputs: string[]): Promise<string[]> {
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = async (path: string): Promise<void> => {
    const info = await stat(path).catch(() => null);
    if (info === null) {
      throw new RmuError({ code: "io-error", category: "io", message: `No such file: '${path}'` });
    }
    if (info.isFile()) {
      const abs = resolve(path);
      if (!seen.has(abs)) {
        seen.add(abs);
        out.push(abs);
      }
      return;
    }
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      await walk(join(path, entry.name));
    }
  };
  for (const input of inputs) await walk(input);
  return out.filter((path) => path.endsWith(".rmu"));
}

export function defaultConcurrency(): number {
  return Math.max(1, availableParallelism());
}

/** Bounded promise pool — no workers needed, compilation is I/O bound. */
export async function mapLimit<T>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let index = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (index < items.length) {
      const item = items[index++];
      await fn(item);
    }
  });
  await Promise.all(workers);
}

/** Keeps the directory structure relative to cwd so names cannot collide. */
export function outputPath(input: string, outDir: string, ext: string): string {
  const rel = relative(process.cwd(), input);
  const safe = rel.startsWith("..") || rel === "" ? basename(input) : rel;
  return join(outDir, safe.replace(/\.rmu$/, ext));
}

export interface FileTask {
  path: string;
  source: string;
}

/** Source text for the file an error points at (which may be an import). */
export function sourceForError(error: unknown, source: string): string {
  if (!isRmuError(error) || error.loc === undefined) return source;
  const file = error.loc.file;
  if (!file.startsWith("file://") && !file.startsWith("/")) return source;
  try {
    const target = file.startsWith("file://") ? fileURLToPath(file) : file;
    return readFileSync(target, "utf8");
  } catch {
    return source;
  }
}

/** Runs `fn` per file, prints diagnostics, and returns the worst exit code. */
export async function processFiles(
  paths: string[],
  limit: number,
  fn: (task: FileTask) => Promise<void>,
): Promise<number> {
  let code = 0;
  await mapLimit(paths, limit, async (path) => {
    let source = "";
    try {
      source = await readText(path);
      await fn({ path, source });
    } catch (error) {
      const exit = isRmuError(error) && error.category === "io" ? 2 : 1;
      code = Math.max(code, exit);
      console.error(isRmuError(error) ? formatRmuError(error, sourceForError(error, source)) : String(error));
    }
  });
  return code;
}
