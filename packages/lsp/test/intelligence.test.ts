import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { LspClient, buildServer } from "./helpers/lsp-client";

const PROJ = join(import.meta.dir, "fixtures", "proj");
const uri = (name: string): string => pathToFileURL(join(PROJ, name)).href;
const read = async (name: string): Promise<string> => Bun.file(join(PROJ, name)).text();

interface DiagnosticsParams {
  uri: string;
  diagnostics: { message: string; severity: number; source?: string; code?: number | string }[];
}

async function withClient<T>(fn: (client: LspClient) => Promise<T>): Promise<T> {
  const server = await buildServer();
  try {
    const client = new LspClient(server.file);
    try {
      await client.request("initialize", { processId: null, rootUri: null, capabilities: {} });
      client.notify("initialized", {});
      return await fn(client);
    } finally {
      await client.dispose();
    }
  } finally {
    await server.cleanup();
  }
}

function open(client: LspClient, name: string, text: string): void {
  client.notify("textDocument/didOpen", {
    textDocument: { uri: uri(name), languageId: "rmu", version: 1, text },
  });
}

describe("lsp: diagnostics", () => {
  it("publishes parse errors immediately", async () => {
    await withClient(async (client) => {
      open(client, "broken.rmu", await read("broken.rmu"));
      const params = (await client.waitForNotification(
        "textDocument/publishDiagnostics",
        (value) => (value as DiagnosticsParams).uri === uri("broken.rmu") &&
          (value as DiagnosticsParams).diagnostics.length > 0,
      )) as DiagnosticsParams;
      expect(params.diagnostics[0].message).toContain("Unexpected closing tag");
      expect(params.diagnostics[0].severity).toBe(1);
    });
  });

  it("publishes empty diagnostics for a clean file", async () => {
    await withClient(async (client) => {
      open(client, "main.rmu", await read("main.rmu"));
      const params = (await client.waitForNotification(
        "textDocument/publishDiagnostics",
        (value) => (value as DiagnosticsParams).uri === uri("main.rmu"),
      )) as DiagnosticsParams;
      expect(params.diagnostics).toEqual([]);
    });
  });

  it("publishes TypeScript diagnostics for invalid JS inside <js>", async () => {
    await withClient(async (client) => {
      open(client, "js-broken.rmu", "<js>\nconst value =\n</js>\n");
      const params = (await client.waitForNotification(
        "textDocument/publishDiagnostics",
        (value) =>
          (value as DiagnosticsParams).uri === uri("js-broken.rmu") &&
          (value as DiagnosticsParams).diagnostics.some((d) => d.source === "rmu-js"),
      )) as DiagnosticsParams;
      const jsDiagnostic = params.diagnostics.find((d) => d.source === "rmu-js");
      expect(jsDiagnostic?.message).toMatch(/Expression expected|Unexpected/);
      expect(jsDiagnostic?.severity).toBe(1);
    });
  });
});

