/** Hover / completion documentation tables (SPEC.md §9.5). */

export const CONSTRUCT_ATTRS: Record<string, string[]> = {
  if: ["cond"],
  elif: ["cond"],
  else: [],
  while: ["cond"],
  each: ["of", "as"],
  for: ["init", "cond", "inc"],
  mixin: ["name", "args"],
  block: ["name"],
  import: ["path", "as", "names", "reexport"],
  js: [],
};

/** Attributes whose value is a static string; everything else takes `{expr}`. */
export const STRING_ATTRS = new Set(["as", "name", "path", "names", "args", "reexport"]);

export const HTML_TAGS = [
  "a", "article", "aside", "body", "br", "button", "code", "div", "footer", "form", "h1", "h2",
  "h3", "h4", "h5", "h6", "head", "header", "hr", "html", "img", "input", "label", "li", "link",
  "main", "meta", "nav", "ol", "option", "p", "pre", "script", "section", "select", "span",
  "style", "table", "tbody", "td", "textarea", "th", "thead", "title", "tr", "ul",
];

export const GLOBAL_ATTRS = [
  "class", "id", "style", "title", "hidden", "tabindex", "role", "data-", "aria-",
];

const CONSTRUCT_DOCS: Record<string, string> = {
  if: "`<if cond={expr}>` — conditional branch. `cond` is a required JS expression; chain with `<elif>` / `<else>`.",
  elif: "`<elif cond={expr}>` — next branch of an `<if>` chain; allowed only after `<if>` / `<elif>`.",
  else: "`<else>` — final branch of an `<if>` chain; takes no attributes.",
  while: "`<while cond={expr}>` — loop while the expression stays truthy.",
  each: '`<each of={expr} as="v">` — for-of loop; `as` defaults to `el` and must be a valid identifier.',
  for: "`<for init={code} cond={expr} inc={code}>` — classic for loop; all clauses are optional.",
  mixin: "`<mixin name=\"n\" args=\"a, b = 1\">` — reusable fragment; top-level declarations and mixins are exported from the file.",
  block: "`<block />` / `<block name=\"x\">fallback</block>` — slot inside a mixin, or named content inside a mixin call.",
  import: '`<import path="…" />` — flat import (re-exported). Also `as="ns"`, `names="a,b"`, `reexport="false"`.',
  js: "`<js>…</js>` — raw JavaScript; top-level declarations become file-scope symbols. Open blocks may wrap markup.",
};

const ATTR_DOCS: Record<string, string> = {
  cond: "Required JS expression evaluated on every iteration / branch.",
  of: "Iterable expression for `<each>`.",
  as: "Loop variable name (default `el`); must be a valid JS identifier.",
  init: "JS code run once before the first `<for>` iteration.",
  inc: "JS code run after each `<for>` iteration.",
  name: "Identifier: mixin name, block slot name or namespace alias.",
  args: "Mixin parameter list: identifiers, defaults, object destructuring, `...rest`.",
  path: 'Import path: `./`, `../` relative to this file or `/` relative to `root`.',
  names: "Comma-separated list of symbols to import flat.",
  reexport: 'Compile-time boolean (default true): whether imported symbols are re-exported.',
};

export function constructDoc(name: string): string | null {
  return CONSTRUCT_DOCS[name] ?? null;
}

export function attrDoc(tag: string, attr: string): string | null {
  const specific = ATTR_DOCS[attr];
  if (specific !== undefined) return `**${tag} ${attr}** — ${specific}`;
  if (tag === "mixin" || CONSTRUCT_ATTRS[tag] === undefined) return null;
  return null;
}

export function mdnTag(name: string): string {
  return [
    `**<${name}>** — HTML element.`,
    "",
    `[MDN reference](https://developer.mozilla.org/en-US/docs/Web/HTML/Element/${name})`,
  ].join("\n");
}
