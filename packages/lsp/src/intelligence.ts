import { readdirSync } from "node:fs";
import { dirname, resolve as resolvePath } from "node:path";
import { pathToFileURL } from "node:url";
import {
  type CompletionItem,
  CompletionItemKind,
  InsertTextFormat,
  type Location,
} from "vscode-languageserver/node";
import {
  type MixinDefNode,
  type Node,
  type ResolvedProgram,
  type SymbolBinding,
  walk,
} from "@rulmarkup/core";
import { type Analysis, type RmuContext, wordAt } from "./analysis";
import { jsCompletionsFor, jsDefinitionFor, jsHoverFor } from "./js-service";
import {
  CONSTRUCT_ATTRS,
  GLOBAL_ATTRS,
  HTML_TAGS,
  STRING_ATTRS,
  attrDoc,
  constructDoc,
  mdnTag,
} from "./docs";

/** Everything IntelliSense needs is derived from the resolved entry program. */
export function uriFor(file: string): string {
  if (file.startsWith("file://")) return file;
  return pathToFileURL(file).href;
}

function rootOf(analysis: Analysis): string {
  return analysis.resolved?.options.root ?? dirname(analysis.filename);
}

function filter(items: CompletionItem[], prefix: string): CompletionItem[] {
  if (prefix === "") return items;
  return items.filter((item) => String(item.label).startsWith(prefix));
}

function snippet(label: string, body: string): CompletionItem {
  return {
    label,
    kind: CompletionItemKind.Snippet,
    insertTextFormat: InsertTextFormat.Snippet,
    insertText: body,
  };
}

function plain(label: string, kind: CompletionItemKind): CompletionItem {
  return { label, kind };
}

function escapeSnippet(text: string): string {
  return text.replace(/[$}\\]/g, "\\$&");
}

function blockSlotChildren(node: Node): Node[] {
  switch (node.kind) {
    case "program":
    case "tag":
      return node.children;
    case "if": {
      const out: Node[] = [];
      for (const branch of node.branches) out.push(...branch.body);
      if (node.alternate !== null) out.push(...node.alternate);
      return out;
    }
    case "while":
    case "each":
    case "for":
      return node.body;
    case "block":
      return node.children;
    default:
      return [];
  }
}

/**
 * Finds the slots a mixin exposes: `<block />` (default) and
 * `<block name="…">` (named). Blocks inside nested mixin calls belong to those
 * calls, not to the current mixin, so they are not visited.
 */
function collectMixinBlocks(def: MixinDefNode): { hasDefault: boolean; named: string[] } {
  let hasDefault = false;
  const named: string[] = [];
  const seen = new Set<string>();

  const visit = (node: Node): void => {
    if (node.kind === "block") {
      if (node.name === null) hasDefault = true;
      else if (!seen.has(node.name)) {
        seen.add(node.name);
        named.push(node.name);
      }
      return;
    }
    if (node.kind === "mixinCall") return;
    for (const child of blockSlotChildren(node)) visit(child);
  };

  for (const child of def.body) visit(child);
  return { hasDefault, named };
}

/**
 * Mixin completion inserts a call snippet:
 * - without slots: self-closing `name args />$0`;
 * - with only a default `<block />`: `<+name args>$0</+name>`;
 * - with named slots: a paired call pre-populated with `<block name="…">`
 *   entries and, when present, the default slot content placeholder.
 * Required arguments get numbered placeholders first.
 */
