import { type SourceLoc, isVoidElement } from "./ast";
import { type AttrValueToken, type Token, tokenize } from "./lexer";
import { DEFAULT_INDENT } from "./options";

/**
 * Formatters — SPEC.md §6 (`format: "pretty"`) and §8 (`rmu fmt`).
 *
 * `formatSource` re-indents a .rmu file and reflows tag openings:
 * - an opening tag longer than `lineWidth` wraps one attribute per line, `>`
 *   aligned to the tag's indent, and the element's content/close tag move to
 *   their own lines;
 * - line breaks authored inside a tag are preserved (prettier-style: a wrapped
 *   tag is never collapsed back);
 * - quotes and spacing around `=` are normalized;
 * - runs of blank lines collapse to one;
 * - raw regions (`<js>`, `pre`, `script`, `style`, `textarea`), multi-line
 *   comments and silent comments survive byte for byte.
 *
 * `formatHtml` pretty-prints rendered HTML: one node per line, short text kept
 * inline, raw elements verbatim.
 */

export interface FormatOptions {
  indent?: number;
  lineWidth?: number;
}

const RAW_ELEMENTS = new Set(["pre", "textarea", "script", "style"]);
const DEFAULT_LINE_WIDTH = 100;

function indentUnit(opts: FormatOptions): string {
  return " ".repeat(opts.indent ?? DEFAULT_INDENT);
}

function lineWidthOf(opts: FormatOptions): number {
  return opts.lineWidth ?? DEFAULT_LINE_WIDTH;
}

function lineStartsOf(source: string): number[] {
  const starts = [0];
  for (let i = 0; i < source.length; i++) {
    if (source[i] === "\n") starts.push(i + 1);
  }
  return starts;
}

function offsetAt(starts: number[], loc: SourceLoc): number {
  return (starts[loc.line - 1] ?? 0) + loc.col - 1;
}

/* ------------------------------------------------------------------ *
 * Pass A — tag opening reflow / attribute normalization
 * ------------------------------------------------------------------ */

type AttrToken = Extract<Token, { kind: "attr" | "spread" }>;

function attrPiece(attr: Extract<Token, { kind: "attr" }>, source: string, starts: number[]): string {
  const from = offsetAt(starts, attr.loc);
  const to = offsetAt(starts, attr.endLoc);
  if (attr.loc.line !== attr.endLoc.line) return source.slice(from, to).trim();
  const value: AttrValueToken | null = attr.value;
  if (value === null) return attr.name;
  if (value.kind === "expr") return `${attr.name}={${value.expr}}`;
  if (value.quote === '"') return `${attr.name}="${value.raw}"`;
  if (!value.raw.includes('"')) return `${attr.name}="${value.raw}"`;
  return source.slice(from, to).trim();
}

/** Index of the tagClose matching the open ended at `after`, or null. */
function findClose(tokens: Token[], after: number, name: string): number | null {
  const stack: string[] = [name];
  let pending: Extract<Token, { kind: "tagOpen" }> | null = null;
  for (let k = after; k < tokens.length; k++) {
    const token = tokens[k];
    if (token.kind === "tagOpen") {
      pending = token;
      continue;
    }
    if (token.kind === "tagEnd") {
      if (pending !== null && !token.selfClosing && !isVoidElement(pending.name)) {
        stack.push(pending.name);
      }
      pending = null;
      continue;
    }
    if (token.kind === "tagClose") {
      const top = stack.pop();
      if (top !== name) return null;
      if (stack.length === 0) return k;
    }
  }
  return null;
}

