import { describe, expect, it } from "bun:test";
import { RmuError } from "../src/errors";
import { compile, compileSync, generateCode, generateModule, render, renderSync } from "../src/index";

function grab(fn: () => unknown): RmuError {
  try {
    fn();
  } catch (error) {
    if (error instanceof RmuError) return error;
    throw error;
  }
  throw new Error("expected an RmuError");
}

describe("render: text, tags, void elements", () => {
  it("preserves the source layout", () => {
    const src = "<div>\n  <b>x</b>\n</div>";
    expect(renderSync(src)).toBe(src);
  });

  it("renders void elements without a closing tag", () => {
    expect(renderSync('<img src="a.png" alt="a">')).toBe('<img src="a.png" alt="a">');
    expect(renderSync("<br>")).toBe("<br>");
    expect(renderSync('<input type="text" name="q">')).toBe('<input type="text" name="q">');
  });

  it("expands self-closing non-void tags into a pair", () => {
    expect(renderSync("<div />")).toBe("<div></div>");
  });

  it("passes doctype and HTML comments through", () => {
    expect(renderSync("<!DOCTYPE html><!-- hi -->")).toBe("<!DOCTYPE html><!-- hi -->");
  });

  it("strips silent comments", () => {
    expect(renderSync("// gone\n<b>x</b>")).toBe("<b>x</b>");
  });
});

describe("render: interpolation", () => {
  it("escapes #{}", () => {
    expect(renderSync("<p>#{x}</p>", { x: `<b>&"'` })).toBe("<p>&lt;b&gt;&amp;&quot;&#39;</p>");
  });

  it("keeps !{} raw", () => {
    expect(renderSync("<p>!{x}</p>", { x: "<b>hi</b>" })).toBe("<p><b>hi</b></p>");
  });

  it("renders null/undefined as an empty string", () => {
    expect(renderSync("#{x}|#{y}", { x: null, y: undefined })).toBe("|");
  });

  it("stringifies numbers and reads nested data", () => {
    expect(renderSync("#{x}", { x: 42 })).toBe("42");
    expect(renderSync("<p>Hello, #{user.name}!</p>", { user: { name: "Ann" } })).toBe(
      "<p>Hello, Ann!</p>",
    );
  });
});

describe("render: attributes", () => {
  it("static and expression attributes", () => {
    expect(renderSync('<div class="box" data-id={id}></div>', { id: 7 })).toBe(
      '<div class="box" data-id="7"></div>',
    );
  });

  it("mixed interpolation inside a string attribute", () => {
    expect(renderSync('<div class="box #{extra}"></div>', { extra: "big" })).toBe(
      '<div class="box big"></div>',
    );
  });

  it("escapes expression values", () => {
    expect(renderSync("<div title={t}></div>", { t: '"q"' })).toBe(
      '<div title="&quot;q&quot;"></div>',
    );
  });

  it("class arrays and objects", () => {
    expect(
      renderSync(
        '<div class={["card", false && "x", { "is-big": true, off: false }, ["a", null]]}></div>',
      ),
    ).toBe('<div class="card is-big a"></div>');
  });

  it("omits an empty class expression", () => {
    expect(renderSync("<div class={[]}></div>")).toBe("<div></div>");
  });

  it("boolean semantics", () => {
    expect(
      renderSync("<button disabled={true} hidden={false} title={null} data-x={42}>x</button>"),
    ).toBe('<button disabled data-x="42">x</button>');
  });

  it("bare attributes stay boolean", () => {
    expect(renderSync("<input disabled>")).toBe("<input disabled>");
  });

  it("spread keeps attribute order", () => {
    expect(
      renderSync('<div a="1" {...rest} b="2"></div>', { rest: { c: "3", d: true, e: false } }),
    ).toBe('<div a="1" c="3" d b="2"></div>');
  });

  it("spread treats class as a regular string", () => {
    expect(renderSync("<div {...rest}></div>", { rest: { class: ["a", "b"] } })).toBe(
      '<div class="a,b"></div>',
    );
  });

  it("rejects a non-object spread at runtime", () => {
    const err = grab(() => renderSync("<div {...x}></div>", { x: 5 }));
    expect(err.code).toBe("runtime-error");
    expect(err.category).toBe("runtime");
  });
});

