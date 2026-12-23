import type { SignalSample } from '../signal/signal';
import { buildTrajectoryPoints, type TrajectoryAxisMap, type TrajectoryPoint } from './trajectory';

/**
 * How a trajectory reads its Signals: X/Y/Z as they are, or GNSS latitude/longitude (degrees) and altitude.
 * A setting of the whole graph (all series share one plot); absent in older files, which are XYZ.
 */
export type TrajectoryCoordinates = 'xyz' | 'gnss';
export function trajectoryCoordinatesFrom(value: unknown): TrajectoryCoordinates { return value === 'gnss' ? 'gnss' : 'xyz'; }

/** The Signals of one GNSS series. Latitude and longitude come from one frame; altitude may come from another. */
export interface GnssAxes { readonly latitude?: string; readonly longitude?: string; readonly altitude?: string }

/** A position of a GNSS series in degrees, with the altitude held to its time. */
export interface GnssPoint { readonly timestamp: number; readonly latitude: number; readonly longitude: number; readonly altitude?: number; readonly carried?: boolean }

/**
 * The local plane GNSS positions are drawn on: metres east (x) and north (y) of `latitude`/`longitude`. One reference is
 * shared by every series of a graph, so they line up. The scale is fixed at the reference latitude (an equirectangular
 * projection about it), which is accurate to well under a percent over the tens of kilometres of a drive.
 */
export interface GeoReference { readonly latitude: number; readonly longitude: number; readonly metersPerDegreeLatitude: number; readonly metersPerDegreeLongitude: number }

/** Metres per degree of latitude and of longitude at `latitude` (WGS 84 series). */
export function metersPerDegree(latitude: number): { readonly latitude: number; readonly longitude: number } {
  const phi = latitude * Math.PI / 180;
  return {
    latitude: 111_132.92 - 559.82 * Math.cos(2 * phi) + 1.175 * Math.cos(4 * phi) - .0023 * Math.cos(6 * phi),
    longitude: 111_412.84 * Math.cos(phi) - 93.5 * Math.cos(3 * phi) + .118 * Math.cos(5 * phi),
  };
}

/** The reference at the middle of the positions' extent; with no positions, the origin of the map. */
export function geoReference(points: readonly { readonly latitude: number; readonly longitude: number }[]): GeoReference {
  let south = Infinity; let north = -Infinity; let west = Infinity; let east = -Infinity;
  for (const point of points) { if (point.latitude < south) south = point.latitude; if (point.latitude > north) north = point.latitude; if (point.longitude < west) west = point.longitude; if (point.longitude > east) east = point.longitude; }
  const latitude = south <= north ? (south + north) / 2 : 0; const longitude = west <= east ? (west + east) / 2 : 0; const scale = metersPerDegree(latitude);
  // Near a pole a degree of longitude shrinks to nothing; a floor keeps the plane finite.
  return { latitude, longitude, metersPerDegreeLatitude: scale.latitude, metersPerDegreeLongitude: Math.max(1, scale.longitude) };
}

export function geoToLocal(latitude: number, longitude: number, reference: GeoReference): { readonly x: number; readonly y: number } {
  return { x: (longitude - reference.longitude) * reference.metersPerDegreeLongitude, y: (latitude - reference.latitude) * reference.metersPerDegreeLatitude };
}
export function localToGeo(x: number, y: number, reference: GeoReference): { readonly latitude: number; readonly longitude: number } {
  return { latitude: reference.latitude + y / reference.metersPerDegreeLatitude, longitude: reference.longitude + x / reference.metersPerDegreeLongitude };
}

/** How the plotted X (metres east) and Y (metres north) read as longitude and latitude on the axes. */
export function gnssAxisMaps(reference: GeoReference): { readonly x: TrajectoryAxisMap; readonly y: TrajectoryAxisMap } {
  return { x: { scale: 1 / reference.metersPerDegreeLongitude, offset: reference.longitude }, y: { scale: 1 / reference.metersPerDegreeLatitude, offset: reference.latitude } };
}

