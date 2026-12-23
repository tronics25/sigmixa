import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { extracted, persistFrame } from './sample-frames.mjs';
import { canKey, distribution, fileView, frameInterval, frameTiming, graph, logView, pinned, stateTimeline, TRACE_COLUMNS, trajectory } from './sample-views.mjs';

// sample/city-drive: one drive on real roads in Kaita, Hiroshima, made to look good: start, a right turn and a left turn at two
// lights, the ramp up to the Kaita Ohashi bridge, a car cutting in on the bridge, hard braking behind it,
// and a stop on the bridge. The roads come from OpenStreetMap and the ground altitude from GSI (scripts/city-drive-route.json).
// It uses the common frame definitions (2A0, 300, 310, 1A1, 5A0) and adds only 1D0, the position on the route in metres
// (the common position frames reach only ±327 m), 1D8, the same route as a GNSS receiver reports it (latitude, longitude
// and altitude), and 2B0, the drive states.
const folder = path.resolve('sample/city-drive');
const ROUTE = JSON.parse(readFileSync(path.resolve('scripts/city-drive-route.json'), 'utf8'));

const smooth = (u) => u <= 0 ? 0 : u >= 1 ? 1 : (1 - Math.cos(u * Math.PI)) / 2;
/** Value at `time` from [time, value] keys, eased between them (no jumps in rate at a key). */
function keyed(keys, time) {
  if (time <= keys[0][0]) return keys[0][1];
  for (let index = 1; index < keys.length; index++) {
    const [t0, v0] = keys[index - 1]; const [t1, v1] = keys[index];
    if (time <= t1) return v0 + (v1 - v0) * smooth((time - t0) / (t1 - t0));
  }
  return keys[keys.length - 1][1];
}
const between = (time, start, end) => time >= start && time < end;
const blink = (time, start, end) => between(time, start, end) && Math.floor((time - start) * 3) % 2 === 0;

// The road: the route's points in metres east (x) and north (y) of its start, every metre, with the corners rounded the way
// a car drives them. `place(distance)` gives the position, heading (degrees anticlockwise from east) and altitude.
const EARTH = 6378137; const degrees = 180 / Math.PI;
const [startLongitude, startLatitude] = ROUTE.points[0];
const ORIGIN = { latitude: startLatitude, longitude: startLongitude };
const east = (longitude) => (longitude - ORIGIN.longitude) / degrees * EARTH * Math.cos(ORIGIN.latitude / degrees);
const north = (latitude) => (latitude - ORIGIN.latitude) / degrees * EARTH;
const corners = ROUTE.points.map(([longitude, latitude]) => [east(longitude), north(latitude)]);
const along = [0]; for (let index = 1; index < corners.length; index++) along.push(along[index - 1] + Math.hypot(corners[index][0] - corners[index - 1][0], corners[index][1] - corners[index - 1][1]));
const LENGTH = Math.floor(along.at(-1));
const onLine = (distance) => {
  let index = 1; while (index < along.length - 1 && along[index] < distance) index++;
  const u = (distance - along[index - 1]) / (along[index] - along[index - 1]);
  return [0, 1].map((axis) => corners[index - 1][axis] + (corners[index][axis] - corners[index - 1][axis]) * u);
};
const average = (list, half) => list.map((_, index) => {
  const from = Math.max(0, index - half); const to = Math.min(list.length - 1, index + half); const part = list.slice(from, to + 1);
  return Array.isArray(part[0]) ? [0, 1].map((axis) => part.reduce((sum, item) => sum + item[axis], 0) / part.length) : part.reduce((sum, item) => sum + item, 0) / part.length;
});
const metres = average(average(Array.from({ length: LENGTH + 1 }, (_, distance) => onLine(distance)), 9), 9);
const headings = metres.map((_, index) => { const a = metres[Math.max(0, index - 1)]; const b = metres[Math.min(LENGTH, index + 1)]; return Math.atan2(b[1] - a[1], b[0] - a[0]) * degrees; });
for (let index = 1; index <= LENGTH; index++) headings[index] += Math.round((headings[index - 1] - headings[index]) / 360) * 360;
// The heading the car steers by: the road's, without the small kinks between the map's points.
const steered = average(average(headings, 12), 12);
const heights = average(Array.from({ length: LENGTH + 1 }, (_, distance) => {
  const keys = ROUTE.altitude; let index = 1; while (index < keys.length - 1 && keys[index][0] < distance) index++;
  const [d0, z0] = keys[index - 1]; const [d1, z1] = keys[index]; return z0 + (z1 - z0) * Math.max(0, Math.min(1, (distance - d0) / (d1 - d0)));
}), 15);
function place(distance) {
  const d = Math.max(0, Math.min(LENGTH, distance)); const index = Math.min(LENGTH - 1, Math.floor(d)); const u = d - index;
  const mix = (list) => list[index] + (list[index + 1] - list[index]) * u;
  return { x: metres[index][0] + (metres[index + 1][0] - metres[index][0]) * u, y: metres[index][1] + (metres[index + 1][1] - metres[index][1]) * u, heading: mix(steered), z: mix(heights), grade: (heights[index + 1] - heights[index]) * 100 };
}

