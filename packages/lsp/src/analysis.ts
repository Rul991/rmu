import {
  isRmuError,
  resolveSourceSyncWithErrors,
  type CompileOptions,
  type ResolvedProgram,
  type RmuError,
} from "@rulmarkup/core";

/**
* Document analysis for the LSP (SPEC.md §9.5): parse diagnostics are cheap and
* synchronous, semantic diagnostics come from the resolver (fail-fast, so one
* semantic problem at a time — same contract as `rmu check`).
*/
export interface Analysis {
  text: string;
  filename: string;
  parseError: RmuError | null;
  resolved: ResolvedProgram | null;
  semanticError: RmuError | null;
}

/**
 * Blanks an unclosed tag before the parse-error offset (e.g. `<+card` in the
 * middle of a document, possibly swallowing the following closing tag) while
 * preserving newlines/offsets so IntelliSense can still resolve imports and
 * mixins. The original parse error is still reported as a diagnostic.
 */
function neutralizeIncompleteTag(text: string, loc: { line: number; col: number } | undefined): string {
  if (loc === undefined) return text;
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") lineStarts.push(i + 1);
  }
  const offset = Math.min(
    text.length,
    Math.max(0, (lineStarts[loc.line - 1] ?? 0) + loc.col - 1),
  );
  if (offset <= 0) return text;
  const lastLt = text.lastIndexOf("<", offset - 1);
  const lastGt = text.lastIndexOf(">", offset - 1);
  if (lastLt < 0 || lastGt > lastLt) return text;
  const segment = text.slice(lastLt, offset);
  const blanked = segment.replace(/[^\n\r]/g, " ");
  return text.slice(0, lastLt) + blanked + text.slice(offset);
}

function tryResolve(
  source: string,
  filename: string,
  opts: CompileOptions,
): { resolved: ResolvedProgram | null; semanticError: RmuError | null } {
  try {
    const result = resolveSourceSyncWithErrors(source, filename, opts);
    return { resolved: result.program, semanticError: result.errors[0] ?? null };
  } catch (error) {
    if (isRmuError(error) && error.category !== "parse") {
      return { resolved: null, semanticError: error };
    }
    return { resolved: null, semanticError: null };
  }
}

export function analyze(text: string, filename: string, options: CompileOptions = {}): Analysis {
  const opts: CompileOptions = { ...options, filename };
  let parseError: RmuError | null = null;
  let resolved: ResolvedProgram | null = null;
  let semanticError: RmuError | null = null;

  try {
    const result = resolveSourceSyncWithErrors(text, filename, opts);
    resolved = result.program;
    semanticError = result.errors[0] ?? null;
  } catch (error) {
    if (isRmuError(error)) {
      if (error.category === "parse") {
        parseError = error;
        // Heal incomplete tags so IntelliSense keeps working while typing:
        // 1) trailing incomplete tag/attribute at EOF;
        // 2) the incomplete tag at the parse-error line (e.g. `<+` inside body).
        let trailing = text.replace(/<[^>]*$/, "");
        trailing = trailing.replace(/\s+[A-Za-z_:-]+=(?:"[^"]*)?$/, "");
        const candidates = new Set<string>();
        if (trailing !== text) candidates.add(trailing);
        const lineHealed = neutralizeIncompleteTag(text, error.loc);
        if (lineHealed !== text) candidates.add(lineHealed);
        for (const candidate of candidates) {
          const attempt = tryResolve(candidate, filename, opts);
          if (attempt.resolved !== null) {
            resolved = attempt.resolved;
            semanticError = attempt.semanticError;
            break;
          }
          if (attempt.semanticError !== null) semanticError = attempt.semanticError;
        }
      } else {
        semanticError = error;
      }
    } else throw error;
  }

  return { text, filename, parseError, resolved, semanticError };
}

/* ------------------------------------------------------------------ *
* Cursor context (pure, unit-testable through the protocol)
* ------------------------------------------------------------------ */
export type ContextKind =
  | "text"
  | "tag-name"
  | "mixin-name"
  | "attr-name"
  | "attr-value"
  | "import-path"
  | "expression"
  | "js";

