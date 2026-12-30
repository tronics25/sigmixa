/** A payload written as `AA BB CC`, with its changed bytes and the places a search found marked behind the text. */
export const RAW_BYTES_STYLES = `.changed-bytes{border-radius:var(--sm-radius-sm);background:color-mix(in srgb,var(--vscode-charts-green,#388a34) 30%,transparent)}mark.find-hit .changed-bytes{background:none}`;

/** Runs of changed bytes as character ranges of the text; neighbours are joined over the space between them. */
export function changedRanges(changed: readonly number[] | undefined): [number, number][] {
  const ranges: [number, number][] = []; let last = -2;
  for (const index of changed ?? []) {
    if (index === last + 1) ranges[ranges.length - 1][1] = index * 3 + 2; else ranges.push([index * 3, index * 3 + 2]);
    last = index;
  }
  return ranges;
}

/**
 * Writes the bytes into `element`; its text is exactly `text`. `found` splits the text into runs found or not by a
 * search: a found place is one mark, over the changed bytes in it.
 */
export function appendRawBytes(element: HTMLElement, text: string, changed: readonly number[] | undefined, found: readonly (readonly [string, boolean])[] = [[text, false]]): void {
  const ranges = changedRanges(changed); let start = 0;
  for (const [run, marked] of found) {
    const end = start + run.length; let target: HTMLElement = element;
    if (marked) { target = document.createElement('mark'); target.className = 'find-hit'; element.append(target); }
    let at = start;
    for (const [rangeStart, rangeEnd] of ranges) {
      const from = Math.max(at, rangeStart); const to = Math.min(end, rangeEnd); if (from >= to) continue;
      if (from > at) target.append(text.slice(at, from));
      const span = document.createElement('span'); span.className = 'changed-bytes'; span.textContent = text.slice(from, to); target.append(span); at = to;
    }
    if (at < end) target.append(text.slice(at, end));
    start = end;
  }
}