// Where things happen on the road, in metres from the start: the stop lines of the two lights, where each turn is done,
// the ramp, the merge onto the bridge, and the hard braking after the bridge's long left curve.
const STOP_LINE = 456; const TURNED = 490; const SECOND_STOP_LINE = 663; const LEFT_TURNED = 700; const RAMP = 730; const MERGE = 1457;
const HARD_BRAKING = 2370;

// Speed in km/h, planned so the stops fall on their stop lines: eased steps between [time, speed] keys, whose distances add up.
const SPEED = [[0, 0]]; const at_ = { time: 0, speed: 0, distance: 0 }; const marks = {};
const step = (seconds, speed) => { at_.distance += (at_.speed + speed) / 2 / 3.6 * seconds; at_.time += seconds; at_.speed = speed; SPEED.push([at_.time, speed]); };
const hold = (seconds) => step(seconds, at_.speed);
const holdTo = (distance) => hold((distance - at_.distance) / (at_.speed / 3.6));
const stopAt = (seconds, distance) => { holdTo(distance - at_.speed / 3.6 * seconds / 2); marks.braking = at_.time; step(seconds, 0); };
hold(6); step(9, 40); stopAt(9, STOP_LINE); marks.firstStop = [marks.braking, at_.time];
hold(7); marks.turn = at_.time; step(5, 18); hold(3); step(6, 35);
stopAt(7, SECOND_STOP_LINE); marks.secondStop = [marks.braking, at_.time]; hold(8); step(5, 18); hold(2); step(6, 40);
marks.ramp = at_.time; holdTo(860); step(10, 60); holdTo(MERGE); marks.merge = at_.time;
holdTo(HARD_BRAKING); marks.cruise = [marks.merge, at_.time]; marks.hardBraking = at_.time; step(2.6, 15); step(5, 18); step(10, 0); marks.stopped = at_.time;
const DURATION = Math.ceil(at_.time + 12);
SPEED.push([DURATION, 0]);
const [cruiseFrom, cruiseTo] = marks.cruise;
const cruise = (time) => between(time, cruiseFrom, cruiseTo) ? 0.8 * Math.sin((time - cruiseFrom) / 4) * Math.sin((time - cruiseFrom) / (cruiseTo - cruiseFrom) * Math.PI) ** 2 : 0;
const speedAt = (time) => keyed(SPEED, time) + cruise(time);
// The car ahead cuts in 22 m ahead 6 s after the merge (we ease off), pulls away, then runs a little slower than us, brakes
// hard just before us and stops ahead of us.
const CUT_IN = marks.merge + 6; const BRAKE = marks.hardBraking;
const LEAD = [[CUT_IN, 63], [CUT_IN + 8, 66], [CUT_IN + 16, 60], [BRAKE - 8, 59.3], [BRAKE - 0.9, 57.5], [BRAKE + 2.1, 14], [BRAKE + 8, 19], [marks.stopped - 1.5, 0], [DURATION, 0]];
const SPEED_EASE = [[CUT_IN, 0], [CUT_IN + 1.3, -4], [CUT_IN + 4.2, 0]];

