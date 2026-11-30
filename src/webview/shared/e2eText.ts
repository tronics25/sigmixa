import type { E2EIssueDto } from '../../extension/editors/rawLogProtocol';
import { E2E_COUNTER_RANGE, E2E_CRC, E2E_DATA_ID, E2E_JUMP, E2E_REPEATED, missingFrames } from '../../core/e2e/e2e';
import { t } from './i18n';

const hex = (value: number, digits: number) => `0x${value.toString(16).toUpperCase().padStart(digits, '0')}`;

/** Why a frame failed its E2E check, one line per kind (hover boxes of the RAW log and frame timing). */
export function e2eIssueLines(issue: E2EIssueDto): string[] {
  const lines: string[] = []; const digits = issue.crcBytes * 2;
  if (issue.kinds & E2E_CRC && issue.crc !== undefined && issue.expectedCrc !== undefined) lines.push(t(`CRC mismatch: ${hex(issue.crc, digits)} (expected ${hex(issue.expectedCrc, digits)})`, `CRC不一致: ${hex(issue.crc, digits)}（期待値 ${hex(issue.expectedCrc, digits)}）`));
  if (issue.kinds & E2E_REPEATED) lines.push(t(`Counter repeated: ${issue.counter}`, `カウンタ重複: ${issue.counter}`));
  if (issue.kinds & E2E_JUMP && issue.previous !== undefined) { const missing = missingFrames(issue.previous, issue.counter, issue.counterMax); lines.push(t(`Counter jump: ${issue.previous} → ${issue.counter} (${missing} missing)`, `カウンタ飛び: ${issue.previous} → ${issue.counter}（${missing}件欠落）`)); }
  if (issue.kinds & E2E_COUNTER_RANGE) lines.push(t(`Counter out of range: ${issue.counter} (0–${issue.counterMax})`, `カウンタ範囲外: ${issue.counter}（0〜${issue.counterMax}）`));
  if (issue.kinds & E2E_DATA_ID && issue.nibble !== undefined && issue.expectedNibble !== undefined) lines.push(t(`Data ID nibble mismatch: ${hex(issue.nibble, 1)} (expected ${hex(issue.expectedNibble, 1)})`, `Data IDニブル不一致: ${hex(issue.nibble, 1)}（期待値 ${hex(issue.expectedNibble, 1)}）`));
  return lines;
}
