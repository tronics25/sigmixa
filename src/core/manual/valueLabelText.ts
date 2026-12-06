import { parseValueLabelRaw } from './manualDefinition';

type Values = Readonly<Record<string, string>>;
type Parsed = { values: Values; lastRaw?: string; used: Set<bigint> }
  | { error: 'pair' | 'raw' | 'quote' | 'duplicate'; item: number };

export function formatValueLabel(raw: string, label: string): string {
  const quoted = /[,"\r\n\t]/.test(label) || label.trim() !== label;
  return raw + ':' + (quoted ? '"' + label.replace(/"/g, '""') + '"' : label);
}

export function formatValueLabels(values: Values): string {
  return Object.entries(values).map(([raw, label]) => formatValueLabel(raw, label)).join(', ');
}

/** Commas and line breaks delimit pairs except inside a quoted label. */
export function parseValueLabelText(text: string): Parsed {
  const used = new Set<bigint>(), values: Record<string, string> = {};
  let pos = 0, item = 0, lastRaw: string | undefined;
  while (pos < text.length) {
    if (/[\s,]/.test(text[pos])) { pos++; continue; }
    item++;
    const start = pos;
    while (pos < text.length && !/[:,\r\n]/.test(text[pos])) pos++;
    if (text[pos] !== ':') return {error:'pair', item};
    const raw = text.slice(start, pos).trim(), number = parseValueLabelRaw(raw);
    if (number === undefined) return {error:'raw', item};
    if (used.has(number)) return {error:'duplicate', item};
    used.add(number);
    pos++;
    while (pos < text.length && /[^\S\r\n]/.test(text[pos])) pos++;
    let label: string;
    if (text[pos] === '"') {
      const first = ++pos;
      for (;;) {
        pos = text.indexOf('"', pos);
        if (pos < 0) return {error:'quote', item};
        if (text[pos + 1] !== '"') break;
        pos += 2;
      }
      label = text.slice(first, pos++).replace(/""/g, '"');
      while (pos < text.length && /[^\S\r\n]/.test(text[pos])) pos++;
      if (pos < text.length && !/[,\r\n]/.test(text[pos])) return {error:'quote', item};
    } else {
      const first = pos;
      while (pos < text.length && !/[,\r\n]/.test(text[pos])) pos++;
      label = text.slice(first, pos).trim();
      if (label.includes('"')) return {error:'quote', item};
    }
    values[raw] = label;
    lastRaw = raw;
  }
  return {values, used, lastRaw};
}

export function nextValueLabelPrefix(text: string): string | undefined {
  const parsed = parseValueLabelText(text);
  if ('error' in parsed) return undefined;
  if (!parsed.lastRaw) return '0:';
  let next = parseValueLabelRaw(parsed.lastRaw)! + 1n;
  while (parsed.used.has(next)) next++;
  if (!/^-?0x/i.test(parsed.lastRaw)) return next + ':';
  const digits = (next < 0n ? -next : next).toString(16).toUpperCase()
    .padStart(parsed.lastRaw.replace(/^-?0x/i,'').length, '0');
  return (next < 0n ? '-0x' : '0x') + digits + ':';
}
