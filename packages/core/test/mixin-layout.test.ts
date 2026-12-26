import { describe, expect, it } from "bun:test";
import { renderSync } from "../src/index";
import { fixturePath } from "./helpers";

/**
 * A mixin is a fragment: it carries no trailing newline and is re-indented to
 * the column of its call site — unless it contains whitespace-sensitive markup.
 */
const ENTRY = fixturePath("modules/entry.rmu");
const PANEL = '<import path="./panel.rmu" />';

function render(src: string, data?: object): string {
  return renderSync(src, data, { filename: ENTRY });
}

describe("mixin layout", () => {
  it("re-indents a multi-line mixin to the call site", () => {
    expect(render(`${PANEL}\n<div>\n    <+panel />\n</div>`)).toBe(
      "<div>\n    <section>\n        <b>hi</b>\n    </section>\n</div>",
    );
  });

  it("leaves no blank line after a mixin call", () => {
    expect(render(`${PANEL}\n<div>\n    <+title />\n    <b>x</b>\n</div>`)).toBe(
      "<div>\n    <h1>hi</h1>\n    <b>x</b>\n</div>",
    );
  });

  it("inserts whitespace-sensitive mixins verbatim", () => {
    expect(render(`${PANEL}\n<div>\n    <+code />\n</div>`)).toBe(
      "<div>\n    <pre>\na\nb\n</pre>\n</div>",
    );
  });

  it("does not re-indent an inline call", () => {
    expect(render(`${PANEL}<div>x<+title /></div>`)).toBe("<div>x<h1>hi</h1></div>");
  });

  it("re-indents every iteration of a loop", () => {
    expect(
      render(`${PANEL}\n<div>\n    <each of={[1, 2]}>\n        <+title />\n    </each>\n</div>`),
    ).toBe("<div>\n    <h1>hi</h1>\n    <h1>hi</h1>\n</div>");
  });

  it("constructs at file boundaries leave no stray newlines", () => {
    expect(render('<import path="./base.rmu" />\n#{A}')).toBe("1");
    expect(render('<b>x</b>\n<import path="./base.rmu" />')).toBe("<b>x</b>\n");
  });

  it("conditional mixins stay inline without a trailing newline", () => {
    const src =
      '!<+link user={user} />!\n<mixin name="link" args="user">\n    <if cond={user.username}>\n        <b>#{user.name}</b>\n    </if>\n    <else>\n        <i>#{user.name}</i>\n    </else>\n</mixin>';
    expect(render(src, { user: { username: "u", name: "товарищ" } })).toBe(
      "!<b>товарищ</b>!\n",
    );
    expect(render(src, { user: { name: "товарищ" } })).toBe("!<i>товарищ</i>!\n");
  });

  it("loop mixins drop only the final trailing newline", () => {
    const src =
      '<ul><+list items={items} /></ul>\n<mixin name="list" args="items">\n    <each of={items} as="item">\n        <li>#{item}</li>\n    </each>\n</mixin>';
    expect(render(src, { items: [1, 2] })).toBe("<ul><li>1</li>\n<li>2</li></ul>\n");
  });
});
