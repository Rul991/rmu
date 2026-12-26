import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { analyze } from "../src/analysis";
import {
  jsCompletionsFor,
  jsDiagnosticsFor,
  jsHoverFor,
  setJsServiceEnabled,
} from "../src/js-service";

const PROJ = join(import.meta.dir, "fixtures", "proj");

describe("lsp: TypeScript diagnostics for <js> blocks", () => {
  it("is clean for valid JS and ignored template data names", () => {
    const source = "<js>\nconst name = user.name\nconst count = 1 + 2\n</js>";
    const diagnostics = jsDiagnosticsFor(analyze(source, "/tmp/clean.rmu"));
    expect(diagnostics).toEqual([]);
  });

  it("reports JS syntax errors at their real location", () => {
    const source = "<div>\n<js>\nconst value =\n</js>\n</div>";
    const diagnostics = jsDiagnosticsFor(analyze(source, "/tmp/broken.rmu"));
    expect(diagnostics.length).toBeGreaterThan(0);
    expect(diagnostics[0].source).toBe("rmu-js");
    expect(diagnostics[0].range.start.line).toBe(2);
  });

  it("reports type errors for known JS values", () => {
    const source = "<js>\nconst config = { alpha: 1 }\nconfig.alpha()\n</js>";
    const diagnostics = jsDiagnosticsFor(analyze(source, "/tmp/types.rmu"));
    expect(diagnostics.some((d) => /not callable/.test(d.message))).toBe(true);
  });
});

describe("lsp: TypeScript diagnostics for expressions", () => {
  it("ignores unknown render data in {} / #{} / !{}", () => {
    const source =
      '<p>#{user.name}</p>\n<p>!{items.length}</p>\n<if cond={extra.enabled}>x</if>';
    expect(jsDiagnosticsFor(analyze(source, "/tmp/expr-clean.rmu"))).toEqual([]);
  });

  it("maps expression syntax errors back to RMU source lines", () => {
    const source = "<div>\n<p>#{a >= }</p>\n</div>";
    const diagnostics = jsDiagnosticsFor(analyze(source, "/tmp/expr-broken.rmu"));
    expect(diagnostics.length).toBeGreaterThan(0);
    expect(diagnostics[0].source).toBe("rmu-js");
    expect(diagnostics[0].range.start.line).toBe(1);
  });
});

describe("lsp: TypeScript types across RMU imports", () => {
  it("keeps inferred types of transitively imported symbols", () => {
    const source = [
      '<import path="./types-mid.rmu" />',
      "<js>",
      "const first = EMOJIES.fire",
      "</js>",
      "<p>#{EMOJIES.wa}</p>",
      "",
    ].join("\n");
    const filename = join(PROJ, "types-entry.rmu");
    const analysis = analyze(source, filename, { filename, root: PROJ });
    expect(jsDiagnosticsFor(analysis)).toEqual([]);

    const hoverOffset = source.indexOf("const first = EMOJIES") + "const first = EMOJIES".length - 2;
    const hover = jsHoverFor(analysis, hoverOffset);
    expect(hover).toContain("EMOJIES");
    expect(hover).toContain("fire");
    expect(hover).toContain("wave");
    expect(hover).not.toContain("any");

    const completionOffset = source.indexOf("EMOJIES.wa") + "EMOJIES.wa".length;
    const items = jsCompletionsFor(analysis, completionOffset, "wa", true);
    expect(items?.map((item) => item.label)).toContain("wave");
  });
});

describe("lsp: TypeScript with resolver validation errors", () => {
  it("keeps imported types and avoids cascading shorthand errors", () => {
    const source = [
      '<import path="./types-mid.rmu" />',
      '<mixin name="need" args="a">x</mixin>',
      "<+need />",
      "<p>#{{ EMOJIES }}</p>",
      "",
    ].join("\n");
    const filename = join(PROJ, "types-error.rmu");
    const analysis = analyze(source, filename, { filename, root: PROJ });
    expect(analysis.semanticError?.code).toBe("missing-argument");
    expect(analysis.resolved).not.toBeNull();
    expect(jsDiagnosticsFor(analysis)).toEqual([]);
    const offset = source.indexOf("EMOJIES") + 2;
    expect(jsHoverFor(analysis, offset)).toContain("fire");
  });
});

describe("lsp: TypeScript service toggle", () => {
  it("disables TS completion/hover/diagnostics and re-enables them", () => {
    const source = "<js>\nconst config = { alpha: 1 }\nconfig.al\n</js>";
    const analysis = analyze(source, "/tmp/toggle.rmu");
    const offset = source.indexOf("config.al") + "config.al".length;
    try {
      const enabled = jsCompletionsFor(analysis, offset, "al", true);
      expect(enabled?.map((item) => item.label)).toContain("alpha");
      expect(jsHoverFor(analysis, source.indexOf("config") + 2)).not.toBeNull();

      setJsServiceEnabled(false);
      expect(jsCompletionsFor(analysis, offset, "al", true)).toBeNull();
      expect(jsHoverFor(analysis, source.indexOf("config") + 2)).toBeNull();
      expect(jsDiagnosticsFor(analysis)).toEqual([]);

      setJsServiceEnabled(true);
      const reenabled = jsCompletionsFor(analysis, offset, "al", true);
      expect(reenabled?.map((item) => item.label)).toContain("alpha");
    } finally {
      setJsServiceEnabled(true);
    }
  });
});
