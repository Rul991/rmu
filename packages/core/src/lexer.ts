import type { InterpExprPart, InterpPart, SourceLoc } from "./ast";
import { RmuError } from "./errors";
import { DEFAULT_FILENAME, type ParseOptions } from "./options";

/**
 * Lexer — SPEC.md §4 and §5 (step 1).
 *
 * Emits a flat token stream; parser.ts turns it into the AST.
 * JS payloads (`{expr}`, `#{…}`, `!{…}`, `<js>`) are scanned with awareness of strings,
 * template literals (including `${…}`), comments and nested brackets.
 *
 * Text-mode rules (see README "Decisions"):
 * - `//` is a silent comment only at the start of a line; the whole line is removed.
 * - `/* … *\/` is a silent comment anywhere in text.
 * - `<!-- … -->` is emitted verbatim (no interpolation).
 * - `<js>` is raw JS; `<script>` / `<style>` are raw text with interpolation.
 */

export type Fail = (message: string, offset: number) => never;

export type AttrValueToken =
  | { kind: "string"; parts: InterpPart[]; raw: string; quote: '"' | "'" | null }
  | { kind: "expr"; expr: string };

interface TokenBase {
  loc: SourceLoc;
  endLoc: SourceLoc;
}

export type Token =
  | ({ kind: "text"; value: string } & TokenBase)
  | ({ kind: "interp"; expr: string; escape: boolean } & TokenBase)
  | ({ kind: "tagOpen"; name: string; mixinCall: boolean } & TokenBase)
  | ({ kind: "tagClose"; name: string; mixinCall: boolean } & TokenBase)
  | ({ kind: "attr"; name: string; value: AttrValueToken | null } & TokenBase)
  | ({ kind: "spread"; expr: string } & TokenBase)
  | ({ kind: "tagEnd"; selfClosing: boolean } & TokenBase)
  | ({ kind: "comment"; value: string } & TokenBase)
  | ({ kind: "doctype"; value: string } & TokenBase)
  | ({ kind: "jsCode"; code: string } & TokenBase)
  | ({ kind: "eof" } & TokenBase);

const JS_TAG = "js";
const RAW_TEXT_TAGS = new Set(["script", "style"]);

function isWs(c: string | undefined): boolean {
  return c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f";
}

function isNameStart(c: string | undefined): boolean {
  if (c === undefined) return false;
  const k = c.charCodeAt(0);
  return (k >= 65 && k <= 90) || (k >= 97 && k <= 122) || k === 95 || k === 36;
}

function isNameChar(c: string | undefined): boolean {
  if (c === undefined) return false;
  const k = c.charCodeAt(0);
  return (
    (k >= 65 && k <= 90) ||
    (k >= 97 && k <= 122) ||
    (k >= 48 && k <= 57) ||
    k === 45 ||
    k === 58 ||
    k === 95 ||
    k === 46 ||
    k === 36
  );
}

function skipString(src: string, i: number, fail: Fail): number {
  const quote = src[i];
  let j = i + 1;
  while (j < src.length) {
    const c = src[j];
    if (c === "\\") {
      j += 2;
      continue;
    }
    if (c === quote) return j + 1;
    j++;
  }
  return fail("Unterminated string literal", i);
}

function skipTemplate(src: string, i: number, fail: Fail): number {
  let j = i + 1;
  while (j < src.length) {
    const c = src[j];
    if (c === "\\") {
      j += 2;
      continue;
    }
    if (c === "`") return j + 1;
    if (c === "$" && src[j + 1] === "{") {
      j = matchBrace(src, j + 1, fail);
      continue;
    }
    j++;
  }
  return fail("Unterminated template literal", i);
}

/** Stops on the newline (the newline itself is left for the caller). */
function skipLineComment(src: string, i: number): number {
  let j = i + 2;
  while (j < src.length && src[j] !== "\n") j++;
  return j;
}

function skipBlockComment(src: string, i: number, fail: Fail): number {
  const end = src.indexOf("*/", i + 2);
  if (end < 0) return fail("Unterminated block comment: expected '*/'", i);
  return end + 2;
}

