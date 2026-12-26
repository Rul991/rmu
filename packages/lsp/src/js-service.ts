import { dirname, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  collectDeclarations,
  parse,
  tokenize,
  walk,
  type ProgramNode,
  type ResolvedModule,
} from "@rulmarkup/core";
import type * as ts from "typescript";
import {
  type CompletionItem,
  CompletionItemKind,
  type Diagnostic,
  DiagnosticSeverity,
  type Location,
  type Position,
  type Range,
} from "vscode-languageserver/node";
import type { Analysis } from "./analysis";
import { loadTypeScript } from "./typescript-runtime";

/**
 * TypeScript Language Service integration for `<js>` blocks and RMU
 * expressions (`{}` attributes, `#{}` / `!{}` interpolations).
 *
 * Every `.rmu` document is projected into a virtual `.js` file:
 * - the original prefix has the same length and line structure (only `<js>`
 *   bodies keep their characters; markup is blanked to spaces), so JS offsets
 *   in the prefix equal RMU source offsets;
 * - RMU scope symbols/mixins are appended after the source;
 * - each RMU expression is appended as an `async function` fragment, with a
 *   mapping between RMU offsets and its virtual offsets.
 */

interface JsRange {
  from: number;
  to: number;
}

interface ExpressionRange extends JsRange {
  /** `for` init/inc code runs as statements; everything else is an expression. */
  statement?: boolean;
}

interface ExpressionFragment {
  sourceFrom: number;
  sourceTo: number;
  virtualFrom: number;
  virtualTo: number;
}

interface VirtualDocument {
  filename: string;
  virtualName: string;
  text: string;
  sourceLength: number;
  ranges: JsRange[];
  fragments: ExpressionFragment[];
  lineStarts: number[];
}

interface LocatedOffset {
  virtualOffset: number;
  fragment: ExpressionFragment | null;
}

interface LexicalScope {
  bodyFrom: number;
  bodyTo: number;
  declarations: string[];
  needsItemHelper: boolean;
}

interface FileRecord {
  text: string;
  version: number;
}

const files = new Map<string, FileRecord>();
let documents = new WeakMap<Analysis, VirtualDocument | null>();
let tsModule: typeof ts | null | undefined;
let service: ts.LanguageService | null = null;
let enabled = true;

export function setJsServiceEnabled(value: boolean): void {
  if (enabled === value) return;
  enabled = value;
  if (!enabled) {
    service?.dispose();
    service = null;
    files.clear();
    documents = new WeakMap<Analysis, VirtualDocument | null>();
  }
}

export function isJsServiceEnabled(): boolean {
  return enabled;
}

function atLineStart(text: string, index: number): boolean {
  let i = index - 1;
  while (i >= 0 && (text[i] === " " || text[i] === "\t")) i--;
  return i < 0 || text[i] === "\n";
}

function findJsRanges(source: string): JsRange[] {
  const ranges: JsRange[] = [];
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    if (c === "<" && source.startsWith("<!--", i)) {
      const end = source.indexOf("-->", i + 4);
      if (end < 0) break;
      i = end + 3;
      continue;
    }
    if (c === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      if (end < 0) break;
      i = end + 2;
      continue;
    }
    if (c === "/" && source[i + 1] === "/" && atLineStart(source, i)) {
      const end = source.indexOf("\n", i + 2);
      if (end < 0) break;
      i = end + 1;
      continue;
    }
    if (c !== "<") {
      i++;
      continue;
    }
    const raw = /^<(script|style)(?=[\s>])/i.exec(source.slice(i));
    if (raw !== null) {
      const tagEnd = source.indexOf(">", i + raw[0].length);
      if (tagEnd < 0) break;
      if (/\/\s*$/.test(source.slice(i, tagEnd))) {
        i = tagEnd + 1;
        continue;
      }
      const close = new RegExp(`</${raw[1]}\\s*>`, "i").exec(source.slice(tagEnd + 1));
      if (close === null) break;
      i = tagEnd + 1 + close.index + close[0].length;
      continue;
    }
    const js = /^<js(?=[\s>/])/i.exec(source.slice(i));
    if (js !== null) {
      const tagEnd = source.indexOf(">", i + js[0].length);
      if (tagEnd < 0) break;
      if (/\/\s*$/.test(source.slice(i, tagEnd))) {
        i = tagEnd + 1;
        continue;
      }
      const from = tagEnd + 1;
      const close = /<\/js\s*>/i.exec(source.slice(from));
      if (close === null) {
        ranges.push({ from, to: source.length });
        break;
      }
      ranges.push({ from, to: from + close.index });
      i = from + close.index + close[0].length;
      continue;
    }
    i++;
  }
  return ranges;
}

