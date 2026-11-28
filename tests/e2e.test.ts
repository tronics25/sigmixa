import test from 'node:test';
import { strict as assert } from 'node:assert';
import { checkE2EFrame, computeE2ECrc, crc16Ccitt, crc8H2F, crc8SaeJ1850, e2eLayout, E2E_COUNTER_RANGE, E2E_CRC, E2E_DATA_ID, E2E_JUMP, E2E_REPEATED, missingFrames, validateE2E, type E2EConfig } from '../src/core/e2e/e2e';
import type { ManualFrameDefinition, ManualSignalDefinition } from '../src/core/manual/manualDefinition';
import { migrateProject } from '../src/core/project/schema';

const bytes = (hex: string) => Uint8Array.from(hex.split(' ').map((item) => parseInt(item, 16)));

test('CRC routines match the AUTOSAR CRC library check values', () => {
  const check = Array.from('123456789', (char) => char.charCodeAt(0));
  assert.equal(crc8SaeJ1850(check), 0x4b);
  assert.equal(crc8H2F(check), 0xdf);
  assert.equal(crc16Ccitt(check), 0x29b1);
});

// Reference values: the autosar-e2e Python package (MIT), tests test_p01/p02/p05/p11.
test('P01 CRC for every Data ID mode', () => {
  const crc = (data: string, mode: E2EConfig['dataIdMode'], crcByte = 0) => { const payload = bytes(data); const counter = payload[crcByte + 1] & 0x0f; return computeE2ECrc('P01', payload, crcByte, counter, { dataId: 0x123, dataIdMode: mode }); };
  assert.equal(crc('00 00 00 00 00 00 00 00', 'both'), 0xcc);
  assert.equal(crc('00 01 00 00 00 00 00 00', 'both'), 0x91);
  assert.equal(crc('00 00 00 00 00 00 00 00', 'alt'), 0xce);
  assert.equal(crc('00 01 00 00 00 00 00 00', 'alt'), 0x02);
  assert.equal(crc('00 00 00 00 00 00 00 00', 'low'), 0xce);
  assert.equal(crc('00 01 00 00 00 00 00 00', 'low'), 0x93);
  assert.equal(crc('00 10 00 00 00 00 00 00', 'nibble'), 0x2a);
  assert.equal(crc('00 11 00 00 00 00 00 00', 'nibble'), 0x77);
  // CRC at byte 8 of a 16-byte payload: the bytes before it count too.
  assert.equal(crc('00 00 00 00 00 00 00 00 00 10 00 00 00 00 00 00', 'nibble', 8), 0x7d);
  assert.equal(crc('00 00 00 00 00 00 00 00 00 11 00 00 00 00 00 00', 'nibble', 8), 0x20);
});

test('P11 CRC equals P01 for the same Data ID mode', () => {
  assert.equal(computeE2ECrc('P11', bytes('00 01 00 00 00 00 00 00'), 0, 1, { dataId: 0x123, dataIdMode: 'both' }), 0x91);
  assert.equal(computeE2ECrc('P11', bytes('00 11 00 00 00 00 00 00'), 0, 1, { dataId: 0x123, dataIdMode: 'nibble' }), 0x77);
});

test('P02 CRC picks the Data ID by counter', () => {
  const zeros = Array(16).fill(0); const ramp = Array.from({ length: 16 }, (_, index) => index); const fromOne = Array.from({ length: 16 }, (_, index) => index + 1);
  assert.equal(computeE2ECrc('P02', bytes('00 01 00 00 00 00 00 00'), 0, 1, { dataIdList: zeros }), 0x45);
  assert.equal(computeE2ECrc('P02', bytes('00 02 02 03 04 05 06 07'), 0, 2, { dataIdList: ramp }), 0xbc);
  assert.equal(computeE2ECrc('P02', bytes('00 01 02 03 04 05 06 07'), 0, 1, { dataIdList: ramp }), 0x61);
  assert.equal(computeE2ECrc('P02', bytes('00 01 00 00 00 00 00 00'), 0, 1, { dataIdList: fromOne }), 0x1b);
  assert.equal(computeE2ECrc('P02', bytes('00 02 00 00 00 00 00 00'), 0, 2, { dataIdList: fromOne }), 0x98);
});

