import type { Page } from '../../../apps/e2e/tests/fixtures.ts';
import { extractExperience } from '../format.ts';
import { extractSalary } from '../salary.ts';
import { selectPostings, type SelectState } from '../select.ts';
import type { JobRow, RuleRow } from '../server.ts';

const FAKED = new Set(['lavoro.page', 'lavoro.counts', 'lavoro.pageKeys', 'lavoro.detail', 'lavoro.applications']);

type Input = Partial<SelectState> & { offset?: number; limit?: number; group?: string; key?: string };

function withoutHtml(row: JobRow) {
  const { descriptionHtml, ...rest } = row;
  const body = descriptionHtml ?? row.description;
  return { ...rest, salary: extractSalary(body), experience: extractExperience(body) };
}

/**
 * Stands in for the server's Ricerca reads with a list the spec builds: the same `selectPostings` the server runs
 * answers `page`, `counts`, `pageKeys`, `detail` and `applications` over `source()`, so a fixture shows up exactly
 * as a stored row would. Anything else, and every write, still reaches the real server.
 */
export async function fakePostings(
  page: Page,
  source: () => Promise<readonly JobRow[]>,
  rules: readonly RuleRow[] = [],
) {
  await page.route('**/trpc/*', async (route) => {
    const url = new URL(route.request().url());
    const paths = decodeURIComponent(url.pathname).replace('/trpc/', '').split(',');
    if (!paths.some((path) => FAKED.has(path))) return route.fallback();
    const response = await route.fetch();
    const body = await response.json();
    const replies = Array.isArray(body) ? body : [body];
    const inputs = JSON.parse(url.searchParams.get('input') ?? '{}');
    const rows = await source();
    for (const [index, path] of paths.entries()) {
      if (!FAKED.has(path)) continue;
      const input: Input = (Array.isArray(body) ? inputs[index] : inputs) ?? {};
      const state: SelectState = {
        segment: 'review',
        globe: false,
        q: '',
        filters: {},
        sort: 'opinion',
        openGroups: [],
        ...input,
      };
      const selection = selectPostings(rows, rules, state, Date.now());
      let data: unknown;
      if (path === 'lavoro.page') {
        const offset = input.offset ?? 0;
        const items = selection.visible.slice(offset, offset + (input.limit ?? 50));
        data = {
          rows: items.map(withoutHtml),
          total: selection.visible.length,
          matching: selection.sorted.length,
          nextOffset: offset + items.length < selection.visible.length ? offset + items.length : null,
          filterCounts: selection.filterCounts,
          groupTotals: selection.groups
            ? Object.fromEntries(selection.groups.map((group) => [group.id, group.jobs.length]))
            : null,
        };
      } else if (path === 'lavoro.counts') {
        data = { segments: selection.segmentCounts, pareriMissing: selection.pareriMissing, total: rows.length, rules };
      } else if (path === 'lavoro.pageKeys') {
        const group = selection.groups?.find((candidate) => candidate.id === input.group);
        data = { keys: (input.group ? (group?.jobs ?? []) : selection.sorted).map((row) => row.key) };
      } else if (path === 'lavoro.detail') {
        const row = rows.find((candidate) => candidate.key === input.key);
        if (!row) continue;
        data = { description: row.description, descriptionHtml: row.descriptionHtml, job: withoutHtml(row) };
      } else {
        data = { jobs: rows.filter((row) => row.application !== null).map(withoutHtml) };
      }
      replies[index] = { result: { data } };
    }
    await route.fulfill({ response, json: Array.isArray(body) ? replies : replies[0] });
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isJobRows(value: unknown): value is JobRow[] {
  return Array.isArray(value);
}

/** Every stored row, as the owner's PC reads it: the base a fixture is built from. */
export async function listRows(pc: { get(url: string): Promise<{ json(): Promise<unknown> }> }): Promise<JobRow[]> {
  const body = await (await pc.get('/trpc/lavoro.list')).json();
  const jobs = isRecord(body) && isRecord(body.result) && isRecord(body.result.data) ? body.result.data.jobs : null;
  if (!isJobRows(jobs)) throw new Error('lavoro.list returned no jobs');
  return jobs;
}
