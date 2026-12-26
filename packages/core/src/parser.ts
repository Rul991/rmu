import {
  type Attr,
  type BlockNode,
  type CommentNode,
  type DoctypeNode,
  type EachNode,
  type ForNode,
  type IfBranch,
  type IfNode,
  type ImportNode,
  type InterpPart,
  type JsBlockNode,
  type MixinCallNode,
  type MixinDefNode,
  type MixinParam,
  type NamedAttr,
  type Node,
  type ProgramNode,
  type SourceLoc,
  type TagNode,
  type TextNode,
  type VoidTagNode,
  type WhileNode,
  isConstructTag,
  isVoidElement,
} from "./ast";
import { RmuError } from "./errors";
import { type AttrValueToken, type Token, splitTopLevel, tokenize } from "./lexer";
import type { ParseOptions } from "./options";

/**
 * Parser — SPEC.md §4 and §5 (step 2).
 *
 * Fail-fast: the first problem throws `RmuError` with a `loc` (§5.2).
 * Import resolution, mixin lookup and scope checks belong to the resolver.
 */

const IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

const RESERVED = new Set([
  "arguments",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "eval",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "let",
  "new",
  "null",
  "package",
  "private",
  "protected",
  "public",
  "return",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "undefined",
  "var",
  "void",
  "while",
  "with",
  "yield",
]);

type TagOpenToken = Extract<Token, { kind: "tagOpen" }>;

function isIdentifier(name: string): boolean {
  return IDENT_RE.test(name) && !RESERVED.has(name);
}

/** Mixin calls may be namespaced: `<+ns.name />`. */
function isMixinPath(name: string): boolean {
  return name.split(".").every((part) => isIdentifier(part));
}

/** Type predicate so callers can read `.name` after the check. */
function isOpenTag(t: Token, name: string): t is TagOpenToken {
  return t.kind === "tagOpen" && !t.mixinCall && t.name === name;
}

function toAttr(name: string, value: AttrValueToken | null, loc: SourceLoc): Attr {
  // A bare attribute is a boolean attribute (§4.4): `{true}` renders without a value.
  if (value === null) return { kind: "expr", name, expr: "true", loc };
  if (value.kind === "expr") return { kind: "expr", name, expr: value.expr, loc };
  if (value.parts.every((p) => p.kind === "text")) {
    let text = "";
    for (const part of value.parts) {
      if (part.kind === "text") text += part.value;
    }
    return { kind: "static", name, value: text, loc };
  }
  return { kind: "interp", name, parts: value.parts, loc };
}

interface OpenTag {
  name: string;
  mixinCall: boolean;
  attrs: Attr[];
  selfClosing: boolean;
  loc: SourceLoc;
  endLoc: SourceLoc;
}

interface Context {
  name: string;
  mixinCall: boolean;
  loc: SourceLoc;
}

interface Body {
  nodes: Node[];
  close: Token;
}

interface CodeAttr {
  code: string;
  loc: SourceLoc;
}

interface StringAttr {
  value: string;
  loc: SourceLoc;
}

function closingLabel(ctx: Context): string {
  return `</${ctx.mixinCall ? "+" : ""}${ctx.name}>`;
}

function openLabel(ctx: Context): string {
  return ctx.mixinCall ? `<+${ctx.name}>` : `<${ctx.name}>`;
}

export function parse(source: string, opts: ParseOptions = {}): ProgramNode {
  return new Parser(tokenize(source, opts)).parseProgram();
}

class Parser {
  private readonly tokens: Token[];
  private i = 0;

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  parseProgram(): ProgramNode {
    const first = this.peek();
    const { nodes } = this.parseChildren(null);
    const last = this.tokens[this.tokens.length - 1];
    return {
      kind: "program",
      file: first.loc.file,
      children: nodes,
      loc: first.loc,
      endLoc: last.endLoc,
    };
  }

  private peek(): Token {
    return this.tokens[this.i];
  }

  private next(): Token {
    const t = this.tokens[this.i];
    if (this.i < this.tokens.length - 1) this.i++;
    return t;
  }

  private error(code: string, message: string, loc: SourceLoc, hint?: string): RmuError {
    return new RmuError({ code, message, loc, category: "parse", hint });
  }

