/**
 * Places of the bytes that differ from the frame before; bytes that frame did not have count as changed. Undefined when
 * none differ or there is no frame before.
 */
export function changedBytes(data: Uint8Array, previous: Uint8Array | undefined): number[] | undefined {
  if (!previous) return undefined;
  let changed: number[] | undefined;
  for (let index = 0; index < data.length; index++) if (index >= previous.length || data[index] !== previous[index]) (changed ??= []).push(index);
  return changed;
}