/** `src[i]` must be `{`; returns the index right after the matching `}`. */
export function matchBrace(src: string, i: number, fail: Fail): number {
  let depth = 0;
  let j = i;
  while (j < src.length) {
    const c = src[j];
    if (c === "{") {
      depth++;
      j++;
      continue;
    }
    if (c === "}") {
      depth--;
      j++;
      if (depth === 0) return j;
      continue;
    }
    if (c === '"' || c === "'") {
      j = skipString(src, j, fail);
      continue;
    }
    if (c === "`") {
      j = skipTemplate(src, j, fail);
      continue;
    }
    if (c === "/" && src[j + 1] === "/") {
      j = skipLineComment(src, j);
      continue;
    }
    if (c === "/" && src[j + 1] === "*") {
      j = skipBlockComment(src, j, fail);
      continue;
    }
    j++;
  }
  return fail("Unterminated '{': expected a matching '}'", i);
}

function isAssignPrefix(c: string | undefined): boolean {
  return c !== undefined && "=!<>+-*/%&|^".includes(c);
}

/**
 * Splits JS source on a top-level separator (used for mixin `args`).
 * When the separator is `=`, comparison/arrow/compound operators are not separators.
 */
export function splitTopLevel(
  code: string,
  separator: string,
  fail: Fail,
): { value: string; offset: number }[] {
  const out: { value: string; offset: number }[] = [];
  const isAssign = separator === "=";
  let depth = 0;
  let start = 0;
  let i = 0;
  while (i < code.length) {
    const c = code[i];
    if (c === '"' || c === "'") {
      i = skipString(code, i, fail);
      continue;
    }
    if (c === "`") {
      i = skipTemplate(code, i, fail);
      continue;
    }
    if (c === "/" && code[i + 1] === "/") {
      i = skipLineComment(code, i);
      continue;
    }
    if (c === "/" && code[i + 1] === "*") {
      i = skipBlockComment(code, i, fail);
      continue;
    }
    if (c === "{" || c === "[" || c === "(") {
      depth++;
      i++;
      continue;
    }
    if (c === "}" || c === "]" || c === ")") {
      depth--;
      i++;
      continue;
    }
    if (c === separator && depth === 0) {
      const operator = isAssign && (code[i + 1] === "=" || code[i + 1] === ">" || isAssignPrefix(code[i - 1]));
      if (!operator) {
        out.push({ value: code.slice(start, i), offset: start });
        start = i + 1;
      }
    }
    i++;
  }
  out.push({ value: code.slice(start), offset: start });
  return out;
}

class Lexer {
  private readonly src: string;
  private readonly len: number;
  private readonly file: string;
  private readonly lineStarts: number[] = [0];
  private readonly tokens: Token[] = [];
  private readonly fail: Fail;
  private pos = 0;

  constructor(source: string, file: string) {
    this.src = source;
    this.len = source.length;
    this.file = file;
    for (let i = 0; i < source.length; i++) {
      if (source[i] === "\n") this.lineStarts.push(i + 1);
    }
    this.fail = (message, offset) => {
      throw this.error("invalid-js", message, offset);
    };
  }

  run(): Token[] {
    while (this.pos < this.len) {
      const c = this.src[this.pos];
      const n = this.src[this.pos + 1];
      if (c === "<") {
        if (n === "!" && this.src.startsWith("<!--", this.pos)) {
          this.readHtmlComment();
          continue;
        }
        if (n === "!") {
          this.readBangDecl();
          continue;
        }
        if (n === "/") {
          this.readCloseTag();
          continue;
        }
        if (n === "+" || isNameStart(n)) {
          this.readOpenTag();
          continue;
        }
      }
      if ((c === "#" || c === "!") && n === "{") {
        const part = this.readInterpPart();
        this.tokens.push({
          kind: "interp",
          expr: part.expr,
          escape: part.escape,
          loc: part.loc,
          endLoc: part.endLoc ?? part.loc,
        });
        continue;
      }
      this.readText();
    }
    const eof = this.locAt(this.len);
    this.tokens.push({ kind: "eof", loc: eof, endLoc: eof });
    return this.tokens;
  }