  private parseChildren(ctx: Context | null): { nodes: Node[]; close: Token | null } {
    const nodes: Node[] = [];
    while (true) {
      const t = this.peek();
      switch (t.kind) {
        case "eof": {
          if (ctx !== null) {
            throw this.error(
              "unclosed-tag",
              `Unclosed ${openLabel(ctx)}: expected ${closingLabel(ctx)}`,
              ctx.loc,
            );
          }
          return { nodes, close: null };
        }
        case "text":
        case "interp":
          nodes.push(this.readText());
          break;
        case "comment":
          this.next();
          nodes.push({
            kind: "comment",
            value: t.value,
            loc: t.loc,
            endLoc: t.endLoc,
          } satisfies CommentNode);
          break;
        case "doctype":
          this.next();
          nodes.push({
            kind: "doctype",
            value: t.value,
            loc: t.loc,
            endLoc: t.endLoc,
          } satisfies DoctypeNode);
          break;
        case "tagOpen":
          nodes.push(this.parseElement());
          break;
        case "tagClose": {
          if (!t.mixinCall && isVoidElement(t.name)) {
            throw this.error(
              "void-closing-tag",
              `Void element <${t.name}> must not have a closing tag`,
              t.loc,
            );
          }
          if (ctx === null) {
            throw this.error(
              "unexpected-closing-tag",
              `Unexpected closing tag </${t.mixinCall ? "+" : ""}${t.name}>`,
              t.loc,
            );
          }
          const sameName =
            ctx.mixinCall || isConstructTag(ctx.name)
              ? t.name === ctx.name
              : t.name.toLowerCase() === ctx.name.toLowerCase();
          if (t.mixinCall === ctx.mixinCall && sameName) {
            this.next();
            return { nodes, close: t };
          }
          throw this.error(
            "mismatched-closing-tag",
            `Unexpected closing tag </${t.mixinCall ? "+" : ""}${t.name}>: expected ${closingLabel(ctx)}`,
            t.loc,
          );
        }
        default:
          throw this.error("unexpected-token", `Unexpected ${t.kind} in template`, t.loc);
      }
    }
  }

  private readText(): TextNode {
    const first = this.peek();
    const parts: InterpPart[] = [];
    let endLoc = first.endLoc;
    while (true) {
      const t = this.peek();
      if (t.kind === "text") {
        this.next();
        const last = parts[parts.length - 1];
        if (last !== undefined && last.kind === "text") last.value += t.value;
        else parts.push({ kind: "text", value: t.value, loc: t.loc });
        endLoc = t.endLoc;
        continue;
      }
      if (t.kind === "interp") {
        this.next();
        parts.push({
          kind: "interp",
          expr: t.expr,
          escape: t.escape,
          loc: t.loc,
          endLoc: t.endLoc,
        });
        endLoc = t.endLoc;
        continue;
      }
      break;
    }
    return { kind: "text", parts, loc: first.loc, endLoc };
  }

  private parseElement(): Node {
    const t = this.peek();
    if (t.kind !== "tagOpen") {
      throw this.error("unexpected-token", "Expected a tag", t.loc);
    }
    if (t.mixinCall) return this.parseMixinCall();
    switch (t.name) {
      case "js":
        return this.parseJs();
      case "if":
        return this.parseIf();
      case "elif":
      case "else":
        throw this.error(
          "unexpected-branch",
          `<${t.name}> must follow an <if> or <elif> block`,
          t.loc,
        );
      case "while":
        return this.parseWhile();
      case "each":
        return this.parseEach();
      case "for":
        return this.parseFor();
      case "mixin":
        return this.parseMixinDef();
      case "block":
        return this.parseBlock();
      case "import":
        return this.parseImport();
      default:
        return this.parseTag();
    }
  }

