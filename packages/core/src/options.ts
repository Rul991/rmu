import { RmuError } from "./errors";

/** SPEC.md §6. */
export type OutputFormat = "preserve" | "pretty";

export interface CompileOptions {
  /** Base folder for imports starting with "/". Defaults to dirname(source). */
  root?: string;
  /** File name used in diagnostics. */
  filename?: string;
  /** "preserve" (default) keeps the source layout, "pretty" re-indents the HTML. */
  format?: OutputFormat;
  /** Indentation width for "pretty" (default 4). */
  indent?: number;
}

/** Options needed by the lexer/parser only. */
export interface ParseOptions {
  filename?: string;
}

export interface ResolvedOptions {
  root: string | null;
  filename: string;
  format: OutputFormat;
  indent: number;
}

export const DEFAULT_FILENAME = "<anonymous>";
export const DEFAULT_INDENT = 4;

export function resolveOptions(opts: CompileOptions = {}): ResolvedOptions {
  const format = opts.format ?? "preserve";
  if (format !== "preserve" && format !== "pretty") {
    throw new RmuError({
      code: "invalid-option",
      message: `Unknown format '${format}': expected "preserve" or "pretty"`,
      category: "semantic",
    });
  }
  const indent = opts.indent ?? DEFAULT_INDENT;
  if (!Number.isInteger(indent) || indent < 0 || indent > 16) {
    throw new RmuError({
      code: "invalid-option",
      message: `Invalid indent '${indent}': expected an integer between 0 and 16`,
      category: "semantic",
    });
  }
  return {
    root: opts.root ?? null,
    filename: opts.filename ?? DEFAULT_FILENAME,
    format,
    indent,
  };
}
