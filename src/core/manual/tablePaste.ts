import type { ManualLookupPoint } from './manualDefinition';

/**
 * Cells copied in a spreadsheet arrive as text: rows on lines, cells separated by tabs. A cell holding a line break or a
 * tab is wrapped in double quotes, with a quote inside written twice.
 */
export function parseCopiedCells(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cell = ''; let quoted = false; let index = 0;
  const source = text.replace(/\r\n?/g, '\n');
  while (index < source.length) {
    const character = source[index];
    if (quoted) {
      if (character === '"') { if (source[index + 1] === '"') { cell += '"'; index += 2; continue; } quoted = false; index++; continue; }
      cell += character; index++; continue;
    }
    if (character === '"' && cell === '') { quoted = true; index++; continue; }
    if (character === '\t') { row.push(cell); cell = ''; index++; continue; }
    if (character === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; index++; continue; }
    cell += character; index++;
  }
  // A spreadsheet ends the last row with a line break; that is not one more, empty row.
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.map((cells) => cells.map((value) => value.trim()));
}

/** True when the text is more than one cell, so it is spread over cells instead of typed into one. */
export function isCellBlock(text: string): boolean { const rows = parseCopiedCells(text); return rows.length > 1 || (rows[0]?.length ?? 0) > 1; }

/** The choice a pasted text names: by its value or its label, ignoring case and surrounding spaces. */
export function matchChoice(text: string, choices: readonly { readonly value: string; readonly label: string }[]): string | undefined {
  const wanted = text.trim().toLowerCase(); if (!wanted) return undefined;
  return (choices.find((choice) => choice.value.toLowerCase() === wanted) ?? choices.find((choice) => choice.label.trim().toLowerCase() === wanted))?.value;
}

export function nextLookupPoint(previous?: ManualLookupPoint): ManualLookupPoint {
  return { input: (previous?.input ?? 0) + 1, output: previous?.output ?? 0 };
}

/** A block is one edit. Reject the whole block if any destination cell would contain a non-number. */
/** Lookup points pasted as pasteBlock pastes: a cell without a finite number is refused and keeps its value. */
export function pasteLookupPoints(points: readonly ManualLookupPoint[], row: number, column: number, cells: readonly (readonly string[])[]): { points: ManualLookupPoint[]; refused: number } {
  const result = [...points];
  const { refused } = pasteBlock<number>({
    rows: () => result.map((_, index) => index),
    add: () => { result.push(nextLookupPoint(result.at(-1))); return result.length - 1; },
    set(index, at, value) {
      if (at > 1) return undefined;
      if (!value.trim() || !Number.isFinite(Number(value))) return false;
      result[index] = { ...result[index], [at === 0 ? 'input' : 'output']: Number(value) };
      return true;
    },
  }, row, column, cells);
  return { points: result, refused };
}

export interface PasteTarget<Row> {
  /** The rows as they stand now; an added row is among them. */
  rows(): readonly Row[];
  /** Adds a row past the last one, or undefined when the table takes no more (a Frame without free bits). */
  add(): Row | undefined;
  /** Puts a text in a cell: false when the cell refuses it, undefined when the row has no such column. */
  set(row: Row, column: number, text: string): boolean | undefined;
}
/**
 * Spreadsheet cells pasted into a definition table, as the frame editor's Signals take them: from the focused cell across
 * the columns and down the rows, adding rows after the last one. Cells right of the last column are dropped; a cell that
 * refuses its text is counted, the rest still go in. Rows the table could not add are counted too.
 */
export function pasteBlock<Row>(target: PasteTarget<Row>, start: number, column: number, cells: readonly (readonly string[])[]): { refused: number; rowsLeft: number } {
  let refused = 0;
  for (let r = 0; r < cells.length; r++) {
    const row = target.rows()[start + r] ?? target.add();
    if (row === undefined) return { refused, rowsLeft: cells.length - r };
    for (let c = 0; c < cells[r].length; c++) {
      const result = target.set(row, column + c, cells[r][c]);
      if (result === undefined) break;
      if (!result) refused++;
    }
  }
  return { refused, rowsLeft: 0 };
}

/**
 * The RAW for a value label inserted between two rows: the first free one after `above` and before `below` (either may be
 * missing at the ends of the table), one the Signal can carry. Undefined when there is none, as between 1 and 2.
 */
export function rawBetween(above: bigint | undefined, below: bigint | undefined, used: ReadonlySet<bigint>, fits: (raw: bigint) => boolean): bigint | undefined {
  if (above === undefined && below === undefined) return undefined;
  if (above !== undefined && below !== undefined && above >= below) return undefined;
  const step = above === undefined ? -1n : 1n;
  let raw = above === undefined ? below! - 1n : above + 1n;
  for (let tries = 0; tries < 4096; tries++, raw += step) {
    if (below !== undefined && above !== undefined && raw >= below) return undefined;
    if (!fits(raw)) return undefined;
    if (!used.has(raw)) return raw;
  }
  return undefined;
}

/** The point inserted between two lookup points: halfway along the line between them, or one step past the end. */
export function lookupPointBetween(above: ManualLookupPoint | undefined, below: ManualLookupPoint | undefined): ManualLookupPoint {
  if (above && below) return { input: (above.input + below.input) / 2, output: (above.output + below.output) / 2 };
  if (above) return nextLookupPoint(above);
  return below ? { input: below.input - 1, output: below.output } : nextLookupPoint();
}