function lineStartsOf(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") starts.push(i + 1);
  }
  return starts;
}

function positionAt(lineStarts: number[], offset: number): Position {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStarts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo, character: offset - lineStarts[lo] };
}

/* ------------------------------------------------------------------ *
 * Expression range extraction
 * ------------------------------------------------------------------ */

function skipQuoted(source: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < source.length) {
    if (source[i] === "\\") {
      i += 2;
      continue;
    }
    if (source[i] === quote) return i + 1;
    i++;
  }
  return -1;
}

function findMatchingBrace(source: string, open: number): number {
  let depth = 0;
  let i = open;
  while (i < source.length) {
    const c = source[i];
    if (c === "'" || c === '"') {
      const next = skipQuoted(source, i, c);
      if (next < 0) return -1;
      i = next;
      continue;
    }
    if (c === "`") {
      const next = skipTemplateLiteral(source, i);
      if (next < 0) return -1;
      i = next;
      continue;
    }
    if (c === "/" && source[i + 1] === "/") {
      const nl = source.indexOf("\n", i + 2);
      i = nl < 0 ? source.length : nl;
      continue;
    }
    if (c === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      if (end < 0) return -1;
      i = end + 2;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

function skipTemplateLiteral(source: string, start: number): number {
  let i = start + 1;
  while (i < source.length) {
    const c = source[i];
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === "`") return i + 1;
    if (c === "$" && source[i + 1] === "{") {
      const close = findMatchingBrace(source, i + 1);
      if (close < 0) return -1;
      i = close + 1;
      continue;
    }
    i++;
  }
  return -1;
}

function endOfLine(source: string, from: number): number {
  const nl = source.indexOf("\n", from);
  return nl < 0 ? source.length : nl;
}

function normalizeRanges<T extends JsRange>(ranges: T[], sourceLength: number): T[] {
  const valid = ranges
    .filter((range) => range.from >= 0 && range.to > range.from && range.to <= sourceLength)
    .sort((a, b) => a.from - b.from);
  const out: T[] = [];
  let lastTo = -1;
  for (const range of valid) {
    if (range.from < lastTo) continue;
    out.push(range);
    lastTo = range.to;
  }
  return out;
}

function expressionRangesFromTokens(source: string, filename: string): ExpressionRange[] | null {
  let tokens;
  try {
    tokens = tokenize(source, { filename });
  } catch {
    return null;
  }
  const starts = lineStartsOf(source);
  const offsetAt = (loc: { line: number; col: number }): number =>
    (starts[loc.line - 1] ?? 0) + loc.col - 1;
  const ranges: ExpressionRange[] = [];
  const addInterp = (
    loc: { line: number; col: number },
    endLoc: { line: number; col: number } | undefined,
  ): void => {
    if (endLoc === undefined) return;
    const from = offsetAt(loc) + 2;
    const to = offsetAt(endLoc) - 1;
    if (to > from) ranges.push({ from, to });
  };
  let currentTag = "";

  for (const token of tokens) {
    if (token.kind === "tagOpen") {
      currentTag = token.mixinCall ? `+${token.name}` : token.name;
      continue;
    }
    if (token.kind === "interp") {
      addInterp(token.loc, token.endLoc);
      continue;
    }
    if (token.kind === "attr") {
      const value = token.value;
      if (value === null) continue;
      if (value.kind === "expr") {
        const start = offsetAt(token.loc);
        const end = offsetAt(token.endLoc);
        const open = source.indexOf("{", start);
        const close = source.lastIndexOf("}", end - 1);
        if (open >= 0 && close > open && close < end) {
          const statement =
            currentTag.toLowerCase() === "for" && (token.name === "init" || token.name === "inc");
          ranges.push({ from: open + 1, to: close, statement });
        }
      } else {
        for (const part of value.parts) {
          if (part.kind === "interp") addInterp(part.loc, part.endLoc);
        }
      }
      continue;
    }
    if (token.kind === "spread") {
      const start = offsetAt(token.loc);
      const end = offsetAt(token.endLoc);
      const inner = source.slice(start + 1, Math.max(start + 1, end - 1));
      const dots = inner.indexOf("...");
      if (dots >= 0) {
        const from = start + 1 + dots + 3;
        const to = end - 1;
        if (to > from) ranges.push({ from, to });
      }
    }
  }
  return normalizeRanges(ranges, source.length);
}

function attrNameBefore(source: string, brace: number): { tag: string; attr: string } {
  let end = brace - 1;
  while (end >= 0 && (source[end] === " " || source[end] === "\t")) end--;
  if (end < 0 || source[end] !== "=") return { tag: "", attr: "" };
  let attrEnd = end;
  while (attrEnd >= 0 && (source[attrEnd] === " " || source[attrEnd] === "\t")) attrEnd--;
  const attrStart = attrEnd;
  while (attrEnd >= 0 && /[A-Za-z0-9_:.-]/.test(source[attrEnd])) attrEnd--;
  const attr = source.slice(attrEnd + 1, attrStart + 1);
  let tagStart = source.lastIndexOf("<", brace);
  while (tagStart > 0 && source[tagStart - 1] === "\\") tagStart = source.lastIndexOf("<", tagStart - 1);
  const tagMatch = /^<([A-Za-z][A-Za-z0-9:.-]*)/.exec(source.slice(Math.max(0, tagStart)));
  return { tag: tagMatch?.[1]?.toLowerCase() ?? "", attr };
}

/** Lenient scanner used while the document still has parse errors/unclosed braces. */
function expressionRangesManual(source: string): ExpressionRange[] {
  const jsRanges = findJsRanges(source);
  const ranges: ExpressionRange[] = [];
  let jsIndex = 0;
  let i = 0;
  while (i < source.length) {
    while (jsIndex < jsRanges.length && jsRanges[jsIndex].to <= i) jsIndex++;
    if (jsIndex < jsRanges.length && i >= jsRanges[jsIndex].from && i < jsRanges[jsIndex].to) {
      i = jsRanges[jsIndex].to;
      continue;
    }
    const c = source[i];
    if (c === "<" && source.startsWith("<!--", i)) {
      const end = source.indexOf("-->", i + 4);
      if (end < 0) break;
      i = end + 3;
      continue;
    }
    if (c === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      if (end < 0) break;
      i = end + 2;
      continue;
    }
    if (c === "/" && source[i + 1] === "/" && atLineStart(source, i)) {
      const end = source.indexOf("\n", i + 2);
      if (end < 0) break;
      i = end + 1;
      continue;
    }
    if ((c === "#" || c === "!") && source[i + 1] === "{") {
      const open = i + 1;
      const close = findMatchingBrace(source, open);
      if (close >= 0) {
        if (close > open + 1) ranges.push({ from: open + 1, to: close });
        i = close + 1;
        continue;
      }
      const end = endOfLine(source, open + 1);
      if (end > open + 1) ranges.push({ from: open + 1, to: end });
      i = Math.max(end, i + 1);
      continue;
    }
    if (c === "{") {
      const after = source.slice(i + 1);
      const spread = /^\s*\.\.\./.exec(after);
      let prev = i - 1;
      while (prev >= 0 && (source[prev] === " " || source[prev] === "\t")) prev--;
      const attrExpr = prev >= 0 && source[prev] === "=";
      if (attrExpr || spread !== null) {
        const close = findMatchingBrace(source, i);
        const from = spread !== null ? i + 1 + spread[0].length : i + 1;
        const names = attrExpr ? attrNameBefore(source, i) : { tag: "", attr: "" };
        const statement =
          names.tag === "for" && (names.attr === "init" || names.attr === "inc");
        if (close >= 0) {
          if (close > from) ranges.push({ from, to: close, statement });
          i = close + 1;
          continue;
        }
        const end = endOfLine(source, from);
        if (end > from) ranges.push({ from, to: end, statement });
        i = Math.max(end, i + 1);
        continue;
      }
    }
    i++;
  }
  return normalizeRanges(ranges, source.length);
}

/* ------------------------------------------------------------------ *
 * Virtual document projection
 * ------------------------------------------------------------------ */

function findTagEnd(source: string, start: number): number {
  let i = start;
  let quote: string | null = null;
  let braces = 0;
  while (i < source.length) {
    const c = source[i];
    if (quote !== null) {
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === quote) quote = null;
      i++;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      i++;
      continue;
    }
    if (c === "`") {
      const next = skipTemplateLiteral(source, i);
      if (next < 0) return source.length;
      i = next;
      continue;
    }
    if (c === "{") braces++;
    else if (c === "}") braces = Math.max(0, braces - 1);
    else if (c === ">" && braces === 0) return i + 1;
    i++;
  }
  return source.length;
}

function offsetOfLoc(lineStarts: number[], loc: { line: number; col: number }): number {
  return (lineStarts[loc.line - 1] ?? 0) + loc.col - 1;
}

function parseProgram(analysis: Analysis, filename: string): ProgramNode | null {
  if (analysis.resolved !== null) return analysis.resolved.entry.program;
  try {
    return parse(analysis.text, { filename });
  } catch {
    return null;
  }
}

function collectLexicalScopes(
  analysis: Analysis,
  filename: string,
  lineStarts: number[],
): LexicalScope[] {
  const program = parseProgram(analysis, filename);
  if (program === null) return [];
  const scopes: LexicalScope[] = [];
  walk(program, (node) => {
    if ((node.kind !== "each" && node.kind !== "for") || node.endLoc === undefined) return;
    const start = offsetOfLoc(lineStarts, node.loc);
    const end = offsetOfLoc(lineStarts, node.endLoc);
    const bodyFrom = findTagEnd(analysis.text, start);
    if (bodyFrom >= end) return;
    if (node.kind === "each") {
      scopes.push({
        bodyFrom,
        bodyTo: end,
        declarations: [`const ${node.as} = __rmu_item(${node.of});`],
        needsItemHelper: true,
      });
    } else if (node.init !== null && node.init.trim() !== "") {
      const init = node.init.trim();
      scopes.push({
        bodyFrom,
        bodyTo: end,
        declarations: [init.endsWith(";") ? init : `${init};`],
        needsItemHelper: false,
      });
    }
  });
  return scopes.sort((a, b) => a.bodyFrom - b.bodyFrom || b.bodyTo - a.bodyTo);
}

const ITEM_HELPER = `/**
 * @template T
 * @param {Iterable<T>} iterable
 * @returns {T}
 */
function __rmu_item(iterable) {
  return /** @type {any} */ (iterable[Symbol.iterator]().next().value);
}`;

function moduleFilePath(module: ResolvedModule): string {
  return module.uri.startsWith("file://") ? fileURLToPath(module.uri) : module.uri;
}

/** Dependencies get a separate virtual module file so they never collide with an open entry file. */
function dependencyVirtualName(module: ResolvedModule): string {
  return `${moduleFilePath(module)}.dep.js`;
}

function relativeImport(fromVirtualName: string, toVirtualName: string): string {
  let rel = relative(dirname(fromVirtualName), toVirtualName).split(sep).join("/");
  if (!rel.startsWith(".")) rel = `./${rel}`;
  return rel;
}

/**
 * Imports, local mixin stubs and (for dependency modules) exports. Statement
 * ordering does not matter: ES imports/exports are hoisted and can legally
 * appear after statements in a module.
 */
function buildSupportLines(
  module: ResolvedModule,
  isEntry: boolean,
  currentVirtualName: string,
): string[] {
  const lines: string[] = [];
  const emitted = new Set<string>();
  const namedByTarget = new Map<string, { spec: string; names: string[] }>();

  for (const imp of module.imports) {
    const targetVirtual = dependencyVirtualName(imp.target);
    const spec = relativeImport(currentVirtualName, targetVirtual);
    for (const binding of imp.bindings) {
      if (emitted.has(binding.name)) continue;
      emitted.add(binding.name);
      const directNamespace =
        binding.kind === "namespace" && binding.target === imp.target;
      if (directNamespace) {
        lines.push(`import * as ${binding.name} from ${JSON.stringify(spec)};`);
        continue;
      }
      let group = namedByTarget.get(spec);
      if (group === undefined) {
        group = { spec, names: [] };
        namedByTarget.set(spec, group);
      }
      group.names.push(
        binding.exportName === binding.name
          ? binding.name
          : `${binding.exportName} as ${binding.name}`,
      );
    }
  }
  for (const group of namedByTarget.values()) {
    if (group.names.length > 0) {
      lines.push(`import { ${group.names.join(", ")} } from ${JSON.stringify(group.spec)};`);
    }
  }

  const declared = new Set<string>();
  try {
    for (const decl of collectDeclarations(module.source, { uri: module.uri })) {
      declared.add(decl.name);
    }
  } catch {
    /* incomplete template — synthesis still works without this set */
  }
  for (const mixinName of module.mixins.keys()) {
    if (declared.has(mixinName)) continue;
    lines.push(`function ${mixinName}() {}`);
  }

  if (!isEntry) {
    const exports = [...module.exports.keys()];
    lines.push(exports.length > 0 ? `export { ${exports.join(", ")} };` : "export {};");
  }
  return lines;
}

function maskSource(source: string, ranges: JsRange[]): string {
  const chars: string[] = new Array<string>(source.length);
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    chars[i] = c === "\n" || c === "\r" ? c : " ";
  }
  for (const range of ranges) {
    for (let i = range.from; i < range.to; i++) chars[i] = source[i];
  }
  return chars.join("");
}

