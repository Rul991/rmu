import { describe, expect, it } from "bun:test";
import { contextAt } from "../src/analysis";

describe("lsp: contextAt inside <js> blocks", () => {
  it("detects the JS context and identifier prefix", () => {
    const src = "<js>\nconst value = 1\n</js>";
    const offset = src.indexOf("val") + 3;
    const ctx = contextAt(src, offset);
    expect(ctx.kind).toBe("js");
    expect(ctx.prefix).toBe("val");
    expect(ctx.member).toBeNull();
  });

  it("returns JS context right after the opening tag", () => {
    const src = "<js>x</js>";
    const ctx = contextAt(src, 4);
    expect(ctx.kind).toBe("js");
    expect(ctx.prefix).toBe("");
  });

  it("stops at the closing tag and ignores <js> in outer comments/raw regions", () => {
    const closed = "<js>const a = 1</js>\n<div>x";
    expect(contextAt(closed, closed.length).kind).toBe("text");
    const htmlComment = "<!-- <js> -->\n<div>";
    expect(contextAt(htmlComment, htmlComment.length).kind).toBe("text");
    const blockComment = "/* <js> */\n<div>";
    expect(contextAt(blockComment, blockComment.length).kind).toBe("text");
    const script = "<script><js></script>\n<div>";
    expect(contextAt(script, script.length).kind).toBe("text");
  });

  it("suppresses completions inside JS comments and strings", () => {
    const lineComment = "<js>\n// const x\n</js>";
    expect(contextAt(lineComment, lineComment.indexOf("const") + 2).kind).toBe("text");
    const block = "<js>\n/* x */\n</js>";
    expect(contextAt(block, block.indexOf("x") + 1).kind).toBe("text");
    const quote = '<js>\nconst s = "hello"';
    expect(contextAt(quote, quote.indexOf("hello") + 2).kind).toBe("text");
  });

  it("detects member access after a dot", () => {
    const src = "<js>console.lo</js>";
    const offset = src.indexOf("lo") + 2;
    const ctx = contextAt(src, offset);
    expect(ctx.kind).toBe("js");
    expect(ctx.member).toBe("console");
    expect(ctx.prefix).toBe("lo");
  });

  it("handles a second <js> block after a closed one", () => {
    const src = "<js>const a = 1</js>\n<p>x</p>\n<js>\nfor (const x of items) {\n</js>";
    const offset = src.indexOf("{\n") + 1;
    const ctx = contextAt(src, offset);
    expect(ctx.kind).toBe("js");
    expect(ctx.prefix).toBe("");
  });
});