test('P05 CRC is CRC-16 written low byte first', () => {
  assert.equal(computeE2ECrc('P05', bytes('00 00 00 00 00 00 00 00'), 0, 0, { dataId: 0x1234 }), 0xca1c);
  assert.equal(computeE2ECrc('P05', bytes('00 00 01 00 00 00 00 00'), 0, 1, { dataId: 0x1234 }), 0x8dcf);
  assert.equal(computeE2ECrc('P05', bytes('00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00'), 8, 0, { dataId: 0x1234 }), 0x9128);
  assert.equal(computeE2ECrc('P05', bytes('00 00 00 00 00 00 00 00 00 00 01 00 00 00 00 00'), 8, 1, { dataId: 0x1234 }), 0xd6fb);
});

function signal(id: string, byteOffset: number, lengthBits: number, bitOffset = 0): ManualSignalDefinition {
  return { id, name: id, unit: '', byteOffset, bitOffset, lengthBits, signedness: 'unsigned', byteOrder: 'little', conversion: { type: 'scale-offset', lsb: 1, lsbText: '1', offset: 0 } };
}
function frame(e2e: E2EConfig, signals = [signal('crc', 0, 8), signal('ctr', 1, 4)], frameLength = 8): ManualFrameDefinition {
  return { id: 'f', canId: 0x2a0, extended: false, name: 'F', frameLength, signals, e2e };
}

test('Frame settings are checked: signals, lengths, Data ID', () => {
  assert.deepEqual(validateE2E(frame({ profile: 'P01', crcSignalId: 'crc', counterSignalId: 'ctr', dataId: 0x123 })), []);
  const codes = (e2e: E2EConfig, signals?: ManualSignalDefinition[]) => validateE2E(frame(e2e, signals)).map((item) => item.code);
  assert.deepEqual(codes({ profile: 'P01', counterSignalId: 'ctr', dataId: 1 }), ['E2E_CRC_SIGNAL']);
  assert.deepEqual(codes({ profile: 'P05', crcSignalId: 'crc', counterSignalId: 'ctr', dataId: 1 }), ['E2E_COUNTER_LENGTH', 'E2E_CRC_LENGTH']);
  assert.deepEqual(codes({ profile: 'P01', crcSignalId: 'crc', counterSignalId: 'ctr' }), ['E2E_DATA_ID']);
  assert.deepEqual(codes({ profile: 'P01', crcSignalId: 'crc', counterSignalId: 'ctr', dataId: 0x1000, dataIdMode: 'nibble' }), ['E2E_DATA_ID']);
  assert.deepEqual(codes({ profile: 'P11', crcSignalId: 'crc', counterSignalId: 'ctr', dataId: 1, dataIdMode: 'low' }), ['E2E_DATA_ID_MODE']);
  assert.deepEqual(codes({ profile: 'P02', crcSignalId: 'crc', counterSignalId: 'ctr', dataIdList: [1, 2] }), ['E2E_DATA_ID_LIST']);
  assert.deepEqual(codes({ profile: 'P01', crcSignalId: 'crc', counterSignalId: 'ctr', dataId: 1, dataIdMode: 'nibble' }, [signal('crc', 0, 8), signal('ctr', 1, 4, 4)]), ['E2E_NIBBLE']);
  assert.deepEqual(codes({ profile: 'P01', crcSignalId: 'crc', counterSignalId: 'crc', dataId: 1 }, [signal('crc', 0, 8)]), ['E2E_COUNTER_LENGTH', 'E2E_SAME_SIGNAL']);
  assert.deepEqual(codes({ profile: 'counter', counterSignalId: 'ctr' }), []);
  assert.deepEqual(codes({ profile: 'counter', counterSignalId: 'missing' }), ['E2E_COUNTER_SIGNAL']);
});

