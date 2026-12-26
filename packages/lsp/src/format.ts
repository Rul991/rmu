import { formatSource, type FormatOptions } from "@rulmarkup/core";

/**
 * Pure document-formatting logic (SPEC.md §9.5, phase 6). Kept free of
 * `vscode-languageserver` imports so it is unit-testable with `bun test`.
 * Positions are 0-based LSP positions.
 */

export interface LspPosition {
  line: number;
  character: number;
}

export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

export interface LspTextEdit {
  range: LspRange;
  newText: string;
}

/** One whole-document replacement, or [] when the text is already formatted. */
export function fullDocumentEdits(text: string, options: FormatOptions): LspTextEdit[] {
  const formatted = formatSource(text, options);
  if (formatted === text) return [];
  const lines = text.split("\n");
  const last = lines.length - 1;
  return [
    {
      range: {
        start: { line: 0, character: 0 },
        end: { line: last, character: lines[last].length },
      },
      newText: formatted,
    },
  ];
}