function buildDependencyText(module: ResolvedModule): string {
  const virtualName = dependencyVirtualName(module);
  const ranges = findJsRanges(module.source);
  let text = maskSource(module.source, ranges);
  const support = buildSupportLines(module, false, virtualName);
  if (support.length > 0) text += `\n// rmu module\n${support.join("\n")}\n`;
  return text;
}

function syncDependency(module: ResolvedModule): void {
  const virtualName = dependencyVirtualName(module);
  const text = buildDependencyText(module);
  const existing = files.get(virtualName);
  if (existing === undefined || existing.text !== text) {
    files.set(virtualName, { text, version: (existing?.version ?? 0) + 1 });
  }
}

function buildVirtualText(
  analysis: Analysis,
  ranges: JsRange[],
  expressionRanges: ExpressionRange[],
  lineStarts: number[],
  virtualName: string,
): { text: string; fragments: ExpressionFragment[] } {
  const filename = analysis.filename.startsWith("file://")
    ? fileURLToPath(analysis.filename)
    : analysis.filename;
  let text = maskSource(analysis.text, ranges);
  const entry = analysis.resolved?.entry;
  if (entry !== undefined) {
    const support = buildSupportLines(entry, true, virtualName);
    if (support.length > 0) text += `\n// rmu scope\n${support.join("\n")}\n`;
  }

  const lexicalScopes = collectLexicalScopes(analysis, filename, lineStarts);
  const activeScopes = expressionRanges.map((range) =>
    lexicalScopes.filter(
      (scope) => range.from >= scope.bodyFrom && range.from < scope.bodyTo,
    ),
  );
  if (activeScopes.some((scopes) => scopes.some((scope) => scope.needsItemHelper))) {
    text += `\n${ITEM_HELPER}\n`;
  }

  const fragments: ExpressionFragment[] = [];
  for (let index = 0; index < expressionRanges.length; index++) {
    const range = expressionRanges[index];
    const content = analysis.text.slice(range.from, range.to);
    const scopes = activeScopes[index];
    const fragmentIndex = fragments.length;
    const declarationLines = scopes.flatMap((scope) => scope.declarations);

    if (range.statement === true) {
      text += `\n// rmu expression ${fragmentIndex}\nasync function __rmu_expr_${fragmentIndex}() {\n`;
      for (const line of declarationLines) text += `  ${line}\n`;
    } else {
      text += `\n// rmu expression ${fragmentIndex}\n`;
      if (declarationLines.length > 0) {
        text += `const __rmu_expr_${fragmentIndex} = (() => {\n`;
        for (const line of declarationLines) text += `  ${line}\n`;
        text += `  return (\n`;
      } else {
        text += `const __rmu_expr_${fragmentIndex} = (\n`;
      }
    }
    const virtualFrom = text.length;
    text += content;
    const virtualTo = text.length;
    if (range.statement === true) {
      text += "\n}\n";
    } else if (declarationLines.length > 0) {
      text += "\n  );\n})();\n";
    } else {
      text += "\n);\n";
    }
    fragments.push({
      sourceFrom: range.from,
      sourceTo: range.to,
      virtualFrom,
      virtualTo,
    });
  }
  return { text, fragments };
}