  private locAt(offset: number): SourceLoc {
    const at = Math.max(0, Math.min(offset, this.len));
    let lo = 0;
    let hi = this.lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.lineStarts[mid] <= at) lo = mid;
      else hi = mid - 1;
    }
    return { file: this.file, line: lo + 1, col: at - this.lineStarts[lo] + 1 };
  }

  private error(code: string, message: string, offset: number, hint?: string): RmuError {
    return new RmuError({ code, message, loc: this.locAt(offset), category: "parse", hint });
  }

  private skipWhitespace(): void {
    while (this.pos < this.len && isWs(this.src[this.pos])) this.pos++;
  }

  /** Only whitespace between the line start and the current position? */
  private atLineStart(): boolean {
    let j = this.pos - 1;
    while (j >= 0 && (this.src[j] === " " || this.src[j] === "\t")) j--;
    return j < 0 || this.src[j] === "\n";
  }

  private readText(): void {
    let buf = "";
    let bufStart = -1;
    const flush = (): void => {
      if (buf.length > 0) {
        this.tokens.push({
          kind: "text",
          value: buf,
          loc: this.locAt(bufStart),
          endLoc: this.locAt(bufStart + buf.length),
        });
      }
      buf = "";
      bufStart = -1;
    };

    while (this.pos < this.len) {
      const c = this.src[this.pos];
      const n = this.src[this.pos + 1];
      if (c === "<" && (n === "!" || n === "/" || n === "+" || isNameStart(n))) break;
      if ((c === "#" || c === "!") && n === "{") break;
      if (c === "/" && n === "/" && this.atLineStart()) {
        // Remove the whole comment line: indentation + comment + newline.
        buf = buf.replace(/[ \t]+$/, "");
        flush();
        let j = this.pos + 2;
        while (j < this.len && this.src[j] !== "\n") j++;
        this.pos = j < this.len ? j + 1 : j;
        continue;
      }
      if (c === "/" && n === "*") {
        flush();
        const end = this.src.indexOf("*/", this.pos + 2);
        if (end < 0) {
          throw this.error("unterminated-comment", "Unterminated comment: expected '*/'", this.pos);
        }
        this.pos = end + 2;
        continue;
      }
      if (bufStart < 0) bufStart = this.pos;
      buf += c;
      this.pos++;
    }
    flush();
  }

  private readHtmlComment(): void {
    const start = this.pos;
    const end = this.src.indexOf("-->", start + 4);
    if (end < 0) {
      throw this.error("unterminated-comment", "Unterminated HTML comment: expected '-->'", start);
    }
    this.pos = end + 3;
    this.tokens.push({
      kind: "comment",
      value: this.src.slice(start + 4, end),
      loc: this.locAt(start),
      endLoc: this.locAt(this.pos),
    });
  }

  private readBangDecl(): void {
    const start = this.pos;
    const end = this.src.indexOf(">", start + 2);
    if (end < 0) {
      throw this.error("unterminated-doctype", "Unterminated declaration: expected '>'", start);
    }
    this.pos = end + 1;
    this.tokens.push({
      kind: "doctype",
      value: this.src.slice(start, this.pos),
      loc: this.locAt(start),
      endLoc: this.locAt(this.pos),
    });
  }

  private readOpenTag(): void {
    const start = this.pos;
    this.pos++;
    let mixinCall = false;
    if (this.src[this.pos] === "+") {
      mixinCall = true;
      this.pos++;
    }
    const nameStart = this.pos;
    if (!isNameStart(this.src[this.pos])) {
      throw this.error("invalid-tag-name", "Expected a tag name after '<'", nameStart);
    }
    while (this.pos < this.len && isNameChar(this.src[this.pos])) this.pos++;
    const name = this.src.slice(nameStart, this.pos);
    this.tokens.push({
      kind: "tagOpen",
      name,
      mixinCall,
      loc: this.locAt(start),
      endLoc: this.locAt(this.pos),
    });

    const selfClosing = this.readAttributes(name, start);
    if (!selfClosing) {
      if (name === JS_TAG) this.readJsContent(start);
      else if (RAW_TEXT_TAGS.has(name.toLowerCase())) this.readRawText(name, start);
    }
  }

  private readCloseTag(): void {
    const start = this.pos;
    this.pos += 2;
    let mixinCall = false;
    if (this.src[this.pos] === "+") {
      mixinCall = true;
      this.pos++;
    }
    const nameStart = this.pos;
    if (!isNameStart(this.src[this.pos])) {
      throw this.error("invalid-tag-name", "Expected a tag name after '</'", nameStart);
    }
    while (this.pos < this.len && isNameChar(this.src[this.pos])) this.pos++;
    const name = this.src.slice(nameStart, this.pos);
    this.skipWhitespace();
    if (this.src[this.pos] !== ">") {
      throw this.error("unclosed-tag", `Unterminated closing tag </${name}>: expected '>'`, start);
    }
    this.pos++;
    this.tokens.push({
      kind: "tagClose",
      name,
      mixinCall,
      loc: this.locAt(start),
      endLoc: this.locAt(this.pos),
    });
  }

  /** Reads attributes up to `>` / `/>`; returns whether the tag is self-closing. */
  private readAttributes(tagName: string, tagStart: number): boolean {
    while (true) {
      this.skipWhitespace();
      if (this.pos >= this.len) {
        throw this.error("unclosed-tag", `Unterminated tag <${tagName}>: expected '>'`, tagStart);
      }
      const c = this.src[this.pos];
      if (c === ">") {
        const at = this.pos;
        this.pos++;
        this.tokens.push({
          kind: "tagEnd",
          selfClosing: false,
          loc: this.locAt(at),
          endLoc: this.locAt(this.pos),
        });
        return false;
      }
      if (c === "/" && this.src[this.pos + 1] === ">") {
        const at = this.pos;
        this.pos += 2;
        this.tokens.push({
          kind: "tagEnd",
          selfClosing: true,
          loc: this.locAt(at),
          endLoc: this.locAt(this.pos),
        });
        return true;
      }
      if (c === "{") {
        const at = this.pos;
        const end = matchBrace(this.src, at, this.fail);
        const inner = this.src.slice(at + 1, end - 1).trim();
        if (!inner.startsWith("...")) {
          throw this.error("expected-spread", "Expected a spread attribute: {...obj}", at);
        }
        const expr = inner.slice(3).trim();
        if (expr === "") {
          throw this.error("empty-expression", "Expected an expression after '...'", at);
        }
        this.pos = end;
        this.tokens.push({
          kind: "spread",
          expr,
          loc: this.locAt(at),
          endLoc: this.locAt(end),
        });
        continue;
      }

      const attrStart = this.pos;
      const name = this.readAttrName();
      let value: AttrValueToken | null = null;
      const beforeWs = this.pos;
      this.skipWhitespace();
      if (this.src[this.pos] === "=") {
        this.pos++;
        this.skipWhitespace();
        value = this.readAttrValue(name, attrStart);
      } else {
        this.pos = beforeWs;
      }
      this.tokens.push({
        kind: "attr",
        name,
        value,
        loc: this.locAt(attrStart),
        endLoc: this.locAt(this.pos),
      });
    }
  }

  private readAttrName(): string {
    const start = this.pos;
    while (this.pos < this.len) {
      const c = this.src[this.pos];
      if (
        isWs(c) ||
        c === "=" ||
        c === ">" ||
        c === "<" ||
        c === "{" ||
        c === "}" ||
        c === '"' ||
        c === "'" ||
        c === "`"
      ) {
        break;
      }
      if (c === "/" && this.src[this.pos + 1] === ">") break;
      this.pos++;
    }
    if (this.pos === start) {
      throw this.error("expected-attribute", "Expected an attribute name, '>' or '/>'", start);
    }
    const name = this.src.slice(start, this.pos);
    if (name.includes("#") || name.includes("!")) {
      throw this.error(
        "invalid-attribute-name",
        `Interpolation is not supported in attribute names ('${name}')`,
        start,
      );
    }
    return name;
  }

  private readAttrValue(name: string, attrStart: number): AttrValueToken {
    const c = this.src[this.pos];
    if (c === '"' || c === "'") return this.readQuotedValue(c);
    if (c === "{") {
      const at = this.pos;
      const end = matchBrace(this.src, at, this.fail);
      const expr = this.src.slice(at + 1, end - 1).trim();
      if (expr === "") {
        throw this.error("empty-expression", `Expected a JS expression for attribute '${name}'`, at);
      }
      this.pos = end;
      return { kind: "expr", expr };
    }
    if (c === undefined || c === ">" || (c === "/" && this.src[this.pos + 1] === ">")) {
      throw this.error("expected-attribute-value", `Attribute '${name}' expects a value after '='`, attrStart);
    }
    return this.readUnquotedValue(name);
  }

  private readQuotedValue(quote: '"' | "'"): AttrValueToken {
    const start = this.pos;
    this.pos++;
    const parts: InterpPart[] = [];
    let buf = "";
    let bufStart = this.pos;
    const flush = (): void => {
      if (buf.length > 0) parts.push({ kind: "text", value: buf, loc: this.locAt(bufStart) });
      buf = "";
    };
    while (this.pos < this.len) {
      const c = this.src[this.pos];
      if (c === quote) {
        flush();
        const raw = this.src.slice(start + 1, this.pos);
        this.pos++;
        return { kind: "string", parts, raw, quote };
      }
      if ((c === "#" || c === "!") && this.src[this.pos + 1] === "{") {
        flush();
        parts.push(this.readInterpPart());
        bufStart = this.pos;
        continue;
      }
      if (buf.length === 0) bufStart = this.pos;
      buf += c;
      this.pos++;
    }
    throw this.error("unterminated-attribute", `Unterminated attribute value: expected ${quote}`, start);
  }

  private readUnquotedValue(name: string): AttrValueToken {
    const start = this.pos;
    const parts: InterpPart[] = [];
    let buf = "";
    let bufStart = start;
    const flush = (): void => {
      if (buf.length > 0) parts.push({ kind: "text", value: buf, loc: this.locAt(bufStart) });
      buf = "";
    };
    while (this.pos < this.len) {
      const c = this.src[this.pos];
      if (isWs(c) || c === ">" || c === "<") break;
      if (c === "/" && this.src[this.pos + 1] === ">") break;
      if ((c === "#" || c === "!") && this.src[this.pos + 1] === "{") {
        flush();
        parts.push(this.readInterpPart());
        bufStart = this.pos;
        continue;
      }
      if (buf.length === 0) bufStart = this.pos;
      buf += c;
      this.pos++;
    }
    flush();
    if (parts.length === 0) {
      throw this.error("expected-attribute-value", `Attribute '${name}' expects a value after '='`, start);
    }
    return { kind: "string", parts, raw: this.src.slice(start, this.pos), quote: null };
  }

  private readInterpPart(): InterpExprPart {
    const start = this.pos;
    const escape = this.src[start] === "#";
    const end = matchBrace(this.src, start + 1, this.fail);
    const expr = this.src.slice(start + 2, end - 1).trim();
    if (expr === "") {
      const open = escape ? "#{" : "!{";
      throw this.error("empty-expression", `Expected an expression inside '${open}'`, start);
    }
    this.pos = end;
    return {
      kind: "interp",
      expr,
      escape,
      loc: this.locAt(start),
      endLoc: this.locAt(end),
    };
  }

  /** `<js>` body: verbatim, no interpolation, no comment stripping (§4.5). */
  private readJsContent(tagStart: number): void {
    const close = this.findRawClose(JS_TAG);
    if (close < 0) {
      throw this.error("unclosed-tag", "Unclosed <js> block: expected </js>", tagStart);
    }
    this.tokens.push({
      kind: "jsCode",
      code: this.src.slice(this.pos, close),
      loc: this.locAt(this.pos),
      endLoc: this.locAt(close),
    });
    this.pos = close;
  }

  /** `<script>` / `<style>` body: raw text, but interpolation still works. */
  private readRawText(name: string, tagStart: number): void {
    const close = this.findRawClose(name);
    if (close < 0) {
      throw this.error("unclosed-tag", `Unclosed <${name}>: expected </${name}>`, tagStart);
    }
    let buf = "";
    let bufStart = this.pos;
    const flush = (end: number): void => {
      if (buf.length > 0) {
        this.tokens.push({
          kind: "text",
          value: buf,
          loc: this.locAt(bufStart),
          endLoc: this.locAt(end),
        });
      }
      buf = "";
    };
    while (this.pos < close) {
      const c = this.src[this.pos];
      if ((c === "#" || c === "!") && this.src[this.pos + 1] === "{") {
        flush(this.pos);
        const part = this.readInterpPart();
        this.tokens.push({
          kind: "interp",
          expr: part.expr,
          escape: part.escape,
          loc: part.loc,
          endLoc: part.endLoc ?? part.loc,
        });
        bufStart = this.pos;
        continue;
      }
      if (buf.length === 0) bufStart = this.pos;
      buf += c;
      this.pos++;
    }
    flush(this.pos);
  }

  /** Index of the matching `</name…>` (ASCII case-insensitive), or -1. */
  private findRawClose(name: string): number {
    const needle = `</${name}`;
    let from = this.pos;
    while (from < this.len) {
      const idx = this.src.indexOf("</", from);
      if (idx < 0) return -1;
      if (this.matchesCI(needle, idx)) {
        let j = idx + needle.length;
        while (j < this.len && isWs(this.src[j])) j++;
        if (this.src[j] === ">") return idx;
      }
      from = idx + 2;
    }
    return -1;
  }

  private matchesCI(needle: string, at: number): boolean {
    if (at + needle.length > this.len) return false;
    for (let k = 0; k < needle.length; k++) {
      if ((this.src.charCodeAt(at + k) | 32) !== (needle.charCodeAt(k) | 32)) return false;
    }
    return true;
  }
}

export function tokenize(source: string, opts: ParseOptions = {}): Token[] {
  return new Lexer(source, opts.filename ?? DEFAULT_FILENAME).run();
}
