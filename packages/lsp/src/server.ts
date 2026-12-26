import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { formatSource, isRmuError, parse, type CompileOptions, type RmuError } from "@rulmarkup/core";
import {
  type CompletionParams,
  type DefinitionParams,
  type Diagnostic,
  DiagnosticSeverity,
  type DidChangeWatchedFilesParams,
  type DocumentFormattingParams,
  type Hover,
  type HoverParams,
  MarkupKind,
  ProposedFeatures,
  TextDocumentSyncKind,
  TextDocuments,
  createConnection,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import { type Analysis, analyze, contextAt } from "./analysis";
import { fullDocumentEdits, type LspTextEdit } from "./format";
import { completionsFor, definitionFor, hoverFor } from "./intelligence";
import { jsDiagnosticsFor, removeJsDocument, setJsServiceEnabled } from "./js-service";

/**
* @rulmarkup/lsp — SPEC.md §9.5.
* Phase 6: textDocument/formatting. Phase 7: diagnostics (parse immediate,
* semantic debounced), completion, hover, definition, watched files.
*
* Transport: the VS Code client spawns us with `--node-ipc`; standalone runs
* (tests, `node dist/server.js`) get stdio. `vscode-languageserver` does not
* default to stdio on its own, so we declare it explicitly when no transport
* flag is present.
*/
const TRANSPORT_FLAGS = ["--stdio", "--node-ipc"];
if (
  !process.argv.some(
    (arg) => TRANSPORT_FLAGS.includes(arg) || arg.startsWith("--socket") || arg.startsWith("--clientProcess"),
  )
) {
  process.argv.push("--stdio");
}

interface RmuSettings {
  indent: number;
  lineWidth: number;
  root: string | null;
  typescript: boolean;
}

const DEBOUNCE_MS = 200;
const CONFIG_NAMES = ["rulmarkup.config.ts", "rulmarkup.config.mjs", "rulmarkup.config.js"];
const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments(TextDocument);
let settings: RmuSettings = { indent: 4, lineWidth: 100, root: null, typescript: true };
const analyses = new Map<string, Analysis>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const published = new Map<string, Set<string>>();
/** dir where a config was found (or walked past) → its resolved root. */
const configRootCache = new Map<string, string | null>();

function applySettings(value: unknown): void {
  if (value === null || typeof value !== "object") return;
  const raw = value as Record<string, unknown>;
  const nested = raw.rulmarkup;
  const section = (
    nested !== null && typeof nested === "object" ? nested : raw
  ) as Record<string, unknown>;
  const indent = section.indent;
  const lineWidth = section.lineWidth;
  const root = section.root;
  const typescript = section.typescript ?? section["typescript.enabled"];
  if (typeof indent === "number" && Number.isInteger(indent) && indent >= 0 && indent <= 16) {
    settings = { ...settings, indent };
  }
  if (typeof lineWidth === "number" && lineWidth >= 20 && lineWidth <= 400) {
    settings = { ...settings, lineWidth };
  }
  if (typeof root === "string" && root !== "") {
    settings = { ...settings, root: resolve(root) };
  }
  if (typeof typescript === "boolean") {
    settings = { ...settings, typescript };
    setJsServiceEnabled(typescript);
  }
}

/**
* Same contract as the CLI: the nearest `rulmarkup.config.*` above the file
* decides `root` for "/" imports. The workspace setting wins when present.
*/
async function findRoot(startDir: string): Promise<string | null> {
  let dir = resolve(startDir);
  const visited: string[] = [];
  for (;;) {
    const cached = configRootCache.get(dir);
    if (cached !== undefined) {
      for (const v of visited) configRootCache.set(v, cached);
      return cached;
    }
    for (const name of CONFIG_NAMES) {
      const path = join(dir, name);
      if (!existsSync(path)) continue;
      let root: string | null = null;
      try {
        const mod = (await import(pathToFileURL(path).href)) as Record<string, unknown>;
        const config = (mod.default ?? mod) as { root?: unknown };
        if (typeof config.root === "string" && config.root !== "") root = resolve(dir, config.root);
      } catch {
        root = null;
      }
      configRootCache.set(dir, root);
      for (const v of visited) configRootCache.set(v, root);
      return root;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      configRootCache.set(dir, null);
      for (const v of visited) configRootCache.set(v, null);
      return null;
    }
    visited.push(dir);
    dir = parent;
  }
}

async function analyzeWithRoot(text: string, filename: string): Promise<Analysis> {
  const root = settings.root ?? (await findRoot(dirname(filename)));
  const options: CompileOptions = { filename };
  if (root !== null) options.root = root;
  return analyze(text, filename, options);
}

function toDiagnostic(error: RmuError): Diagnostic {
  const line = (error.loc?.line ?? 1) - 1;
  const col = (error.loc?.col ?? 1) - 1;
  return {
    range: {
      start: { line, character: col },
      end: { line, character: col + 1 },
    },
    severity: DiagnosticSeverity.Error,
    code: error.code,
    source: "rmu",
    message: error.hint === undefined ? error.message : `${error.message}\n${error.hint}`,
  };
}

function publish(analysis: Analysis): void {
  const byUri = new Map<string, Diagnostic[]>();
  const error = analysis.parseError ?? analysis.semanticError;
  if (error !== null) {
    const file = error.loc?.file ?? analysis.filename;
    const uri = file.startsWith("/") ? `file://${file}` : analysisUri(analysis);
    byUri.set(uri, [toDiagnostic(error)]);
  }
  const entry = analysisUri(analysis);
  if (analysis.parseError === null) {
    const jsDiagnostics = jsDiagnosticsFor(analysis);
    if (jsDiagnostics.length > 0) {
      byUri.set(entry, [...(byUri.get(entry) ?? []), ...jsDiagnostics]);
    }
  }
  if (!byUri.has(entry)) byUri.set(entry, []);
  const previous = published.get(entry) ?? new Set<string>();
  const next = new Set<string>(byUri.keys());
  for (const uri of previous) {
    if (!next.has(uri)) connection.sendDiagnostics({ uri, diagnostics: [] });
  }
  for (const [uri, diagnostics] of byUri) connection.sendDiagnostics({ uri, diagnostics });
  published.set(entry, next);
  analyses.set(entry, analysis);
}

function analysisUri(analysis: Analysis): string {
  return `file://${analysis.filename}`;
}

async function validateNow(doc: TextDocument): Promise<void> {
  const filename = fileURLToPath(doc.uri);
  try {
    publish(await analyzeWithRoot(doc.getText(), filename));
  } catch (error) {
    if (isRmuError(error)) {
      publish({ text: doc.getText(), filename, parseError: error, resolved: null, semanticError: null });
    } else {
      connection.console.error(String(error));
    }
  }
}

/** Parse diagnostics are synchronous; semantic ones follow debounced. */
function validateOnChange(doc: TextDocument): void {
  const filename = fileURLToPath(doc.uri);
  const text = doc.getText();
  let parseError: RmuError | null = null;
  try {
    parse(text, { filename });
  } catch (error) {
    if (!isRmuError(error)) throw error;
    parseError = error;
  }
  const timer = timers.get(doc.uri);
  if (timer !== undefined) clearTimeout(timer);
  if (parseError !== null) {
    // Parse error: publish immediately, but still run full analysis for IntelliSense
    void validateNow(doc);
    return;
  }
  // Parse-clean: clear stale parse errors now, semantic results follow debounced.
  connection.sendDiagnostics({ uri: doc.uri, diagnostics: [] });
  const previous = timers.get(doc.uri);
  if (previous !== undefined) clearTimeout(previous);
  timers.set(
    doc.uri,
    setTimeout(() => {
      timers.delete(doc.uri);
      const current = documents.get(doc.uri);
      if (current === undefined) return;
      void validateNow(current);
    }, DEBOUNCE_MS),
  );
}

connection.onInitialize(() => ({
  capabilities: {
    textDocumentSync: TextDocumentSyncKind.Incremental,
    documentFormattingProvider: true,
    completionProvider: {
      triggerCharacters: ["<", "+", ".", " ", '"', "/", "="],
      resolveProvider: false,
    },
    hoverProvider: true,
    definitionProvider: true,
  },
}));

connection.onInitialized(async () => {
  try {
    applySettings(await connection.workspace.getConfiguration("rulmarkup"));
  } catch {
    /* client without workspace/configuration — keep defaults */
  }
  for (const doc of documents.all()) validateOnChange(doc);
});

connection.onDidChangeConfiguration((change) => {
  applySettings(change.settings);
  for (const doc of documents.all()) validateOnChange(doc);
});

connection.onDidChangeWatchedFiles((params: DidChangeWatchedFilesParams) => {
  if (!params.changes.some((change) => change.uri.endsWith(".rmu") || CONFIG_NAMES.some(c => change.uri.endsWith(c)))) return;
  configRootCache.clear();
  for (const doc of documents.all()) validateOnChange(doc);
});

documents.onDidOpen((event) => validateOnChange(event.document));
documents.onDidChangeContent((event) => validateOnChange(event.document));
documents.onDidClose((event) => {
  const timer = timers.get(event.document.uri);
  if (timer !== undefined) clearTimeout(timer);
  connection.sendDiagnostics({ uri: event.document.uri, diagnostics: [] });
  analyses.delete(event.document.uri);
  published.delete(event.document.uri);
  removeJsDocument(fileURLToPath(event.document.uri));
});

connection.onDocumentFormatting((params: DocumentFormattingParams): LspTextEdit[] | null => {
  const document = documents.get(params.textDocument.uri);
  if (document === undefined) return null;
  const tabSize = params.options.tabSize;
  const indent =
    typeof tabSize === "number" && Number.isInteger(tabSize) && tabSize > 0 && tabSize <= 16
      ? tabSize
      : settings.indent;
  return fullDocumentEdits(document.getText(), {
    indent,
    lineWidth: settings.lineWidth,
  });
});

async function currentAnalysis(doc: TextDocument): Promise<Analysis> {
  const cached = analyses.get(doc.uri);
  if (cached !== undefined && cached.text === doc.getText()) return cached;
  const fresh = await analyzeWithRoot(doc.getText(), fileURLToPath(doc.uri));
  analyses.set(doc.uri, fresh);
  return fresh;
}

connection.onCompletion(async (params: CompletionParams) => {
  try {
    const doc = documents.get(params.textDocument.uri);
    if (doc === undefined) return null;
    const text = doc.getText();
    const ctx = contextAt(text, doc.offsetAt(params.position));
    if (ctx.kind === "text") return [];
    const analysis = await currentAnalysis(doc);
    // Allow completions that don't strictly require a fully resolved program
    const allowWithoutResolved = [
      "tag-name",
      "attr-name",
      "import-path",
      "js",
      "expression",
      "mixin-name",
    ];
    if (analysis.resolved === null && !allowWithoutResolved.includes(ctx.kind)) return [];
    return completionsFor(ctx, analysis, doc.offsetAt(params.position));
  } catch (err) {
    connection.console.error(String(err));
    return [];
  }
});

connection.onHover(async (params: HoverParams): Promise<Hover | null> => {
  try {
    const doc = documents.get(params.textDocument.uri);
    if (doc === undefined) return null;
    const text = doc.getText();
    const offset = doc.offsetAt(params.position);
    const ctx = contextAt(text, offset);
    const contents = hoverFor(text, offset, ctx, await currentAnalysis(doc));
    if (contents === null) return null;
    return { contents: { kind: MarkupKind.Markdown, value: contents } };
  } catch (err) {
    connection.console.error(String(err));
    return null;
  }
});

connection.onDefinition(async (params: DefinitionParams) => {
  try {
    const doc = documents.get(params.textDocument.uri);
    if (doc === undefined) return null;
    const text = doc.getText();
    const offset = doc.offsetAt(params.position);
    const ctx = contextAt(text, offset);
    return definitionFor(text, offset, ctx, await currentAnalysis(doc));
  } catch (err) {
    connection.console.error(String(err));
    return null;
  }
});

documents.listen(connection);
connection.listen();

export { formatSource };