function reflowTags(source: string, lineWidth: number): string {
  const starts = lineStartsOf(source);
  const tokens = tokenize(source, { filename: "<format>" });
  const edits: { from: number; to: number; text: string }[] = [];

  let i = 0;
  while (i < tokens.length) {
    const open = tokens[i];
    if (open.kind !== "tagOpen") {
      i++;
      continue;
    }
    const attrs: AttrToken[] = [];
    let j = i + 1;
    let end: Extract<Token, { kind: "tagEnd" }> | null = null;
    while (j < tokens.length) {
      const token = tokens[j];
      if (token.kind === "attr" || token.kind === "spread") {
        attrs.push(token);
        j++;
        continue;
      }
      if (token.kind === "tagEnd") end = token;
      break;
    }
    if (end === null) {
      i++;
      continue;
    }

    const from = offsetAt(starts, open.loc);
    const to = offsetAt(starts, end.endLoc);
    const original = source.slice(from, to);
    const plus = open.mixinCall ? "+" : "";
    const pieces = attrs.map((attr) =>
      attr.kind === "spread" ? `{...${attr.expr}}` : attrPiece(attr, source, starts),
    );
    const single = `<${plus}${open.name}${pieces.map((piece) => ` ${piece}`).join("")}${end.selfClosing ? "/>" : ">"}`;
    const originallyWrapped = original.includes("\n");

    let rebuilt = single;
    let wrapped = false;
    if (originallyWrapped || (single.length > lineWidth && attrs.length > 0)) {
      wrapped = true;
      rebuilt = [`<${plus}${open.name}`, ...pieces, end.selfClosing ? "/>" : ">"].join("\n");
      // The content that followed the opening tag moves to its own line.
      if (to < source.length && source[to] !== "\n") rebuilt += "\n";
    }
    if (rebuilt !== original) edits.push({ from, to, text: rebuilt });

    if (wrapped && !end.selfClosing) {
      const closeIndex = findClose(tokens, j + 1, open.name);
      if (closeIndex !== null) {
        const closeFrom = offsetAt(starts, tokens[closeIndex].loc);
        if (closeFrom > 0 && source[closeFrom - 1] !== "\n") {
          edits.push({ from: closeFrom, to: closeFrom, text: "\n" });
        }
      }
    }
    i = j + 1;
  }

  let out = source;
  for (let k = edits.length - 1; k >= 0; k--) {
    const edit = edits[k];
    out = out.slice(0, edit.from) + edit.text + out.slice(edit.to);
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Pass B — line re-indentation
 * ------------------------------------------------------------------ */

export function formatSource(source: string, opts: FormatOptions = {}): string {
  const unit = indentUnit(opts);
  const text = reflowTags(source.replace(/\r\n?/g, "\n"), lineWidthOf(opts));
  const lines = text.split("\n");
  const depthAt: (number | null)[] = new Array(lines.length).fill(null);
  const depthAfter: (number | null)[] = new Array(lines.length).fill(null);
  const keep: boolean[] = new Array(lines.length).fill(false);

  const mark = (line: number, depth: number): void => {
    const i = line - 1;
    if (i >= 0 && i < lines.length && depthAt[i] === null) depthAt[i] = depth;
  };
  const protect = (from: number, to: number): void => {
    for (let line = from; line <= to; line++) {
      if (line >= 1 && line <= lines.length) keep[line - 1] = true;
    }
  };

  let depth = 0;
  let raw = 0;
  let open: { name: string; depth: number; line: number; void: boolean } | null = null;

  for (const token of tokenize(text, { filename: "<format>" })) {
    switch (token.kind) {
      case "tagOpen":
        mark(token.loc.line, depth);
        open = {
          name: token.name,
          depth,
          line: token.loc.line,
          void: !token.mixinCall && isVoidElement(token.name),
        };
        break;
      case "attr":
      case "spread":
        if (open !== null && token.loc.line > open.line) mark(token.loc.line, open.depth + 1);
        break;
      case "tagEnd": {
        if (open === null) break;
        for (let line = open.line + 1; line <= token.loc.line; line++) {
          const loneClose = line === token.loc.line && /^\/?>$/.test(lines[line - 1].trim());
          mark(line, loneClose ? open.depth : open.depth + 1);
        }
        const name = open.name.toLowerCase();
        if (!token.selfClosing && !open.void) {
          depth++;
          if (name === "js" || RAW_ELEMENTS.has(name)) raw++;
        }
        open = null;
        break;
      }
      case "tagClose": {
        if (!isVoidElement(token.name)) depth = Math.max(0, depth - 1);
        if (raw > 0) raw--;
        mark(token.loc.line, depth);
        break;
      }
      case "jsCode":
        protect(token.loc.line + 1, token.endLoc.line);
        break;
      case "comment":
        mark(token.loc.line, depth);
        protect(token.loc.line + 1, token.endLoc.line);
        break;
      case "text":
        mark(token.loc.line, depth);
        if (raw > 0) protect(token.loc.line + 1, token.endLoc.line);
        break;
      default:
        mark(token.loc.line, depth);
        break;
    }
    const endLine = token.endLoc.line - 1;
    if (endLine >= 0 && endLine < lines.length) depthAfter[endLine] = depth;
  }

  let carried = 0;
  for (let i = 0; i < lines.length; i++) {
    if (depthAt[i] === null) depthAt[i] = carried;
    carried = depthAfter[i] ?? depthAt[i] ?? 0;
  }

  const out: string[] = [];
  let previousEmpty = false;
  for (let i = 0; i < lines.length; i++) {
    if (keep[i]) {
      out.push(lines[i]);
      previousEmpty = false;
      continue;
    }
    const trimmed = lines[i].trim();
    if (trimmed === "") {
      if (previousEmpty) continue;
      previousEmpty = true;
      out.push("");
      continue;
    }
    previousEmpty = false;
    out.push(unit.repeat(depthAt[i] ?? 0) + trimmed);
  }

  const joined = out.join("\n").replace(/\n+$/, "");
  return joined === "" ? "" : `${joined}\n`;
}

/* ------------------------------------------------------------------ *
 * HTML pretty printer
 * ------------------------------------------------------------------ */

type HtmlToken =
  | { kind: "text"; value: string }
  | { kind: "raw"; value: string }
  | { kind: "open"; name: string; source: string; selfClosing: boolean }
  | { kind: "close"; name: string; source: string };

function isNameStart(c: string | undefined): boolean {
  return c !== undefined && /[A-Za-z]/.test(c);
}

function tagEnd(html: string, start: number): number {
  let quote: string | null = null;
  for (let i = start + 1; i < html.length; i++) {
    const c = html[i];
    if (quote !== null) {
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      continue;
    }
    if (c === ">") return i + 1;
  }
  return html.length;
}

function startsTag(html: string, i: number): boolean {
  const next = html[i + 1];
  return next === "!" || next === "/" || isNameStart(next);
}

function tokenizeHtml(html: string): HtmlToken[] {
  const tokens: HtmlToken[] = [];
  let i = 0;
  while (i < html.length) {
    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4);
      const stop = end < 0 ? html.length : end + 3;
      tokens.push({ kind: "raw", value: html.slice(i, stop) });
      i = stop;
      continue;
    }
    if (html[i] === "<" && startsTag(html, i)) {
      if (html[i + 1] === "!") {
        const end = html.indexOf(">", i);
        const stop = end < 0 ? html.length : end + 1;
        tokens.push({ kind: "raw", value: html.slice(i, stop) });
        i = stop;
        continue;
      }
      const stop = tagEnd(html, i);
      const source = html.slice(i, stop);
      const closing = html[i + 1] === "/";
      const name = /^<\/?([^\s/>]+)/.exec(source)?.[1] ?? "";
      if (closing) tokens.push({ kind: "close", name, source });
      else {
        tokens.push({
          kind: "open",
          name,
          source,
          selfClosing: source.endsWith("/>") || isVoidElement(name),
        });
      }
      i = stop;
      continue;
    }
    let j = i + 1;
    while (j < html.length && !(html[j] === "<" && startsTag(html, j))) j++;
    tokens.push({ kind: "text", value: html.slice(i, j) });
    i = j;
  }
  return tokens;
}