/**
 * How long an altitude is held for the positions after it: three of its own typical (median) intervals, so one late or
 * lost frame is bridged but a stopped altitude stream is not carried on. One sample alone is held for a second.
 */
export function altitudeHoldLimit(altitude: readonly SignalSample[]): number {
  const intervals: number[] = [];
  for (let index = 1; index < altitude.length; index++) { const interval = altitude[index].timestamp - altitude[index - 1].timestamp; if (interval > 0) intervals.push(interval); }
  if (!intervals.length) return 1;
  intervals.sort((a, b) => a - b); return 3 * intervals[Math.floor(intervals.length / 2)];
}

const usable = (sample: SignalSample): boolean => Number.isFinite(sample.value) && (sample.quality === undefined || sample.quality === 'valid');

/**
 * Positions from latitude and longitude at their shared times, each with the altitude last received at or before it
 * (the altitude may come from another frame). Positions outside ±90° / ±180° cannot be placed and are left out; so is a
 * position whose altitude is missing, invalid or older than `altitudeHoldLimit`, when an altitude is chosen.
 */
export function buildGnssPoints(latitude: readonly SignalSample[], longitude: readonly SignalSample[], altitude: readonly SignalSample[] | undefined): { readonly points: readonly GnssPoint[]; readonly outOfRange: number } {
  const positions = buildTrajectoryPoints(longitude, latitude, undefined, { x: false, y: false, z: false }, Infinity);
  const points: GnssPoint[] = []; let outOfRange = 0;
  const limit = altitude ? altitudeHoldLimit(altitude) : 0; let next = 0; let held: SignalSample | undefined;
  for (const position of positions) {
    if (!(Math.abs(position.y) <= 90 && Math.abs(position.x) <= 180)) { outOfRange++; continue; }
    const base = { timestamp: position.timestamp, latitude: position.y, longitude: position.x, ...(position.carried ? { carried: true } : {}) };
    if (!altitude) { points.push(base); continue; }
    while (next < altitude.length && altitude[next].timestamp <= position.timestamp) held = altitude[next++];
    if (!held || !usable(held) || position.timestamp - held.timestamp > limit) continue;
    points.push({ ...base, altitude: held.value });
  }
  return { points, outOfRange };
}

/** GNSS positions on the local plane of `reference`: x metres east, y metres north, z the altitude (up; never inverted). */
export function gnssTrajectoryPoints(points: readonly GnssPoint[], reference: GeoReference): TrajectoryPoint[] {
  return points.map((point) => {
    const local = geoToLocal(point.latitude, point.longitude, reference);
    return { timestamp: point.timestamp, x: local.x, y: local.y, ...(point.altitude === undefined ? {} : { z: point.altitude }), ...(point.carried ? { carried: true } : {}) };
  });
}

/**
 * A round length for a map's scale bar: the largest 1, 2 or 5 × 10ⁿ metres that fits in `maximumPixels`, with its label
 * ("200 m", "1 km"). Undefined when even a centimetre does not fit.
 */
export function scaleBarLength(pixelsPerMeter: number, maximumPixels: number): { readonly meters: number; readonly pixels: number; readonly label: string } | undefined {
  if (!(pixelsPerMeter > 0) || !(maximumPixels > 0)) return undefined;
  const limit = maximumPixels / pixelsPerMeter; let exponent = Math.floor(Math.log10(limit)); let meters = 0;
  for (; exponent >= -2 && !meters; exponent--) for (const step of [5, 2, 1]) { const value = Number((step * 10 ** exponent).toPrecision(3)); if (value <= limit) { meters = value; break; } }
  if (!meters) return undefined;
  const label = meters >= 1000 ? `${Number((meters / 1000).toPrecision(3))} km` : meters >= 1 ? `${meters} m` : `${Number((meters * 100).toPrecision(3))} cm`;
  return { meters, pixels: meters * pixelsPerMeter, label };
}
