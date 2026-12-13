import { pathsFromClipboardText } from '../../src/extension/platform/clipboardFiles';

export { pathsFromClipboardText };

/**
 * Stands in for src/extension/platform/clipboardFiles.ts in the UI tests: the files on the clipboard are only the paths the
 * test host holds as text. The real one also asks the OS for files copied in Finder or Explorer, so a run would depend on
 * whatever the person running the tests last copied.
 */
export async function clipboardFiles(text: () => Thenable<string>): Promise<string[]> {
  return pathsFromClipboardText(await text());
}
