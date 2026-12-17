import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from '../../../apps/e2e/tests/fixtures.ts';
import { RUN_TMP, fakeStoragePath } from '../../../apps/e2e/tests/hosts.ts';

const PLAN = 'step-e2e';
const TAG = (n: number) => `study/${PLAN}/D${n}/b${n}/s${n}`;

type Pc = Parameters<Parameters<typeof test>[2]>[0]['pc'];

/** A one-subject plan of ten one-step days, active alone with weekly hours set; everything is put back afterwards. */
async function withPlan(pc: Pc, run: (db: DatabaseSync, core: DatabaseSync) => Promise<void>) {
  const inbox = join(RUN_TMP, 'study', 'in-arrivo');
  await mkdir(inbox, { recursive: true });
  const base = JSON.parse(await readFile(new URL('../fixtures/example.json', import.meta.url), 'utf8'));
  const plan = {
    ...base,
    id: PLAN,
    title: 'Avvia',
    phases: [],
    subjects: [{ id: 'r', name: 'Ritmo' }],
    threads: [{ id: 'r-t', subject: 'r', title: 'Ritmo' }],
    days: Array.from({ length: 10 }, (_, idx) => ({
      ...base.days[0],
      id: `D${idx + 1}`,
      subject: 'r',
      phase: undefined,
      minutes: undefined,
      threads: ['r-t'],
      title: `Avvia blocco ${idx + 1}`,
      blocks: [
        {
          id: `b${idx + 1}`,
          title: `Avvia blocco ${idx + 1}`,
          steps: [{ id: `s${idx + 1}`, text: `Passo ${idx + 1}`, minutes: 30 }],
        },
      ],
    })),
  };
  const file = join(inbox, `${PLAN}.json`);
  await writeFile(file, JSON.stringify(plan));
  const db = new DatabaseSync(fakeStoragePath('modules', 'study.db'));
  const core = new DatabaseSync(fakeStoragePath('hub-e2e.db'));
  const prevActive = db.prepare('SELECT id FROM plans WHERE active = 1').all();
  const prevPreferences = db.prepare("SELECT weekly_hours, mix FROM preferences WHERE plan_id = '*'").get();
  const prevGlobal = db.prepare("SELECT kind, id, value FROM progress WHERE plan_id = '*'").all();
  db.prepare('UPDATE plans SET active = 0').run();
  db.prepare("DELETE FROM progress WHERE plan_id IN (?, '*')").run(PLAN);
  try {
    expect((await pc.post('/trpc/study.activate', { data: { name: `${PLAN}.json` } })).ok()).toBe(true);
    expect(
      (
        await pc.post('/trpc/study.setAvailability', { data: { weekdays: [0, 1, 2, 3, 4, 5, 6], maxSubjects: 1 } })
      ).ok(),
    ).toBe(true);
    expect((await pc.post('/trpc/study.setMix', { data: { hours: 10, mix: { [`${PLAN}:r`]: 100 } } })).ok()).toBe(true);
    await run(db, core);
  } finally {
    const state = (await (await pc.get('/trpc/pomodoro.state')).json()).result.data;
    if (state.phase !== 'idle') await pc.post('/trpc/pomodoro.stop', { data: {} });
    core.prepare('DELETE FROM pomodoro_sessions WHERE tag LIKE ?').run(`study/${PLAN}/%`);
    core.close();
    db.prepare("DELETE FROM progress WHERE plan_id IN (?, '*')").run(PLAN);
    db.prepare("DELETE FROM preferences WHERE plan_id = '*'").run();
    if (prevPreferences) {
      db.prepare("INSERT INTO preferences (plan_id, weekly_hours, mix) VALUES ('*', ?, ?)").run(
        prevPreferences.weekly_hours,
        prevPreferences.mix,
      );
    }
    const restoreGlobal = db.prepare("INSERT INTO progress (plan_id, kind, id, value) VALUES ('*', ?, ?, ?)");
    for (const row of prevGlobal) restoreGlobal.run(row.kind, row.id, row.value);
    db.prepare('DELETE FROM days WHERE plan_id = ?').run(PLAN);
    db.prepare('DELETE FROM plans WHERE id = ?').run(PLAN);
    const restorePlan = db.prepare('UPDATE plans SET active = 1 WHERE id = ?');
    for (const row of prevActive) if (typeof row.id === 'string') restorePlan.run(row.id);
    db.close();
    await rm(file, { force: true });
  }
}

