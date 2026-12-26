import { describe, expect, it } from "bun:test";
import { renderSync } from "../src/index";
import { fixturePath } from "./helpers";

/**
 * Regressions for lexical scoping: module scopes are siblings, so a mixin
 * never captures the caller's locals, and a re-exported namespace keeps
 * pointing at the module it was created from.
 */
const ENTRY = fixturePath("modules/entry.rmu");
const ARGS = '<import path="./args.rmu" />';

function render(src: string, data?: object): string {
  return renderSync(src, data, { filename: ENTRY });
}

describe("scopes: namespaces", () => {
  it("a re-exported namespace points at its original module", () => {
    expect(render('<import path="./nsuser.rmu" />#{b.A}')).toBe("1");
  });

  it("a namespace of a namespace resolves too", () => {
    expect(render('<import path="./nsuser.rmu" as="n" />#{n.b.A}')).toBe("1");
  });
});

describe("scopes: mixin isolation", () => {
  it("caller const does not leak into an imported mixin", () => {
    expect(render(`${ARGS}<js>const local = 1</js><+leak />`)).toBe("<i>undefined</i>");
  });

  it("caller var does not leak into an imported mixin", () => {
    expect(render(`${ARGS}<js>var local = 1</js><+leak />`)).toBe("<i>undefined</i>");
  });

  it("loop variables do not leak into an imported mixin", () => {
    expect(render(`${ARGS}<each of={[1]} as="local"><+leak /></each>`)).toBe("<i>undefined</i>");
  });

  it("data is visible inside an imported mixin", () => {
    expect(render(`${ARGS}<+leak />`, { local: 5 })).toBe("<i>number</i>");
  });

  it("arguments shadow data", () => {
    expect(render(`${ARGS}<+pair a={1} />`, { a: 99 })).toBe("<i>1-2</i>");
  });

  it("block content is evaluated in the caller scope", () => {
    expect(
      render('<import path="./layout.rmu" /><js>const v = 7</js><+layout>#{v}</+layout>'),
    ).toBe("<header>default header</header><main>7</main>");
  });
});