const RATIOS = [3.5, 2.1, 1.4, 1.0, 0.8, 0.65]; const FINAL = 3.9; const WHEEL = 0.31;
const DT = 0.01;
const END = { engine: DURATION - 2, gear: DURATION - 8 };
const states = [];
let distance = 0; let gap = 22; let gear = 0; let shiftedAt = -10; let rpm = 0; let accelerator = 0; let pedal = 0;
const speedWithCutIn = (time) => Math.max(0, speedAt(time) + (between(time, CUT_IN, CUT_IN + 4.2) ? keyed(SPEED_EASE, time) : 0));
for (let tick = 0; tick * DT <= DURATION + 1e-9; tick++) {
  const time = tick * DT;
  const speed = speedWithCutIn(time); const ms = speed / 3.6;
  const accel = (speedWithCutIn(time + DT) - speedWithCutIn(time - DT)) / 3.6 / (2 * DT);
  distance += ms * DT;
  const here = place(distance); const ahead = place(distance + 0.5); const behind = place(distance - 0.5);
  const yaw = ms > 0.01 ? (ahead.heading - behind.heading) * ms : 0;
  const { x, y, z, heading, grade } = here;
  const engineOn = between(time, 3, END.engine); const geared = between(time, 5, END.gear);
  // Accelerator and brake follow the acceleration; the brake holds the car at a stop.
  const wantAccelerator = !geared ? 0 : ms < 0.05 ? (accel > 0.05 ? 12 + accel * 22 : 0) : Math.max(0, 4 + ms * 0.5 + accel * 25);
  accelerator += (Math.min(100, wantAccelerator) - accelerator) * Math.min(1, DT / 0.2);
  // Slowing to a stop, the brake stays on through the last metres, so it never lets go just before the car halts.
  const pressure = Math.max(accel < -0.4 ? (-accel - 0.4) * 13 : 0, geared && (ms < 0.05 || (accel < 0 && ms < 4)) ? 15 : 0);
  pedal += ((pressure > 0 ? 8 + pressure * 0.65 : 0) - pedal) * Math.min(1, DT / 0.08);
  // An automatic gearbox: up at a speed that rises with the accelerator, down below 1100 rpm.
  const gearRpm = (index) => ms * RATIOS[index] * FINAL / WHEEL * 60 / (2 * Math.PI);
  // A gear is held at least 1.5 s, so the box does not hunt.
  if (ms < 0.3) gear = 0;
  else if (time - shiftedAt > 1.5) {
    if (gear < 5 && accel > 0.05 && gearRpm(gear) > 1400 + accelerator * 18) { gear++; shiftedAt = time; }
    else if (gear < 5 && accel <= 0.05 && gearRpm(gear + 1) > 1150) { gear++; shiftedAt = time; }
    // Braking, the box holds its gear (the converter slips) and drops to 1st only near a stop, so no gear is held for a moment.
    else if (gear > 0 && accel < -0.3) { if (ms < 3) { gear = 0; shiftedAt = time; } }
    else if (gear > 0 && gearRpm(gear) < 1000) { gear--; shiftedAt = time; }
  }
  // The torque converter lets the engine run above the gear's speed when pulling away.
  const wantRpm = !engineOn ? 0 : Math.max(750, gearRpm(gear), gear === 0 && accel > 0.05 ? 900 + accelerator * 14 : 0);
  rpm += (wantRpm - rpm) * Math.min(1, DT / 0.15);
  const lead = keyed(LEAD, time) / 3.6;
  if (time >= CUT_IN) gap += (lead - ms) * DT;
  states.push({ time, speed, ms, accel, heading, yaw, x, y, z, grade, distance, gear, rpm, accelerator, pressure, pedal, engineOn, geared, gap, lead });
}
const timeAt = (metres) => (states.find((s) => s.distance >= metres) ?? states.at(-1)).time;
const SIGNALS = { left: [marks.secondStop[0] + 2, timeAt(LEFT_TURNED)], turn: [marks.firstStop[0] + 2, timeAt(TURNED)], merge: [timeAt(MERGE - 160), timeAt(MERGE + 20)] };
const TRACKED_TO = marks.stopped + 2;
const at = (time) => states[Math.min(states.length - 1, Math.round(time / DT))];

