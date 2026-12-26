import { describe, expect, it } from "bun:test";
import { type Node, type TagNode, walk } from "../src/ast";
import { parse } from "../src/parser";
import { expectRmuError, fixturePath, repoPath, stripLocs } from "./helpers";

function first(src: string): Node {
  const children = parse(src).children;
  if (children.length === 0) throw new Error("expected at least one node");
  return children[0];
}

function tag(src: string): TagNode {
  const node = first(src);
  if (node.kind !== "tag") throw new Error(`expected a tag, got '${node.kind}'`);
  return node;
}

/** void-returning wrapper: `it` callbacks must not return a value. */
function parseFails(src: string, code: string): void {
  expectRmuError(() => parse(src), code);
}

describe("parser: elements", () => {
  it("builds a program with a tag", () => {
    const src = '<div class="box">text</div>';
    const program = parse(src);
    expect(program.kind).toBe("program");
    expect(program.children).toHaveLength(1);
    const t = tag(src);
    expect(t.name).toBe("div");
    expect(t.attrs[0]).toMatchObject({ kind: "static", name: "class", value: "box" });
    expect(t.children[0]).toMatchObject({ kind: "text", parts: [{ kind: "text", value: "text" }] });
  });

  it("recognizes void elements", () => {
    expect(first("<br>").kind).toBe("voidTag");
    expect(first('<img src="a.png" alt="a">').kind).toBe("voidTag");
    expect(first('<input type="text" disabled>').kind).toBe("voidTag");
  });

  it("accepts self-closing non-void tags", () => {
    const t = tag("<div />");
    expect(t.selfClosing).toBe(true);
    expect(t.children).toEqual([]);
  });

  it("keeps nested tags and text order", () => {
    const t = tag("<b>bold <i>italic</i>!</b>");
    expect(t.children.map((c) => c.kind)).toEqual(["text", "tag", "text"]);
  });

  it("merges text and interpolations into one text node", () => {
    const t = tag("<p>Hello, #{user.name}!</p>");
    const text = t.children[0];
    if (text === undefined || text.kind !== "text") throw new Error("expected text");
    expect(text.parts.map((p) => p.kind)).toEqual(["text", "interp", "text"]);
  });

  it("keeps doctype and HTML comments", () => {
    const program = parse("<!DOCTYPE html><!-- hi -->");
    expect(program.children[0]).toMatchObject({ kind: "doctype", value: "<!DOCTYPE html>" });
    expect(program.children[1]).toMatchObject({ kind: "comment", value: " hi " });
  });

  it("strips silent comments", () => {
    const program = parse("// gone\n/* gone too */<div>x</div>");
    expect(program.children.map((c) => c.kind)).toEqual(["tag"]);
  });
});

describe("parser: attributes", () => {
  it("maps every attribute form", () => {
    const t = tag('<div a="1" b={2} c="x #{y}" {...r} d></div>');
    expect(t.attrs.map((a) => a.kind)).toEqual(["static", "expr", "interp", "spread", "expr"]);
    expect(t.attrs[1]).toMatchObject({ kind: "expr", name: "b", expr: "2" });
    expect(t.attrs[3]).toMatchObject({ kind: "spread", expr: "r" });
    expect(t.attrs[4]).toMatchObject({ kind: "expr", name: "d", expr: "true" });
  });

  it("keeps class arrays/objects as expressions", () => {
    const t = tag('<div class={["card", active && "is-active", { big }]}></div>');
    expect(t.attrs[0]).toMatchObject({ kind: "expr", name: "class" });
  });
});

describe("parser: js blocks", () => {
  it("reads a full block", () => {
    expect(first("<js>\nconst a = 10\n</js>")).toMatchObject({
      kind: "js",
      code: "\nconst a = 10\n",
    });
  });

  it("reads open blocks that wrap content", () => {
    const program = parse("<js>for (const v of arr) {</js><li>#{v}</li><js>}</js>");
    expect(program.children.map((c) => c.kind)).toEqual(["js", "tag", "js"]);
  });
});

describe("parser: conditionals", () => {
  it("builds an if / elif / else chain", () => {
    const node = first("<if cond={a >= 10}>A</if>\n<elif cond={a > 5}>B</elif>\n<else>C</else>");
    if (node.kind !== "if") throw new Error("expected if");
    expect(node.branches.map((b) => [b.keyword, b.cond])).toEqual([
      ["if", "a >= 10"],
      ["elif", "a > 5"],
    ]);
    expect(node.alternate).toHaveLength(1);
  });

  it("allows a standalone if and preserves surrounding whitespace", () => {
    const program = parse("x<if cond={a}>A</if>\ny");
    expect(program.children.map((c) => c.kind)).toEqual(["text", "if", "text"]);
  });

  it("allows if + else without elif", () => {
    const node = first("<if cond={a}>A</if><else>B</else>");
    if (node.kind !== "if") throw new Error("expected if");
    expect(node.branches).toHaveLength(1);
    expect(node.alternate).not.toBeNull();
  });
});

