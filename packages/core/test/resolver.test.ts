import { describe, expect, it } from "bun:test";
import { RmuError } from "../src/errors";
import { compileFileSync, renderSync } from "../src/index";
import { fixturePath, repoPath } from "./helpers";

const ENTRY = fixturePath("modules/entry.rmu");

function render(src: string, data?: object): string {
  return renderSync(src, data, { filename: ENTRY });
}

function grab(fn: () => unknown): RmuError {
  try {
    fn();
  } catch (error) {
    if (error instanceof RmuError) return error;
    throw error;
  }
  throw new Error("expected an RmuError");
}

describe("resolver: imports", () => {
  it("flat import brings top-level <js> symbols and mixins", () => {
    expect(render('<import path="./base.rmu" />#{A}')).toBe("1");
    expect(render('<import path="./base.rmu" /><+hello />')).toBe("<b>hello</b>");
  });

  it("re-exports transitively", () => {
    expect(render('<import path="./mid.rmu" />#{A}|#{B}')).toBe("1|2");
  });

  it("names import takes only the listed symbols", () => {
    expect(render('<import path="./base.rmu" names="A" />#{A}')).toBe("1");
    expect(grab(() => render('<import path="./base.rmu" names="A" />#{helper(1)}')).code).toBe(
      "runtime-error",
    );
  });

  it("namespace import is only reachable through the alias", () => {
    expect(render('<import path="./base.rmu" as="b" />#{b.A}')).toBe("1");
    expect(grab(() => render('<import path="./base.rmu" as="b" />#{A}')).code).toBe("runtime-error");
  });

  it("namespace imports are re-exported by default", () => {
    expect(render('<import path="./nsuser.rmu" />#{b.A}')).toBe("1");
    expect(render('<import path="./nsuser.rmu" /><+showA />')).toBe("<u>1</u>");
  });

  it('reexport="false" stops re-exporting', () => {
    expect(render('<import path="./noreexport.rmu" />#{C}')).toBe("3");
    expect(grab(() => render('<import path="./noreexport.rmu" />#{A}')).code).toBe("runtime-error");
  });

  it("resolves root-relative paths", () => {
    const html = renderSync('<import path="/modules/base.rmu" />#{A}', undefined, {
      filename: ENTRY,
      root: fixturePath(""),
    });
    expect(html).toBe("1");
  });

  it("the same declaration reached twice is not a conflict", () => {
    expect(render('<import path="./mid.rmu" /><import path="./base.rmu" />#{A}')).toBe("1");
  });

  it("local declarations inside functions and mixin <js> blocks are not exported", () => {
    expect(
      render('<import path="./nested-js.rmu" /><+randomItem arr={["ok"]} />#{double(2)}'),
    ).toBe("ok4");
  });

  it("calls mixins through a namespace", () => {
    expect(render('<import path="./base.rmu" as="b" /><+b.hello />')).toBe("<b>hello</b>");
  });
});

describe("resolver: mixins", () => {
  const imports = '<import path="./args.rmu" />';

  it("applies defaults and explicit arguments", () => {
    expect(render(`${imports}<+pair a={1} />`)).toBe("<i>1-2</i>");
    expect(render(`${imports}<+pair a={1} b={5} />`)).toBe("<i>1-5</i>");
    expect(render(`${imports}<+pair a={1} b="x" />`)).toBe("<i>1-x</i>");
  });

  it("supports object destructuring with defaults", () => {
    expect(render(`${imports}<+card title="T" items={["x", "y"]} mod="m" />`)).toBe(
      '<section class="card m"><h2>T</h2><p>x</p><p>y</p></section>',
    );
    expect(render(`${imports}<+card title="T" />`)).toBe(
      '<section class="card "><h2>T</h2></section>',
    );
  });

  it("passes the default block and named blocks", () => {
    expect(
      render('<import path="./layout.rmu" /><+layout><block name="header">H</block>main</+layout>'),
    ).toBe("<header>H</header><main>main</main>");
  });

  it("uses fallback content when a block is not passed", () => {
    expect(render('<import path="./layout.rmu" /><+layout>main</+layout>')).toBe(
      "<header>default header</header><main>main</main>",
    );
    expect(render('<import path="./layout.rmu" /><+layout />')).toBe(
      "<header>default header</header><main></main>",
    );
  });

  it("mixin scope is lexical: own file imports, not caller locals", () => {
    expect(render('<import path="./mid.rmu" /><js>const x = 99</js><+twice x={5} />')).toBe(
      "<i>10</i>",
    );
    expect(render(`${imports}<js>const local = 1</js><+leak />`)).toBe("<i>undefined</i>");
  });

  it("mixin sees data and namespace imports of its own file", () => {
    expect(render('<import path="./nsuser.rmu" /><+showA />')).toBe("<u>1</u>");
  });
});

describe("resolver: diagnostics", () => {
  it("unknown mixin", () => {
    expect(grab(() => render("<+nope />")).code).toBe("unknown-mixin");
  });

  it("unknown export", () => {
    expect(grab(() => render('<import path="./base.rmu" names="nope" />')).code).toBe(
      "unknown-export",
    );
  });

  it("import cycle", () => {
    const err = grab(() => render('<import path="./cycle-a.rmu" />'));
    expect(err.code).toBe("import-cycle");
    expect(err.message).toContain("→");
  });

  it("missing import file", () => {
    expect(grab(() => render('<import path="./nope.rmu" />')).code).toBe("import-not-found");
  });

  it("conflicting symbols from different files", () => {
    expect(
      grab(() => render('<import path="./dup-a.rmu" /><import path="./dup-b.rmu" />')).code,
    ).toBe("duplicate-symbol");
  });

  it("nested import", () => {
    expect(grab(() => render('<div><import path="./base.rmu" /></div>')).code).toBe("nested-import");
  });

  it("block outside a mixin", () => {
    expect(grab(() => render("<block />")).code).toBe("block-outside-mixin");
  });

  it("unknown and missing mixin arguments", () => {
    const imports = '<import path="./args.rmu" />';
    expect(grab(() => render(`${imports}<+pair a={1} z={2} />`)).code).toBe("unknown-argument");
    expect(grab(() => render(`${imports}<+pair />`)).code).toBe("missing-argument");
  });

  it("duplicate named block", () => {
    expect(
      grab(
        () =>
          render(
            '<import path="./layout.rmu" /><+layout><block name="header">a</block><block name="header">b</block></+layout>',
          ),
      ).code,
    ).toBe("duplicate-block");
  });
});

describe("resolver: the example from the spec", () => {
  it("renders locales/ru/index.rmu with transitive imports and mixins", () => {
    const fn = compileFileSync(repoPath("examples/locales/ru/index.rmu"), {
      root: repoPath("examples/locales"),
    });
    const html = fn({ title: "rulmarkup" });
    expect(typeof html).toBe("string");
    const text = html as string;
    expect(text).toContain("<title>RULMARKUP</title>");
    expect(text).toContain("<h1>rulmarkup 👋</h1>");
    expect(text).toContain("<li>первый</li>");
    expect(text).toContain("Список 🔥");
    expect(text).toContain("&quot;");
  });
});