export interface RmuContext {
  kind: ContextKind;
  tag: string | null;
  mixinCall: boolean;
  attr: string | null;
  namespace: string | null;
  prefix: string;
  /** Identifier before a trailing `.` inside a `<js>` block (`console.` → "console"). */
  member: string | null;
}

function identPrefix(before: string): string {
  return /([A-Za-z0-9_.$]*)$/.exec(before)?.[1] ?? "";
}

export function wordAt(text: string, offset: number): string {
  let start = offset;
  while (start > 0 && /[\w.$-]/.test(text[start - 1])) start--;
  let end = offset;
  while (end < text.length && /[\w.$-]/.test(text[end])) end++;
  return text.slice(start, end);
}

function atLineStart(text: string, index: number): boolean {
  let i = index - 1;
  while (i >= 0 && (text[i] === " " || text[i] === "\t")) i--;
  return i < 0 || text[i] === "\n";
}

/**
 * Returns the offset right after `<js>` when `before` ends inside an open
 * `<js>…</js>` body, or null otherwise. Skips outer docs comments and raw
 * `<script>`/`<style>` regions; JS content is verbatim.
 */
function jsBlockStart(before: string): number | null {
  let i = 0;
  let contentStart: number | null = null;
  while (i < before.length) {
    if (contentStart !== null) {
      const close = /<\/js\s*>/i.exec(before.slice(i));
      if (close === null) return contentStart;
      contentStart = null;
      i += close.index + close[0].length;
      continue;
    }
    const c = before[i];
    if (c === "<" && before.startsWith("<!--", i)) {
      const end = before.indexOf("-->", i + 4);
      if (end < 0) return null;
      i = end + 3;
      continue;
    }
    if (c === "/" && before[i + 1] === "*") {
      const end = before.indexOf("*/", i + 2);
      if (end < 0) return null;
      i = end + 2;
      continue;
    }
    if (c === "/" && before[i + 1] === "/" && atLineStart(before, i)) {
      const end = before.indexOf("\n", i + 2);
      if (end < 0) return null;
      i = end + 1;
      continue;
    }
    if (c === "<") {
      const raw = /^<(script|style)(?=[\s>])/i.exec(before.slice(i));
      if (raw !== null) {
        const tagEnd = before.indexOf(">", i + raw[0].length);
        if (tagEnd < 0) return null;
        const selfClosing = /\/\s*$/.test(before.slice(i, tagEnd));
        if (selfClosing) {
          i = tagEnd + 1;
          continue;
        }
        const close = new RegExp(`</${raw[1]}\\s*>`, "i").exec(before.slice(tagEnd + 1));
        if (close === null) return null;
        i = tagEnd + 1 + close.index + close[0].length;
        continue;
      }
      const js = /^<js(?=[\s>/])/i.exec(before.slice(i));
      if (js !== null) {
        const tagEnd = before.indexOf(">", i + js[0].length);
        if (tagEnd < 0) return null;
        const selfClosing = /\/\s*$/.test(before.slice(i, tagEnd));
        if (!selfClosing) contentStart = tagEnd + 1;
        i = tagEnd + 1;
        continue;
      }
    }
    i++;
  }
  return contentStart;
}

type JsLexState = "code" | "line-comment" | "block-comment" | "single" | "double" | "template";

/** Lightweight JS scan of just the `<js>` body up to the cursor. */
function jsLexState(content: string): JsLexState {
  let state: JsLexState = "code";
  for (let i = 0; i < content.length; i++) {
    const c = content[i];
    const n = content[i + 1];
    switch (state) {
      case "code":
        if (c === "/" && n === "/") {
          state = "line-comment";
          i++;
        } else if (c === "/" && n === "*") {
          state = "block-comment";
          i++;
        } else if (c === "'") state = "single";
        else if (c === '"') state = "double";
        else if (c === "`") state = "template";
        break;
      case "line-comment":
        if (c === "\n") state = "code";
        break;
      case "block-comment":
        if (c === "*" && n === "/") {
          state = "code";
          i++;
        }
        break;
      case "single":
        if (c === "\\") i++;
        else if (c === "'") state = "code";
        break;
      case "double":
        if (c === "\\") i++;
        else if (c === '"') state = "code";
        break;
      case "template":
        if (c === "\\") i++;
        else if (c === "`") state = "code";
        break;
    }
  }
  return state;
}