function tokenSource(token: HtmlToken): string {
  return token.kind === "text" || token.kind === "raw" ? token.value : token.source;
}

const INLINE_TEXT_LIMIT = 80;

function printNodes(
  tokens: HtmlToken[],
  start: number,
  depth: number,
  unit: string,
  out: string[],
): number {
  let i = start;
  while (i < tokens.length) {
    const token = tokens[i];
    if (token.kind === "close") return i;
    const pad = unit.repeat(depth);
    if (token.kind === "text") {
      const value = token.value.replace(/\s+/g, " ").trim();
      if (value !== "") out.push(pad + value);
      i++;
      continue;
    }
    if (token.kind === "raw") {
      out.push(pad + token.value);
      i++;
      continue;
    }
    if (token.selfClosing) {
      out.push(pad + token.source);
      i++;
      continue;
    }
    if (RAW_ELEMENTS.has(token.name.toLowerCase())) {
      let j = i + 1;
      let inner = "";
      while (j < tokens.length) {
        const innerToken = tokens[j];
        if (innerToken.kind === "close" && innerToken.name === token.name) break;
        inner += tokenSource(innerToken);
        j++;
      }
      const closing = j < tokens.length ? tokenSource(tokens[j]) : `</${token.name}>`;
      out.push(pad + token.source + inner + closing);
      i = j + 1;
      continue;
    }
    const next = tokens[i + 1];
    const after = tokens[i + 2];
    if (
      next !== undefined &&
      next.kind === "text" &&
      after !== undefined &&
      after.kind === "close" &&
      after.name === token.name
    ) {
      const value = next.value.trim();
      if (value !== "" && !value.includes("\n") && value.length <= INLINE_TEXT_LIMIT) {
        out.push(pad + token.source + value + after.source);
        i += 3;
        continue;
      }
    }
    if (next !== undefined && next.kind === "close" && next.name === token.name) {
      out.push(pad + token.source + next.source);
      i += 2;
      continue;
    }
    out.push(pad + token.source);
    const end = printNodes(tokens, i + 1, depth + 1, unit, out);
    const closing = tokens[end];
    out.push(
      pad + (closing !== undefined && closing.kind === "close" ? closing.source : `</${token.name}>`),
    );
    i = end + 1;
  }
  return i;
}

export function formatHtml(html: string, opts: FormatOptions = {}): string {
  const out: string[] = [];
  printNodes(tokenizeHtml(html), 0, 0, indentUnit(opts), out);
  const joined = out.join("\n");
  return joined === "" ? "" : `${joined}\n`;
}