describe("lsp: completion", () => {
  it("completes mixin names after <+ with required-argument snippets", async () => {
    await withClient(async (client) => {
      open(client, "main.rmu", `<import path="./lib.rmu" />\n<+`);
      const items = (await client.request("textDocument/completion", {
        textDocument: { uri: uri("main.rmu") },
        position: { line: 1, character: 2 },
      })) as { label: string; insertText?: string; insertTextFormat?: number }[];
      const greet = items.find((item) => item.label === "greet");
      expect(greet).toBeDefined();
      expect(greet?.insertText).toBe("greet who={$1} $0/>");
      expect(greet?.insertTextFormat).toBe(2);
    });
  });

  it("suggests mixins for an incomplete <+ in the middle of a document", async () => {
    await withClient(async (client) => {
      open(
        client,
        "mixin-middle.rmu",
        '<import path="./lib.rmu" />\n<body>\n    <+gr\n</body>\n',
      );
      const items = (await client.request("textDocument/completion", {
        textDocument: { uri: uri("mixin-middle.rmu") },
        position: { line: 2, character: 8 },
      })) as { label: string; insertText?: string }[];
      const greet = items.find((item) => item.label === "greet");
      expect(greet).toBeDefined();
      expect(greet?.insertText).toBe("greet who={$1} $0/>");
    });
  });

  it("suggests local mixins and snippets even with a missing-argument error", async () => {
    await withClient(async (client) => {
      const source = [
        '<import path="./lib.rmu" />',
        '<mixin name="card" args="title, items = [], mod = \'\'">x</mixin>',
        '<mixin name="pair" args="a, b">x</mixin>',
        '<mixin name="heading"><h1><block /></h1></mixin>',
        '<mixin name="layout"><header><block name="header">default</block></header><main><block /></main></mixin>',
        '<mixin name="namedOnly"><block name="one">1</block><block name="two">2</block></mixin>',
        '<mixin name="withArgs" args="title"><h1>#{title}</h1><block /></mixin>',
        "<+card />",
        "<+",
        "",
      ].join("\n");
      open(client, "mixin-snippets.rmu", source);
      const items = (await client.request("textDocument/completion", {
        textDocument: { uri: uri("mixin-snippets.rmu") },
        position: { line: 8, character: 2 },
      })) as { label: string; insertText?: string; insertTextFormat?: number }[];
      const labels = items.map((item) => item.label);
      expect(labels).toContain("card");
      expect(labels).toContain("pair");
      expect(labels).toContain("greet");
      expect(labels).toContain("heading");
      expect(labels).toContain("layout");

      expect(items.find((item) => item.label === "card")?.insertText).toBe(
        "card title={$1} $0/>",
      );
      expect(items.find((item) => item.label === "pair")?.insertText).toBe(
        "pair a={$1} b={$2} $0/>",
      );
      expect(items.find((item) => item.label === "greet")?.insertText).toBe(
        "greet who={$1} $0/>",
      );
      expect(items.find((item) => item.label === "heading")?.insertText).toBe(
        "heading>$0</+heading>",
      );
      expect(items.find((item) => item.label === "layout")?.insertText).toBe(
        "layout>\n\t<block name=\"header\">$1</block>\n\t$0\n</+layout>",
      );
      expect(items.find((item) => item.label === "namedOnly")?.insertText).toBe(
        "namedOnly>\n\t<block name=\"one\">$1</block>\n\t<block name=\"two\">$2</block>\n</+namedOnly>",
      );
      expect(items.find((item) => item.label === "withArgs")?.insertText).toBe(
        "withArgs title={$1}>$0</+withArgs>",
      );
    });
  });

  it("completes scope identifiers inside expressions", async () => {
    await withClient(async (client) => {
      open(client, "main.rmu", `<import path="./lib.rmu" />\n<+greet who={`);
      const items = (await client.request("textDocument/completion", {
        textDocument: { uri: uri("main.rmu") },
        position: { line: 1, character: 13 },
      })) as { label: string }[];
      expect(items.map((item) => item.label)).toContain("LIB");
    });
  });

  it("completes import paths from the directory", async () => {
    await withClient(async (client) => {
      open(client, "main.rmu", `<import path="./`);
      const items = (await client.request("textDocument/completion", {
        textDocument: { uri: uri("main.rmu") },
        position: { line: 0, character: 16 },
      })) as { label: string }[];
      expect(items.map((item) => item.label)).toContain("lib.rmu");
    });
  });

  it("completes construct attribute names", async () => {
    await withClient(async (client) => {
      open(client, "main.rmu", `<each `);
      const items = (await client.request("textDocument/completion", {
        textDocument: { uri: uri("main.rmu") },
        position: { line: 0, character: 6 },
      })) as { label: string }[];
      const labels = items.map((item) => item.label);
      expect(labels).toContain("of");
      expect(labels).toContain("as");
    });
  });

  it("completes JS keywords, globals and scope symbols inside <js>", async () => {
    await withClient(async (client) => {
      const source = '<import path="./lib.rmu" />\n<js>\nco\n</js>\n';
      open(client, "js-complete.rmu", source);
      const all = (await client.request("textDocument/completion", {
        textDocument: { uri: uri("js-complete.rmu") },
        position: { line: 2, character: 0 },
      })) as { label: string }[];
      const allLabels = all.map((item) => item.label);
      expect(allLabels).toContain("const");
      expect(allLabels).toContain("console");
      expect(allLabels).toContain("LIB");
      expect(allLabels).toContain("greet");

      const filtered = (await client.request("textDocument/completion", {
        textDocument: { uri: uri("js-complete.rmu") },
        position: { line: 2, character: 2 },
      })) as { label: string }[];
      const filteredLabels = filtered.map((item) => item.label);
      expect(filteredLabels).toContain("const");
      expect(filteredLabels).toContain("console");
      expect(filteredLabels).not.toContain("return");
    });
  });

  it("completes JS members and works with an unclosed <js> block", async () => {
    await withClient(async (client) => {
      open(client, "js-member.rmu", "<js>\nconsole.lo\n</js>\n");
      const members = (await client.request("textDocument/completion", {
        textDocument: { uri: uri("js-member.rmu") },
        position: { line: 1, character: 10 },
      })) as { label: string }[];
      expect(members.map((item) => item.label)).toContain("log");

      open(client, "js-unclosed.rmu", "<js>\nco");
      const items = (await client.request("textDocument/completion", {
        textDocument: { uri: uri("js-unclosed.rmu") },
        position: { line: 1, character: 2 },
      })) as { label: string }[];
      const labels = items.map((item) => item.label);
      expect(labels).toContain("const");
      expect(labels).toContain("console");
    });
  });

  it("uses TypeScript types for members of user-defined objects", async () => {
    await withClient(async (client) => {
      open(
        client,
        "js-types.rmu",
        "<js>\nconst config = { alpha: 1, beta: \"b\" }\nconfig.al\n</js>\n",
      );
      const items = (await client.request("textDocument/completion", {
        textDocument: { uri: uri("js-types.rmu") },
        position: { line: 2, character: 9 },
      })) as { label: string }[];
      const labels = items.map((item) => item.label);
      expect(labels).toContain("alpha");
      expect(labels).not.toContain("beta");
    });
  });

  it("infers <each> loop variable types from the iterable", async () => {
    await withClient(async (client) => {
      const source = [
        "<js>",
        "const rows = await Promise.resolve([\"a\", \"b\"])",
        "</js>",
        "<ul>",
        "    <each of={rows} as=\"row\">",
        "        <li>#{row}</li>",
        "        <li>#{row.toU}</li>",
        "    </each>",
        "</ul>",
        "",
      ].join("\n");
      open(client, "each-types.rmu", source);
      const hover = (await client.request("textDocument/hover", {
        textDocument: { uri: uri("each-types.rmu") },
        position: { line: 5, character: 17 },
      })) as { contents: { value: string } } | null;
      expect(hover?.contents.value).toContain("row: string");
      expect(hover?.contents.value).not.toContain("any");

      const members = (await client.request("textDocument/completion", {
        textDocument: { uri: uri("each-types.rmu") },
        position: { line: 6, character: 21 },
      })) as { label: string }[];
      expect(members.map((item) => item.label)).toContain("toUpperCase");
    });
  });

  it("completes members inside {} / #{} / !{} expressions", async () => {
    await withClient(async (client) => {
      const source = [
        "<js>",
        "const user = { name: \"Ann\", age: 3 }",
        "const items = { first: 1, second: 2 }",
        "</js>",
        "<p>#{user.na}</p>",
        "<p>!{user.</p>",
        "<if cond={items.fi}>x</if>",
        "",
      ].join("\n");
      open(client, "expr-complete.rmu", source);
      const hash = (await client.request("textDocument/completion", {
        textDocument: { uri: uri("expr-complete.rmu") },
        position: { line: 4, character: 12 },
      })) as { label: string }[];
      expect(hash.map((item) => item.label)).toContain("name");

      const raw = (await client.request("textDocument/completion", {
        textDocument: { uri: uri("expr-complete.rmu") },
        position: { line: 5, character: 10 },
      })) as { label: string }[];
      expect(raw.map((item) => item.label)).toContain("name");
      expect(raw.map((item) => item.label)).toContain("age");

      const attr = (await client.request("textDocument/completion", {
        textDocument: { uri: uri("expr-complete.rmu") },
        position: { line: 6, character: 18 },
      })) as { label: string }[];
      expect(attr.map((item) => item.label)).toContain("first");
    });
  });

  it("honors the rulmarkup.typescript setting", async () => {
    await withClient(async (client) => {
      const source = "<js>\nconst config = { alpha: 1 }\nconfig.al\n</js>\n";
      open(client, "js-toggle.rmu", source);
      const position = { line: 2, character: 9 };
      const enabled = (await client.request("textDocument/completion", {
        textDocument: { uri: uri("js-toggle.rmu") },
        position,
      })) as { label: string }[];
      expect(enabled.map((item) => item.label)).toContain("alpha");

      client.notify("workspace/didChangeConfiguration", {
        settings: { rulmarkup: { typescript: false } },
      });
      const disabled = (await client.request("textDocument/completion", {
        textDocument: { uri: uri("js-toggle.rmu") },
        position,
      })) as { label: string }[];
      expect(disabled.map((item) => item.label)).not.toContain("alpha");

      client.notify("workspace/didChangeConfiguration", {
        settings: { rulmarkup: { typescript: true } },
      });
      const reenabled = (await client.request("textDocument/completion", {
        textDocument: { uri: uri("js-toggle.rmu") },
        position,
      })) as { label: string }[];
      expect(reenabled.map((item) => item.label)).toContain("alpha");
    });
  });
});