  /** Consumes `tagOpen`, attributes and `tagEnd`. */
  private readOpenTag(): OpenTag {
    const open = this.next();
    if (open.kind !== "tagOpen") {
      throw this.error("unexpected-token", "Expected an opening tag", open.loc);
    }
    const attrs: Attr[] = [];
    const seen = new Set<string>();
    while (true) {
      const t = this.peek();
      if (t.kind === "attr") {
        this.next();
        if (seen.has(t.name)) {
          throw this.error("duplicate-attribute", `Duplicate attribute '${t.name}'`, t.loc);
        }
        seen.add(t.name);
        attrs.push(toAttr(t.name, t.value, t.loc));
        continue;
      }
      if (t.kind === "spread") {
        this.next();
        attrs.push({ kind: "spread", expr: t.expr, loc: t.loc });
        continue;
      }
      if (t.kind === "tagEnd") {
        this.next();
        return {
          name: open.name,
          mixinCall: open.mixinCall,
          attrs,
          selfClosing: t.selfClosing,
          loc: open.loc,
          endLoc: t.endLoc,
        };
      }
      throw this.error("unclosed-tag", `Unterminated tag <${open.name}>: expected '>'`, open.loc);
    }
  }

  private parseBody(open: OpenTag): Body {
    if (open.selfClosing) {
      throw this.error(
        "self-closing-construct",
        `<${open.name}> cannot be self-closing`,
        open.loc,
        `Use <${open.name} …></${open.name}>`,
      );
    }
    const { nodes, close } = this.parseChildren({
      name: open.name,
      mixinCall: open.mixinCall,
      loc: open.loc,
    });
    if (close === null) {
      throw this.error("unclosed-tag", `Unclosed ${openLabel(open)}`, open.loc);
    }
    return { nodes, close };
  }

  private parseTag(): TagNode | VoidTagNode {
    const open = this.readOpenTag();
    if (isVoidElement(open.name)) {
      return {
        kind: "voidTag",
        name: open.name,
        attrs: open.attrs,
        loc: open.loc,
        endLoc: open.endLoc,
      };
    }
    if (open.selfClosing) {
      return {
        kind: "tag",
        name: open.name,
        attrs: open.attrs,
        children: [],
        selfClosing: true,
        loc: open.loc,
        endLoc: open.endLoc,
      };
    }
    const body = this.parseBody(open);
    return {
      kind: "tag",
      name: open.name,
      attrs: open.attrs,
      children: body.nodes,
      selfClosing: false,
      loc: open.loc,
      endLoc: body.close.endLoc,
    };
  }

  private parseJs(): JsBlockNode {
    const open = this.readOpenTag();
    this.expectAttrs(open, []);
    if (open.selfClosing) {
      return { kind: "js", code: "", loc: open.loc, endLoc: open.endLoc };
    }
    const code = this.next();
    if (code.kind !== "jsCode") {
      throw this.error("expected-js-code", "Expected JavaScript code inside <js>", code.loc);
    }
    const close = this.next();
    if (close.kind !== "tagClose" || close.name !== "js") {
      throw this.error("unclosed-tag", "Unclosed <js> block: expected </js>", open.loc);
    }
    return { kind: "js", code: code.code, loc: open.loc, endLoc: close.endLoc };
  }

  private parseIf(): IfNode {
    const first = this.readOpenTag();
    this.expectAttrs(first, ["cond"]);
    const cond = this.requireCode(first, "cond");
    const body = this.parseBody(first);
    const branches: IfBranch[] = [
      {
        keyword: "if",
        cond: cond.code,
        condLoc: cond.loc,
        body: body.nodes,
        loc: first.loc,
        endLoc: body.close.endLoc,
      },
    ];
    let alternate: Node[] | null = null;
    let alternateLoc: SourceLoc | undefined;
    let endLoc = body.close.endLoc;

    while (true) {
      const save = this.i;
      this.skipWhitespaceText();
      const t = this.peek();
      if (isOpenTag(t, "elif")) {
        const open = this.readOpenTag();
        this.expectAttrs(open, ["cond"]);
        const c = this.requireCode(open, "cond");
        const b = this.parseBody(open);
        branches.push({
          keyword: "elif",
          cond: c.code,
          condLoc: c.loc,
          body: b.nodes,
          loc: open.loc,
          endLoc: b.close.endLoc,
        });
        endLoc = b.close.endLoc;
        continue;
      }
      if (isOpenTag(t, "else")) {
        const open = this.readOpenTag();
        this.expectAttrs(open, []);
        const b = this.parseBody(open);
        alternate = b.nodes;
        alternateLoc = open.loc;
        endLoc = b.close.endLoc;
        const save2 = this.i;
        this.skipWhitespaceText();
        const t2 = this.peek();
        if (isOpenTag(t2, "elif") || isOpenTag(t2, "else")) {
          throw this.error("branch-after-else", `<${t2.name}> is not allowed after <else>`, t2.loc);
        }
        this.i = save2;
        break;
      }
      // No continuation: give the whitespace back to the surrounding scope.
      this.i = save;
      break;
    }

    return { kind: "if", branches, alternate, alternateLoc, loc: first.loc, endLoc };
  }