test('Avvia on a step starts the Pomodoro with a five-segment tag, then waits while it runs', async ({ page, pc }) => {
  test.setTimeout(90000);
  await withPlan(pc, async () => {
    await page.goto('/desk/studio');
    const start = page.getByRole('button', { name: /^Avvia un Pomodoro su: Passo \d+$/ }).first();
    await expect(start).toBeEnabled();
    const name = (await start.getAttribute('aria-label')) ?? '';
    const request = page.waitForRequest((req) => req.url().includes('/trpc/pomodoro.startTagged'));
    await start.click();
    const payload: unknown = (await request).postDataJSON();
    const entry = typeof payload === 'object' && payload !== null && '0' in payload ? payload['0'] : payload;
    const step = name.replace(/^.*Passo /, '');
    expect(entry).toEqual({ tag: TAG(Number(step)) });
    await expect(page.getByRole('button', { name })).toBeDisabled();
    // A ticked step offers no start.
    await page.getByRole('checkbox', { name: `Passo ${step}` }).click();
    await expect(page.getByRole('button', { name })).toHaveCount(0);
  });
});

test('Durata dei passi: five measured steps give a factor that applies only on press and can be removed', async ({
  page,
  pc,
}) => {
  test.setTimeout(90000);
  await withPlan(pc, async (db, core) => {
    const today: string = (await (await pc.get('/trpc/study.placement')).json()).result.data.today;
    const tick = db.prepare("INSERT OR REPLACE INTO progress (plan_id, kind, id, value) VALUES (?, 'stepAt', ?, ?)");
    const done = db.prepare("INSERT OR REPLACE INTO progress (plan_id, kind, id, value) VALUES (?, 'step', ?, 'done')");
    const session = core.prepare(
      "INSERT INTO pomodoro_sessions (kind, started_at, ended_at, completed, tag, duration_ms) VALUES ('focus', ?, ?, 1, ?, ?)",
    );
    const measure = (n: number) => {
      tick.run(PLAN, `s${n}`, `${today}T12:00:00`);
      done.run(PLAN, `s${n}`);
      // 45 focus minutes against a 30 minute estimate: a ratio of 1.5.
      session.run(Date.now() - 3_600_000, Date.now() - 900_000, TAG(n), 45 * 60_000);
    };
    [1, 2, 3, 4].forEach(measure);
    const read = async () => (await (await pc.get('/trpc/study.placement')).json()).result.data;
    const openMinutes = async () =>
      (await read()).blocks.reduce((sum: number, block: { minutes: number }) => sum + block.minutes, 0);

    await page.goto('/desk/studio?tab=piano');
    const card = page.getByRole('region', { name: 'Durata dei passi', exact: true });
    await expect(card.getByText('Ancora pochi passi misurati')).toBeVisible();
    await expect(card.getByRole('button', { name: 'Applica alle stime dei passi aperti' })).toHaveCount(0);

    measure(5);
    const before = await openMinutes();
    expect((await read()).factors).toEqual([
      { plan: PLAN, subject: 'r', title: 'Ritmo', count: 5, factor: 1.5, applied: null },
    ]);
    await page.reload();
    await expect(
      card.getByText('I passi di Ritmo durano in media 1,5 volte la stima, su 5 passi misurati.'),
    ).toBeVisible();
    // Nothing changed by itself.
    expect(await openMinutes()).toBe(before);

    await card.getByRole('button', { name: 'Applica alle stime dei passi aperti' }).click();
    await expect(card.getByText('Stime dei passi aperti moltiplicate per 1,5.')).toBeVisible();
    expect(await openMinutes()).toBe(Math.round(before * 1.5));

    await card.getByRole('button', { name: 'Togli' }).click();
    await expect(card.getByText('Stime dei passi aperti moltiplicate per 1,5.')).toHaveCount(0);
    expect(await openMinutes()).toBe(before);
  });
});