function hex(value, width = 2) { return Math.max(0, Math.round(value)).toString(16).toUpperCase().padStart(width, '0'); }
function put16(payload, offset, value) { const raw = Math.max(0, Math.min(0xffff, Math.round(value))); payload[offset] = raw & 0xff; payload[offset + 1] = raw >> 8; }
function putSigned16(payload, offset, value) { const raw = Math.max(-32768, Math.min(32767, Math.round(value))) & 0xffff; payload[offset] = raw & 0xff; payload[offset + 1] = raw >>> 8; }
function put32(payload, offset, value) { const raw = Math.round(value) >>> 0; for (let index = 0; index < 4; index++) payload[offset + index] = raw >>> index * 8 & 0xff; }
const lines = [];
// Frames arrive a little early or late (a fixed sequence, so the log is the same each time it is generated).
let seed = 7; const jitter = (ms) => { seed = (seed * 1103515245 + 12345) % 2147483648; return (seed / 2147483648 - 0.5) * 2 * ms / 1000; };
const classic = (time, id, payload) => lines.push({ time, line: `${time.toFixed(6).padStart(11)} 1  ${id.padEnd(15)} Rx   d ${payload.length} ${payload.map((value) => hex(value)).join(' ')}` });
const fdDlc = (length) => length <= 8 ? length : [12, 16, 20, 24, 32, 48, 64].indexOf(length) + 9;
const fd = (time, id, payload, name) => lines.push({ time, line: `${time.toFixed(6).padStart(11)} CANFD   1 Rx ${id} ${name} 1 0 ${fdDlc(payload.length).toString(16).toUpperCase()} ${payload.length} ${payload.map((value) => hex(value)).join(' ')}` });

