import { describe, expect, it } from "bun:test";
import { RmuError, formatRmuError, isRmuError } from "../src/errors";
import { parse } from "../src/parser";
import { expectRmuError } from "./helpers";

describe("diagnostics (SPEC.md §5.2)", () => {
  it("renders a frame with the source line and a caret", () => {
    const src = "<div>\n  <span></div>";
    const err = expectRmuError(() => parse(src), "mismatched-closing-tag");
    const lines = formatRmuError(err, src).split("\n");
    expect(lines[0]).toBe("error: Unexpected closing tag </div>: expected </span>");
    expect(lines[1]).toContain("──> <anonymous>:2:9");
    expect(lines[3]).toBe("2 │   <span></div>");
    expect(lines[4]).toContain("^");
  });

  it("formats errors without a location", () => {
    const err = new RmuError({
      code: "x",
      message: "boom",
      category: "semantic",
      hint: "try again",
    });
    expect(isRmuError(err)).toBe(true);
    expect(isRmuError(new Error("boom"))).toBe(false);
    expect(formatRmuError(err)).toBe("error: boom\n  help: try again");
  });

  it("strips file:// URIs and renders imported source lines", () => {
    const err = new RmuError({
      code: "mismatched-closing-tag",
      category: "parse",
      message: "Unexpected closing tag </div>: expected </span>",
      hint: "Expected </span>",
      loc: { file: `file://${process.cwd()}/lib.rmu`, line: 2, col: 7 },
    });
    const frame = formatRmuError(err, "<div>\n  <span></div>\n</div>");
    expect(frame).toContain("──> lib.rmu:2:7");
    expect(frame).toContain("2 │   <span></div>");
    expect(frame).toContain("^ Expected </span>");
  });
});