function removeVirtual(virtualName: string): void {
  if (files.delete(virtualName) && files.size === 0 && service !== null) {
    service.dispose();
    service = null;
  }
}

function syncDocument(analysis: Analysis): VirtualDocument | null {
  if (!enabled) return null;
  const cached = documents.get(analysis);
  if (cached !== undefined) return cached;

  const filename = analysis.filename.startsWith("file://")
    ? fileURLToPath(analysis.filename)
    : analysis.filename;
  const virtualName = `${filename}.js`;
  const ranges = findJsRanges(analysis.text);
  const expressionRanges =
    expressionRangesFromTokens(analysis.text, filename) ??
    expressionRangesManual(analysis.text);
  if (ranges.length === 0 && expressionRanges.length === 0) {
    removeVirtual(virtualName);
    documents.set(analysis, null);
    return null;
  }
  const lineStarts = lineStartsOf(analysis.text);
  if (analysis.resolved !== null) {
    for (const dependency of analysis.resolved.dependencies) syncDependency(dependency);
  }
  const { text, fragments } = buildVirtualText(
    analysis,
    ranges,
    expressionRanges,
    lineStarts,
    virtualName,
  );
  const existing = files.get(virtualName);
  if (existing === undefined || existing.text !== text) {
    files.set(virtualName, { text, version: (existing?.version ?? 0) + 1 });
  }
  const doc: VirtualDocument = {
    filename,
    virtualName,
    text,
    sourceLength: analysis.text.length,
    ranges,
    fragments,
    lineStarts,
  };
  documents.set(analysis, doc);
  return doc;
}

