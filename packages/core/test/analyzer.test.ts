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
});