for (let index = 0; index * 0.1 <= DURATION + 1e-9; index++) {
  const time = index * 0.1; const s = at(time);
  // 2A0 Vehicle Powertrain Status (CAN FD, 64 bytes).
  const powertrain = new Array(64).fill(0);
  const cranking = between(time, 3, 3.4);
  put16(powertrain, 0, s.speed * 100);
  put16(powertrain, 2, (!s.engineOn ? 12.4 : cranking ? 10.8 : 14.1 + Math.sin(time / 7) * 0.08) * 100);
  put16(powertrain, 4, s.rpm / 0.25);
  put16(powertrain, 6, s.accelerator * 10);
  putSigned16(powertrain, 8, (!s.engineOn ? 0 : s.accelerator > 1 ? 20 + s.accelerator * 2.4 : s.ms > 0.5 ? -15 : 5) * 10);
  powertrain[10] = Math.round((time >= 3 ? 35 + 55 * (1 - Math.exp(-Math.max(0, time - 3) / 70)) : 35) + 40);
  powertrain[11] = s.geared ? 3 : s.engineOn ? 1 : 0;
  put32(powertrain, 12, (12345.6 + s.distance / 1000) * 10);
  put16(powertrain, 40, (30 + 45 * (1 - Math.exp(-Math.max(0, time - 3) / 90)) + s.accelerator * 0.05 + 40) * 10);
  fd(time + 0.002 + jitter(1.5), '2A0', powertrain, 'VehicleDynamics');
  // 310 Body Control Status.
  // Right for the turn at the first light, left for the turn at the second light onto the ramp, right to merge onto the
  // bridge; the horn at the hard braking.
  const flags = (blink(time, SIGNALS.left[0], SIGNALS.left[1]) ? 0x40 : 0) | (blink(time, SIGNALS.turn[0], SIGNALS.turn[1]) || blink(time, SIGNALS.merge[0], SIGNALS.merge[1]) ? 0x20 : 0) | (between(time, BRAKE + 0.2, BRAKE + 0.8) ? 0x10 : 0);
  const body = (time < 1.5 || time >= DURATION - 5 ? 0x80 : 0) | (between(time, 2, DURATION - 6) ? 0x20 : 0);
  classic(time + 0.005, '310', [flags, body, s.geared ? 3 : 0, Math.round(23 + Math.sin(time / 40) + 40), 0, 0, 0, 0]);
  // 5A0 ADAS Object Summary: the car ahead.
  // Sent while a car ahead is tracked.
  if (between(time, CUT_IN, TRACKED_TO)) {
    const adas = new Array(8).fill(0);
    put16(adas, 0, s.gap * 10); putSigned16(adas, 2, (s.lead - s.ms) * 100);
    putSigned16(adas, 4, (Math.sin(time / 3) * 0.6 + (between(time, CUT_IN + 12, CUT_IN + 22) ? 2 * Math.sin((time - CUT_IN - 12) / 10 * Math.PI) : 0)) * 100);
    adas[6] = Math.round((94 + Math.sin(time / 4) * 4) / 0.5); adas[7] = 1;
    classic(time + 0.0065, '5A0x', adas);
  }
  // 2B0 Drive Status: the states the views show under their graphs.
  const ttc = s.gap / Math.max(s.ms - s.lead, 0.01);
  const roadType = time < 6 ? 0 : s.distance < RAMP ? 1 : s.distance < MERGE ? 2 : 3;
  const brakePhase = between(time, BRAKE + 0.9, BRAKE + 2.5) ? 4 : s.pressure > 40 ? 3 : s.pressure > 0 && s.ms >= 0.05 ? 2 : s.pressure > 0 ? 1 : 0;
  const warning = !between(time, CUT_IN, TRACKED_TO) ? 0 : between(time, BRAKE - 0.8, BRAKE + 3.2) ? 3 : ttc < 3 || s.gap < 30 && s.ms > 15 ? 2 : 1;
  classic(time + 0.007, '2B0', [s.geared ? s.gear + 1 : 0, roadType, brakePhase, warning, 0, 0, 0, 0]);
  // 1D0 Route Position.
  const route = new Array(8).fill(0); put32(route, 0, s.x * 100); put32(route, 4, s.y * 100);
  classic(time + 0.008, '1D0', route);
}
// 1D8 GNSS Position (CAN FD, 12 bytes, 5 Hz): the route on the map, with half a metre of noise, latitude and longitude in
// 1e-7 degrees and altitude in 0.1 m. At 57.4 s the receiver sends one position it has not solved yet (0x7FFFFFFF, 214.7°): the trajectory leaves it out and marks it.
let gnssSeed = 11; const gnssNoise = (metres) => { gnssSeed = (gnssSeed * 1103515245 + 12345) % 2147483648; return (gnssSeed / 2147483648 - 0.5) * 2 * metres; };
for (let index = 0; index * 0.2 <= DURATION + 1e-9; index++) {
  const time = index * 0.2; const s = at(time); const gnss = new Array(12).fill(0);
  const latitude = ORIGIN.latitude + (s.y + gnssNoise(0.5)) / EARTH * degrees;
  const longitude = ORIGIN.longitude + (s.x + gnssNoise(0.5)) / (EARTH * Math.cos(ORIGIN.latitude / degrees)) * degrees;
  const unsolved = Math.abs(time - 57.4) < 1e-9;
  put32(gnss, 0, unsolved ? 0x7fffffff : latitude * 1e7); put32(gnss, 4, unsolved ? 0x7fffffff : longitude * 1e7);
  putSigned16(gnss, 8, (s.z + gnssNoise(0.8)) * 10); gnss[10] = unsolved ? 0 : 3; gnss[11] = unsolved ? 0 : 9 + Math.round(Math.sin(time / 30) * 2);
  fd(time + 0.009, '1D8', gnss, 'GnssPosition');
}
for (let index = 0; index * 0.05 <= DURATION + 1e-9; index++) {
  // 1A1 Vehicle Motion (expected every 50 ms).
  const time = index * 0.05; const s = at(time);
  const steering = s.ms > 0.5 ? 15 * Math.atan(2.7 * s.yaw * Math.PI / 180 / s.ms) * 180 / Math.PI : 0;
  const motion = new Array(8).fill(0);
  put16(motion, 0, s.speed * 100); putSigned16(motion, 2, s.yaw * 100); putSigned16(motion, 4, steering * 10); putSigned16(motion, 6, s.grade * 100);
  // The motion sensor drops out for 0.7 s on the bridge: Frame timing and Receive interval show it.
  if (!between(time, cruiseFrom + 7, cruiseFrom + 7.7)) classic(time + 0.004 + jitter(3), '1A1', motion);
}
for (let index = 0; index * 0.02 <= DURATION + 1e-9; index++) {
  // 300 Brake and Wheel Speed: the inner front wheel turns slower, and ABS pulses the wheels in the hard braking.
  const time = index * 0.02; const s = at(time);
  const turn = s.yaw * Math.PI / 180 * 0.8 * 3.6;
  const abs = (phase) => between(time, BRAKE + 0.9, BRAKE + 2.5) ? 1 - 0.12 * Math.max(0, Math.sin((time - BRAKE - 0.9) * 2 * Math.PI * 3 + phase)) : 1;
  const brake = new Array(8).fill(0);
  put16(brake, 0, s.pressure * 10); put16(brake, 2, s.pedal * 10);
  put16(brake, 4, Math.max(0, s.speed - turn) * abs(0) * 100); put16(brake, 6, Math.max(0, s.speed + turn) * abs(0.25) * 100);
  classic(time + 0.005 + jitter(1), '300', brake);
}
lines.sort((a, b) => a.time - b.time);
mkdirSync(folder, { recursive: true });
const header = ['date Sat Sep 5 10:00:00.000 2026', 'base hex  timestamps absolute', 'internal events logged', '// City drive in Kaita, Hiroshima: start, city streets, the ramp onto the Kaita Ohashi bridge, hard braking behind a car ahead, and a stop.'];
writeFileSync(path.join(folder, 'drive.asc'), [...header, ...lines.map((item) => item.line), ''].join('\n'), 'utf8');
const ahead = states.filter((s) => s.time >= CUT_IN && s.time < TRACKED_TO);
console.log(`Generated ${path.join(folder, 'drive.asc')}: ${lines.length} Frames, ${(states.at(-1).distance / 1000).toFixed(2)} km, closest car ahead ${Math.min(...ahead.map((s) => s.gap)).toFixed(1)} m, top gear ${Math.max(...states.map((s) => s.gear)) + 1}, ${DURATION} s, stopped at ${Math.round(states.at(-1).distance)} of ${LENGTH} m`);