  private skipWhitespaceText(): void {
    while (true) {
      const t = this.peek();
      if (t.kind !== "text" || !/^\s*$/.test(t.value)) return;
      this.next();
    }
  }

  private parseWhile(): WhileNode {
    const open = this.readOpenTag();
    this.expectAttrs(open, ["cond"]);
    const cond = this.requireCode(open, "cond");
    const body = this.parseBody(open);
    return {
      kind: "while",
      cond: cond.code,
      condLoc: cond.loc,
      body: body.nodes,
      loc: open.loc,
      endLoc: body.close.endLoc,
    };
  }

  private parseEach(): EachNode {
    const open = this.readOpenTag();
    this.expectAttrs(open, ["of", "as"]);
    const of = this.requireCode(open, "of");
    const asAttr = this.optString(open, "as");
    const as = asAttr === null ? "el" : asAttr.value.trim();
    if (!isIdentifier(as)) {
      throw this.error(
        "invalid-identifier",
        `'as' must be a valid JS identifier, got '${as}'`,
        asAttr === null ? open.loc : asAttr.loc,
      );
    }
    const body = this.parseBody(open);
    return {
      kind: "each",
      of: of.code,
      ofLoc: of.loc,
      as,
      asLoc: asAttr?.loc,
      body: body.nodes,
      loc: open.loc,
      endLoc: body.close.endLoc,
    };
  }

  private parseFor(): ForNode {
    const open = this.readOpenTag();
    this.expectAttrs(open, ["init", "cond", "inc"]);
    const init = this.optCode(open, "init");
    const cond = this.optCode(open, "cond");
    const inc = this.optCode(open, "inc");
    const body = this.parseBody(open);
    return {
      kind: "for",
      init: init === null ? null : init.code,
      cond: cond === null ? null : cond.code,
      inc: inc === null ? null : inc.code,
      body: body.nodes,
      loc: open.loc,
      endLoc: body.close.endLoc,
    };
  }

  private parseMixinDef(): MixinDefNode {
    const open = this.readOpenTag();
    this.expectAttrs(open, ["name", "args"]);
    const nameAttr = this.requireString(open, "name");
    const name = nameAttr.value.trim();
    if (!isIdentifier(name)) {
      throw this.error(
        "invalid-identifier",
        `Mixin name must be a valid JS identifier, got '${name}'`,
        nameAttr.loc,
      );
    }
    const argsAttr = this.optString(open, "args");
    const params = argsAttr === null ? [] : this.parseParams(argsAttr.value, argsAttr.loc);
    const body = this.parseBody(open);
    return {
      kind: "mixinDef",
      name,
      nameLoc: nameAttr.loc,
      args: argsAttr === null ? null : argsAttr.value,
      params,
      body: body.nodes,
      loc: open.loc,
      endLoc: body.close.endLoc,
    };
  }

