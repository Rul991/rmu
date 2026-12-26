import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import type * as ts from "typescript";

/**
 * Loads the TypeScript compiler API at runtime.
 *
 * TypeScript is copied next to the bundled LSP (`dist/typescript/`) by
 * `scripts/build.ts`, together with its `lib.*.d.ts` files so the default lib
 * resolves without a `node_modules` directory inside the VSIX. During source
 * tests / development we fall back to the workspace `node_modules`.
 */
let cached: typeof ts | null | undefined;

function moduleDir(): string {
  // In the bundled CJS server `__dirname` is the dist directory; Bun also
  // provides it when running the TypeScript sources directly in tests.
  return typeof __dirname === "string" ? __dirname : process.cwd();
}

function candidates(): string[] {
  const out: string[] = [];
  const envPath = process.env.RMU_TYPESCRIPT_PATH;
  if (envPath !== undefined && envPath !== "") {
    out.push(envPath.endsWith(".js") ? envPath : join(envPath, "typescript.js"));
  }
  const here = moduleDir();
  const roots = [
    here,
    join(here, ".."),
    process.cwd(),
    join(process.cwd(), "packages", "lsp"),
  ];
  for (const root of roots) {
    // Packaged dist layout (both @rulmarkup/lsp and the VS Code extension).
    out.push(join(root, "typescript", "typescript.js"));
    // Workspace / development layout.
    out.push(join(root, "node_modules", "typescript", "lib", "typescript.js"));
  }
  return out;
}

export function loadTypeScript(): typeof ts | null {
  if (cached !== undefined) return cached;
  cached = null;
  for (const path of candidates()) {
    if (!existsSync(path)) continue;
    try {
      const loader = createRequire(join(moduleDir(), "rmu-typescript-loader.cjs"));
      const loaded = loader(path) as typeof ts;
      if (loaded !== null && typeof loaded.createLanguageService === "function") {
        cached = loaded;
        break;
      }
    } catch {
      /* try the next candidate */
    }
  }
  return cached;
}
