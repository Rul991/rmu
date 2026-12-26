import { describe, expect, it } from "bun:test";
import { renderSync } from "../src/index";

/**
 * Control constructs are transparent for layout: a construct that occupies
 * whole lines disappears with its lines, and its body is dedented one level.
 */
describe("layout: standalone constructs leave no empty lines", () => {
  it("if", () => {
    const src = "<div>\n  <if cond={ok}>\n    <b>yes</b>\n  </if>\n</div>";
    expect(renderSync(src, { ok: true })).toBe("<div>\n  <b>yes</b>\n</div>");
    expect(renderSync(src, { ok: false })).toBe("<div>\n</div>");
  });

  it("if / elif / else chain", () => {
    const src =
      "<div>\n  <if cond={a > 1}>\n    <b>big</b>\n  </if>\n  <elif cond={a > 0}>\n    <i>mid</i>\n  </elif>\n  <else>\n    <u>small</u>\n  </else>\n  <hr>\n</div>";
    expect(renderSync(src, { a: 2 })).toBe("<div>\n  <b>big</b>\n  <hr>\n</div>");
    expect(renderSync(src, { a: 1 })).toBe("<div>\n  <i>mid</i>\n  <hr>\n</div>");
    expect(renderSync(src, { a: 0 })).toBe("<div>\n  <u>small</u>\n  <hr>\n</div>");
  });

  it("each", () => {
    const src = '<ul>\n  <each of={items} as="v">\n    <li>#{v}</li>\n  </each>\n</ul>';
    expect(renderSync(src, { items: [1, 2] })).toBe("<ul>\n  <li>1</li>\n  <li>2</li>\n</ul>");
    expect(renderSync(src, { items: [] })).toBe("<ul>\n</ul>");
  });

  it("for and while", () => {
    const src = "<div>\n  <for init={let i = 0} cond={i < 2} inc={i++}>\n    <span>#{i}</span>\n  </for>\n</div>";
    expect(renderSync(src)).toBe("<div>\n  <span>0</span>\n  <span>1</span>\n</div>");
    const loop = "<div>\n  <js>let i = 3</js>\n  <while cond={i > 0}>\n    <js>i--</js>\n    <b>#{i}</b>\n  </while>\n</div>";
    expect(renderSync(loop)).toBe("<div>\n  <b>2</b>\n  <b>1</b>\n  <b>0</b>\n</div>");
  });

  it("js block", () => {
    const src = "<div>\n  <js>\n    const a = 1\n  </js>\n  <b>#{a}</b>\n</div>";
    expect(renderSync(src)).toBe("<div>\n  <b>1</b>\n</div>");
  });

  it("a run of consecutive constructs", () => {
    const src =
      "<div>\n  <js>const a = 1</js>\n  <js>const b = 2</js>\n  <b>#{a + b}</b>\n</div>";
    expect(renderSync(src)).toBe("<div>\n  <b>3</b>\n</div>");
  });

  it("nested constructs dedent cascadingly", () => {
    const src =
      '<ul>\n  <each of={items} as="v">\n    <if cond={v > 1}>\n      <li>#{v}</li>\n    </if>\n  </each>\n</ul>';
    expect(renderSync(src, { items: [1, 2, 3] })).toBe("<ul>\n  <li>2</li>\n  <li>3</li>\n</ul>");
  });

  it("an empty body contributes nothing", () => {
    const src = "<div>\n  <if cond={ok}>\n  </if>\n  <b>x</b>\n</div>";
    expect(renderSync(src, { ok: true })).toBe("<div>\n  <b>x</b>\n</div>");
  });
});

describe("layout: what must stay untouched", () => {
  it("inline constructs keep the source layout", () => {
    expect(renderSync("<p><if cond={a}>x</if></p>", { a: true })).toBe("<p>x</p>");
    const src = "<p>\n  a<if cond={a}>b</if>c\n</p>";
    expect(renderSync(src, { a: true })).toBe("<p>\n  abc\n</p>");
  });

  it("<pre> content is never re-indented", () => {
    const src = "<div>\n  <if cond={true}>\n    <pre>\n  keep\n    </pre>\n  </if>\n</div>";
    expect(renderSync(src)).toBe("<div>\n  <pre>\n  keep\n    </pre>\n</div>");
  });

  it("<script> content is never re-indented", () => {
    const src = "<div>\n  <if cond={true}>\n    <script>\n  const a = 1\n    </script>\n  </if>\n</div>";
    expect(renderSync(src)).toBe("<div>\n  <script>\n  const a = 1\n    </script>\n</div>");
  });

  it("plain documents are preserved byte for byte", () => {
    const src = "<!DOCTYPE html>\n<html>\n    <body>\n        <p>text</p>\n    </body>\n</html>\n";
    expect(renderSync(src)).toBe(src);
  });
});
