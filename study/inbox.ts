import { watch } from 'node:fs';
import { lstat, mkdir, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from '../../apps/server/src/core/module.ts';
import { planSchema } from './plan.ts';

type Issue = { file: string; path: string; message: string };

class InvalidPlan extends Error {
  readonly issues: Issue[];
  constructor(issues: Issue[]) {
    super('Invalid plan');
    this.issues = issues;
  }
}

async function readJson(path: string): Promise<unknown> {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > 32 * 1024 * 1024) throw new Error('Invalid plan file');
  return JSON.parse(await readFile(path, 'utf8'));
}

async function readChunk(path: string, name: string): Promise<unknown> {
  try {
    return await readJson(join(path, name));
  } catch {
    throw new InvalidPlan([{ file: name, path: '', message: 'Unable to read plan file' }]);
  }
}

export async function readPlan(path: string) {
  const stat = await lstat(path);
  if (stat.isFile()) {
    const result = planSchema.safeParse(await readJson(path));
    if (!result.success)
      throw new InvalidPlan(
        result.error.issues.map((issue) => ({ file: '', path: issue.path.join('.'), message: issue.message })),
      );
    return result.data;
  }
  if (!stat.isDirectory()) throw new Error('Invalid plan');
  const header = z.record(z.string(), z.unknown()).safeParse(await readChunk(path, 'plan.json'));
  if (!header.success) throw new InvalidPlan([{ file: 'plan.json', path: '', message: 'Expected a plan object' }]);
  const names = (await readdir(path)).filter((name) => /^days-.*\.json$/.test(name)).toSorted();
  const days = [];
  const chunks: { name: string; start: number; end: number }[] = [];
  for (const name of names) {
    const start = days.length;
    const parsed = z.array(z.unknown()).safeParse(await readChunk(path, name));
    if (!parsed.success) throw new InvalidPlan([{ file: name, path: '', message: 'Expected an array of days' }]);
    days.push(...parsed.data);
    chunks.push({ name, start, end: days.length });
  }
  const result = planSchema.safeParse({ ...header.data, days });
  if (!result.success) {
    throw new InvalidPlan(
      result.error.issues.map((issue) => {
        const [part, index, ...rest] = issue.path;
        const chunk =
          part === 'days' && typeof index === 'number'
            ? chunks.find((entry) => index >= entry.start && index < entry.end)
            : undefined;
        return {
          file: chunk?.name ?? 'plan.json',
          path: chunk && typeof index === 'number' ? [index - chunk.start, ...rest].join('.') : issue.path.join('.'),
          message: issue.message,
        };
      }),
    );
  }
  return result.data;
}

export async function listInbox(path: string) {
  const names = await readdir(path, { withFileTypes: true });
  return Promise.all(
    names
      .filter((entry) => entry.isDirectory() || (entry.isFile() && entry.name.endsWith('.json')))
      .map(async (entry) => {
        try {
          const plan = await readPlan(join(path, entry.name));
          return {
            name: entry.name,
            valid: true,
            id: plan.id,
            title: plan.title,
            version: plan.version,
            days: plan.days.length,
            preview: plan.days.slice(0, 4).map((day) => day.title),
            issues: [],
            remainingIssues: 0,
          };
        } catch (error) {
          const issues =
            error instanceof InvalidPlan ? error.issues : [{ file: '', path: '', message: 'Unable to read plan' }];
          return {
            name: entry.name,
            valid: false,
            id: null,
            title: null,
            version: null,
            days: 0,
            preview: [],
            issues: issues.slice(0, 50),
            remainingIssues: Math.max(0, issues.length - 50),
          };
        }
      }),
  );
}

type InboxState = {
  available: boolean;
  lastSuccess: string | null;
  error: 'disabled' | 'directory' | 'watcher' | null;
  entries: Awaited<ReturnType<typeof listInbox>>;
};
type InboxWatcher = { on(event: 'error', listener: () => void): unknown; close(): void };

export function createInbox(
  root: string,
  changed: () => void,
  deps: {
    list?: typeof listInbox;
    watch?: (path: string, listener: () => void) => InboxWatcher;
    now?: () => number;
  } = {},
) {
  const now = deps.now ?? Date.now;
  const startWatch = deps.watch ?? ((path, listener) => watch(path, { recursive: true }, listener));
  const list = deps.list ?? listInbox;
  let snapshot: InboxState = {
    available: false,
    lastSuccess: null,
    error: root ? 'directory' : 'disabled',
    entries: [],
  };
  let watcher: InboxWatcher | undefined;
  let closed = false;
  let retryAt = 0;
  let revision = 0;
  let pending = Promise.resolve(snapshot);
  function disconnect() {
    revision++;
    watcher?.close();
    watcher = undefined;
  }
  function failed(error: 'directory' | 'watcher') {
    disconnect();
    retryAt = now() + 5000;
    snapshot = { ...snapshot, available: false, error };
  }
  async function refresh(reconnect: boolean) {
    if (closed || !root) return snapshot;
    if (reconnect) {
      disconnect();
      retryAt = 0;
    }
    if (!watcher && now() < retryAt) return snapshot;
    const path = join(root, 'in-arrivo');
    try {
      if (!(await lstat(root)).isDirectory()) throw new Error('Invalid directory');
      if (!watcher) await mkdir(path, { recursive: true });
      const readingRevision = revision;
      const entries = await list(path);
      if (revision !== readingRevision) return snapshot;
      if (closed) return snapshot;
      snapshot = { ...snapshot, entries, lastSuccess: new Date(now()).toISOString() };
    } catch {
      failed('directory');
      return snapshot;
    }
    if (!watcher) {
      try {
        watcher = startWatch(path, changed);
        const connected = watcher;
        watcher.on('error', () => {
          if (!closed && watcher === connected) {
            failed('watcher');
            changed();
          }
        });
      } catch {
        failed('watcher');
        return snapshot;
      }
    }
    snapshot = { ...snapshot, available: true, error: null };
    return snapshot;
  }
  function read(reconnect = false) {
    pending = pending.then(() => refresh(reconnect));
    return pending;
  }
  return {
    read,
    async close() {
      closed = true;
      disconnect();
      await pending;
    },
  };
}
