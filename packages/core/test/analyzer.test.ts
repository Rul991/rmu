import { describe, expect, it } from "bun:test";
import { collectDeclarations } from "../src/analyzer";

describe("analyzer: collectDeclarations", () => {
  it("finds const/let/var/function/class with exact name positions", () => {
    const source = "<js>\nconst a = 1\nclass B {}\nfunction f() {}\nlet c = a\n</js>";
    const decls = collectDeclarations(source, { uri: "x.rmu" });
    expect(decls.map((d) => d.name)).toEqual(["a", "B", "f", "c"]);
    expect(decls[0].loc).toEqual({ uri: "x.rmu", line: 2, col: 7 });
    expect(decls[1].loc).toEqual({ uri: "x.rmu", line: 3, col: 7 });
    expect(decls[2].loc).toEqual({ uri: "x.rmu", line: 4, col: 10 });
    expect(decls[3].loc).toEqual({ uri: "x.rmu", line: 5, col: 5 });
  });

  it("supports async functions and inline code", () => {
    const decls = collectDeclarations("<js>async function load() { return 1 }</js>", {
      uri: "inline.rmu",
    });
    expect(decls).toEqual([
      { name: "load", loc: { uri: "inline.rmu", line: 1, col: 20 } },
    ]);
  });

  it("ignores nested declarations, expressions and comments", () => {
    const source = [
      "<js>",
      "const outer = () => {",
      "    const inner = 1",
      "    return inner",
      "}",
      "function helper() {",
      "    if (true) { let hidden = 2 }",
      "}",
      "const text = 'const inString = 1'",
      "const tpl = `const inTemplate = 1`",
      "// const inLineComment = 1",
      "/* const inBlockComment = 1 */",
      "const C = class Inner {}",
      "async function load() {}",
      "</js>",
    ].join("\n");
    const decls = collectDeclarations(source, { uri: "nested.rmu" });
    expect(decls.map((d) => d.name)).toEqual(["outer", "helper", "text", "tpl", "C", "load"]);
  });

  it("ignores <js> blocks nested in markup or mixins", () => {
    const source = [
      "<div><js>const inTag = 1</js></div>",
      '<mixin name="item"><js>const inMixin = 1</js>#{inMixin}</mixin>',
      "<if cond={true}><js>const inIf = 1</js></if>",
      "<js>const top = 1</js>",
    ].join("\n");
    const decls = collectDeclarations(source, { uri: "scopes.rmu" });
    expect(decls.map((d) => d.name)).toEqual(["top"]);
  });

  it("ignores declarations in open <js> loop headers", () => {
    const source = "<br><js>for (const v of arr) {</js><li>#{v}</li><js>}</js>";
    expect(collectDeclarations(source, { uri: "open.rmu" })).toEqual([]);
  });
});