describe("lsp: hover and definition", () => {
  it("hovers a mixin call", async () => {
    await withClient(async (client) => {
      open(client, "main.rmu", await read("main.rmu"));
      const hover = (await client.request("textDocument/hover", {
        textDocument: { uri: uri("main.rmu") },
        position: { line: 1, character: 4 },
      })) as { contents: { value: string } } | null;
      expect(hover).not.toBeNull();
      expect(hover?.contents.value).toContain("greet");
      expect(hover?.contents.value).toContain("who");
    });
  });

  it("hovers a construct", async () => {
    await withClient(async (client) => {
      open(client, "main.rmu", "<each of={items}>\n</each>\n");
      const hover = (await client.request("textDocument/hover", {
        textDocument: { uri: uri("main.rmu") },
        position: { line: 0, character: 3 },
      })) as { contents: { value: string } } | null;
      expect(hover?.contents.value).toContain("for-of");
    });
  });

  it("jumps from a mixin call to its declaration", async () => {
    await withClient(async (client) => {
      open(client, "main.rmu", await read("main.rmu"));
      const location = (await client.request("textDocument/definition", {
        textDocument: { uri: uri("main.rmu") },
        position: { line: 1, character: 4 },
      })) as { uri: string; range: { start: { line: number } } } | null;
      expect(location?.uri).toBe(uri("lib.rmu"));
      expect(location?.range.start.line).toBe(3);
    });
  });

  it("jumps from an import path to the file", async () => {
    await withClient(async (client) => {
      open(client, "main.rmu", await read("main.rmu"));
      const location = (await client.request("textDocument/definition", {
        textDocument: { uri: uri("main.rmu") },
        position: { line: 0, character: 20 },
      })) as { uri: string } | null;
      expect(location?.uri).toBe(uri("lib.rmu"));
    });
  });

  it("hovers and jumps to local JS declarations inside <js>", async () => {
    await withClient(async (client) => {
      const source = "<js>\nfunction make() {\n  const inner = 42\n  return inner\n}\nmake()\n</js>\n";
      open(client, "js-local.rmu", source);
      const hover = (await client.request("textDocument/hover", {
        textDocument: { uri: uri("js-local.rmu") },
        position: { line: 3, character: 10 },
      })) as { contents: { value: string } } | null;
      expect(hover).not.toBeNull();
      expect(hover?.contents.value).toContain("inner");
      expect(hover?.contents.value).toContain("42");

      const location = (await client.request("textDocument/definition", {
        textDocument: { uri: uri("js-local.rmu") },
        position: { line: 3, character: 10 },
      })) as { uri: string; range: { start: { line: number; character: number } } } | null;
      expect(location?.uri).toBe(uri("js-local.rmu"));
      expect(location?.range.start.line).toBe(2);
      expect(location?.range.start.character).toBe(8);
    });
  });

  it("hovers and jumps to declarations from !{} / #{} expressions", async () => {
    await withClient(async (client) => {
      const source = [
        "<js>",
        "function make() {",
        "  const inner = 42",
        "  return inner",
        "}",
        "</js>",
        "<p>!{make().toString()}</p>",
        "<p>#{inner}</p>",
        "",
      ].join("\n");
      open(client, "expr-local.rmu", source);
      const hover = (await client.request("textDocument/hover", {
        textDocument: { uri: uri("expr-local.rmu") },
        position: { line: 6, character: 7 },
      })) as { contents: { value: string } } | null;
      expect(hover?.contents.value).toContain("make");

      const location = (await client.request("textDocument/definition", {
        textDocument: { uri: uri("expr-local.rmu") },
        position: { line: 6, character: 7 },
      })) as { uri: string; range: { start: { line: number } } } | null;
      expect(location?.uri).toBe(uri("expr-local.rmu"));
      expect(location?.range.start.line).toBe(1);
    });
  });
});
