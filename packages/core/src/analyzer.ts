import { isVoidElement } from "./ast";
import { tokenize } from "./lexer";

export interface Declaration {
  name: string;
  loc: { uri: string; line: number; col: number };
}

const DECL_KEYWORDS = new Set(["const", "let", "var", "function", "class"]);
const EXPR_PREFIX_KEYWORDS = new Set([
  "return",
  "typeof",
  "void",
  "delete",
  "new",
  "throw",
  "case",
  "in",
  "of",
  "instanceof",
  "yield",
  "await",
  "else",
  "do",
  "extends",
]);

function isJsNameStart(c: string | undefined): boolean {
  if (c === undefined) return false;
  const k = c.charCodeAt(0);
  return (k >= 65 && k <= 90) || (k >= 97 && k <= 122) || k === 95 || k === 36;
}

function isJsNamePart(c: string | undefined): boolean {
  if (c === undefined) return false;
  const k = c.charCodeAt(0);
  return (
    (k >= 65 && k <= 90) || (k >= 97 && k <= 122) || (k >= 48 && k <= 57) || k === 95 || k === 36
  );
}

function isWhitespace(c: string | undefined): boolean {
  return c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f" || c === "\v";
}

function skipQuoted(src: string, i: number): number {
  const quote = src[i];
  let j = i + 1;
  while (j < src.length) {
    const c = src[j];
    if (c === "\\") {
      j += 2;
      continue;
    }
    if (c === quote) return j + 1;
    if (c === "\n" || c === "\r") return j;
    j++;
  }
  return j;
}

function skipLineComment(src: string, i: number): number {
  let j = i + 2;
  while (j < src.length && src[j] !== "\n" && src[j] !== "\r") j++;
  return j;
}

function skipBlockComment(src: string, i: number): number {
  const end = src.indexOf("*/", i + 2);
  return end < 0 ? src.length : end + 2;
}

function skipBracedExpression(src: string, i: number): number {
  let depth = 1;
  let j = i + 1;
  while (j < src.length && depth > 0) {
    const c = src[j];
    if (c === '"' || c === "'") {
      j = skipQuoted(src, j);
      continue;
    }
    if (c === "`") {
      j = skipTemplate(src, j);
      continue;
    }
    if (c === "/" && src[j + 1] === "/") {
      j = skipLineComment(src, j);
      continue;
    }
    if (c === "/" && src[j + 1] === "*") {
      j = skipBlockComment(src, j);
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") depth--;
    j++;
  }
  return j;
}

function skipTemplate(src: string, i: number): number {
  let j = i + 1;
  while (j < src.length) {
    const c = src[j];
    if (c === "\\") {
      j += 2;
      continue;
    }
    if (c === "`") return j + 1;
    if (c === "$" && src[j + 1] === "{") {
      j = skipBracedExpression(src, j + 1);
      continue;
    }
    j++;
  }
  return j;
}

/** Returns the index after a regex literal, or -1 if `/` starts a division. */
function skipRegex(src: string, i: number): number {
  let j = i + 1;
  let inClass = false;
  while (j < src.length) {
    const c = src[j];
    if (c === "\\") {
      j += 2;
      continue;
    }
    if (c === "\n" || c === "\r") return -1;
    if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) {
      j++;
      while (j < src.length && /[A-Za-z]/.test(src[j])) j++;
      return j;
    }
    j++;
  }
  return -1;
}

function skipTrivia(src: string, i: number): number {
  let j = i;
  while (j < src.length) {
    if (isWhitespace(src[j])) {
      j++;
      continue;
    }
    if (src[j] === "/" && src[j + 1] === "/") {
      j = skipLineComment(src, j);
      continue;
    }
    if (src[j] === "/" && src[j + 1] === "*") {
      j = skipBlockComment(src, j);
      continue;
    }
    break;
  }
  return j;
}

function readIdentifierAt(src: string, i: number): { name: string; start: number; end: number } | null {
  if (!isJsNameStart(src[i])) return null;
  let j = i + 1;
  while (isJsNamePart(src[j])) j++;
  return { name: src.slice(i, j), start: i, end: j };
}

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

class JsDeclarationScanner {
  private brace = 0;
  private paren = 0;
  private bracket = 0;
  private statementStart = true;
  private lastKind: "value" | "operator" | null = null;
  private regexAllowed = true;

  constructor(
    private readonly uri: string,
    private readonly declarations: Declaration[],
  ) {}