describe("parser: loops", () => {
  it("reads <while>", () => {
    const node = first("<while cond={i != 0}>x</while>");
    if (node.kind !== "while") throw new Error("expected while");
    expect(node.cond).toBe("i != 0");
  });

  it("reads <each> with and without 'as'", () => {
    const named = first('<each of={arr} as="v"><li>#{v}</li></each>');
    if (named.kind !== "each") throw new Error("expected each");
    expect(named.of).toBe("arr");
    expect(named.as).toBe("v");
    const implicit = first("<each of={arr}>#{el}</each>");
    if (implicit.kind !== "each") throw new Error("expected each");
    expect(implicit.as).toBe("el");
  });

  it("reads <for> with all and without clauses", () => {
    const full = first("<for init={let i = 0} cond={i < 10} inc={i++}>#{i}</for>");
    if (full.kind !== "for") throw new Error("expected for");
    expect([full.init, full.cond, full.inc]).toEqual(["let i = 0", "i < 10", "i++"]);
    const empty = first("<for>x</for>");
    if (empty.kind !== "for") throw new Error("expected for");
    expect([empty.init, empty.cond, empty.inc]).toEqual([null, null, null]);
  });
});

describe("parser: mixins and blocks", () => {
  it("reads a declaration with args and defaults", () => {
    const node = first('<mixin name="json" args="obj, space = 2"><pre>x</pre></mixin>');
    if (node.kind !== "mixinDef") throw new Error("expected mixinDef");
    expect(node.name).toBe("json");
    expect(node.args).toBe("obj, space = 2");
    expect(node.params.map((p) => [p.pattern, p.default])).toEqual([
      ["obj", null],
      ["space", "2"],
    ]);
  });

  it("reads destructuring patterns", () => {
    const node = first(`<mixin name="card" args="{ title, items = [] }, mod = ''"></mixin>`);
    if (node.kind !== "mixinDef") throw new Error("expected mixinDef");
    expect(node.params.map((p) => [p.pattern, p.default])).toEqual([
      ["{ title, items = [] }", null],
      ["mod", "''"],
    ]);
  });

  it("reads a declaration without args", () => {
    const node = first('<mixin name="todo">TODO</mixin>');
    if (node.kind !== "mixinDef") throw new Error("expected mixinDef");
    expect(node.args).toBeNull();
    expect(node.params).toEqual([]);
  });

  it("reads a call without a block", () => {
    const node = first('<+json obj={obj} space="4" />');
    if (node.kind !== "mixinCall") throw new Error("expected mixinCall");
    expect(node.name).toBe("json");
    expect(node.body).toBeNull();
    expect(node.args.map((a) => a.kind)).toEqual(["expr", "static"]);
  });

  it("reads a call with default and named blocks", () => {
    const node = first('<+layout><block name="header">H</block>main</+layout>');
    if (node.kind !== "mixinCall") throw new Error("expected mixinCall");
    expect(node.body?.map((c) => c.kind)).toEqual(["block", "text"]);
  });

  it("reads a named block with fallback and the default slot", () => {
    const named = first('<block name="header">default header</block>');
    if (named.kind !== "block") throw new Error("expected block");
    expect(named.name).toBe("header");
    expect(named.children).toHaveLength(1);
    const slot = first("<block />");
    if (slot.kind !== "block") throw new Error("expected block");
    expect(slot.name).toBeNull();
    expect(slot.children).toEqual([]);
  });
});

describe("parser: imports", () => {
  it("reads a flat import", () => {
    const node = first('<import path="../utils/mixins.rmu" />');
    if (node.kind !== "import") throw new Error("expected import");
    expect(node.path).toBe("../utils/mixins.rmu");
    expect(node.as).toBeNull();
    expect(node.names).toBeNull();
  });

  it("reads namespace, named and root-relative imports", () => {
    const ns = first('<import path="../utils/mixins.rmu" as="mixins" />');
    if (ns.kind !== "import") throw new Error("expected import");
    expect(ns.as).toBe("mixins");
    const named = first('<import path="../utils/mixins.rmu" names="json, todo" />');
    if (named.kind !== "import") throw new Error("expected import");
    expect(named.names).toEqual(["json", "todo"]);
    const rooted = first('<import path="/utils/mixins.rmu" />');
    if (rooted.kind !== "import") throw new Error("expected import");
    expect(rooted.path).toBe("/utils/mixins.rmu");
  });
});

