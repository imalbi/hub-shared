/** Reuses a value per key until the database changes: `list()` read and mapped every posting on each call. */
export function createDbMemo<T>(client: { prepare(sql: string): { get(): unknown } }) {
  const values = new Map<string, T>();
  let version = '';
  return (key: string, compute: () => T): T => {
    // total_changes() sees this connection's writes, data_version sees other connections' writes.
    const current = JSON.stringify([
      client.prepare('SELECT total_changes() AS n').get(),
      client.prepare('PRAGMA data_version').get(),
    ]);
    if (current !== version) {
      version = current;
      values.clear();
    }
    const hit = values.get(key);
    if (hit !== undefined) return hit;
    const value = compute();
    values.set(key, value);
    return value;
  };
}
