import { describe, expect, it } from "bun:test";
import { type Token, tokenize } from "../src/lexer";
import { expectRmuError } from "./helpers";

function kinds(src: string): string[] {
  return tokenize(src).map((t) => t.kind);
}

function tok<K extends Token["kind"]>(src: string, kind: K, index = 0): Extract<Token, { kind: K }> {
  const found = tokenize(src).filter((t) => t.kind === kind);
  if (index >= found.length) {
    throw new Error(`no '${kind}' token #${index} in ${JSON.stringify(src)}`);
  }
  return found[index] as Extract<Token, { kind: K }>;
}

/** void-returning wrapper: `it` callbacks must not return a value. */
function lexFails(src: string, code: string): void {
  expectRmuError(() => tokenize(src), code);
}

describe("lexer: text and interpolation", () => {
  it("reads plain text", () => {
    expect(kinds("hello")).toEqual(["text", "eof"]);
    expect(tok("hello", "text").value).toBe("hello");
  });

  it("reads escaped and raw interpolation", () => {
    const src = "a #{x + 1} b !{raw}";
    // The source ends right after `}`, so there is no trailing text token.
    expect(kinds(src)).toEqual(["text", "interp", "text", "interp", "eof"]);
    expect(tok(src, "text", 0).value).toBe("a ");
    expect(tok(src, "text", 1).value).toBe(" b ");
    expect(tok(src, "interp", 0).expr).toBe("x + 1");
    expect(tok(src, "interp", 0).escape).toBe(true);
    expect(tok(src, "interp", 1).expr).toBe("raw");
    expect(tok(src, "interp", 1).escape).toBe(false);
  });

  it("keeps text after the last interpolation", () => {
    const src = "#{x}!";
    expect(kinds(src)).toEqual(["interp", "text", "eof"]);
    expect(tok(src, "text").value).toBe("!");
  });

  it("handles nested braces, strings, templates and comments in expressions", () => {
    expect(tok('#{ {a: "}"} }', "interp").expr).toBe('{a: "}"}');
    expect(tok("#{`t${ {b: 2} }`}", "interp").expr).toBe("`t${ {b: 2} }`");
    expect(tok("#{ /* } */ fn() }", "interp").expr).toBe("/* } */ fn()");
    expect(tok("#{ a > 1 ? 'x' : 'y' }", "interp").expr).toBe("a > 1 ? 'x' : 'y'");
  });

  it("keeps a lonely '<' as text", () => {
    expect(tok("1 < 2", "text").value).toBe("1 < 2");
  });
});

describe("lexer: tags and attributes", () => {
  it("reads open and close tags", () => {
    expect(kinds("<div>hi</div>")).toEqual(["tagOpen", "tagEnd", "text", "tagClose", "eof"]);
    expect(tok("<div>hi</div>", "tagOpen").name).toBe("div");
    expect(tok("<div>hi</div>", "tagClose").name).toBe("div");
  });

  it("reads every attribute form", () => {
    const src = '<div class="a" id={x} {...rest} disabled>';
    expect(kinds(src)).toEqual(["tagOpen", "attr", "attr", "spread", "attr", "tagEnd", "eof"]);
    const a0 = tok(src, "attr", 0);
    expect(a0.name).toBe("class");
    expect(a0.value?.kind).toBe("string");
    const a1 = tok(src, "attr", 1);
    expect(a1.name).toBe("id");
    expect(a1.value).toEqual({ kind: "expr", expr: "x" });
    expect(tok(src, "spread").expr).toBe("rest");
    const a2 = tok(src, "attr", 2);
    expect(a2.name).toBe("disabled");
    expect(a2.value).toBeNull();
  });

  it("detects self-closing tags", () => {
    expect(tok('<img src="a.png"/>', "tagEnd").selfClosing).toBe(true);
    expect(tok('<img src="a.png">', "tagEnd").selfClosing).toBe(false);
  });

  it("splits string attributes into interpolation parts", () => {
    const attr = tok('<div class="a #{x} b">', "attr");
    const value = attr.value;
    if (value === null || value.kind !== "string") throw new Error("expected a string attribute");
    expect(value.parts.map((p) => p.kind)).toEqual(["text", "interp", "text"]);
    expect(value.quote).toBe('"');
    expect(value.raw).toBe("a #{x} b");
  });

  it("supports single quotes and unquoted values", () => {
    const single = tok("<a href='x'>", "attr").value;
    if (single === null || single.kind !== "string") throw new Error("expected a string attribute");
    expect(single.quote).toBe("'");
    expect(single.raw).toBe("x");
    const bare = tok("<a href=x>", "attr").value;
    if (bare === null || bare.kind !== "string") throw new Error("expected a string attribute");
    expect(bare.quote).toBeNull();
    expect(bare.raw).toBe("x");
  });

  it("marks mixin call tags", () => {
    expect(tok("<+json obj={o} />", "tagOpen").mixinCall).toBe(true);
    expect(tok("<+json obj={o} />", "tagOpen").name).toBe("json");
    expect(tok("</+json>", "tagClose").mixinCall).toBe(true);
  });
});