  /** `args="obj, space = 2"` — identifiers, defaults, destructuring, rest (§4.8). */
  private parseParams(raw: string, loc: SourceLoc): MixinParam[] {
    const fail = (message: string): never => {
      throw this.error("invalid-mixin-args", message, loc);
    };
    if (raw.trim() === "") return [];
    const jsFail = (message: string): never => fail(message);
    const params: MixinParam[] = [];
    const seen = new Set<string>();
    for (const chunk of splitTopLevel(raw, ",", jsFail)) {
      const text = chunk.value.trim();
      if (text === "") fail("Empty parameter in mixin 'args'");
      const pieces = splitTopLevel(text, "=", jsFail);
      const pattern = pieces[0].value.trim();
      const init =
        pieces.length > 1
          ? pieces
              .slice(1)
              .map((p) => p.value)
              .join("=")
              .trim()
          : null;
      if (pattern === "") fail("Empty parameter name in mixin 'args'");
      if (init !== null && init === "") fail(`Parameter '${pattern}' has an empty default value`);
      if (pattern.startsWith("{") || pattern.startsWith("[")) {
        if (!pattern.endsWith("}") && !pattern.endsWith("]")) {
          fail(`Invalid destructuring pattern '${pattern}'`);
        }
      } else if (pattern.startsWith("...")) {
        if (!isIdentifier(pattern.slice(3).trim())) fail(`Invalid rest parameter '${pattern}'`);
      } else if (!isIdentifier(pattern)) {
        fail(`Invalid parameter name '${pattern}'`);
      }
      if (seen.has(pattern)) fail(`Duplicate parameter '${pattern}'`);
      seen.add(pattern);
      params.push({ pattern, default: init, loc });
    }
    return params;
  }

  private parseMixinCall(): MixinCallNode {
    const open = this.readOpenTag();
    if (!isMixinPath(open.name)) {
      throw this.error(
        "invalid-identifier",
        `Mixin name must be an identifier or 'ns.identifier', got '${open.name}'`,
        open.loc,
      );
    }
    if (open.selfClosing) {
      return {
        kind: "mixinCall",
        name: open.name,
        args: open.attrs,
        body: null,
        loc: open.loc,
        endLoc: open.endLoc,
      };
    }
    const body = this.parseBody(open);
    return {
      kind: "mixinCall",
      name: open.name,
      args: open.attrs,
      body: body.nodes,
      loc: open.loc,
      endLoc: body.close.endLoc,
    };
  }

  private parseBlock(): BlockNode {
    const open = this.readOpenTag();
    this.expectAttrs(open, ["name"]);
    const nameAttr = this.optString(open, "name");
    if (nameAttr !== null && nameAttr.value.trim() === "") {
      throw this.error("invalid-block-name", "Block name must not be empty", nameAttr.loc);
    }
    const name = nameAttr === null ? null : nameAttr.value.trim();
    if (open.selfClosing) {
      return {
        kind: "block",
        name,
        nameLoc: nameAttr?.loc,
        children: [],
        loc: open.loc,
        endLoc: open.endLoc,
      };
    }
    const body = this.parseBody(open);
    return {
      kind: "block",
      name,
      nameLoc: nameAttr?.loc,
      children: body.nodes,
      loc: open.loc,
      endLoc: body.close.endLoc,
    };
  }

  private parseImport(): ImportNode {
    const open = this.readOpenTag();
    this.expectAttrs(open, ["path", "as", "names", "reexport"]);
    if (!open.selfClosing) {
      throw this.error(
        "import-not-self-closing",
        "<import> must be self-closing",
        open.loc,
        'Use <import path="…" />',
      );
    }
    const pathAttr = this.requireString(open, "path");
    const path = pathAttr.value.trim();
    if (path === "") {
      throw this.error("invalid-import-path", "Import 'path' must not be empty", pathAttr.loc);
    }
    const asAttr = this.optString(open, "as");
    const namesAttr = this.optString(open, "names");
    if (asAttr !== null && namesAttr !== null) {
      throw this.error(
        "conflicting-import-attributes",
        "Attributes 'as' and 'names' cannot be used together",
        namesAttr.loc,
      );
    }
    let as: string | null = null;
    if (asAttr !== null) {
      as = asAttr.value.trim();
      if (!isIdentifier(as)) {
        throw this.error(
          "invalid-identifier",
          `'as' must be a valid JS identifier, got '${as}'`,
          asAttr.loc,
        );
      }
    }
    let names: string[] | null = null;
    if (namesAttr !== null) {
      names = [];
      for (const piece of namesAttr.value.split(",")) {
        const name = piece.trim();
        if (name === "") {
          throw this.error("invalid-import-names", "Empty name in 'names' list", namesAttr.loc);
        }
        if (!isIdentifier(name)) {
          throw this.error(
            "invalid-import-names",
            `'names' must contain valid JS identifiers, got '${name}'`,
            namesAttr.loc,
          );
        }
        if (names.includes(name)) {
          throw this.error(
            "invalid-import-names",
            `Duplicate name '${name}' in 'names' list`,
            namesAttr.loc,
          );
        }
        names.push(name);
      }
    }
    const { reexport, reexportLoc } = this.parseReexport(open);
    return {
      kind: "import",
      path,
      pathLoc: pathAttr.loc,
      as,
      asLoc: asAttr?.loc,
      names,
      namesLoc: namesAttr?.loc,
      reexport,
      reexportLoc,
      loc: open.loc,
      endLoc: open.endLoc,
    };
  }

