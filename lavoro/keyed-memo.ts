/**
 * Reuses a per-key result while every field is identical (`===`). `list()` recomputed the Parere input
 * (salary regexes, HTML parse, hash) for every row on each call, which blocked the always-on phone for seconds.
 */
export function createKeyedMemo<T>() {
  const cache = new Map<string, { fields: readonly unknown[]; value: T }>();
  return (key: string, fields: readonly unknown[], compute: () => T): T => {
    const hit = cache.get(key);
    if (hit && hit.fields.length === fields.length && hit.fields.every((field, i) => field === fields[i])) {
      return hit.value;
    }
    const value = compute();
    cache.set(key, { fields, value });
    return value;
  };
}
