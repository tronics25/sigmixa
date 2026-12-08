import * as vscode from 'vscode';

/** A definition table's row menu copies and pastes through VS Code's clipboard, as ⌘C and ⌘V on the page do. */
export type ClipboardRequest = { readonly type: 'clipboard'; readonly text?: string };
export type ClipboardText = { readonly type: 'clipboardText'; readonly text: string };

/** Writes the text sent, or answers with the clipboard's text when none is sent. */
export async function answerClipboard(webview: vscode.Webview, request: ClipboardRequest): Promise<void> {
  if (request.text !== undefined) { await vscode.env.clipboard.writeText(request.text); return; }
  await webview.postMessage({ type: 'clipboardText', text: await vscode.env.clipboard.readText() } satisfies ClipboardText);
}
