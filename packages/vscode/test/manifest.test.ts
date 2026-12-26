import { describe, expect, it } from "bun:test";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");

interface Manifest {
  main: string;
  contributes: {
    languages: { id: string; extensions: string[]; configuration: string }[];
    grammars: { language: string; scopeName: string; path: string; embeddedLanguages: Record<string, string> }[];
    snippets: { language: string; path: string }[];
    configurationDefaults: { "emmet.includeLanguages": Record<string, string> };
    configuration: { properties: Record<string, unknown> };
  };
}

interface Grammar {
  scopeName: string;
  fileTypes: string[];
  repository: Record<string, unknown>;
}

interface LanguageConfig {
  comments: { lineComment: string; blockComment: string[] };
  brackets: string[][];
  autoClosingPairs: { open: string; close: string }[];
}

async function json<T>(relative: string): Promise<T> {
  return (await Bun.file(join(ROOT, relative)).json()) as T;
}

const REQUIRED_SNIPPETS = [
  "if",
  "elif",
  "else",
  "each",
  "while",
  "for",
  "mixin",
  "call",
  "block",
  "js",
  "import",
  "doctype",
  "interp",
  "raw",
];

const REQUIRED_RULES = [
  "body",
  "comment-line",
  "comment-block",
  "comment-html",
  "doctype",
  "js-block",
  "construct",
  "mixin-call",
  "tag-open",
  "tag-close",
  "attributes",
  "interpolation",
];

describe("vscode manifest", () => {
  it("contributes the rmu language", async () => {
    const manifest = await json<Manifest>("package.json");
    const language = manifest.contributes.languages[0];
    expect(language.id).toBe("rmu");
    expect(language.extensions).toContain(".rmu");
    expect(await Bun.file(join(ROOT, language.configuration)).exists()).toBe(true);
  });

  it("points at existing grammar and snippets", async () => {
    const manifest = await json<Manifest>("package.json");
    const grammar = manifest.contributes.grammars[0];
    expect(grammar.scopeName).toBe("source.rmu");
    expect(grammar.embeddedLanguages["meta.embedded.block.js"]).toBe("javascript");
    expect(await Bun.file(join(ROOT, grammar.path)).exists()).toBe(true);
    const snippets = manifest.contributes.snippets[0];
    expect(snippets.language).toBe("rmu");
    expect(await Bun.file(join(ROOT, snippets.path)).exists()).toBe(true);
  });

  it("maps Emmet to html and exposes settings", async () => {
    const manifest = await json<Manifest>("package.json");
    expect(manifest.contributes.configurationDefaults["emmet.includeLanguages"].rmu).toBe("html");
    // Setting ids contain dots, so toHaveProperty's path syntax cannot be used here.
    const properties = Object.keys(manifest.contributes.configuration.properties);
    expect(properties).toContain("rulmarkup.autoCloseTags");
    expect(properties).toContain("rulmarkup.root");
    expect(properties).toContain("rulmarkup.typescript");
    expect(manifest.main).toBe("./dist/extension.js");
  });
});

describe("textmate grammar", () => {
  it("declares the scope and file type", async () => {
    const grammar = await json<Grammar>("syntaxes/rmu.tmLanguage.json");
    expect(grammar.scopeName).toBe("source.rmu");
    expect(grammar.fileTypes).toContain("rmu");
  });

  it("covers the rules from §9.3", async () => {
    const grammar = await json<Grammar>("syntaxes/rmu.tmLanguage.json");
    for (const rule of REQUIRED_RULES) {
      expect(grammar.repository).toHaveProperty(rule);
    }
  });
});

describe("snippets and language configuration", () => {
  it("provides every snippet from §9.2", async () => {
    const snippets = await json<Record<string, { prefix: string; body: string[] | string }>>(
      "snippets/rmu.json",
    );
    const prefixes = Object.values(snippets).map((snippet) => snippet.prefix);
    for (const prefix of REQUIRED_SNIPPETS) {
      expect(prefixes).toContain(prefix);
    }
    for (const snippet of Object.values(snippets)) {
      expect(snippet.body.length).toBeGreaterThan(0);
    }
  });

  it("configures comments, brackets and auto-closing", async () => {
    const config = await json<LanguageConfig>("language-configuration.json");
    expect(config.comments.lineComment).toBe("//");
    expect(config.comments.blockComment).toEqual(["/*", "*/"]);
    expect(config.brackets).toContainEqual(["{", "}"]);
    // Angle brackets are tags/comparison operators, not bracket pairs: treating
    // `<`/`>` as brackets breaks bracket colorization inside `{a > b}` and
    // auto-inserts `>` when typing comparisons.
    expect(config.brackets).not.toContainEqual(["<", ">"]);
    expect(config.autoClosingPairs).toContainEqual({ open: "{", close: "}" });
    expect(config.autoClosingPairs.some((pair) => pair.open === "<")).toBe(false);
  });
});