  scan(code: string, start: { line: number; col: number }): void {
    let i = 0;
    while (i < code.length) {
      const c = code[i];

      if (c === "\n" || c === "\r") {
        this.breakLine();
        i++;
        continue;
      }
      if (isWhitespace(c)) {
        i++;
        continue;
      }
      if (c === "/" && code[i + 1] === "/") {
        i = skipLineComment(code, i);
        continue;
      }
      if (c === "/" && code[i + 1] === "*") {
        const end = skipBlockComment(code, i);
        if (code.slice(i, end).includes("\n")) this.breakLine();
        i = end;
        continue;
      }
      if (c === '"' || c === "'") {
        i = skipQuoted(code, i);
        this.completeValue();
        continue;
      }
      if (c === "`") {
        i = skipTemplate(code, i);
        this.completeValue();
        continue;
      }
      if (c === "/" && this.regexAllowed) {
        const end = skipRegex(code, i);
        if (end >= 0) {
          i = end;
          this.completeValue();
          continue;
        }
      }
      if (isJsNameStart(c)) {
        const id = readIdentifierAt(code, i)!;
        const word = id.name;
        const topLevel = this.atTopLevel();

        if (topLevel && this.statementStart && word === "async") {
          const next = readIdentifierAt(code, skipTrivia(code, id.end));
          if (next?.name === "function") {
            this.lastKind = "operator";
            this.regexAllowed = true;
            i = id.end;
            continue;
          }
        }

        if (topLevel && this.statementStart && DECL_KEYWORDS.has(word)) {
          this.collectDeclaration(code, word, id.end, start);
          this.statementStart = false;
          this.lastKind = "operator";
          this.regexAllowed = true;
          i = id.end;
          continue;
        }

        const prefix = EXPR_PREFIX_KEYWORDS.has(word);
        this.statementStart = false;
        this.lastKind = prefix ? "operator" : "value";
        this.regexAllowed = prefix;
        i = id.end;
        continue;
      }
      if (c >= "0" && c <= "9") {
        let j = i + 1;
        while (j < code.length && /[0-9A-Za-z_.]/.test(code[j])) j++;
        this.completeValue();
        i = j;
        continue;
      }
      if (c === "{") {
        this.brace++;
        this.statementStart = false;
        this.lastKind = "operator";
        this.regexAllowed = true;
        i++;
        continue;
      }
      if (c === "}") {
        if (this.brace > 0) this.brace--;
        this.statementStart = this.atTopLevel();
        this.lastKind = "value";
        this.regexAllowed = true;
        i++;
        continue;
      }
      if (c === "(") {
        this.paren++;
        this.statementStart = false;
        this.lastKind = "operator";
        this.regexAllowed = true;
        i++;
        continue;
      }
      if (c === ")") {
        if (this.paren > 0) this.paren--;
        this.completeValue();
        i++;
        continue;
      }
      if (c === "[") {
        this.bracket++;
        this.statementStart = false;
        this.lastKind = "operator";
        this.regexAllowed = true;
        i++;
        continue;
      }
      if (c === "]") {
        if (this.bracket > 0) this.bracket--;
        this.completeValue();
        i++;
        continue;
      }
      if (c === ";") {
        this.statementStart = this.atTopLevel();
        this.lastKind = "operator";
        this.regexAllowed = true;
        i++;
        continue;
      }
      if (c === "," || c === ".") {
        this.statementStart = false;
        this.lastKind = "operator";
        this.regexAllowed = c === ",";
        i++;
        continue;
      }
      if ((c === "+" && code[i + 1] === "+") || (c === "-" && code[i + 1] === "-")) {
        this.completeValue();
        i += 2;
        continue;
      }

      this.statementStart = false;
      this.lastKind = "operator";
      this.regexAllowed = true;
      i++;
    }
  }

  private atTopLevel(): boolean {
    return this.brace === 0 && this.paren === 0 && this.bracket === 0;
  }

  private breakLine(): void {
    if (this.atTopLevel() && this.lastKind === "value") {
      this.statementStart = true;
    }
  }

  private completeValue(): void {
    this.statementStart = false;
    this.lastKind = "value";
    this.regexAllowed = false;
  }

  private collectDeclaration(
    code: string,
    keyword: string,
    afterKeyword: number,
    start: { line: number; col: number },
  ): void {
    let at = skipTrivia(code, afterKeyword);
    if (keyword === "function" && code[at] === "*") {
      at = skipTrivia(code, at + 1);
    }
    const id = readIdentifierAt(code, at);
    if (id === null) return;
    const pos = positionAt(code, id.start, start);
    this.declarations.push({
      name: id.name,
      loc: { uri: this.uri, line: pos.line, col: pos.col },
    });
  }
}

/**
 * Top-level declarations found in top-level `<js>` blocks (SPEC.md §4.9).
 * Declarations inside functions, blocks, or `<js>` nested in markup/mixins are
 * local and must not become file symbols.
 */
export function collectDeclarations(source: string, context: { uri: string }): Declaration[] {
  const declarations: Declaration[] = [];
  const scanner = new JsDeclarationScanner(context.uri, declarations);
  let depth = 0;
  let pendingOpen: { name: string; mixinCall: boolean; depth: number } | null = null;
  let topLevelJs = false;

  for (const token of tokenize(source, { filename: context.uri })) {
    switch (token.kind) {
      case "tagOpen":
        pendingOpen = { name: token.name, mixinCall: token.mixinCall, depth };
        break;
      case "tagEnd":
        if (pendingOpen !== null) {
          topLevelJs =
            !pendingOpen.mixinCall &&
            pendingOpen.name === "js" &&
            pendingOpen.depth === 0 &&
            !token.selfClosing;
          const isVoid = !pendingOpen.mixinCall && isVoidElement(pendingOpen.name);
          if (!token.selfClosing && !isVoid) depth++;
          pendingOpen = null;
        }
        break;
      case "jsCode":
        if (topLevelJs) scanner.scan(token.code, token.loc);
        topLevelJs = false;
        break;
      case "tagClose":
        if (depth > 0) depth--;
        topLevelJs = false;
        break;
    }
  }

  return declarations;
}
