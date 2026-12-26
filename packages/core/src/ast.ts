/**
 * AST — SPEC.md §5.1.
 *
 * Every node carries `loc` (start) and, where the parser knows it, `endLoc` (end).
 * Positions are 1-based line / column, columns counted in UTF-16 code units.
 */

export interface SourceLoc {
  file: string;
  line: number;
  col: number;
}

export interface NodeBase {
  loc: SourceLoc;
  endLoc?: SourceLoc;
}

/** A literal chunk of text inside a text node or a string attribute. */
export interface TextPart {
  kind: "text";
  value: string;
  loc: SourceLoc;
}

/** `#{expr}` (escape: true) or `!{expr}` (escape: false) — §4.3. */
export interface InterpExprPart {
  kind: "interp";
  expr: string;
  escape: boolean;
  loc: SourceLoc;
  endLoc?: SourceLoc;
}

export type InterpPart = TextPart | InterpExprPart;

/** Attributes — §4.4. A bare attribute (`disabled`) is `expr: "true"`. */
export type Attr =
  | { kind: "static"; name: string; value: string; loc: SourceLoc }
  | { kind: "expr"; name: string; expr: string; loc: SourceLoc }
  | { kind: "interp"; name: string; parts: InterpPart[]; loc: SourceLoc }
  | { kind: "spread"; expr: string; loc: SourceLoc };

export type NamedAttr = Exclude<Attr, { kind: "spread" }>;

export interface TagNode extends NodeBase {
  kind: "tag";
  name: string;
  attrs: Attr[];
  children: Node[];
  selfClosing: boolean;
}

export interface VoidTagNode extends NodeBase {
  kind: "voidTag";
  name: string;
  attrs: Attr[];
}

export interface TextNode extends NodeBase {
  kind: "text";
  parts: InterpPart[];
}

/** `<!-- … -->` — emitted as-is, no interpolation (§4.1). */
export interface CommentNode extends NodeBase {
  kind: "comment";
  value: string;
}

/** `<!DOCTYPE html>` and other `<!…>` declarations — passed through (§4.2). */
export interface DoctypeNode extends NodeBase {
  kind: "doctype";
  value: string;
}

/** `<js>…</js>` — raw JS, also used for "open" blocks (§4.5). */
export interface JsBlockNode extends NodeBase {
  kind: "js";
  code: string;
}

export interface IfBranch {
  keyword: "if" | "elif";
  cond: string;
  condLoc: SourceLoc;
  body: Node[];
  loc: SourceLoc;
  endLoc?: SourceLoc;
}

/** `<if>` + `<elif>`* + `<else>`? (§4.6). `branches[0]` is always the `<if>`. */
export interface IfNode extends NodeBase {
  kind: "if";
  branches: IfBranch[];
  alternate: Node[] | null;
  alternateLoc?: SourceLoc;
}

export interface WhileNode extends NodeBase {
  kind: "while";
  cond: string;
  condLoc: SourceLoc;
  body: Node[];
}

export interface EachNode extends NodeBase {
  kind: "each";
  of: string;
  ofLoc: SourceLoc;
  /** Defaults to `el` (§4.7). */
  as: string;
  asLoc?: SourceLoc;
  body: Node[];
}

export interface ForNode extends NodeBase {
  kind: "for";
  init: string | null;
  cond: string | null;
  inc: string | null;
  body: Node[];
}

/** One parameter of a mixin: identifier, rest or destructuring pattern + optional default. */
export interface MixinParam {
  pattern: string;
  default: string | null;
  loc: SourceLoc;
}

export interface MixinDefNode extends NodeBase {
  kind: "mixinDef";
  name: string;
  nameLoc: SourceLoc;
  /** Raw `args` source, kept for the formatter. */
  args: string | null;
  params: MixinParam[];
  body: Node[];
}

/** `<+name … />` / `<+ns.name …>…</+ns.name>` (§4.8). `body === null` means "no block passed". */
export interface MixinCallNode extends NodeBase {
  kind: "mixinCall";
  name: string;
  args: Attr[];
  body: Node[] | null;
}

/** `<block />` / `<block name="…">fallback</block>` — slot or slot content (§4.8). */
export interface BlockNode extends NodeBase {
  kind: "block";
  name: string | null;
  nameLoc?: SourceLoc;
  children: Node[];
}

export interface ImportNode extends NodeBase {
  kind: "import";
  path: string;
  pathLoc: SourceLoc;
  as: string | null;
  asLoc?: SourceLoc;
  names: string[] | null;
  namesLoc?: SourceLoc;
  /** `reexport="false"` opts out; default true for every form, namespaces included. */
  reexport: boolean;
  reexportLoc?: SourceLoc;
}

export interface ProgramNode extends NodeBase {
  kind: "program";
  file: string;
  children: Node[];
}

export type Node =
  | TagNode
  | VoidTagNode
  | TextNode
  | CommentNode
  | DoctypeNode
  | JsBlockNode
  | IfNode
  | WhileNode
  | EachNode
  | ForNode
  | MixinDefNode
  | MixinCallNode
  | BlockNode
  | ImportNode
  | ProgramNode;

/** §4.2 — void elements auto-self-close and forbid a paired closing tag. */
export const VOID_ELEMENTS = [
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
] as const;

const VOID_SET = new Set<string>(VOID_ELEMENTS);

export function isVoidElement(name: string): boolean {
  return VOID_SET.has(name.toLowerCase());
}

/** RMU constructs are lowercase and case-sensitive. */
export const CONSTRUCT_TAGS = [
  "js",
  "if",
  "elif",
  "else",
  "while",
  "each",
  "for",
  "mixin",
  "block",
  "import",
] as const;

const CONSTRUCT_SET = new Set<string>(CONSTRUCT_TAGS);

export function isConstructTag(name: string): boolean {
  return CONSTRUCT_SET.has(name);
}

/** Direct children of a node (used by walkers, the resolver and codegen). */
export function childNodes(node: Node): Node[] {
  switch (node.kind) {
    case "program":
    case "tag":
    case "block":
      return node.children;
    case "mixinDef":
    case "while":
    case "each":
    case "for":
      return node.body;
    case "mixinCall":
      return node.body ?? [];
    case "if": {
      const out: Node[] = [];
      for (const branch of node.branches) out.push(...branch.body);
      if (node.alternate !== null) out.push(...node.alternate);
      return out;
    }
    default:
      return [];
  }
}

export function walk(node: Node, visit: (node: Node) => void): void {
  visit(node);
  for (const child of childNodes(node)) walk(child, visit);
}
