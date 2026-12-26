#!/usr/bin/env bun
/**
 * Phase 8 performance benchmark (SPEC.md §8).
 *
 *   bun run bench
 *   bun run bench -- --files 1000 --iterations 2000 --json
 *
 * Measures:
 *   1. core renderSync — compile + render of a representative template;
 *   2. core formatSource — formatter throughput on .rmu source;
 *   3. CLI `rmu compile` over a generated corpus of `.rmu` files.
 *
 * The corpus is created in a temporary directory and removed afterwards.
 */
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatSource, renderSync } from "@rulmarkup/core";

const repoRoot = join(import.meta.dirname, "..");
const cliEntry = join(repoRoot, "packages", "cli", "src", "index.ts");

function argValue(name: string, fallback: number): number {
  const index = process.argv.indexOf(name);
  if (index < 0) return fallback;
  const value = Number(process.argv[index + 1]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

const iterations = argValue("--iterations", 2000);
const fileCount = argValue("--files", 1000);
const json = process.argv.includes("--json");

const template = [
  '<div class="card">',
  "    <h2>#{title}</h2>",
  "    <if cond={user.admin}>",
  '        <p class="badge">admin</p>',
  "    </if>",
  "    <else>",
  "        <p>guest</p>",
  "    </else>",
  "    <ul>",
  '        <each of={items} as="item">',
  '            <li class={["item", item.done && "is-done"]}>#{item.title}</li>',
  "        </each>",
  "    </ul>",
  "</div>",
].join("\n");

const data = {
  title: "bench",
  user: { admin: false },
  items: [
    { title: "one", done: true },
    { title: "two", done: false },
  ],
};

const fileTemplate = [
  '<div class="card">',
  "    <h2>Item</h2>",
  "    <if cond={true}>",
  '        <p class="badge">admin</p>',
  "    </if>",
  "    <else>",
  "        <p>guest</p>",
  "    </else>",
  "    <ul>",
  "        <each of={[1, 2, 3]} as=\"item\">",
  '            <li class={["item", item === 2 && "is-done"]}>#{item}</li>',
  "        </each>",
  "    </ul>",
  "</div>",
].join("\n");

function measure(fn: () => void, count: number): { ms: number; perSecond: number } {
  const start = performance.now();
  fn();
  const ms = performance.now() - start;
  return { ms, perSecond: (count / ms) * 1000 };
}

async function benchCli(files: number): Promise<{ files: number; ms: number; filesPerSecond: number }> {
  const dir = await mkdtemp(join(tmpdir(), "rmu-bench-"));
  try {
    const src = join(dir, "src");
    const out = join(dir, "out");
    await mkdir(src, { recursive: true });
    for (let i = 0; i < files; i++) {
      await writeFile(join(src, `t${i}.rmu`), `${fileTemplate}\n<!-- ${i} -->\n`, "utf8");
    }
    const start = performance.now();
    const proc = Bun.spawn(
      [process.execPath, cliEntry, "compile", "src", "--out", "out", "--concurrency", "8"],
      { cwd: dir, stdout: "ignore", stderr: "pipe" },
    );
    const stderr = await new Response(proc.stderr).text();
    const exitCode = await proc.exited;
    const ms = performance.now() - start;
    if (exitCode !== 0) throw new Error(`rmu compile failed (${exitCode}): ${stderr}`);
    const outputs = await readdir(out, { recursive: true });
    const html = outputs.filter((entry) => String(entry).endsWith(".html")).length;
    if (html !== files) throw new Error(`expected ${files} outputs, got ${html}`);
    return { files, ms, filesPerSecond: (files / ms) * 1000 };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const renderResult = measure(() => {
  for (let i = 0; i < iterations; i++) renderSync(template, data);
}, iterations);
const formatResult = measure(() => {
  for (let i = 0; i < iterations; i++) formatSource(template);
}, iterations);
const cliResult = await benchCli(fileCount);

const report = {
  bun: Bun.version,
  platform: `${process.platform}-${process.arch}`,
  render: { iterations, ...renderResult },
  format: { iterations, ...formatResult },
  cliCompile: cliResult,
};

if (json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`Rul MarkUp benchmark — Bun ${report.bun} (${report.platform})\n`);
  console.log(
    `renderSync   ${iterations}×  ${report.render.ms.toFixed(1).padStart(8)} ms  ${report.render.perSecond.toFixed(0).padStart(8)} ops/s`,
  );
  console.log(
    `formatSource ${iterations}×  ${report.format.ms.toFixed(1).padStart(8)} ms  ${report.format.perSecond.toFixed(0).padStart(8)} ops/s`,
  );
  console.log(
    `rmu compile  ${fileCount} files ${report.cliCompile.ms.toFixed(1).padStart(8)} ms  ${report.cliCompile.filesPerSecond.toFixed(0).padStart(8)} files/s`,
  );
}
