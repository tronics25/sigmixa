import type { ManualConversion } from './manualDefinition';

interface Rational { readonly numerator: bigint; readonly denominator: bigint }
interface CompiledConversion {
  readonly source: string; readonly offset: number; readonly lsb: number; readonly multiplier: bigint; readonly addend: bigint; readonly denominator: bigint; readonly binaryShift?: bigint; readonly offsetRatio: Rational;
  /** The same numbers as doubles, when they are exact; a quotient of two exact doubles is the correctly rounded value. */
  readonly fast?: { readonly multiplier: number; readonly addend: number; readonly denominator: number; readonly shift?: number; readonly offsetNumerator: number; readonly offsetDenominator: number };
}
const cache = new WeakMap<ManualConversion, CompiledConversion>();

/** RAW × Scale + Offset, rounded once: a power-of-two Scale is a bit shift that keeps the shifted-out bits as the fraction; any other Scale is exact rational arithmetic. */
export function convertScaleOffset(rawValue: bigint | number, conversion: ManualConversion): number {
  let compiled = cache.get(conversion);
  if (!compiled || compiled.source !== conversion.lsbText || compiled.offset !== conversion.offset || compiled.lsb !== conversion.lsb) {
    const scale = parseRational(conversion.lsbText) ?? parseRational(String(conversion.lsb));
    const offset = parseRational(String(conversion.offset));
    if (!scale || !offset) return Number.NaN;
    const multiplier = scale.numerator * offset.denominator;
    const addend = offset.numerator * scale.denominator;
    const denominator = scale.denominator * offset.denominator;
    const divisor = gcd(gcd(multiplier, addend), denominator);
    const reduced = denominator / divisor;
    const binaryShift = binaryScaleShift(scale);
    compiled = { source: conversion.lsbText, lsb: conversion.lsb, offset: conversion.offset, multiplier: multiplier / divisor, addend: addend / divisor, denominator: reduced,
      binaryShift, offsetRatio: offset };
    const exact = [compiled.multiplier, compiled.addend, compiled.denominator, offset.numerator, offset.denominator].every((value) => Number.isSafeInteger(Number(value)));
    if (exact && (binaryShift === undefined || (binaryShift >= -52n && binaryShift <= 52n))) compiled = { ...compiled, fast: { multiplier: Number(compiled.multiplier), addend: Number(compiled.addend), denominator: Number(compiled.denominator),
      shift: binaryShift === undefined ? undefined : Number(binaryShift), offsetNumerator: Number(offset.numerator), offsetDenominator: Number(offset.denominator) } };
    cache.set(conversion, compiled);
  }
  const fast = compiled.fast;
  if (fast && typeof rawValue === 'number' && Number.isSafeInteger(rawValue)) {
    // Same arithmetic as below in doubles, used only while every step is an exact integer.
    if (fast.shift !== undefined) {
      // A left shift is exact. A right shift keeps the bits it moves out as the fraction: RAW / 2^k is the shifted
      // integer part plus (low k bits) / 2^k, so the value is (±RAW · offsetDenominator + offsetNumerator · 2^k) / (offsetDenominator · 2^k).
      const right = fast.shift < 0 ? 2 ** -fast.shift : 1;
      const shifted = fast.shift >= 0 ? rawValue * 2 ** fast.shift : rawValue;
      const scaled = fast.multiplier < 0 ? -shifted : shifted;
      if (!Number.isSafeInteger(scaled)) return Number.NaN;
      const numerator = scaled * fast.offsetDenominator + fast.offsetNumerator * right; const denominator = fast.offsetDenominator * right;
      if (Number.isSafeInteger(scaled * fast.offsetDenominator) && Number.isSafeInteger(fast.offsetNumerator * right) && Number.isSafeInteger(numerator) && Number.isSafeInteger(denominator)) return numerator === 0 ? 0 : numerator / denominator;
    } else {
      const product = rawValue * fast.multiplier; const numerator = product + fast.addend;
      if (Number.isSafeInteger(product) && Number.isSafeInteger(numerator)) return numerator === 0 ? 0 : numerator / fast.denominator;
    }
  }
  const raw = typeof rawValue === 'bigint' ? rawValue : BigInt(rawValue);
  if (compiled.binaryShift !== undefined) {
    // Shift RAW, then add Offset. BigInt preserves wide integers; a right shift keeps the bits it moves out as the
    // fraction (RAW / 2^k exactly), so the result is rounded once, at the end.
    const right = compiled.binaryShift < 0n ? 1n << -compiled.binaryShift : 1n;
    const shifted = compiled.binaryShift >= 0n ? raw << compiled.binaryShift : raw;
    const scaled = compiled.multiplier < 0n ? -shifted : shifted;
    if (!Number.isSafeInteger(Number(scaled / right))) return Number.NaN;
    const numerator = scaled * compiled.offsetRatio.denominator + compiled.offsetRatio.numerator * right;
    return rationalToNumber(numerator, compiled.offsetRatio.denominator * right);
  }
  return rationalToNumber(raw * compiled.multiplier + compiled.addend, compiled.denominator);
}