describe("lexer: comments, doctype, raw blocks", () => {
  it("keeps HTML comments literal", () => {
    expect(tok("<!-- #{x} -->", "comment").value).toBe(" #{x} ");
  });

  it("strips silent comments", () => {
    expect(kinds("a\n// gone\nb")).toEqual(["text", "text", "eof"]);
    expect(tok("a\n// gone\nb", "text", 0).value).toBe("a\n");
    expect(tok("a\n// gone\nb", "text", 1).value).toBe("b");
    expect(kinds("a/* gone */b")).toEqual(["text", "text", "eof"]);
  });

  it("does not treat an inline '//' as a comment", () => {
    expect(tok("see https://example.com", "text").value).toBe("see https://example.com");
  });

  it("passes doctype through", () => {
    expect(tok("<!DOCTYPE html>", "doctype").value).toBe("<!DOCTYPE html>");
  });

  it("reads <js> verbatim", () => {
    const src = "<js>if (a < b) { /* } */ } // <div></js>";
    expect(kinds(src)).toEqual(["tagOpen", "tagEnd", "jsCode", "tagClose", "eof"]);
    expect(tok(src, "jsCode").code).toBe("if (a < b) { /* } */ } // <div>");
  });

  it("reads <script> as raw text with interpolation", () => {
    const src = '<script>if (a<b) {} // "#{theme}"</script>';
    expect(kinds(src)).toEqual(["tagOpen", "tagEnd", "text", "interp", "text", "tagClose", "eof"]);
    expect(tok(src, "interp").expr).toBe("theme");
  });
});

describe("lexer: locations", () => {
  it("tracks line and column", () => {
    const src = "<div>\n  <b>x</b>\n</div>";
    expect(tok(src, "tagOpen", 0).loc).toEqual({ file: "<anonymous>", line: 1, col: 1 });
    expect(tok(src, "tagOpen", 1).loc).toEqual({ file: "<anonymous>", line: 2, col: 3 });
    // The first closing tag is </b>, the second one is </div>.
    expect(tok(src, "tagClose", 0).loc).toEqual({ file: "<anonymous>", line: 2, col: 7 });
    expect(tok(src, "tagClose", 1).loc).toEqual({ file: "<anonymous>", line: 3, col: 1 });
  });

  it("supports CRLF and a custom filename", () => {
    const tokens = tokenize("<div>\r\n<b>x</b>", { filename: "a.rmu" });
    const opens = tokens.filter((t) => t.kind === "tagOpen");
    expect(opens[1]?.loc).toEqual({ file: "a.rmu", line: 2, col: 1 });
  });
});

describe("lexer: diagnostics", () => {
  it("unterminated tag", () => lexFails("<div", "unclosed-tag"));
  it("unterminated closing tag", () => lexFails("</div", "unclosed-tag"));
  it("unterminated attribute value", () => lexFails('<div class="a>', "unterminated-attribute"));
  it("missing attribute value", () => lexFails("<div a=>", "expected-attribute-value"));
  it("empty expression attribute", () => lexFails("<div a={}>", "empty-expression"));
  it("spread without '...'", () => lexFails("<div {x}>", "expected-spread"));
  it("empty interpolation", () => lexFails("#{}", "empty-expression"));
  it("unterminated interpolation", () => lexFails("#{x", "invalid-js"));
  it("unterminated HTML comment", () => lexFails("<!-- x", "unterminated-comment"));
  it("unterminated block comment", () => lexFails("/* x", "unterminated-comment"));
  it("unclosed <js>", () => lexFails("<js>const a = 1", "unclosed-tag"));
  it("unclosed <script>", () => lexFails("<script>const a = 1", "unclosed-tag"));
  it("interpolation in an attribute name", () =>
    lexFails('<div #{x}="1">', "invalid-attribute-name"));
});
