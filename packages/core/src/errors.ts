import { relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import type { SourceLoc } from "./ast";

/** SPEC.md §5.2 — diagnostic categories. */
export type RmuErrorCategory = "parse" | "semantic" | "runtime" | "io";

export interface RmuErrorInit {
  code: string;
  message: string;
  loc?: SourceLoc;
  category?: RmuErrorCategory;
  hint?: string;
  cause?: unknown;
}

/** The single error type of the whole pipeline (§7). */
export class RmuError extends Error {
  readonly code: string;
  readonly category: RmuErrorCategory;
  readonly loc?: SourceLoc;
  readonly hint?: string;

  constructor(init: RmuErrorInit) {
    super(init.message, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = "RmuError";
    this.code = init.code;
    this.category = init.category ?? "parse";
    this.loc = init.loc;
    this.hint = init.hint;
  }
}

export function isRmuError(value: unknown): value is RmuError {
  return value instanceof RmuError;
}

/**
 * Converts internal file URIs into readable paths. Paths under the current
 * working directory are shown relative to it, matching the examples in §5.2.
 */
export function displayPath(file: string): string {
  let path = file;
  if (file.startsWith("file://")) {
    try {
      path = fileURLToPath(file);
    } catch {
      path = file.slice("file://".length);
    }
  }
  if (!isAbsolute(path)) return path;
  const rel = relative(process.cwd(), path);
  return rel === "" ? "." : rel;
}

/**
 * Renders the frame from §5.2:
 *
 * ```text
 * error: <message>
 *   ──> locales/ru/index.rmu:12:5
 *    │
 * 12 │     <if cond={a >= }
 *    │                   ^ expected an expression
 * ```
 *
 * `source` is the source text of the file named by `err.loc.file`, so errors
 * that point into an imported module show the right line.
 */
export function formatRmuError(err: RmuError, source?: string): string {
  const out: string[] = [`error: ${err.message}`];
  const loc = err.loc;
  if (loc === undefined) {
    if (err.hint !== undefined) out.push(`  help: ${err.hint}`);
    return out.join("\n");
  }

  const pad = " ".repeat(String(loc.line).length);
  out.push(`${pad}──> ${displayPath(loc.file)}:${loc.line}:${loc.col}`);
  const raw = source === undefined ? null : sourceLine(source, loc.line);
  if (raw === null) {
    if (err.hint !== undefined) out.push(`  help: ${err.hint}`);
    return out.join("\n");
  }

  const expanded = expandTabs(raw, loc.col, 2);
  const label = err.hint ?? err.message;
  out.push(`${pad} │`);
  out.push(`${loc.line} │ ${expanded.text}`);
  out.push(`${pad} │ ${" ".repeat(Math.max(0, expanded.col - 1))}^ ${label}`);
  return out.join("\n");
}

function sourceLine(source: string, line: number): string | null {
  if (!Number.isInteger(line) || line < 1) return null;
  const lines = source.split(/\r?\n/);
  return lines[line - 1] ?? null;
}

/** Expands tabs so that the caret stays under the reported column. */
function expandTabs(raw: string, col: number, tabWidth: number): { text: string; col: number } {
  let text = "";
  let displayCol = 1;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const chunk = ch === "\t" ? " ".repeat(tabWidth - (text.length % tabWidth)) : ch;
    text += chunk;
    if (i < col - 1) displayCol += chunk.length;
  }
  return { text, col: displayCol };
}