describe("render: js and control flow", () => {
  it("full <js> block", () => {
    expect(renderSync("<js>const a = 10</js>#{a}")).toBe("10");
  });

  it("open <js> blocks wrap content", () => {
    expect(renderSync("<js>for (const v of arr) {</js><li>#{v}</li><js>}</js>", { arr: [1, 2] })).toBe(
      "<li>1</li><li>2</li>",
    );
  });

  it("<js> declarations take precedence over data", () => {
    expect(renderSync("<js>const a = 1</js>#{a}", { a: 5 })).toBe("1");
  });

  it("if / elif / else", () => {
    const src = "<if cond={a >= 10}>big</if><elif cond={a > 5}>mid</elif><else>small</else>";
    expect(renderSync(src, { a: 10 })).toBe("big");
    expect(renderSync(src, { a: 7 })).toBe("mid");
    expect(renderSync(src, { a: 1 })).toBe("small");
  });

  it("standalone if", () => {
    expect(renderSync("<if cond={a}>yes</if>", { a: false })).toBe("");
    expect(renderSync("<if cond={a}>yes</if>", { a: true })).toBe("yes");
  });

  it("each with and without 'as'", () => {
    expect(
      renderSync('<ul><each of={items} as="v"><li>#{v}</li></each></ul>', { items: [1, 2] }),
    ).toBe("<ul><li>1</li><li>2</li></ul>");
    expect(renderSync("<each of={items}>#{el}</each>", { items: ["a", "b"] })).toBe("ab");
  });

  it("for with all clauses", () => {
    expect(renderSync("<for init={let i = 0} cond={i < 3} inc={i++}>#{i}</for>")).toBe("012");
  });

  it("while", () => {
    expect(renderSync("<js>let i = 0</js><while cond={i < 3}><js>i++</js>#{i}</while>")).toBe("123");
  });

  it("nested constructs", () => {
    const src = '<each of={items} as="v"><if cond={v > 1}><b>#{v}</b></if><else>#{v}</else></each>';
    expect(renderSync(src, { items: [1, 2, 3] })).toBe("1<b>2</b><b>3</b>");
  });
});

describe("render: API", () => {
  it("compile returns a reusable function", async () => {
    const fn = await compile("<p>#{x}</p>");
    expect(fn({ x: 1 })).toBe("<p>1</p>");
    expect(fn({ x: 2 })).toBe("<p>2</p>");
  });

  it("render is async and accepts data", async () => {
    expect(await render("<p>#{x}</p>", { x: "ok" })).toBe("<p>ok</p>");
  });

  it("generateCode exposes the compiled body", () => {
    const code = generateCode("<b>#{x}</b>");
    expect(code).toContain("__rmu_rt.escape");
    expect(code).toContain("return __rmu_out;");
  });
});

describe("render: async detection", () => {
  const src = "<js>const v = await Promise.resolve(2)</js>#{v}";

  it("await makes render async", async () => {
    expect(await render(src)).toBe("2");
  });

  it("renderSync refuses an async template", () => {
    const err = grab(() => renderSync(src));
    expect(err.code).toBe("async-template");
    expect(err.loc).toBeDefined();
  });

  it("await inside a nested async function keeps the template sync", () => {
    const nested = "<js>const f = async () => { await Promise.resolve(1) }; const v = 1</js>#{v}";
    expect(renderSync(nested)).toBe("1");
  });

  it("compileSync refuses an async template with async-template", () => {
    const err = grab(() => compileSync(src));
    expect(err.code).toBe("async-template");
    expect(err.loc).toBeDefined();
  });

  it("generateModule emits an async module importing the shared runtime", () => {
    const code = generateModule(src);
    expect(code).toContain('import { runtime as __rmu_rt } from "@rulmarkup/core";');
    expect(code).toContain("async function renderTemplate");
    expect(code).toContain("await render(data)");
  });
});

describe("render: diagnostics", () => {
  it("runtime errors are wrapped", () => {
    const err = grab(() => renderSync("#{missing}", undefined, { filename: "a.rmu" }));
    expect(err.code).toBe("runtime-error");
    expect(err.category).toBe("runtime");
    expect(err.message).toContain("a.rmu");
  });

  it("invalid expressions keep their exact line/col", () => {
    const err = grab(() => renderSync("<div>\n  <p>#{a >= }</p>\n</div>"));
    expect(err.code).toBe("invalid-expression");
    expect(err.loc?.line).toBe(2);
    expect(err.loc?.col).toBe(6);
  });

  it("a missing import file is reported", () => {
    const err = grab(() => renderSync('<import path="./definitely-missing.rmu" />'));
    expect(err.code).toBe("import-not-found");
  });

  it("an unknown mixin is a semantic error", () => {
    expect(grab(() => renderSync("<+todo />")).code).toBe("unknown-mixin");
  });

  it("a block outside a mixin is a semantic error", () => {
    expect(grab(() => renderSync("<block />")).code).toBe("block-outside-mixin");
  });
});

describe("render: pretty output", () => {
  it("puts nodes on their own lines", () => {
    expect(renderSync("<div><p>hi</p><br></div>", undefined, { format: "pretty" })).toBe(
      "<div>\n    <p>hi</p>\n    <br>\n</div>\n",
    );
  });

  it("honours the indent option", () => {
    expect(renderSync("<div><p>hi</p></div>", undefined, { format: "pretty", indent: 2 })).toBe(
      "<div>\n  <p>hi</p>\n</div>\n",
    );
  });

  it("keeps <pre> content verbatim", () => {
    expect(
      renderSync("<div><pre>\n  a\n</pre></div>", undefined, { format: "pretty" }),
    ).toBe("<div>\n    <pre>\n  a\n</pre>\n</div>\n");
  });

  it("rejects an invalid indent", () => {
    expect(grab(() => renderSync("<div></div>", undefined, { indent: -1 })).code).toBe(
      "invalid-option",
    );
  });
});
