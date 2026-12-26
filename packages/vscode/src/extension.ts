import * as vscode from "vscode";
import { join } from "node:path";
import {
  LanguageClient,
  type LanguageClientOptions,
  type ServerOptions,
  TransportKind,
} from "vscode-languageclient/node";
import { closingTagFor } from "./auto-close";

/**
 * rulmarkup-vscode — SPEC.md §9.
 * Phase 5: grammar/snippets/Emmet/language config + dynamic auto-close.
 * Phase 6–7: formatting, diagnostics, completion, hover and definition through
 * the bundled @rulmarkup/lsp server.
 */

let applying = false;
let client: LanguageClient | undefined;
const lastInsert = new WeakMap<vscode.TextDocument, { position: vscode.Position; text: string }>();

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  context.subscriptions.push(
    vscode.workspace.onDidChangeTextDocument((event) => {
      void onChange(event);
    }),
  );

  const serverModule = context.asAbsolutePath(join("dist", "server.js"));
  const serverOptions: ServerOptions = {
    run: { module: serverModule, transport: TransportKind.ipc },
    debug: {
      module: serverModule,
      transport: TransportKind.ipc,
      options: { execArgv: ["--nolazy", "--inspect=6009"] },
    },
  };
  const clientOptions: LanguageClientOptions = {
    documentSelector: [{ scheme: "file", language: "rmu" }],
    synchronize: {
      configurationSection: "rulmarkup",
      fileEvents: vscode.workspace.createFileSystemWatcher("**/*.rmu"),
    },
  };
  client = new LanguageClient("rulmarkup", "Rul MarkUp", serverOptions, clientOptions);
  await client.start();
  context.subscriptions.push({ dispose: () => void client?.stop() });
}

export async function deactivate(): Promise<void> {
  await client?.stop();
  client = undefined;
}

async function onChange(event: vscode.TextDocumentChangeEvent): Promise<void> {
  if (applying) return;
  const document = event.document;
  if (document.languageId !== "rmu") return;
  if (event.contentChanges.length !== 1) return;

  const editor = vscode.window.activeTextEditor;
  if (editor === undefined || editor.document !== document) return;
  if (!vscode.workspace.getConfiguration("rulmarkup", document).get<boolean>("autoCloseTags", true)) {
    return;
  }

  const change = event.contentChanges[0];
  if (change.rangeLength !== 0) return;
  const at = new vscode.Position(
    change.range.start.line,
    change.range.start.character + change.text.length,
  );

  // Typing `/` right before an auto-inserted closing tag cancels it: `<div/>`.
  if (change.text === "/") {
    await cancelAutoClose(editor, document, at);
    return;
  }
  if (change.text !== ">") return;

  const prefix = document.getText(new vscode.Range(new vscode.Position(0, 0), at));
  const closing = closingTagFor(prefix);
  if (closing === null) {
    lastInsert.delete(document);
    return;
  }

  const lineEnd = document.lineAt(at.line).text.length;
  const lookahead = document.getText(
    new vscode.Range(at, new vscode.Position(at.line, Math.min(at.character + closing.length, lineEnd))),
  );
  if (lookahead === closing) return;

  applying = true;
  try {
    const ok = await editor.edit((builder) => builder.insert(at, closing), {
      undoStopBefore: false,
      undoStopAfter: false,
    });
    if (ok) lastInsert.set(document, { position: at, text: closing });
  } finally {
    applying = false;
  }
}

async function cancelAutoClose(
  editor: vscode.TextEditor,
  document: vscode.TextDocument,
  at: vscode.Position,
): Promise<void> {
  const previous = lastInsert.get(document);
  lastInsert.delete(document);
  if (previous === undefined) return;
  if (previous.position.line !== at.line || previous.position.character !== at.character) return;

  const end = new vscode.Position(at.line, at.character + previous.text.length);
  if (document.getText(new vscode.Range(at, end)) !== previous.text) return;

  applying = true;
  try {
    await editor.edit((builder) => builder.delete(new vscode.Range(at, end)), {
      undoStopBefore: false,
      undoStopAfter: false,
    });
  } finally {
    applying = false;
  }
}
