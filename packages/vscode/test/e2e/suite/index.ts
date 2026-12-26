import * as assert from "node:assert/strict";
import * as vscode from "vscode";

/**
 * Extension-host E2E checks (SPEC.md §10.1): activation, syntax language id,
 * live diagnostics, completion, hover, definition and formatting through the
 * bundled LSP server.
 */
async function waitFor<T>(
  check: () => Promise<T | undefined> | T | undefined,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  for (;;) {
    try {
      const value = await check();
      if (value !== undefined) return value;
    } catch (error) {
      lastError = error;
    }
    if (Date.now() > deadline) {
      throw lastError instanceof Error
        ? lastError
        : new Error("timed out waiting for the extension");
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function hoverText(hover: vscode.Hover): string {
  return hover.contents
    .map((part) => (typeof part === "string" ? part : part.value))
    .join("\n");
}

export async function run(): Promise<void> {
  const extension =
    vscode.extensions.getExtension("rul991.rulmarkup") ??
    vscode.extensions.all.find((candidate) => candidate.packageJSON?.name === "rulmarkup");
  assert.ok(extension, "rulmarkup extension is installed in the development host");
  await extension.activate();
  console.log("e2e: extension activated");

  const folder = vscode.workspace.workspaceFolders?.[0];
  assert.ok(folder, "fixture workspace folder is open");
  const uri = (name: string): vscode.Uri => vscode.Uri.joinPath(folder.uri, name);

  const main = await vscode.workspace.openTextDocument(uri("main.rmu"));
  await vscode.window.showTextDocument(main);
  assert.equal(main.languageId, "rmu");

  await waitFor(async () => {
    const list = await vscode.commands.executeCommand<vscode.CompletionList>(
      "vscode.executeCompletionItemProvider",
      uri("main.rmu"),
      new vscode.Position(1, 2),
    );
    return list?.items.some((item) => String(item.label).startsWith("greet")) ? true : undefined;
  });
  console.log("e2e: completion ok");

  const hovers = await waitFor(async () => {
    const result = await vscode.commands.executeCommand<vscode.Hover[]>(
      "vscode.executeHoverProvider",
      uri("main.rmu"),
      new vscode.Position(1, 4),
    );
    return result?.some((hover) => hoverText(hover).includes("greet")) ? result : undefined;
  });
  assert.ok(hovers.some((hover) => hoverText(hover).includes("who")));
  console.log("e2e: hover ok");

  const definitions = await waitFor(async () => {
    const result = await vscode.commands.executeCommand<vscode.Location[]>(
      "vscode.executeDefinitionProvider",
      uri("main.rmu"),
      new vscode.Position(1, 4),
    );
    return result?.some((location) => location.uri.fsPath.endsWith("lib.rmu")) ? result : undefined;
  });
  assert.ok(definitions.length > 0);
  console.log("e2e: definition ok");

  const formatDoc = await vscode.workspace.openTextDocument(uri("format.rmu"));
  const edits = await waitFor(async () => {
    const result = await vscode.commands.executeCommand<vscode.TextEdit[]>(
      "vscode.executeFormatDocumentProvider",
      formatDoc.uri,
      { tabSize: 4, insertSpaces: true },
    );
    return result !== undefined && result.length > 0 ? result : undefined;
  });
  const edit = new vscode.WorkspaceEdit();
  for (const textEdit of edits) edit.replace(formatDoc.uri, textEdit.range, textEdit.newText);
  assert.equal(await vscode.workspace.applyEdit(edit), true);
  assert.equal(formatDoc.getText(), "<div>\n    <b>x</b>\n</div>\n");
  console.log("e2e: formatting ok");

  await vscode.workspace.openTextDocument(uri("broken.rmu"));
  const diagnostics = await waitFor(() => {
    const found = vscode.languages.getDiagnostics(uri("broken.rmu"));
    return found.some((diagnostic) => diagnostic.source === "rmu") ? found : undefined;
  });
  assert.match(diagnostics[0].message, /Unexpected closing tag/);
  console.log("e2e: diagnostics ok");

  const lib = await vscode.workspace.openTextDocument(uri("lib.rmu"));
  await vscode.window.showTextDocument(lib);
  await waitFor(async () => {
    const list = await vscode.commands.executeCommand<vscode.CompletionList>(
      "vscode.executeCompletionItemProvider",
      uri("lib.rmu"),
      new vscode.Position(1, 2),
    );
    return list?.items.some((item) => String(item.label).startsWith("const")) ? true : undefined;
  });
  console.log("e2e: js completion ok");
}
