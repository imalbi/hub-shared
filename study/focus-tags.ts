// Focus tags nest: `study/<plan>/<day>/<block>` carries the block and `.../<block>/<step>` the steps.
// A tag that only shares a prefix (A10 against A1) must never count.
export function blockMinutes(minutes: Record<string, number>, blockTag: string) {
  let total = minutes[blockTag] ?? 0;
  for (const tag of Object.keys(minutes)) {
    if (tag.startsWith(`${blockTag}/`)) total += minutes[tag] ?? 0;
  }
  return total;
}

export function stepMinutes(minutes: Record<string, number>, stepTag: string) {
  return minutes[stepTag] ?? 0;
}
