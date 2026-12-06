import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { parseMdfFile } from '../src/parsers/mdf/parseMdf';
import { importDbc, decodeDbcText } from '../src/core/dbc/dbc';
import { decodeManualFrame } from '../src/core/manual/manualDecoder';
import { buildTrajectoryPoints } from '../src/core/trajectory/trajectory';
import type { SignalSample } from '../src/core/signal/signal';

// The manufacturer's CANedge internal GPS/IMU recordings and CAN9 DBC are external fixtures.
const corpus = path.resolve('work/mdf4-samples');
const folder = path.join(corpus, 'css/Internal (CANedge GPS IMU)/LOG/0BFD7754/00000014');
const dbc = path.join(corpus, 'dbc/can9-database-01.09.dbc');
test('CANedge MF4 and CAN9 DBC provide paired position and acceleration axes to the trajectory builder', { skip: !existsSync(folder) || !existsSync(dbc) }, async context => {
  const database = importDbc(decodeDbcText(readFileSync(dbc)).text);
  const definitions = new Map(database.frames.map(frame => [frame.canId, frame.name !== 'GnssPos' ? frame : {
    ...frame, multiplexing: true,
    signals: frame.signals.map(signal => signal.name === 'Latitude' || signal.name === 'Longitude'
      ? { ...signal, activeWhen: '[PositionValid] == 1' } : signal),
  }]));
  const invert = { x: false, y: false, z: false };
  const files = readdirSync(folder).filter(name => /\.mf4$/i.test(name)).sort();
  assert.ok(files.length);
  for (const name of files) {
    const expected = new Map<number, { longitude: number; latitude: number }>();
    const series = new Map<string, SignalSample[]>();
    await parseMdfFile(path.join(folder, name), { sourceId: name, onDiagnostics: items => { for (const item of items) if (item.severity === 'error') throw new Error(item.message); }, onFrames: frames => {
      for (const frame of frames) {
        const def = definitions.get(frame.canId);
        if (!def || !['GnssPos', 'GnssAltitude', 'ImuData'].includes(def.name) || frame.channel !== 9) continue;
        if (def.name === 'GnssPos') {
          // Independent reference from the wire layout in the CANedge internal signal manual.
          const bits = Buffer.from(frame.data).readBigUInt64LE();
          if (bits & 1n) expected.set(frame.timestamp, {
            latitude: Number((bits >> 1n) & 0xfffffffn) / 1e6 - 90,
            longitude: Number((bits >> 29n) & 0x1fffffffn) / 1e6 - 180,
          });
        }
        for (const { signal, sample } of decodeManualFrame(frame, def).decoded) {
          const samples = series.get(signal.name) ?? [];
          samples.push(sample); series.set(signal.name, samples);
        }
      }
    } });
    const get = (id: string) => { const samples = series.get(id); assert.ok(samples?.length, id); return samples!; };
    const validTimes = (flag: string) => new Set(get(flag).filter(sample => sample.value === 1).map(sample => sample.timestamp));
    const position = validTimes('PositionValid'), imu = validTimes('ImuValid'), altitude = validTimes('AltitudeValid');
    const xy = buildTrajectoryPoints(get('Longitude'), get('Latitude'), undefined, invert, Infinity);
    const xyz = buildTrajectoryPoints(get('AccelerationX'), get('AccelerationY'), get('AccelerationZ'), invert, Infinity);
    const valid = xy.filter(point => position.has(point.timestamp));
    const xyzTimes = new Set(xyz.map(point => point.timestamp));
    assert.ok(expected.size > 0);
    assert.equal(valid.length, expected.size);
    assert.equal(xy.length, expected.size, 'the decoder only supplies valid position samples to the trajectory');
    for (const point of valid) {
      const reference = expected.get(point.timestamp);
      assert.ok(reference && Math.abs(point.x - reference.longitude) < 1e-8 && Math.abs(point.y - reference.latitude) < 1e-8);
    }
    assert.ok(valid.every(point => Math.abs(point.x) <= 180 && Math.abs(point.y) <= 90));
    assert.ok(xyz.length && [...imu].every(time => xyzTimes.has(time)));
    const times = [...imu].sort((a,b) => a-b); let i = 0; const deltas: number[] = [];
    for (const p of valid) {
      while (i + 1 < times.length && Math.abs(times[i+1] - p.timestamp) < Math.abs(times[i] - p.timestamp)) i++;
      if (times.length) deltas.push(Math.abs(times[i] - p.timestamp) * 1000);
    }
    deltas.sort((a,b) => a-b);
    context.diagnostic(JSON.stringify({ name, xy: xy.length, validXY: valid.length, imuXYZ: xyz.length, validIMU: imu.size,
      exactAltitude: valid.filter(p => altitude.has(p.timestamp)).length, exactIMU: valid.filter(p => imu.has(p.timestamp)).length,
      medianNearestImuMs: deltas[Math.floor(deltas.length / 2)], nearestImuWithin100ms: deltas.filter(delta => delta <= 100).length }));
  }
});
