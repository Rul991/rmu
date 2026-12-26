import { describe, expect, it } from "bun:test";
import { fullDocumentEdits } from "../src/format";

describe("lsp: fullDocumentEdits", () => {
  it("returns a single whole-document edit", () => {
    const edits = fullDocumentEdits("<div>\n<b>x</b>\n</div>", { indent: 4 });
    expect(edits).toHaveLength(1);
    expect(edits[0].range.start).toEqual({ line: 0, character: 0 });
    expect(edits[0].range.end).toEqual({ line: 2, character: 6 });
    expect(edits[0].newText).toBe("<div>\n    <b>x</b>\n</div>\n");
  });

  it("returns no edits when already formatted", () => {
    expect(fullDocumentEdits("<div>\n    <b>x</b>\n</div>\n", { indent: 4 })).toEqual([]);
  });

  it("covers a document without a trailing newline", () => {
    const edits = fullDocumentEdits("<div></div>", {});
    expect(edits[0].range.end).toEqual({ line: 0, character: 11 });
  });
});