function mixinCompletion(
  name: string,
  binding: SymbolBinding,
  namespace: string | null = null,
): CompletionItem {
  const params = binding.mixinDef?.params ?? [];
  const required = params.filter(
    (param) =>
      !param.pattern.startsWith("{") &&
      !param.pattern.startsWith("...") &&
      param.default === null,
  );
  let nextTabstop = 1;
  const requiredPlaceholders = required.map(
    (param) => `${escapeSnippet(param.pattern)}={$${nextTabstop++}}`,
  );
  const detail = binding.mixinDef?.args;
  const escapedName = escapeSnippet(name);
  const fullName = namespace === null ? name : `${namespace}.${name}`;
  const closingName = escapeSnippet(fullName);

  const blocks = binding.mixinDef === undefined
    ? { hasDefault: false, named: [] as string[] }
    : collectMixinBlocks(binding.mixinDef);
  const hasBody = blocks.hasDefault || blocks.named.length > 0;
  let insertText: string;

  if (!hasBody) {
    const args = requiredPlaceholders.length > 0 ? `${requiredPlaceholders.join(" ")} ` : "";
    insertText = `${escapedName} ${args}$0/>`;
  } else if (blocks.named.length === 0) {
    const args = requiredPlaceholders.length > 0 ? ` ${requiredPlaceholders.join(" ")}` : "";
    insertText = `${escapedName}${args}>$0</+${closingName}>`;
  } else {
    const args = requiredPlaceholders.length > 0 ? ` ${requiredPlaceholders.join(" ")}` : "";
    const lines = blocks.named.map((blockName) => {
      const safeName = escapeSnippet(blockName).replace(/"/g, "&quot;");
      return `<block name="${safeName}">$${nextTabstop++}</block>`;
    });
    if (blocks.hasDefault) lines.push("$0");
    const body = lines.map((line) => `\n\t${line}`).join("");
    insertText = `${escapedName}${args}>${body}\n</+${closingName}>`;
  }

  const item: CompletionItem = {
    label: name,
    kind: CompletionItemKind.Function,
    insertTextFormat: InsertTextFormat.Snippet,
    insertText,
  };
  if (detail !== undefined && detail !== null && detail.trim() !== "") {
    item.detail = `(${detail})`;
  }
  return item;
}

const JS_KEYWORDS = [
  "async", "await", "break", "case", "catch", "class", "const", "continue",
  "debugger", "default", "delete", "do", "else", "export", "extends", "finally",
  "for", "function", "if", "import", "in", "instanceof", "let", "new", "return",
  "static", "super", "switch", "this", "throw", "try", "typeof", "var", "void",
  "while", "with", "yield",
];

const JS_LITERALS = ["true", "false", "null", "undefined", "NaN", "Infinity", "globalThis"];

const JS_GLOBALS: [string, CompletionItemKind][] = [
  ["Array", CompletionItemKind.Class],
  ["BigInt", CompletionItemKind.Class],
  ["Boolean", CompletionItemKind.Class],
  ["Date", CompletionItemKind.Class],
  ["Error", CompletionItemKind.Class],
  ["JSON", CompletionItemKind.Module],
  ["Map", CompletionItemKind.Class],
  ["Math", CompletionItemKind.Module],
  ["Number", CompletionItemKind.Class],
  ["Object", CompletionItemKind.Class],
  ["Promise", CompletionItemKind.Class],
  ["RegExp", CompletionItemKind.Class],
  ["Set", CompletionItemKind.Class],
  ["String", CompletionItemKind.Class],
  ["Symbol", CompletionItemKind.Class],
  ["URL", CompletionItemKind.Class],
  ["URLSearchParams", CompletionItemKind.Class],
  ["WeakMap", CompletionItemKind.Class],
  ["WeakSet", CompletionItemKind.Class],
  ["console", CompletionItemKind.Variable],
  ["decodeURI", CompletionItemKind.Function],
  ["decodeURIComponent", CompletionItemKind.Function],
  ["encodeURI", CompletionItemKind.Function],
  ["encodeURIComponent", CompletionItemKind.Function],
  ["fetch", CompletionItemKind.Function],
  ["isFinite", CompletionItemKind.Function],
  ["isNaN", CompletionItemKind.Function],
  ["parseFloat", CompletionItemKind.Function],
  ["parseInt", CompletionItemKind.Function],
  ["setInterval", CompletionItemKind.Function],
  ["clearInterval", CompletionItemKind.Function],
  ["setTimeout", CompletionItemKind.Function],
  ["clearTimeout", CompletionItemKind.Function],
  ["structuredClone", CompletionItemKind.Function],
];

const JS_MEMBERS: Record<string, string[]> = {
  Array: ["from", "isArray", "of"],
  console: ["debug", "error", "info", "log", "table", "time", "timeEnd", "warn"],
  Date: ["now", "parse", "UTC"],
  JSON: ["parse", "stringify"],
  Math: ["E", "PI", "abs", "ceil", "floor", "max", "min", "random", "round", "sign", "sqrt"],
  Number: ["isFinite", "isInteger", "isNaN", "isSafeInteger", "parseFloat", "parseInt"],
  Object: ["assign", "create", "entries", "freeze", "fromEntries", "hasOwn", "keys", "values"],
  Promise: ["all", "allSettled", "any", "race", "reject", "resolve"],
  RegExp: ["escape"],
  String: ["fromCharCode", "fromCodePoint", "raw"],
};

function jsItems(ctx: RmuContext, scope: Map<string, SymbolBinding> | undefined): CompletionItem[] {
  if (ctx.member !== null) {
    const members = JS_MEMBERS[ctx.member] ?? [];
    const kind = ctx.member === "Math" || ctx.member === "JSON" || ctx.member === "Object" || ctx.member === "Array"
      ? CompletionItemKind.Method
      : CompletionItemKind.Property;
    return filter(members.map((name) => plain(name, kind)), ctx.prefix);
  }
  const items: CompletionItem[] = [];
  const seen = new Set<string>();
  const add = (label: string, kind: CompletionItemKind): void => {
    if (seen.has(label)) return;
    seen.add(label);
    items.push(plain(label, kind));
  };
  if (scope !== undefined) {
    for (const [name, binding] of scope) {
      const kind =
        binding.kind === "mixin"
          ? CompletionItemKind.Function
          : binding.kind === "namespace"
            ? CompletionItemKind.Module
            : CompletionItemKind.Variable;
      add(name, kind);
    }
  }
  for (const keyword of JS_KEYWORDS) add(keyword, CompletionItemKind.Keyword);
  for (const literal of JS_LITERALS) add(literal, CompletionItemKind.Value);
  for (const [name, kind] of JS_GLOBALS) add(name, kind);
  return filter(items, ctx.prefix);
}

const CONSTRUCT_SNIPPETS: Record<string, string> = {
  if: "<if cond={${1:condition}}>\n\t$0\n</if>",
  elif: "<elif cond={${1:condition}}>\n\t$0\n</elif>",
  else: "<else>\n\t$0\n</else>",
  each: '<each of={${1:items}} as="${2:el}">\n\t$0\n</each>',
  while: "<while cond={${1:condition}}>\n\t$0\n</while>",
  for: "<for init={${1:let i = 0}} cond={${2:i < 10}} inc={${3:i++}}>\n\t$0\n</for>",
  mixin: '<mixin name="${1:name}" args="${2:args}">\n\t$0\n</mixin>',
  block: '<block name="${1:name}">$0</block>',
  import: '<import path="${1:./file.rmu}" />',
  js: "<js>\n\t$0\n</js>",
};

export function completionsFor(
  ctx: RmuContext,
  analysis: Analysis,
  offset?: number,
): CompletionItem[] {
  const scope = analysis.resolved?.entry.scope;
  switch (ctx.kind) {
    case "tag-name": {
      const items: CompletionItem[] = Object.keys(CONSTRUCT_SNIPPETS).map((name) =>
        snippet(name, CONSTRUCT_SNIPPETS[name]),
      );
      for (const tag of HTML_TAGS) items.push(plain(tag, CompletionItemKind.Class));
      return filter(items, ctx.prefix);
    }
    case "mixin-name": {
      if (scope === undefined) return [];
      const items: CompletionItem[] = [];
      if (ctx.namespace !== null) {
        const ns = scope.get(ctx.namespace);
        if (ns?.kind === "namespace" && ns.target !== undefined) {
          for (const [name, binding] of ns.target.exports) {
            if (binding.kind === "mixin") items.push(mixinCompletion(name, binding, ctx.namespace));
          }
        }
        return filter(items, ctx.prefix);
      }
      for (const [name, binding] of scope) {
        if (binding.kind === "mixin") items.push(mixinCompletion(name, binding));
      }
      for (const [name, binding] of scope) {
        if (binding.kind === "namespace") items.push(plain(`${name}.`, CompletionItemKind.Module));
      }
      return filter(items, ctx.prefix);
    }
    case "attr-name": {
      const items: CompletionItem[] = [];
      if (ctx.tag !== null && CONSTRUCT_ATTRS[ctx.tag] !== undefined) {
        for (const name of CONSTRUCT_ATTRS[ctx.tag]) {
          items.push(
            snippet(name, STRING_ATTRS.has(name) ? `${name}="\$1"` : `${name}={\$1}`),
          );
        }
      } else if (ctx.mixinCall && ctx.tag !== null && scope !== undefined) {
        const binding = scope.get(ctx.tag.split(".").pop() ?? "");
        for (const param of binding?.mixinDef?.params ?? []) {
          if (param.pattern.startsWith("{") || param.pattern.startsWith("...")) continue;
          items.push(snippet(param.pattern, `${param.pattern}={\$1}`));
        }
      } else {
        for (const name of GLOBAL_ATTRS) items.push(plain(name, CompletionItemKind.Property));
        items.push(snippet("{...spread}", "{...\$1}"));
      }
      return filter(items, ctx.prefix);
    }
    case "import-path": {
      const dir = ctx.prefix.startsWith("/")
        ? resolvePath(rootOf(analysis), ctx.prefix.slice(1).replace(/[^/]*$/, ""))
        : resolvePath(dirname(analysis.filename), ctx.prefix.replace(/[^/]*$/, ""));
      let entries: string[] = [];
      try {
        entries = readdirSync(dir, { withFileTypes: true }).map((entry) => entry.name);
      } catch {
        return [];
      }
      const items: CompletionItem[] = [];
      for (const name of entries) {
        if (name.endsWith(".rmu")) items.push(plain(name, CompletionItemKind.File));
        else if (!name.startsWith(".")) items.push(plain(`${name}/`, CompletionItemKind.Folder));
      }
      return items;
    }
    case "expression": {
      if (offset !== undefined) {
        const tsItems = jsCompletionsFor(analysis, offset, ctx.prefix, ctx.member !== null);
        if (tsItems !== null) return tsItems;
      }
      if (ctx.member !== null || scope === undefined) return [];
      const items: CompletionItem[] = [];
      for (const [name, binding] of scope) {
        items.push(
          plain(name, binding.kind === "mixin" ? CompletionItemKind.Function : CompletionItemKind.Variable),
        );
      }
      return filter(items, ctx.prefix);
    }
    case "js": {
      if (offset !== undefined) {
        const tsItems = jsCompletionsFor(analysis, offset, ctx.prefix, ctx.member !== null);
        if (tsItems !== null) return tsItems;
      }
      return jsItems(ctx, scope);
    }
    default:
      return [];
  }
}

/* ------------------------------------------------------------------ *
* Hover
* ------------------------------------------------------------------ */
function bindingLabel(binding: SymbolBinding): string {
  if (binding.kind === "mixin") {
    const args = binding.mixinDef?.args ?? "";
    return `**mixin ${binding.name}**${args === "" ? "" : `(${args})`}`;
  }
  if (binding.kind === "namespace") return `**namespace ${binding.name}** — module object`;
  return `**${binding.name}** — top-level \`<js>\` declaration`;
}

export function hoverFor(
  text: string,
  offset: number,
  ctx: RmuContext,
  analysis: Analysis,
): string | null {
  const word = wordAt(text, offset);
  if (word === "") return null;
  if (ctx.kind === "js" || ctx.kind === "expression") {
    const tsHover = jsHoverFor(analysis, offset);
    const binding = analysis.resolved?.entry.scope.get(word);
    if (tsHover !== null) {
      return binding === undefined
        ? tsHover
        : `${tsHover}\n\nFrom \`${binding.loc.file}:${binding.loc.line}\``;
    }
    if (binding !== undefined) {
      return `${bindingLabel(binding)}\nFrom \`${binding.loc.file}:${binding.loc.line}\``;
    }
    return null;
  }
  if ((ctx.kind === "attr-name" || ctx.kind === "attr-value") && ctx.tag !== null && ctx.attr !== null) {
    const doc = attrDoc(ctx.tag, ctx.attr);
    if (doc !== null) return doc;
  }
  if (ctx.kind === "mixin-name" || (ctx.mixinCall && ctx.kind === "tag-name")) {
    const binding = analysis.resolved?.entry.scope.get(ctx.namespace !== null ? word : ctx.tag ?? word);
    if (binding?.kind === "mixin") {
      return `${bindingLabel(binding)}\nDeclared in \`${binding.loc.file}\``;
    }
  }
  if (ctx.kind === "tag-name") {
    const doc = constructDoc(word);
    if (doc !== null) return doc;
    if (HTML_TAGS.includes(word) || !CONSTRUCT_ATTRS[word]) return mdnTag(word);
  }
  if (ctx.kind === "attr-name" && ctx.tag !== null) {
    const doc = constructDoc(ctx.tag);
    if (doc !== null && CONSTRUCT_ATTRS[ctx.tag]?.includes(word)) {
      return attrDoc(ctx.tag, word) ?? doc;
    }
  }
  return null;
}

/* ------------------------------------------------------------------ *
* Definition
* ------------------------------------------------------------------ */
function locationOf(file: string, line: number, col: number, length: number): Location {
  return {
    uri: uriFor(file),
    range: {
      start: { line: line - 1, character: col - 1 },
      end: { line: line - 1, character: col - 1 + length },
    },
  };
}

function definitionOfBinding(binding: SymbolBinding, resolved: ResolvedProgram): Location | null {
  if (binding.kind === "mixin" && binding.mixinDef !== undefined) {
    const loc = binding.mixinDef.nameLoc;
    return locationOf(loc.file, loc.line, loc.col, binding.mixinDef.name.length);
  }
  if (binding.kind === "namespace") {
    return binding.target === undefined
      ? null
      : locationOf(binding.target.id, 1, 1, 1);
  }
  const hash = binding.key.lastIndexOf("#");
  const originId = hash >= 0 ? binding.key.slice(0, hash) : null;
  const modules = [resolved.entry, ...resolved.dependencies];
  const origin = originId === null ? null : modules.find((mod) => mod.id === originId);
  const local = origin?.scope.get(binding.exportName) ?? binding;
  return locationOf(local.loc.file, local.loc.line, local.loc.col, binding.exportName.length);
}

/** The whole quoted attribute value around the cursor, not just the prefix. */
function fullQuotedValue(text: string, offset: number, fallback: string): string {
  const before = text.slice(0, offset);
  const openQuote = before.lastIndexOf('"');
  const closeQuote = text.indexOf('"', offset);
  if (openQuote >= 0 && closeQuote > openQuote) return text.slice(openQuote + 1, closeQuote);
  return fallback;
}

export function definitionFor(
  text: string,
  offset: number,
  ctx: RmuContext,
  analysis: Analysis,
): Location | null {
  if (ctx.kind === "js" || ctx.kind === "expression") {
    const tsLocation = jsDefinitionFor(analysis, offset);
    if (tsLocation !== null) return tsLocation;
  }
  const resolved = analysis.resolved;
  if (resolved === null) return null;
  if (ctx.kind === "js" || ctx.kind === "expression") {
    const word = wordAt(text, offset);
    const binding = resolved.entry.scope.get(word);
    if (binding !== undefined) return definitionOfBinding(binding, resolved);
    return null;
  }
  if (ctx.kind === "import-path") {
    // Jump from anywhere inside path="…" to the file it points at.
    const raw = fullQuotedValue(text, offset, ctx.prefix);
    const base = raw.startsWith("/") ? rootOf(analysis) : dirname(analysis.filename);
    const rel = raw.startsWith("/") ? raw.slice(1) : raw;
    let target = resolvePath(base, rel);
    if (!target.endsWith(".rmu")) target = target.replace(/\.+$/, "") + ".rmu";
    return locationOf(target, 1, 1, 1);
  }
  if (ctx.kind === "mixin-name" || (ctx.mixinCall && ctx.kind === "tag-name")) {
    const word = wordAt(text, offset);
    const full = ctx.namespace !== null ? `${ctx.namespace}.${word}` : word;
    const binding = resolveMixin(resolved, full);
    if (binding !== null) return definitionOfBinding(binding, resolved);
    return null;
  }
  return null;
}

function resolveMixin(resolved: ResolvedProgram, name: string): SymbolBinding | null {
  const scope = resolved.entry.scope;
  const segments = name.split(".");
  if (segments.length === 1) {
    const binding = scope.get(name);
    return binding?.kind === "mixin" ? binding : null;
  }
  if (segments.length !== 2) return null;
  const ns = scope.get(segments[0]);
  if (ns?.kind !== "namespace" || ns.target === undefined) return null;
  const binding = ns.target.exports.get(segments[1]);
  return binding?.kind === "mixin" ? binding : null;
}

/** Finds the mixin call / import node under the cursor (for ranges). */
export function nodeAt(program: Node, line: number, col: number): Node | null {
  let found: Node | null = null;
  walk(program, (node) => {
    if (found !== null) return;
    const loc = node.loc;
    const end = node.endLoc;
    if (loc.line <= line && (end === undefined || line <= end.line)) {
      if (line === loc.line && col < loc.col) return;
      if (end !== undefined && line === end.line && col > end.col) return;
      found = node;
    }
  });
  return found;
}