  /** `reexport` is a compile-time boolean: bare, "true"/"false" or {true}/{false}. */
  private parseReexport(open: OpenTag): { reexport: boolean; reexportLoc?: SourceLoc } {
    const attr = this.findAttr(open, "reexport");
    if (attr === null) return { reexport: true };
    if (attr.kind === "expr" && (attr.expr === "true" || attr.expr === "false")) {
      return { reexport: attr.expr === "true", reexportLoc: attr.loc };
    }
    if (attr.kind === "static" && ["", "true", "false"].includes(attr.value.trim())) {
      return { reexport: attr.value.trim() !== "false", reexportLoc: attr.loc };
    }
    throw this.error(
      "invalid-import-reexport",
      "'reexport' must be a compile-time boolean: reexport, reexport=\"false\" or reexport={false}",
      attr.loc,
    );
  }

  private expectAttrs(open: OpenTag, allowed: readonly string[]): void {
    for (const attr of open.attrs) {
      if (attr.kind === "spread") {
        throw this.error(
          "unexpected-spread",
          `Spread attributes are not allowed on <${open.name}>`,
          attr.loc,
        );
      }
      if (!allowed.includes(attr.name)) {
        const hint =
          allowed.length > 0
            ? `Allowed attributes: ${allowed.join(", ")}`
            : `<${open.name}> does not take attributes`;
        throw this.error(
          "unknown-attribute",
          `Unknown attribute '${attr.name}' on <${open.name}>`,
          attr.loc,
          hint,
        );
      }
    }
  }

  private findAttr(open: OpenTag, name: string): NamedAttr | null {
    for (const attr of open.attrs) {
      if (attr.kind !== "spread" && attr.name === name) return attr;
    }
    return null;
  }

  private optCode(open: OpenTag, name: string): CodeAttr | null {
    const attr = this.findAttr(open, name);
    if (attr === null) return null;
    if (attr.kind === "static") return { code: attr.value, loc: attr.loc };
    if (attr.kind === "expr") return { code: attr.expr, loc: attr.loc };
    throw this.error(
      "invalid-code-attribute",
      `Attribute '${name}' on <${open.name}> must be a JS expression: ${name}={…}`,
      attr.loc,
    );
  }

  private requireCode(open: OpenTag, name: string): CodeAttr {
    const attr = this.optCode(open, name);
    if (attr === null) {
      throw this.error(
        "missing-attribute",
        `Missing required attribute '${name}' on <${open.name}>`,
        open.loc,
        `Use <${open.name} ${name}={…}>`,
      );
    }
    return attr;
  }

  private optString(open: OpenTag, name: string): StringAttr | null {
    const attr = this.findAttr(open, name);
    if (attr === null) return null;
    if (attr.kind !== "static") {
      throw this.error(
        "invalid-string-attribute",
        `Attribute '${name}' on <${open.name}> must be a static string: ${name}="…"`,
        attr.loc,
      );
    }
    return { value: attr.value, loc: attr.loc };
  }

  private requireString(open: OpenTag, name: string): StringAttr {
    const attr = this.optString(open, name);
    if (attr === null) {
      throw this.error(
        "missing-attribute",
        `Missing required attribute '${name}' on <${open.name}>`,
        open.loc,
        `Use <${open.name} ${name}="…">`,
      );
    }
    return attr;
  }
}