function binaryScaleShift(scale: Rational): bigint | undefined {
  const divisor = gcd(scale.numerator, scale.denominator);
  const numerator = (scale.numerator < 0n ? -scale.numerator : scale.numerator) / divisor; const denominator = scale.denominator / divisor;
  const powerOfTwo = (value: bigint) => value > 0n && (value & (value - 1n)) === 0n;
  if (denominator === 1n && powerOfTwo(numerator)) return BigInt(numerator.toString(2).length - 1);
  if (numerator === 1n && powerOfTwo(denominator)) return -BigInt(denominator.toString(2).length - 1);
  return undefined;
}

function parseRational(text: string): Rational | undefined {
  const source = text.trim(); if (source.length > 512) return undefined;
  const fraction = /^([+-]?\d+)\s*\/\s*([+-]?\d+)$/.exec(source);
  if (fraction) {
    const numerator = BigInt(fraction[1]); const denominator = BigInt(fraction[2]);
    if (denominator === 0n) return undefined;
    return denominator < 0n ? { numerator: -numerator, denominator: -denominator } : { numerator, denominator };
  }
  const decimal = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(source);
  if (!decimal || !`${decimal[2]}${decimal[3] ?? ''}`) return undefined;
  const exponent = Number(decimal[4] ?? 0) - (decimal[3]?.length ?? 0);
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 512) return undefined;
  const numerator = BigInt(`${decimal[1]}${decimal[2] || '0'}${decimal[3] ?? ''}`);
  return exponent >= 0 ? { numerator: numerator * 10n ** BigInt(exponent), denominator: 1n } : { numerator, denominator: 10n ** BigInt(-exponent) };
}

/** Correctly round the rational to binary64, including subnormals, using round-to-nearest/even. */
function rationalToNumber(numerator: bigint, denominator: bigint): number {
  if (numerator === 0n) return 0;
  const negative = numerator < 0n; const magnitude = negative ? -numerator : numerator;
  let exponent = magnitude.toString(2).length - denominator.toString(2).length;
  if (exponent >= 0 ? magnitude < (denominator << BigInt(exponent)) : (magnitude << BigInt(-exponent)) < denominator) exponent--;
  if (exponent > 1023) return negative ? -Infinity : Infinity;
  if (exponent < -1075) return 0;
  const shift = exponent < -1022 ? 1074 : 52 - exponent;
  const scaledNumerator = shift >= 0 ? magnitude << BigInt(shift) : magnitude;
  const scaledDenominator = shift >= 0 ? denominator : denominator << BigInt(-shift);
  let quotient = scaledNumerator / scaledDenominator;
  const remainder = scaledNumerator % scaledDenominator;
  if (remainder * 2n > scaledDenominator || (remainder * 2n === scaledDenominator && (quotient & 1n) !== 0n)) quotient++;
  if (quotient === 0n) return 0;
  const value = Number(quotient) * 2 ** -shift;
  return negative ? -value : value;
}

function gcd(a: bigint, b: bigint): bigint {
  let left = a < 0n ? -a : a; let right = b < 0n ? -b : b;
  while (right !== 0n) [left, right] = [right, left % right];
  return left || 1n;
}
