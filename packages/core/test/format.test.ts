import { describe, expect, it } from "bun:test";
import { formatHtml, formatSource, renderSync } from "../src/index";

describe("formatSource", () => {
  it("re-indents by nesting depth", () => {
    expect(formatSource("<div>\n<span>x</span>\n</div>")).toBe(
      "<div>\n    <span>x</span>\n</div>\n",
    );
  });

  it("is idempotent and normalizes EOL / trailing spaces", () => {
    const src = "<div>   \r\n\t<span>x</span>  \r\n</div>\r\n\r\n";
    const once = formatSource(src);
    expect(once).toBe("<div>\n    <span>x</span>\n</div>\n");
    expect(formatSource(once)).toBe(once);
  });

  it("keeps silent comments and re-indents them", () => {
    expect(formatSource("<div>\n// note\n<b>x</b>\n</div>")).toBe(
      "<div>\n    // note\n    <b>x</b>\n</div>\n",
    );
  });

  it("leaves <js> and <pre> content untouched", () => {
    const src = "<div>\n<js>\n  const a = `x\n y`\n</js>\n<pre>\n  keep\n</pre>\n</div>";
    const out = formatSource(src);
    expect(out).toContain("  const a = `x\n y`");
    expect(out).toContain("<pre>\n  keep\n</pre>");
  });

  it("keeps author line breaks inside a tag and aligns '>' with the tag", () => {
    expect(formatSource('<div\nclass="a"\nid="b">\nx\n</div>')).toBe(
      '<div\n    class="a"\n    id="b"\n>\n    x\n</div>\n',
    );
  });

  it("normalizes attribute quotes and spacing", () => {
    expect(formatSource("<a href='x' data-v=y>")).toBe('<a href="x" data-v="y">\n');
    expect(formatSource("<if cond = {a > 1}>x</if>")).toBe("<if cond={a > 1}>x</if>\n");
  });

  it("collapses runs of blank lines", () => {
    expect(formatSource("<div>\n\n\n\n<b>x</b>\n</div>")).toBe("<div>\n\n    <b>x</b>\n</div>\n");
  });

  it("honours the indent option", () => {
    expect(formatSource("<div>\n<b>x</b>\n</div>", { indent: 2 })).toBe(
      "<div>\n  <b>x</b>\n</div>\n",
    );
  });
});

describe("formatSource: attribute reflow", () => {
  const long =
    '<div aaaaaaaaaa="1111111111" aaaaaaaaaa="2222222222" aaaaaaaaaa="3333333333" aaaaaaaaaa="4444444444">x</div>';

  it("wraps one attribute per line when over lineWidth", () => {
    expect(formatSource(long)).toBe(
      [
        "<div",
        '    aaaaaaaaaa="1111111111"',
        '    aaaaaaaaaa="2222222222"',
        '    aaaaaaaaaa="3333333333"',
        '    aaaaaaaaaa="4444444444"',
        ">",
        "    x",
        "</div>",
        "",
      ].join("\n"),
    );
  });

  it("keeps short tags on one line", () => {
    expect(formatSource('<div class="box" id="b">x</div>')).toBe('<div class="box" id="b">x</div>\n');
  });

  it("honours the lineWidth option", () => {
    expect(formatSource('<div class="box" id="b">x</div>', { lineWidth: 10 })).toBe(
      '<div\n    class="box"\n    id="b"\n>\n    x\n</div>\n',
    );
  });

  it("is idempotent after wrapping", () => {
    const once = formatSource(long);
    expect(formatSource(once)).toBe(once);
  });
});

describe("formatHtml", () => {
  it("puts nodes on their own lines and keeps short text inline", () => {
    expect(formatHtml("<div><p>hi</p><br></div>")).toBe(
      "<div>\n    <p>hi</p>\n    <br>\n</div>\n",
    );
  });

  it("keeps doctype and comments", () => {
    expect(formatHtml("<!DOCTYPE html><!-- c --><html></html>")).toBe(
      "<!DOCTYPE html>\n<!-- c -->\n<html></html>\n",
    );
  });

  it("never re-indents raw elements", () => {
    expect(formatHtml("<div><pre>\n  a\n b\n</pre></div>")).toBe(
      "<div>\n    <pre>\n  a\n b\n</pre>\n</div>\n",
    );
  });

  it("is used by format: pretty", () => {
    expect(renderSync("<div><p>hi</p></div>", undefined, { format: "pretty", indent: 2 })).toBe(
      "<div>\n  <p>hi</p>\n</div>\n",
    );
  });
});
