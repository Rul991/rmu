#!/usr/bin/env bun
/**
 * Smoke run: renders the examples and prints the HTML, so the result can be
 * eyeballed without the test runner. Expected failures are reported as expected.
 *
 *   bun run smoke
 */
import { join } from "node:path";
import { formatRmuError, isRmuError, render, renderSync } from "@rulmarkup/core";

const root = join(import.meta.dirname, "..");
const phase2 = join(root, "examples", "phase2");
const locales = join(root, "examples", "locales");
const data = (await Bun.file(join(phase2, "data.json")).json()) as object;

interface Case {
  file: string;
  data: object;
  mode: "sync" | "async";
  expect: "ok" | "error";
  root?: string;
}

const cases: Case[] = [
  { file: join(phase2, "demo.rmu"), data, mode: "sync", expect: "ok" },
  { file: join(phase2, "async.rmu"), data: {}, mode: "async", expect: "ok" },
  { file: join(phase2, "async.rmu"), data: {}, mode: "sync", expect: "error" },
  { file: join(phase2, "broken.rmu"), data: {}, mode: "sync", expect: "error" },
  {
    file: join(locales, "ru", "index.rmu"),
    data: { title: "rulmarkup" },
    mode: "sync",
    expect: "ok",
    root: locales,
  },
];

let failures = 0;

for (const testCase of cases) {
  const source = await Bun.file(testCase.file).text();
  const name = testCase.file.replace(`${root}/`, "");
  const title = `${name} [${testCase.mode}, expect ${testCase.expect}]`;
  console.log(`\n${"=".repeat(72)}\n${title}\n${"=".repeat(72)}`);
  const opts = testCase.root === undefined
    ? { filename: testCase.file }
    : { filename: testCase.file, root: testCase.root };

  try {
    const html =
      testCase.mode === "sync"
        ? renderSync(source, testCase.data, opts)
        : await render(source, testCase.data, opts);
    if (testCase.expect === "error") {
      failures++;
      console.error("✗ expected a diagnostic, got HTML");
    } else {
      console.log(html);
      console.log(`\n✓ ${html.length} bytes`);
    }
  } catch (error) {
    const text = isRmuError(error) ? formatRmuError(error, source) : String(error);
    if (testCase.expect === "error") {
      console.log(text);
      console.log("\n✓ failed as expected");
    } else {
      failures++;
      console.error(text);
      console.error("\n✗ unexpected failure");
    }
  }
}

console.log(`\n${failures === 0 ? "smoke ok" : `${failures} smoke case(s) failed`}`);
process.exit(failures === 0 ? 0 : 1);
