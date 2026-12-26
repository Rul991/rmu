import { tokenize } from "./lexer";

export interface Declaration {
  name: string;
  loc: { uri: string; line: number; col: number };
}

const DECL_RE = /^[ \t]*(?:async[ \t]+)?(const|let|var|function|class)[ \t]+([A-Za-z_$][A-Za-z0-9_$]*)/gm;

function positionAt(
  code: string,
  offset: number,
  start: { line: number; col: number },
): { line: number; col: number } {
  let line = start.line;
  let col = start.col;
  for (let i = 0; i < offset; i++) {
    if (code[i] === "\n") {
      line++;
      col = 1;
    } else {
      col++;
    }
  }
  return { line, col };
}

/** Top-level-like declarations found in `<js>` blocks (SPEC.md §4.9). */
export function collectDeclarations(source: string, context: { uri: string }): Declaration[] {
  const declarations: Declaration[] = [];
  for (const token of tokenize(source, { filename: context.uri })) {
    if (token.kind !== "jsCode") continue;
    DECL_RE.lastIndex = 0;
    let match: RegExpExecArray | null = DECL_RE.exec(token.code);
    while (match !== null) {
      const name = match[2];
      const nameOffset = match.index + match[0].lastIndexOf(name);
      const pos = positionAt(token.code, nameOffset, token.loc);
      declarations.push({
        name,
        loc: { uri: context.uri, line: pos.line, col: pos.col },
      });
      match = DECL_RE.exec(token.code);
    }
  }
  return declarations;
}