describe("parser: diagnostics", () => {
  it("unclosed tag", () => parseFails("<div>", "unclosed-tag"));
  it("mismatched closing tag", () => parseFails("<div><span></div>", "mismatched-closing-tag"));
  it("void closing tag", () => parseFails("<br></br>", "void-closing-tag"));
  it("unexpected closing tag", () => parseFails("</div>", "unexpected-closing-tag"));
  it("duplicate attribute", () => parseFails('<div a="1" a="2"></div>', "duplicate-attribute"));
  it("missing cond", () => parseFails("<if>x</if>", "missing-attribute"));
  it("unknown attribute on a construct", () => parseFails("<if test={a}>x</if>", "unknown-attribute"));
  it("elif without if", () => parseFails("<elif cond={a}>x</elif>", "unexpected-branch"));
  it("else without if", () => parseFails("<else>x</else>", "unexpected-branch"));
  it("branch after else", () =>
    parseFails("<if cond={a}>x</if><else>y</else><elif cond={b}>z</elif>", "branch-after-else"));
  it("self-closing construct", () => parseFails("<if cond={a} />", "self-closing-construct"));
  it("invalid loop variable", () => parseFails('<each of={arr} as="1x">y</each>', "invalid-identifier"));
  it("missing of", () => parseFails("<each>x</each>", "missing-attribute"));
  it("invalid mixin name", () => parseFails('<mixin name="1x">y</mixin>', "invalid-identifier"));
  it("invalid mixin args", () => parseFails('<mixin name="m" args="a,">y</mixin>', "invalid-mixin-args"));
  it("mismatched mixin closing tag", () => parseFails("<+heading>x</heading>", "mismatched-closing-tag"));
  it("import must be self-closing", () =>
    parseFails('<import path="x"></import>', "import-not-self-closing"));
  it("as + names conflict", () =>
    parseFails('<import path="x" as="m" names="a" />', "conflicting-import-attributes"));
  it("missing path", () => parseFails("<import />", "missing-attribute"));
  it("interpolation in a code attribute", () =>
    parseFails('<if cond="a >= #{x}">y</if>', "invalid-code-attribute"));
});

describe("parser: locations, walking, snapshots", () => {
  it("reports line/col of nested nodes", () => {
    const t = tag("<div>\n  <b>x</b>\n</div>");
    // children[0] is the whitespace text node, children[1] is <b>.
    expect(t.children.map((c) => c.kind)).toEqual(["text", "tag", "text"]);
    expect(t.loc).toEqual({ file: "<anonymous>", line: 1, col: 1 });
    expect(t.children[1]?.loc).toEqual({ file: "<anonymous>", line: 2, col: 3 });
  });

  it("uses the filename option", () => {
    const program = parse("<div></div>", { filename: "index.rmu" });
    expect(program.file).toBe("index.rmu");
    expect(program.children[0]?.loc.file).toBe("index.rmu");
  });

  it("walks every node", () => {
    const seen: string[] = [];
    walk(parse("<div><if cond={a}><b>x</b></if><else><i>y</i></else></div>"), (n) => {
      seen.push(n.kind);
    });
    expect(seen).toEqual(["program", "tag", "if", "tag", "text", "tag", "text"]);
  });

  it("matches the kitchen-sink AST snapshot", async () => {
    const src = await Bun.file(fixturePath("kitchen-sink.rmu")).text();
    expect(stripLocs(parse(src, { filename: "kitchen-sink.rmu" }))).toMatchSnapshot();
  });

  it("parses the example from the spec", async () => {
    const filename = "examples/locales/ru/index.rmu";
    const src = await Bun.file(repoPath(filename)).text();
    const program = parse(src, { filename });
    const kinds: string[] = [];
    let interpolations = 0;
    walk(program, (node) => {
      kinds.push(node.kind);
      // Interpolations are parts of a text node, not nodes of their own.
      if (node.kind === "text") {
        interpolations += node.parts.filter((part) => part.kind === "interp").length;
      }
    });
    // Mixin calls live inside <html><body>, not at the top level.
    expect(program.children.filter((n) => n.kind === "import")).toHaveLength(2);
    for (const kind of ["doctype", "tag", "voidTag", "js", "if", "each", "mixinCall"]) {
      expect(kinds).toContain(kind);
    }
    expect(interpolations).toBeGreaterThan(0);
    expect(program.children.every((n) => n.loc.file === filename)).toBe(true);
  });
});
