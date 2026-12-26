import { describe, expect, it } from "bun:test";
import { LspClient, buildServer } from "./helpers/lsp-client";

const URI = "file:///tmp/rmu-lsp-test.rmu";

describe("lsp server bundle over stdio", () => {
  it("is self-contained (no external lsp requires)", async () => {
    const server = await buildServer();
    try {
      expect(server.code).not.toContain('require("vscode-languageserver');
      expect(server.code).not.toContain("require('vscode-languageserver");
    } finally {
      await server.cleanup();
    }
  });

  it("advertises formatting and formats a document", async () => {
    const server = await buildServer();
    try {
      const client = new LspClient(server.file);
      try {
        const init = (await client.request("initialize", {
          processId: null,
          rootUri: null,
          capabilities: {},
        })) as { capabilities: Record<string, unknown> };
        expect(init.capabilities.documentFormattingProvider).toBe(true);
        expect(init.capabilities.completionProvider).toBeDefined();
        expect(init.capabilities.hoverProvider).toBe(true);
        expect(init.capabilities.definitionProvider).toBe(true);
        client.notify("initialized", {});

        client.notify("textDocument/didOpen", {
          textDocument: {
            uri: URI,
            languageId: "rmu",
            version: 1,
            text: "<div>\n<b>x</b>\n</div>",
          },
        });

        const edits = (await client.request("textDocument/formatting", {
          textDocument: { uri: URI },
          options: { tabSize: 4, insertSpaces: true },
        })) as { newText: string }[];
        expect(edits).toHaveLength(1);
        expect(edits[0].newText).toBe("<div>\n    <b>x</b>\n</div>\n");
      } finally {
        expect(await client.dispose()).toBeNull();
      }
    } finally {
      await server.cleanup();
    }
  });
});