// The group's definitions and views.
const routeFrame = { id: 'ff-1d0', canId: 0x1d0, extended: false, name: 'Route Position', frameLength: 8, origin: { type: 'manual' }, expectedPeriodMs: 100, derivedSignals: [], signals: [
  extracted('sig-route-x', 'Route X', 'm', 0, 32, 0.01, 0, { signedness: 'signed' }), extracted('sig-route-y', 'Route Y', 'm', 4, 32, 0.01, 0, { signedness: 'signed' }),
] };
const gnssFrame = { id: 'ff-1d8', canId: 0x1d8, extended: false, name: 'GNSS Position', frameLength: 12, origin: { type: 'manual' }, expectedPeriodMs: 200, derivedSignals: [], signals: [
  extracted('sig-gnss-latitude', 'Latitude', 'deg', 0, 32, 1e-7, 0, { signedness: 'signed', scaleText: '0.0000001' }), extracted('sig-gnss-longitude', 'Longitude', 'deg', 4, 32, 1e-7, 0, { signedness: 'signed', scaleText: '0.0000001' }),
  extracted('sig-gnss-altitude', 'Altitude', 'm', 8, 16, 0.1, 0, { signedness: 'signed' }),
  extracted('sig-gnss-fix', 'Fix Type', '', 10, 8, 1, 0, { valueLabels: { 0: 'No Fix', 2: '2D Fix', 3: '3D Fix' } }), extracted('sig-gnss-satellites', 'Satellites', '', 11, 8, 1, 0),
] };
const statusFrame = { id: 'ff-2b0', canId: 0x2b0, extended: false, name: 'Drive Status', frameLength: 8, origin: { type: 'manual' }, expectedPeriodMs: 100, derivedSignals: [], signals: [
  extracted('sig-transmission-gear', 'Transmission Gear', '', 0, 8, 1, 0, { valueLabels: { 0: 'P', 1: '1st', 2: '2nd', 3: '3rd', 4: '4th', 5: '5th', 6: '6th' } }),
  extracted('sig-road-type', 'Road Type', '', 1, 8, 1, 0, { valueLabels: { 0: 'Parked', 1: 'City', 2: 'On-Ramp', 3: 'Highway', 4: 'Off-Ramp' } }),
  extracted('sig-brake-phase', 'Brake Phase', '', 2, 8, 1, 0, { valueLabels: { 0: 'Released', 1: 'Holding', 2: 'Braking', 3: 'Hard Braking', 4: 'ABS Active' } }),
  extracted('sig-collision-warning', 'Forward Collision Warning', '', 3, 8, 1, 0, { valueLabels: { 0: 'No Car Ahead', 1: 'Car Ahead', 2: 'Closing In', 3: 'Collision Warning' } }),
] };
const lanes = { lanes: true };
const project = {
  schemaVersion: 4, frames: [persistFrame(statusFrame), persistFrame(routeFrame), persistFrame(gnssFrame)], plugins: [], pluginBindings: [], externalCsvSources: [], lookupTables: [], calculations: [],
  clips: [
    { id: 'clip-bridge-merge', name: 'Bridge Merge', sourcePath: 'drive.asc', sourceFileName: 'drive.asc', range: { start: Math.floor(marks.ramp - 6), end: Math.ceil(CUT_IN + 14) } },
    { id: 'clip-hard-braking', name: 'Hard Braking', sourcePath: 'drive.asc', sourceFileName: 'drive.asc', range: { start: Math.floor(BRAKE - 4), end: Math.ceil(marks.stopped + 2) } },
  ],
  viewStates: {
    // The log's own views: the powertrain and electrics behind the drive, and how its frames arrived (the motion sensor
    // drops out for 0.7 s).
    'log:drive.asc': fileView([
      graph('view-power', 'Engine Torque and Mechanical Power', ['sig-engine-torque', 'sig-mechanical-power'], ['family:torque', 'family:power'], 240),
      graph('view-temperatures', 'Coolant and Motor Temperature', ['sig-coolant-temp', 'sig-temp'], ['family:temperature'], 200),
      graph('view-battery', 'Battery Voltage', ['sig-batt'], ['family:voltage'], 180),
      stateTimeline('view-power-states', 'Drive Mode', ['sig-drive-mode']),
      frameTiming('view-frame-timing', 'Frame Timing'),
      frameInterval('view-motion-interval', 'Motion Sensor Receive Interval', [canKey(0x1a1)]),
    ]),
    'group-view': logView([
      // Each graph has a state timeline under it that says what state the graph is in.
      // What happened: speed and engine speed, with the road and the gear (the engine speed drops at each upshift).
      graph('view-overview', 'Speed and Engine Speed', ['sig-speed', 'sig-engine-speed'], ['family:speed', 'family:rotational-speed'], 300),
      stateTimeline('view-overview-states', 'Road and Gear', ['sig-road-type', 'sig-transmission-gear']),
      // Why: the driver's inputs, with the drive mode and the selector.
      graph('view-inputs', 'Accelerator and Brake Pedal', ['sig-accelerator', 'sig-pedal'], ['family:percentage'], 200),
      stateTimeline('view-input-states', 'Drive Mode and Selector', ['sig-drive-mode', 'sig-gear-position', 'sig-seatbelt', 'sig-driver-door']),
      // The turns: the inner front wheel runs slower as the steering wheel turns.
      graph('view-turns', 'Steering Angle and Front Wheel Speed Difference', ['sig-steering-angle', 'sig-wheel-speed-difference'], ['family:angle', 'family:speed'], 220),
      stateTimeline('view-turn-states', 'Turn Signals', ['sig-turn-left', 'sig-turn-right']),
      // The hard braking: the car ahead closes in, the warning, the brake pressure, and ABS pulsing the front wheels.
      graph('view-car-ahead', 'Distance and Relative Speed to the Car Ahead', ['sig-object-distance', 'sig-relative-speed'], ['family:length', 'family:speed'], 220),
      stateTimeline('view-warning-states', 'Forward Collision Warning', ['sig-collision-warning', 'sig-horn']),
      graph('view-braking', 'Brake Pressure and Front Wheel Speeds', ['sig-brake-pressure', 'sig-wheel-speed-fl', 'sig-wheel-speed-fr'], ['family:pressure', 'family:speed'], 240),
      stateTimeline('view-brake-states', 'Brake Phase', ['sig-brake-phase']),
      // The route as the GNSS receiver saw it, coloured by speed. Turn on the background map in its drawing settings.
      trajectory('view-route', 'Route on the Map (GNSS)', [{ id: 'series-route', name: 'Vehicle', latitudeId: 'sig-gnss-latitude', longitudeId: 'sig-gnss-longitude' }],
        { height: 460, coordinates: 'gnss', color: { mode: 'value', signalId: 'sig-speed' } }),
      distribution('view-profile', 'Driving Profile', ['sig-speed', 'sig-engine-speed', 'sig-accelerator']),
    ], {
      tableSelectedIds: ['sig-speed', 'sig-engine-speed', 'sig-accelerator', 'sig-pedal', 'sig-brake-pressure', 'sig-gear-position', 'sig-steering-angle', 'sig-object-distance', 'sig-relative-speed'],
      traceSettings: { pinnedIds: pinned(0x300, 0x1a1), defaultMode: 'decoded', columns: TRACE_COLUMNS, sort: 'canId', descending: false },
    }),
  },
};
mkdirSync(path.join(folder, '.sigmixa'), { recursive: true });
writeFileSync(path.join(folder, '.sigmixa', 'project.json'), `${JSON.stringify(project, null, 2)}\n`, 'utf8');
console.log(`Generated ${path.join(folder, '.sigmixa', 'project.json')}`);
