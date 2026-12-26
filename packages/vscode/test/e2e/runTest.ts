#!/usr/bin/env bun
/**
 * VS Code extension end-to-end runner (SPEC.md §10.1, phase 8).
 *
 *   bun run test:e2e
 *   VSCODE_EXECUTABLE_PATH=/usr/bin/code bun run test:e2e
 *
 * Bundles the extension-host test suite to a temp directory (the host cannot
 * load TypeScript directly) and launches VS Code with the locally built
 * extension. By default a stable VS Code is downloaded and cached in
 * `.vscode-test/`; set `VSCODE_EXECUTABLE_PATH` to reuse an installation.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTests } from "@vscode/test-electron";

const extensionDevelopmentPath = join(import.meta.dirname, "..", "..");
const suiteEntry = join(import.meta.dirname, "suite", "index.ts");
const fixtures = join(import.meta.dirname, "fixtures");
const outDir = await mkdtemp(join(tmpdir(), "rmu-e2e-suite-"));

try {
  const build = await Bun.build({
    entrypoints: [suiteEntry],
    outdir: outDir,
    target: "node",
    format: "cjs",
    external: ["vscode"],
  });
  if (!build.success) {
    for (const log of build.logs) console.error(log);
    throw new Error("failed to bundle the e2e test suite");
  }

  const options = {
    extensionDevelopmentPath,
    extensionTestsPath: join(outDir, "index.js"),
    launchArgs: [fixtures, "--disable-extensions", "--disable-gpu", "--no-sandbox"],
  };
  const executable = process.env.VSCODE_EXECUTABLE_PATH;
  if (executable !== undefined && executable !== "") {
    await runTests({ ...options, vscodeExecutablePath: executable });
  } else {
    await runTests({ ...options, version: process.env.VSCODE_VERSION ?? "stable" });
  }
} finally {
  await rm(outDir, { recursive: true, force: true });
}
