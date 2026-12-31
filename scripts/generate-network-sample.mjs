import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { frameTiming, logView } from './sample-views.mjs';

// sample/networks: two CAN networks logged together, each with a DBC of its own. CAN ID 100 is the vehicle speed on the
// powertrain network and the door state on the body network. In two-networks.asc the powertrain is on CH 1 and the body
// on CH 2; swapped/swapped.asc has the same traffic with the two channels the other way round. Everything is synthetic.
const folder = path.resolve('sample/networks');
const DURATION = 10;
const hex = (value) => value.toString(16).toUpperCase().padStart(2, '0');
const le16 = (value) => { const raw = Math.max(0, Math.min(0xffff, Math.round(value))); return [raw & 0xff, raw >> 8]; };
const every = (period, offset, make) => Array.from({ length: Math.floor((DURATION - offset) / period + 1e-9) + 1 }, (_, index) => { const time = offset + index * period; return { time, ...make(time, index) }; });

const speedAt = (time) => 40 + 30 * Math.sin(time * 0.6);
const powertrain = [
  ...every(0.02, 0.001, (time) => ({ id: '100', data: [...le16(speedAt(time) / 0.01), 0, 0, 0, 0, 0, 0] })),
  // EEC3 of the engine (source address 00), PGN FEDF: one that no other sample defines, so the import asks nothing about it.
  ...every(0.05, 0.003, (time) => ({ id: '18FEDF00x', data: [0xff, ...le16((900 + speedAt(time) * 25) / 0.125), 0xff, 0xff, 0xff, 0xff, 0xff] })),
];
const body = [
  // The driver door is open from 3 s to 5 s.
  ...every(0.1, 0.005, (time) => ({ id: '100', data: [time >= 3 && time < 5 ? 1 : 0, 0, 0, 0, 0, 0, 0, 0] })),
  // Sixteen bytes: CAN FD.
  ...every(0.1, 0.007, (time) => ({ id: '210', fd: true, data: [...le16((21 + time * 0.2) / 0.1), ...le16((18 + time * 0.3) / 0.1), ...Array(12).fill(0)] })),
];
const line = (channel) => ({ time, id, data, fd }) => ({ time, text: fd
  ? `${time.toFixed(6).padStart(11)} CANFD   ${channel} Rx ${id} CabinClimate 1 0 A ${data.length} ${data.map(hex).join(' ')}`
  : `${time.toFixed(6).padStart(11)} ${channel}  ${id.padEnd(15)} Rx   d ${data.length} ${data.map(hex).join(' ')}` });
const asc = (powertrainChannel, bodyChannel) => ['date Sun Dec 27 10:00:00.000 2026', 'base hex  timestamps absolute', 'internal events logged', `// Two networks: powertrain on CH ${powertrainChannel}, body on CH ${bodyChannel}.`,
  ...[...powertrain.map(line(powertrainChannel)), ...body.map(line(bodyChannel))].sort((a, b) => a.time - b.time).map((item) => item.text), ''].join('\n');

const EEC3 = (0x18fedf00 | 0x80000000) >>> 0;
/** The same definition in both, as one tool writes it: two that differ would be asked about. */
const FRAME_FORMAT = 'BA_DEF_ BO_ "VFrameFormat" ENUM "StandardCAN","ExtendedCAN","reserved","J1939PG","reserved","reserved","reserved","reserved","reserved","reserved","reserved","reserved","reserved","reserved","StandardCAN_FD","ExtendedCAN_FD";';
const powertrainDbc = `VERSION "1.0"

NS_ :

BS_:

BU_: Engine Dashboard

BO_ 256 VehicleSpeed: 8 Engine
 SG_ Speed : 0|16@1+ (0.01,0) [0|250] "km/h" Dashboard

BO_ ${EEC3} EEC3: 8 Engine
 SG_ EngineDesiredSpeed : 8|16@1+ (0.125,0) [0|8031.875] "rpm" Dashboard

CM_ "Powertrain network of the sample";
BA_DEF_ "ProtocolType" STRING ;
BA_DEF_ "BusType" STRING ;
BA_DEF_ "DBName" STRING ;
${FRAME_FORMAT}
BA_DEF_DEF_ "ProtocolType" "";
BA_DEF_DEF_ "BusType" "";
BA_DEF_DEF_ "DBName" "";
BA_DEF_DEF_ "VFrameFormat" "StandardCAN";
BA_ "ProtocolType" "J1939";
BA_ "BusType" "CAN";
BA_ "DBName" "Powertrain";
BA_ "VFrameFormat" BO_ ${EEC3} 3;
`;
const bodyDbc = `VERSION "1.0"

NS_ :

BS_:

BU_: BodyControl Climate

BO_ 256 DoorState: 8 BodyControl
 SG_ DriverDoor : 0|8@1+ (1,0) [0|1] "" Climate

BO_ 528 CabinClimate: 16 Climate
 SG_ CabinTemperature : 0|16@1+ (0.1,0) [0|60] "degC" BodyControl
 SG_ OutsideTemperature : 16|16@1+ (0.1,0) [0|60] "degC" BodyControl

CM_ "Body network of the sample";
BA_DEF_ "BusType" STRING ;
BA_DEF_ "DBName" STRING ;
${FRAME_FORMAT}
BA_DEF_DEF_ "BusType" "";
BA_DEF_DEF_ "DBName" "";
BA_DEF_DEF_ "VFrameFormat" "StandardCAN";
BA_ "BusType" "CAN FD";
BA_ "DBName" "Body";
BA_ "VFrameFormat" BO_ 528 14;
VAL_ 256 DriverDoor 0 "Closed" 1 "Open" ;
`;
const project = (viewId) => ({ schemaVersion: 4, frames: [], plugins: [], pluginBindings: [], externalCsvSources: [], lookupTables: [], calculations: [], clips: [],
  viewStates: { 'group-view': logView([frameTiming(viewId, 'Frame Timing')]) } });
const write = (name, text) => { const file = path.join(folder, name); mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text, 'utf8'); console.log(`Generated ${file}`); };
write('two-networks.asc', asc(1, 2));
write('swapped/swapped.asc', asc(2, 1));
write('powertrain.dbc', powertrainDbc);
write('body.dbc', bodyDbc);
write('.sigmixa/project.json', `${JSON.stringify(project('view-networks-timing'), null, 2)}\n`);
write('swapped/.sigmixa/project.json', `${JSON.stringify(project('view-swapped-timing'), null, 2)}\n`);
