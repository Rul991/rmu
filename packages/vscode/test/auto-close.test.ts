import { describe, expect, it } from "bun:test";
import { closingTagFor, inRawOrComment } from "../src/auto-close";

describe("auto-close: closing tag", () => {
  it("closes a plain tag", () => {
    expect(closingTagFor("<div>")).toBe("</div>");
    expect(closingTagFor("<div class=\"box\">")).toBe("</div>");
  });

  it("closes constructs and mixin calls", () => {
    expect(closingTagFor("<if cond={a}>")).toBe("</if>");
    expect(closingTagFor("<each of={items} as=\"v\">")).toBe("</each>");
    expect(closingTagFor("<mixin name=\"x\">")).toBe("</mixin>");
    expect(closingTagFor("<js>")).toBe("</js>");
    expect(closingTagFor("<+heading>")).toBe("</+heading>");
    expect(closingTagFor("<+ns.heading>")).toBe("</+ns.heading>");
  });

  it("ignores void elements and self-closing tags", () => {
    expect(closingTagFor("<br>")).toBeNull();
    expect(closingTagFor('<img src="a.png">')).toBeNull();
    expect(closingTagFor("<div />")).toBeNull();
    expect(closingTagFor("<div/>")).toBeNull();
    expect(closingTagFor('<import path="./a.rmu">')).toBeNull();
  });

  it("handles '>' inside quotes and expressions", () => {
    expect(closingTagFor('<div title="a>b">')).toBe("</div>");
    expect(closingTagFor("<if cond={a > b}>")).toBe("</if>");
    expect(closingTagFor('<div title="a>b" data-x={c > d}>')).toBe("</div>");
  });

  it("ignores closing tags, doctype and plain text", () => {
    expect(closingTagFor("</div>")).toBeNull();
    expect(closingTagFor("<!DOCTYPE html>")).toBeNull();
    expect(closingTagFor("a > b")).toBeNull();
    expect(closingTagFor("<div>text")).toBeNull();
  });

  it("ignores raw regions and comments", () => {
    expect(closingTagFor("<js>\nconst a = 1\n<div>")).toBeNull();
    expect(closingTagFor("<pre>\n<div>")).toBeNull();
    expect(closingTagFor("<!-- <div>")).toBeNull();
    expect(closingTagFor("/* <div>")).toBeNull();
    expect(closingTagFor("<div>\n    // <span>")).toBeNull();
  });

  it("still closes a tag after a closed region", () => {
    expect(closingTagFor("<js>const a = 1</js>\n<div>")).toBe("</div>");
    expect(closingTagFor("<!-- c -->\n<div>")).toBe("</div>");
  });
});

describe("auto-close: region detection", () => {
  it("tracks nesting of raw regions", () => {
    expect(inRawOrComment("<js>")).toBe(true);
    expect(inRawOrComment("<js></js>")).toBe(false);
    expect(inRawOrComment("<pre><script>")).toBe(true);
    expect(inRawOrComment("<pre><script></script>")).toBe(true);
    expect(inRawOrComment("<pre><script></script></pre>")).toBe(false);
  });

  it("tracks comments", () => {
    expect(inRawOrComment("<!--")).toBe(true);
    expect(inRawOrComment("<!-- -->")).toBe(false);
    expect(inRawOrComment("/*")).toBe(true);
    expect(inRawOrComment("/* */")).toBe(false);
    expect(inRawOrComment("")).toBe(false);
  });
});
