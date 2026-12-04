/** One DBC statement as written: `text` from its keyword to its terminating semicolon (or line end), `body` between them. */
export interface DbcStatement {
  /** '' for a line that does not start with a keyword. */
  readonly keyword: string;
  readonly text: string;
  readonly body: string;
  /** 1-based line of the keyword. */
  readonly line: number;
  /** Position in the file, for keeping file order. */
  readonly index: number;
  /** Ends with a semicolon (line-based statements always count as terminated). */
  readonly terminated: boolean;
}

/** Statements that end at the end of their line. NS_ also takes the indented lines below it. */
const LINE_KEYWORDS = new Set(['VERSION', 'BO_', 'SG_', 'BU_', 'BS_']);
/** Every DBC keyword: a semicolon-terminated statement missing its semicolon ends before the next line starting with one. */
export const DBC_KEYWORDS = new Set([
  'VERSION', 'NS_', 'NS_DESC_', 'CM_', 'BA_DEF_', 'BA_', 'VAL_', 'CAT_DEF_', 'CAT_', 'FILTER', 'BA_DEF_DEF_', 'EV_DATA_', 'ENVVAR_DATA_',
  'SGTYPE_', 'SGTYPE_VAL_', 'BA_DEF_SGTYPE_', 'BA_SGTYPE_', 'SIG_TYPE_REF_', 'VAL_TABLE_', 'SIG_GROUP_', 'SIG_VALTYPE_', 'SIGTYPE_VALTYPE_',
  'BO_TX_BU_', 'BA_DEF_REL_', 'BA_REL_', 'BA_DEF_DEF_REL_', 'BU_SG_REL_', 'BU_EV_REL_', 'BU_BO_REL_', 'SG_MUL_VAL_', 'BS_', 'BU_', 'BO_', 'SG_', 'EV_',
]);
const IDENTIFIER = /[A-Za-z_][A-Za-z0-9_]*/y;

function identifierAt(text: string, position: number): string | undefined {
  IDENTIFIER.lastIndex = position; return IDENTIFIER.exec(text)?.[0];
}
function lineEndOf(text: string, position: number): number { const end = text.indexOf('\n', position); return end < 0 ? text.length : end; }
function countLines(text: string, from: number, to: number): number { let count = 0; for (let index = from; index < to; index++) if (text.charCodeAt(index) === 10) count++; return count; }

/**
 * Splits a DBC (line breaks already normalized to LF) into statements in one pass, linear in its size. A statement
 * starts with a keyword; semicolon-terminated ones may span lines, and a semicolon or line break inside a quoted string
 * (with \" and \\ escapes) does not end them.
 */
export function readDbcStatements(text: string): DbcStatement[] {
  const statements: DbcStatement[] = []; const length = text.length;
  let position = 0; let line = 1;
  const push = (keyword: string, start: number, bodyStart: number, bodyEnd: number, end: number, terminated: boolean) => {
    statements.push({ keyword, text: text.slice(start, end).trimEnd(), body: text.slice(bodyStart, bodyEnd), line, index: statements.length, terminated });
    line += countLines(text, start, end); position = end;
  };
  while (position < length) {
    const code = text.charCodeAt(position);
    if (code === 10) { line++; position++; continue; }
    if (code === 32 || code === 9 || code === 13 || code === 12 || code === 11) { position++; continue; }
    const lineEnd = lineEndOf(text, position);
    const keyword = identifierAt(text, position);
    if (!keyword) { push('', position, position, lineEnd, lineEnd, true); continue; }
    const after = position + keyword.length;
    if (LINE_KEYWORDS.has(keyword)) { push(keyword, position, after, lineEnd, lineEnd, true); continue; }
    if (keyword === 'NS_') {
      // NS_ : followed by the new symbols, one per indented line.
      let end = lineEnd;
      while (end < length) {
        const next = lineEndOf(text, end + 1); const content = text.slice(end + 1, next);
        if (content.trim() && !/^[ \t]/.test(content)) break;
        end = next;
      }
      const trimmed = text.slice(0, end).trimEnd().length;
      push(keyword, position, after, trimmed, trimmed, true); continue;
    }
    let index = after; let quoted = false; let end = -1;
    while (index < length) {
      const char = text.charCodeAt(index);
      if (quoted) {
        if (char === 92) index++; // backslash: skip the escaped character
        else if (char === 34) quoted = false;
      } else if (char === 34) quoted = true;
      else if (char === 59) { end = index + 1; break; }
      else if (char === 10) {
        let next = index + 1; while (next < length && (text.charCodeAt(next) === 32 || text.charCodeAt(next) === 9)) next++;
        const word = identifierAt(text, next);
        if (word && DBC_KEYWORDS.has(word)) { end = index; break; }
      }
      index++;
    }
    // A quote never closed: the statement is taken as its first line only, so it cannot swallow the rest of the file.
    if (end < 0) end = quoted ? lineEnd : length;
    const terminated = text.charCodeAt(end - 1) === 59;
    push(keyword, position, after, terminated ? end - 1 : end, end, terminated);
  }
  return statements;
}
