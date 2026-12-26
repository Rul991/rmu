#!/usr/bin/env bun
/**
 * Packages every publishable artifact into `release/` (phase 8):
 *
 *   release/rulmarkup-core-<version>.tgz
 *   release/rulmarkup-cli-<version>.tgz
 *   release/rulmarkup-lsp-<version>.tgz
 *   release/rulmarkup-vscode-<version>.vsix
 *
 *   bun run pack
 *   bun run pack -- --out /tmp/rmu-release --no-build
 *
 * Publishing itself is documented in docs/publishing.md.
 */
import { access, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";

const repoRoot = join(import.meta.dirname, "..");
const args = process.argv.slice(2);
const noBuild = args.includes("--no-build");
const outAt = args.indexOf("--out");
const outArg = outAt >= 0 ? args[outAt + 1] : undefined;
if (outAt >= 0 && (outArg === undefined || outArg.startsWith("--"))) {
  console.error("--out expects a directory");
  process.exit(2);
}
const outDir = outArg === undefined ? join(repoRoot, "release") : resolve(outArg);

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function run(command: string[], cwd: string, label: string): Promise<void> {
  const proc = Bun.spawn(command, { cwd, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  const code = await proc.exited;
  if (code !== 0) {
    console.error(`✗ ${label} failed (${code})`);
    if (stdout.trim() !== "") console.error(stdout.trim());
    if (stderr.trim() !== "") console.error(stderr.trim());
    process.exit(1);
  }
  for (const line of stdout.trim().split("\n")) {
    if (line.trim() !== "" && !line.startsWith("$ ")) console.log(`  ${line.trim()}`);
  }
}

interface PackageJson {
  name: string;
  version: string;
}

const packageDirs = ["core", "cli", "lsp", "vscode"];
const manifests: PackageJson[] = [];
for (const dir of packageDirs) {
  const pkg = (await Bun.file(join(repoRoot, "packages", dir, "package.json")).json()) as PackageJson;
  manifests.push(pkg);
}
const versions = new Set(manifests.map((pkg) => pkg.version));
if (versions.size !== 1) {
  console.error(`package versions differ: ${manifests.map((p) => `${p.name}@${p.version}`).join(", ")}`);
  process.exit(1);
}
const version = manifests[0].version;

if (!noBuild) {
  console.log("building packages…");
  await run([process.execPath, join(repoRoot, "scripts", "build.ts")], repoRoot, "build");
}

await mkdir(outDir, { recursive: true });

for (const name of ["core", "cli", "lsp"]) {
  console.log(`packing @rulmarkup/${name}…`);
  await run(
    [process.execPath, "pm", "pack", "--destination", outDir],
    join(repoRoot, "packages", name),
    `pack @rulmarkup/${name}`,
  );
}

console.log("packing rulmarkup-vscode…");
const vsce = join(repoRoot, "packages", "vscode", "node_modules", ".bin", "vsce");
const vsceCommand = (await exists(vsce)) ? vsce : "vsce";
const vsix = join(outDir, `rulmarkup-vscode-${version}.vsix`);
await run(
  [vsceCommand, "package", "--no-dependencies", "--allow-missing-repository", "--out", vsix],
  join(repoRoot, "packages", "vscode"),
  "package vsix",
);

console.log(`\nartifacts in ${outDir}:`);
const entries = await Array.fromAsync(new Bun.Glob("*").scan({ cwd: outDir, onlyFiles: true }));
for (const entry of entries.sort()) console.log(`  ${entry}`);
