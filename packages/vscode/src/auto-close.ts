/**
 * Pure auto-closing logic (SPEC.md §9.4) — no `vscode` import, so it is unit
 * testable with `bun test`. `extension.ts` wires it to the editor API.
 */

const VOID_ELEMENTS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

/** `<import>` must be self-closing, so it never gets a closing tag. */
const SELF_CLOSING_ONLY = new Set(["import"]);

const RAW_REGIONS = "js|script|style|pre|textarea";

const REGION_RE = new RegExp(
  `<!--|-->|/\\*|\\*/|<(${RAW_REGIONS})(?=[\\s>])|</(${RAW_REGIONS})\\s*>`,
  "gi",
);

/** Attributes may contain `>` inside quotes or inside a `{expression}`. */
const TAG_RE =
  /<(\+?)([A-Za-z][A-Za-z0-9:.$_-]*)((?:[^<>"']|"[^"]*"|'[^']*'|\{[^{}]*\})*)>$/;

/** True when the position is inside `<js>`/`<script>`/`<pre>`… or a comment. */
export function inRawOrComment(prefix: string): boolean {
  let htmlComment = false;
  let blockComment = false;
  const raw: string[] = [];
  REGION_RE.lastIndex = 0;
  let match: RegExpExecArray | null = REGION_RE.exec(prefix);
  while (match !== null) {
    const token = match[0];
    if (htmlComment) {
      if (token === "-->") htmlComment = false;
    } else if (blockComment) {
      if (token === "*/") blockComment = false;
    } else if (raw.length > 0) {
      const closing = match[2];
      if (closing !== undefined && closing.toLowerCase() === raw[raw.length - 1]) raw.pop();
    } else if (token === "<!--") {
      htmlComment = true;
    } else if (token === "/*") {
      blockComment = true;
    } else if (match[1] !== undefined) {
      raw.push(match[1].toLowerCase());
    }
    match = REGION_RE.exec(prefix);
  }
  return htmlComment || blockComment || raw.length > 0;
}

/**
 * `prefix` is the document text up to and including the just typed `>`.
 * Returns the closing tag to insert, or null when nothing should be inserted.
 */
export function closingTagFor(prefix: string): string | null {
  const match = TAG_RE.exec(prefix);
  if (match === null) return null;
  if (inRawOrComment(prefix.slice(0, match.index))) return null;

  const lineStart = prefix.lastIndexOf("\n", match.index) + 1;
  if (/^\s*\/\//.test(prefix.slice(lineStart, match.index))) return null;

  const plus = match[1];
  const name = match[2];
  const attrs = match[3];
  if (attrs.trimEnd().endsWith("/")) return null;

  const lower = name.toLowerCase();
  if (plus === "" && (VOID_ELEMENTS.has(lower) || SELF_CLOSING_ONLY.has(lower))) return null;

  return `</${plus}${name}>`;
}
