#!/usr/bin/env bun
/**
 * Build / check every workspace package with `bun build` (SPEC.md §10.3).
 *
 * tsc is deliberately not used. Packages are built in dependency order; a
 * package with a `bin` field gets a Node shebang and the executable bit, so the
 * published CLI runs under `bunx` / `npx` as well. The VS Code extension and the
 * LSP server are bundled as CommonJS and must be SELF-CONTAINED: only `vscode`
 * stays external (it exists in the extension host). Note that Bun/esbuild treat
 * `external` entries as prefixes, so listing `vscode-languageserver` here would
 * leave `require("vscode-languageserver/node")` inside the shipped server.
 * The server is additionally copied into the extension's dist so the packaged
 * extension works offline. For the same reason the TypeScript runtime
 * (`typescript.js` + `lib.*.d.ts`) is copied into `<dist>/typescript/` next to
 * the LSP bundle: the server loads it at runtime from there without needing a
 * `node_modules` directory inside the VSIX.
 *
 *   bun run scripts/build.ts                # → packages/<name>/dist
 *   bun run scripts/build.ts --check        # temp dir, no artifacts
 *   bun run scripts/build.ts --only core    # single package
 */
import { chmod, copyFile, mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

const repoRoot = join(import.meta.dirname, "..");
const args = process.argv.slice(2);
const check = args.includes("--check");
const onlyAt = args.indexOf("--only");
const only = onlyAt >= 0 ? args[onlyAt + 1] : undefined;

const ORDER = ["core", "cli", "lsp", "vscode"];
const CJS_PACKAGES = new Set(["vscode", "lsp"]);
const ENTRY_CANDIDATES = ["src/index.ts", "src/server.ts", "src/extension.ts"];
/** Only the extension host API stays external; everything else is inlined. */
const EXTERNAL = ["vscode"];
const CONDITIONS = ["bun", "node", "import", "default"];

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function findTypeScriptLib(): Promise<string | null> {
  const candidates = [
    join(repoRoot, "packages", "lsp", "node_modules", "typescript", "lib"),
    join(repoRoot, "node_modules", "typescript", "lib"),
  ];
  for (const dir of candidates) {
    if (await exists(join(dir, "typescript.js"))) return dir;
  }
  return null;
}

/** Copies the runtime TypeScript compiler + default lib declarations. */
async function copyTypeScriptRuntime(outdir: string): Promise<void> {
  const libDir = await findTypeScriptLib();
  if (libDir === null) {
    throw new Error("typescript package not found — run `bun install` first");
  }
  const dest = join(outdir, "typescript");
  await rm(dest, { recursive: true, force: true });
  await mkdir(dest, { recursive: true });
  const entries = await readdir(libDir);
  const wanted = entries.filter(
    (name) => name === "typescript.js" || (name.startsWith("lib.") && name.endsWith(".d.ts")),
  );
  await Promise.all(wanted.map((name) => copyFile(join(libDir, name), join(dest, name))));
}

const packagesDir = join(repoRoot, "packages");
const present = (await readdir(packagesDir, { withFileTypes: true }))
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);
const ordered = [
  ...ORDER.filter((name) => present.includes(name)),
  ...present.filter((name) => !ORDER.includes(name)).sort(),
];
const names = ordered.filter((name) => only === undefined || name === only);

if (names.length === 0) {
  console.error(`no packages found${only === undefined ? "" : ` for '${only}'`}`);
  process.exit(1);
}

const tempDir = check ? await mkdtemp(join(tmpdir(), "rmu-build-")) : null;
let failed = 0;
let built = 0;

for (const name of names) {
  const packageDir = join(packagesDir, name);
  let entrypoint: string | null = null;
  for (const candidate of ENTRY_CANDIDATES) {
    const path = join(packageDir, candidate);
    if (await exists(path)) {
      entrypoint = path;
      break;
    }
  }
  if (entrypoint === null) {
    console.log(`- ${name}: no entry point, skipped`);
    continue;
  }

  const outdir = tempDir ?? join(packageDir, "dist");
  const result = await Bun.build({
    entrypoints: [entrypoint],
    outdir,
    target: "node",
    format: CJS_PACKAGES.has(name) ? "cjs" : "esm",
    sourcemap: "none",
    conditions: CONDITIONS,
    external: EXTERNAL,
  });

  if (!result.success) {
    failed++;
    console.error(`✗ ${name}`);
    for (const log of result.logs) console.error(log);
    continue;
  }

  // The packaged extension must ship its language server.
  if (name === "vscode") {
    const serverEntry = join(packagesDir, "lsp", "src", "server.ts");
    if (await exists(serverEntry)) {
      const server = await Bun.build({
        entrypoints: [serverEntry],
        outdir,
        target: "node",
        format: "cjs",
        sourcemap: "none",
        conditions: CONDITIONS,
        external: EXTERNAL,
      });
      if (!server.success) {
        failed++;
        console.error(`✗ ${name} (bundled lsp server)`);
        for (const log of server.logs) console.error(log);
        continue;
      }
    }
  }

  if (name === "lsp" || name === "vscode") {
    try {
      await copyTypeScriptRuntime(outdir);
    } catch (error) {
      failed++;
      console.error(`✗ ${name} (typescript runtime)`);
      console.error(error instanceof Error ? error.message : error);
      continue;
    }
  }

  if (!check) {
    const pkg = (await Bun.file(join(packageDir, "package.json")).json()) as {
      bin?: Record<string, string> | string;
    };
    const bins = typeof pkg.bin === "string" ? { [name]: pkg.bin } : (pkg.bin ?? {});
    for (const target of Object.values(bins)) {
      const file = join(packageDir, target);
      if (!(await exists(file))) continue;
      const content = await Bun.file(file).text();
      if (!content.startsWith("#!")) {
        await Bun.write(file, `#!/usr/bin/env node\n${content}`);
      }
      await chmod(file, 0o755);
    }
  }

  built++;
  console.log(`✓ ${name} → ${check ? "ok" : relative(repoRoot, outdir)}`);
}

if (tempDir !== null) await rm(tempDir, { recursive: true, force: true });

if (failed > 0) {
  console.error(`\n${failed} package(s) failed, ${built} ok`);
  process.exit(1);
}
console.log(check ? `\ncheck passed (${built} package(s))` : `\nbuild finished (${built} package(s))`);