function locateOffset(doc: VirtualDocument, offset: number): LocatedOffset | null {
  for (const range of doc.ranges) {
    if (offset >= range.from && offset <= range.to) {
      return { virtualOffset: offset, fragment: null };
    }
  }
  for (const fragment of doc.fragments) {
    if (offset >= fragment.sourceFrom && offset <= fragment.sourceTo) {
      return {
        virtualOffset: fragment.virtualFrom + (offset - fragment.sourceFrom),
        fragment,
      };
    }
  }
  return null;
}

function mapVirtualRange(
  doc: VirtualDocument,
  virtualOffset: number,
  length: number,
): { from: number; to: number } | null {
  // The virtual prefix mirrors `<js>` bodies at their original offsets.
  if (
    virtualOffset <= doc.sourceLength &&
    doc.ranges.some((range) => virtualOffset >= range.from && virtualOffset <= range.to)
  ) {
    const from = Math.max(0, virtualOffset);
    const to = Math.min(doc.sourceLength, from + Math.max(0, length));
    return { from, to };
  }
  for (const fragment of doc.fragments) {
    if (virtualOffset >= fragment.virtualFrom && virtualOffset <= fragment.virtualTo + 1) {
      const clampedVirtual = Math.min(virtualOffset, fragment.virtualTo);
      const from = fragment.sourceFrom + (clampedVirtual - fragment.virtualFrom);
      const to = Math.min(
        fragment.sourceTo,
        from + Math.max(0, length - Math.max(0, virtualOffset - fragment.virtualTo)),
      );
      return { from, to: Math.max(from, to) };
    }
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * Language service
 * ------------------------------------------------------------------ */

function createHost(ts: typeof import("typescript")): ts.LanguageServiceHost {
  const options: ts.CompilerOptions = {
    allowJs: true,
    checkJs: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    moduleDetection: ts.ModuleDetectionKind.Force,
    strict: false,
    noImplicitAny: false,
    skipLibCheck: true,
    types: [],
  };
  return {
    getScriptFileNames: () => [...files.keys()],
    getScriptVersion: (fileName) => {
      const record = files.get(fileName);
      return record === undefined ? "0" : String(record.version);
    },
    getScriptSnapshot: (fileName) => {
      const record = files.get(fileName);
      if (record !== undefined) return ts.ScriptSnapshot.fromString(record.text);
      const text = ts.sys.readFile(fileName);
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
    getCurrentDirectory: () => process.cwd(),
    getCompilationSettings: () => options,
    getDefaultLibFileName: (opts) => ts.getDefaultLibFilePath(opts),
    fileExists: (fileName) => files.has(fileName) || ts.sys.fileExists(fileName),
    readFile: (fileName) => files.get(fileName)?.text ?? ts.sys.readFile(fileName),
    readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists,
    getDirectories: ts.sys.getDirectories,
    useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
  };
}

function getService(): { ts: typeof import("typescript"); service: ts.LanguageService } | null {
  if (!enabled) return null;
  if (tsModule === undefined) tsModule = loadTypeScript();
  if (tsModule === null) return null;
  const ts = tsModule;
  if (service === null) service = ts.createLanguageService(createHost(ts));
  return { ts, service };
}

export function removeJsDocument(filename: string): void {
  const path = filename.startsWith("file://") ? fileURLToPath(filename) : filename;
  removeVirtual(`${path}.js`);
}

function mapCompletionKind(ts: typeof import("typescript"), kind: string): CompletionItemKind {
  switch (kind) {
    case ts.ScriptElementKind.memberFunctionElement:
    case ts.ScriptElementKind.memberGetAccessorElement:
    case ts.ScriptElementKind.memberSetAccessorElement:
    case ts.ScriptElementKind.callSignatureElement:
    case ts.ScriptElementKind.constructSignatureElement:
      return CompletionItemKind.Method;
    case ts.ScriptElementKind.functionElement:
    case ts.ScriptElementKind.localFunctionElement:
      return CompletionItemKind.Function;
    case ts.ScriptElementKind.classElement:
    case ts.ScriptElementKind.localClassElement:
      return CompletionItemKind.Class;
    case ts.ScriptElementKind.interfaceElement:
      return CompletionItemKind.Interface;
    case ts.ScriptElementKind.enumElement:
      return CompletionItemKind.Enum;
    case ts.ScriptElementKind.enumMemberElement:
      return CompletionItemKind.EnumMember;
    case ts.ScriptElementKind.constElement:
      return CompletionItemKind.Constant;
    case ts.ScriptElementKind.variableElement:
    case ts.ScriptElementKind.localVariableElement:
    case ts.ScriptElementKind.variableUsingElement:
    case ts.ScriptElementKind.variableAwaitUsingElement:
    case ts.ScriptElementKind.letElement:
    case ts.ScriptElementKind.parameterElement:
      return CompletionItemKind.Variable;
    case ts.ScriptElementKind.memberVariableElement:
    case ts.ScriptElementKind.memberAccessorVariableElement:
      return CompletionItemKind.Property;
    case ts.ScriptElementKind.keyword:
    case ts.ScriptElementKind.primitiveType:
      return CompletionItemKind.Keyword;
    case ts.ScriptElementKind.moduleElement:
    case ts.ScriptElementKind.externalModuleName:
      return CompletionItemKind.Module;
    case ts.ScriptElementKind.typeElement:
    case ts.ScriptElementKind.typeParameterElement:
      return CompletionItemKind.TypeParameter;
    case ts.ScriptElementKind.constructorImplementationElement:
      return CompletionItemKind.Constructor;
    case ts.ScriptElementKind.label:
      return CompletionItemKind.Reference;
    default:
      return CompletionItemKind.Text;
  }
}

/** TypeScript-backed completions inside `<js>` blocks or expressions; null = fallback. */
export function jsCompletionsFor(
  analysis: Analysis,
  offset: number,
  prefix: string,
  member: boolean,
): CompletionItem[] | null {
  const doc = syncDocument(analysis);
  if (doc === null) return null;
  const located = locateOffset(doc, offset);
  if (located === null) return null;
  const loaded = getService();
  if (loaded === null) return null;
  const { ts, service: svc } = loaded;
  try {
    const info = svc.getCompletionsAtPosition(doc.virtualName, located.virtualOffset, {
      includeCompletionsForModuleExports: false,
      includeCompletionsWithInsertText: true,
      allowIncompleteCompletions: true,
    });
    if (info === undefined) return null;
    if (member && !info.isMemberCompletion) return [];
    const items: CompletionItem[] = [];
    const seen = new Set<string>();
    for (const entry of info.entries) {
      if (entry.kind === ts.ScriptElementKind.warning) continue;
      if (!entry.name.startsWith(prefix)) continue;
      if (seen.has(entry.name)) continue;
      seen.add(entry.name);
      const item: CompletionItem = {
        label: entry.name,
        kind: mapCompletionKind(ts, entry.kind),
      };
      if (entry.insertText !== undefined && entry.insertText !== entry.name) {
        item.insertText = entry.insertText;
      }
      if (entry.filterText !== undefined) item.filterText = entry.filterText;
      items.push(item);
    }
    return items;
  } catch {
    return null;
  }
}

/** TypeScript-backed hover inside `<js>` or expressions. */
export function jsHoverFor(analysis: Analysis, offset: number): string | null {
  const doc = syncDocument(analysis);
  if (doc === null) return null;
  const located = locateOffset(doc, offset);
  if (located === null) return null;
  const loaded = getService();
  if (loaded === null) return null;
  const { ts, service: svc } = loaded;
  try {
    let info = svc.getQuickInfoAtPosition(doc.virtualName, located.virtualOffset);
    if (info === undefined && offset > 0 && /[\w$]/.test(analysis.text[offset - 1] ?? "")) {
      const previous = locateOffset(doc, offset - 1);
      if (previous !== null) {
        info = svc.getQuickInfoAtPosition(doc.virtualName, previous.virtualOffset);
      }
    }
    if (info === undefined) return null;
    const display = ts.displayPartsToString(info.displayParts ?? []);
    if (display === "") return null;
    const parts = [`\`\`\`js\n${display}\n\`\`\``];
    const documentation = ts.displayPartsToString(info.documentation ?? []);
    if (documentation !== "") parts.push(documentation);
    if (info.tags !== undefined && info.tags.length > 0) {
      const tags = info.tags
        .map((tag) => {
          const text = tag.text === undefined ? "" : ts.displayPartsToString(tag.text);
          return `@${tag.name}${text === "" ? "" : ` ${text}`}`;
        })
        .join("\n");
      if (tags !== "") parts.push(tags);
    }
    return parts.join("\n\n");
  } catch {
    return null;
  }
}

/** TypeScript-backed definitions inside `<js>` or expressions. */
export function jsDefinitionFor(analysis: Analysis, offset: number): Location | null {
  const doc = syncDocument(analysis);
  if (doc === null) return null;
  const located = locateOffset(doc, offset);
  if (located === null) return null;
  const loaded = getService();
  if (loaded === null) return null;
  const { service: svc } = loaded;
  try {
    let defs = svc.getDefinitionAtPosition(doc.virtualName, located.virtualOffset);
    if ((defs === undefined || defs.length === 0) && offset > 0 && /[\w$]/.test(analysis.text[offset - 1] ?? "")) {
      const previous = locateOffset(doc, offset - 1);
      if (previous !== null) defs = svc.getDefinitionAtPosition(doc.virtualName, previous.virtualOffset);
    }
    if (defs === undefined) return null;
    for (const def of defs) {
      if (def.fileName !== doc.virtualName) continue;
      const mapped = mapVirtualRange(doc, def.textSpan.start, def.textSpan.length);
      if (mapped === null) continue;
      if (mapped.from < 0 || mapped.from > doc.sourceLength) continue;
      const range: Range = {
        start: positionAt(doc.lineStarts, Math.min(doc.sourceLength, mapped.from)),
        end: positionAt(doc.lineStarts, Math.min(doc.sourceLength, mapped.to)),
      };
      return { uri: pathToFileURL(doc.filename).href, range };
    }
    return null;
  } catch {
    return null;
  }
}

const IGNORED_SEMANTIC_CODES = new Set([
  2304, // Cannot find name (render data is injected via `with` at runtime)
  2307, // Cannot find module
  2552, // Cannot find name 'item'. Did you mean 'items'? (loop/mixin locals)
  2580, // Cannot find name 'require'
  2584, // Cannot find name 'module'
  2591, // Cannot find name 'global'
  7016, // Could not find a declaration file for module
  18004, // No value exists in scope for the shorthand property 'x'
]);

/** TypeScript syntactic/semantic diagnostics restricted to `<js>`/expression ranges. */
export function jsDiagnosticsFor(analysis: Analysis): Diagnostic[] {
  const doc = syncDocument(analysis);
  if (doc === null) return [];
  const loaded = getService();
  if (loaded === null) return [];
  const { ts, service: svc } = loaded;
  try {
    const raw = [
      ...svc.getSyntacticDiagnostics(doc.virtualName),
      ...svc.getSemanticDiagnostics(doc.virtualName),
    ];
    const seen = new Set<string>();
    const out: Diagnostic[] = [];
    for (const diagnostic of raw) {
      if (diagnostic.start === undefined) continue;
      if (
        typeof diagnostic.code === "number" &&
        IGNORED_SEMANTIC_CODES.has(diagnostic.code)
      ) {
        continue;
      }
      const mapped = mapVirtualRange(doc, diagnostic.start, diagnostic.length ?? 1);
      if (mapped === null) continue;
      if (mapped.from < 0 || mapped.from > doc.sourceLength) continue;
      const start = Math.min(doc.sourceLength, mapped.from);
      const end = Math.min(doc.sourceLength, Math.max(start, mapped.to));
      const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
      const key = `${start}:${end - start}:${message}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        range: {
          start: positionAt(doc.lineStarts, start),
          end: positionAt(doc.lineStarts, end),
        },
        severity:
          diagnostic.category === ts.DiagnosticCategory.Error
            ? DiagnosticSeverity.Error
            : diagnostic.category === ts.DiagnosticCategory.Warning
              ? DiagnosticSeverity.Warning
              : diagnostic.category === ts.DiagnosticCategory.Suggestion
                ? DiagnosticSeverity.Hint
                : DiagnosticSeverity.Information,
        code: diagnostic.code,
        source: "rmu-js",
        message,
      });
    }
    return out;
  } catch {
    return [];
  }
}
