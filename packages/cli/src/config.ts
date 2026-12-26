import { access } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { RmuError } from "@rulmarkup/core";

/** `rulmarkup.config.ts` — SPEC.md §9.5, also used by the CLI. */
export interface RmuConfig {
  root?: string;
  format?: "preserve" | "pretty";
  indent?: number;
  lineWidth?: number;
  out?: string;
  data?: string;
}

export interface ConfigContext {
  config: RmuConfig;
  dir: string | null;
}

const CANDIDATES = ["rulmarkup.config.ts", "rulmarkup.config.mjs", "rulmarkup.config.js"];

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** Looks for a config next to the input file and upwards; flags override it. */
export async function loadConfig(startDir: string): Promise<ConfigContext> {
  let dir = resolve(startDir);
  while (true) {
    for (const name of CANDIDATES) {
      const path = join(dir, name);
      if (!(await exists(path))) continue;
      let loaded: unknown;
      try {
        const mod = (await import(pathToFileURL(path).href)) as Record<string, unknown>;
        loaded = mod.default ?? mod;
      } catch (cause) {
        throw new RmuError({
          code: "config-error",
          category: "io",
          message: `Cannot load '${path}'`,
          hint: "A .ts config needs Bun (or Node with type stripping); use rulmarkup.config.js otherwise",
          cause,
        });
      }
      const config = (loaded ?? {}) as RmuConfig;
      return {
        dir,
        config: {
          ...config,
          root: config.root === undefined ? undefined : resolve(dir, config.root),
          out: config.out === undefined ? undefined : resolve(dir, config.out),
          data: config.data === undefined ? undefined : resolve(dir, config.data),
        },
      };
    }
    const parent = dirname(dir);
    if (parent === dir) return { config: {}, dir: null };
    dir = parent;
  }
}