function expressionPrefix(before: string): { prefix: string; member: string | null } {
  const prefixMatch = /[A-Za-z_$][A-Za-z0-9_$]*$/.exec(before);
  const prefix = prefixMatch?.[0] ?? "";
  const beforePrefix = prefix === "" ? before : before.slice(0, before.length - prefix.length);
  const memberMatch = /([A-Za-z_$][A-Za-z0-9_$]*)\s*\.\s*$/.exec(beforePrefix);
  return { prefix, member: memberMatch?.[1] ?? null };
}

function jsContext(before: string, start: number, base: Omit<RmuContext, "kind" | "prefix" | "member">): RmuContext {
  const content = before.slice(start);
  if (jsLexState(content) !== "code") {
    return { ...base, kind: "text", prefix: "", member: null };
  }
  return { ...base, kind: "js", ...expressionPrefix(content) };
}

export function contextAt(text: string, offset: number): RmuContext {
  const before = text.slice(0, offset);
  const base = { tag: null, mixinCall: false, attr: null, namespace: null };
  const jsStart = jsBlockStart(before);
  if (jsStart !== null) return jsContext(before, jsStart, base);
  // Inside `{expr}` / `#{expr}` / `!{expr}`?
  let depth = 0;
  for (let i = before.length - 1; i >= 0; i--) {
    const c = before[i];
    if (c === "}") depth++;
    else if (c === "{") {
      if (depth === 0) {
        const marker = before.slice(0, i).trimEnd().slice(-1);
        const after = before.slice(i + 1).trimStart();
        const spread = after.length > 0 && (after.startsWith("...") || /^\.{1,2}$/.test(after));
        if (marker === "#" || marker === "!" || marker === "=" || spread) {
          return { ...base, kind: "expression", ...expressionPrefix(before) };
        }
        break;
      } else depth--;
    }
  }
  // Inside an (unclosed) tag?
  for (let i = before.length - 1; i >= 0; i--) {
    if (before[i] !== "<") continue;
    const seg = before.slice(i);
    if (seg.includes(">")) continue;
    if (!/^<\/?[+A-Za-z]/.test(seg)) continue;
    const closing = seg[1] === "/";
    const match = /^<\/?(\+?)([A-Za-z0-9_.$+-]*)/.exec(seg);
    const plus = match?.[1] === "+";
    const tag = match?.[2] ?? "";
    const rest = seg.slice(match?.[0].length ?? 0);
    if (closing) return { ...base, kind: "tag-name", prefix: tag, member: null };
    if (rest === "") {
      if (plus) {
        const dot = tag.lastIndexOf(".");
        return {
          ...base,
          kind: "mixin-name",
          mixinCall: true,
          namespace: dot >= 0 ? tag.slice(0, dot) : null,
          prefix: dot >= 0 ? tag.slice(dot + 1) : tag,
          member: null,
        };
      }
      return { ...base, kind: "tag-name", prefix: tag, member: null };
    }
    const value = /([A-Za-z_:][A-Za-z0-9_:.-]*)\s*=\s*"([^"]*)$/.exec(rest);
    if (value !== null) {
      const attr = value[1];
      if (tag === "import" && attr === "path") {
        return { ...base, kind: "import-path", tag, attr, prefix: value[2], member: null };
      }
      return { ...base, kind: "attr-value", tag, mixinCall: plus, attr, prefix: value[2], member: null };
    }
    if (/\{[^{}]*$/.test(rest)) {
      return { ...base, kind: "expression", tag, mixinCall: plus, ...expressionPrefix(before) };
    }
    const prefix = /([A-Za-z0-9_.$+-]*)$/.exec(rest)?.[1] ?? "";
    return { ...base, kind: "attr-name", tag, mixinCall: plus, prefix, member: null };
  }
  return { ...base, kind: "text", prefix: identPrefix(before), member: null };
}