test('Frames are checked for CRC, repeated and skipped counters, counter range and the Data ID nibble', () => {
  const layout = e2eLayout(frame({ profile: 'P01', crcSignalId: 'crc', counterSignalId: 'ctr', dataId: 0x123 }))!;
  const protect = (counter: number, payload = 0) => { const data = new Uint8Array(8); data[1] = counter; data[2] = payload; data[0] = computeE2ECrc('P01', data, 0, counter, layout.config); return data; };
  assert.deepEqual(checkE2EFrame(protect(3), layout, undefined)?.kinds, 0);
  assert.equal(checkE2EFrame(protect(4), layout, 3)?.kinds, 0);
  assert.equal(checkE2EFrame(protect(0), layout, 14)?.kinds, 0, 'P01 wraps from 14 to 0');
  assert.equal(checkE2EFrame(protect(4), layout, 4)?.kinds, E2E_REPEATED);
  const jump = checkE2EFrame(protect(8), layout, 5)!; assert.equal(jump.kinds, E2E_JUMP); assert.equal(missingFrames(5, 8, layout.counterMax), 2);
  assert.equal(missingFrames(13, 1, layout.counterMax), 2);
  assert.equal(checkE2EFrame(protect(15), layout, 14)?.kinds, E2E_COUNTER_RANGE);
  const broken = protect(5); broken[2] ^= 1; const result = checkE2EFrame(broken, layout, 4)!;
  assert.equal(result.kinds, E2E_CRC); assert.equal(result.expectedCrc, protect(5, 1)[0]);
  assert.equal(checkE2EFrame(new Uint8Array(1), layout, undefined), undefined, 'too short to check');
  const nibble = e2eLayout(frame({ profile: 'P01', crcSignalId: 'crc', counterSignalId: 'ctr', dataId: 0x123, dataIdMode: 'nibble' }))!;
  assert.equal(checkE2EFrame(bytes('2a 10 00 00 00 00 00 00'), nibble, undefined)?.kinds, 0);
  assert.equal(checkE2EFrame(bytes('2a 20 00 00 00 00 00 00'), nibble, undefined)!.kinds & E2E_DATA_ID, E2E_DATA_ID);
  const counterOnly = e2eLayout(frame({ profile: 'counter', counterSignalId: 'ctr' }))!;
  assert.equal(counterOnly.counterMax, 15);
  assert.equal(checkE2EFrame(bytes('00 00'), counterOnly, 15)?.kinds, 0);
  assert.equal(checkE2EFrame(bytes('00 02'), counterOnly, 0)?.kinds, E2E_JUMP);
  const p05 = e2eLayout(frame({ profile: 'P05', crcSignalId: 'crc', counterSignalId: 'ctr', dataId: 0x1234 }, [signal('crc', 0, 16), signal('ctr', 2, 8)]))!;
  assert.equal(checkE2EFrame(bytes('cf 8d 01 00 00 00 00 00'), p05, 0)?.kinds, 0);
  assert.equal(checkE2EFrame(bytes('cf 8d 01 00 00 00 00 00'), p05, 255)?.kinds, E2E_JUMP, 'P05 counts 0-255: 255 -> 1 skips 0');
});

test('E2E settings survive saving and loading the project', () => {
  const e2e: E2EConfig = { profile: 'P02', crcSignalId: 'crc', counterSignalId: 'ctr', dataIdList: Array.from({ length: 16 }, (_, index) => index) };
  const project = migrateProject({ schemaVersion: 4, analysisGroups: [], frames: [frame(e2e)] });
  assert.deepEqual(project.frames[0].e2e, e2e);
  const none = migrateProject({ schemaVersion: 4, analysisGroups: [], frames: [{ ...frame(e2e), e2e: undefined }] });
  assert.equal('e2e' in none.frames[0], false);
});

test('Counters are read as the decoder reads them, in either byte order', async () => {
  const { extractUnsignedBits } = await import('../src/core/manual/bits');
  const data = bytes('a5 3c 7e 19 c4 82 5f 01');
  for (const byteOrder of ['little', 'big'] as const) for (let byteOffset = 0; byteOffset < 3; byteOffset++) for (let bitOffset = 0; bitOffset < 8; bitOffset++) for (const lengthBits of [1, 4, 8, 12, 16, 24, 32]) {
    if (byteOffset + Math.ceil((bitOffset + lengthBits) / 8) > data.length) continue;
    const counter = { ...signal('ctr', byteOffset, lengthBits, bitOffset), byteOrder };
    const layout = e2eLayout(frame({ profile: 'counter', counterSignalId: 'ctr' }, [counter]))!;
    assert.equal(checkE2EFrame(data, layout, undefined)?.counter, Number(extractUnsignedBits(data, byteOffset, bitOffset, lengthBits, byteOrder)), `${byteOrder} ${byteOffset}/${bitOffset}/${lengthBits}`);
  }
});
