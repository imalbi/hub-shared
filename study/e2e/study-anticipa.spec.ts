import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from '../../../apps/e2e/tests/fixtures.ts';
import { RUN_TMP, fakeStoragePath } from '../../../apps/e2e/tests/hosts.ts';

test('Anticipa scopes to the selected subject when two subjects share today', async ({ page, pc }) => {
  const inbox = join(RUN_TMP, 'study', 'in-arrivo');
  await mkdir(inbox, { recursive: true });
  const base = JSON.parse(await readFile(new URL('../fixtures/example.json', import.meta.url), 'utf8'));

  const makePlan = (
    id: string,
    title: string,
    subjectId: string,
    subjectName: string,
    days: { id: string; title: string; steps: { id: string; text: string; minutes: number }[] }[],
  ) => ({
    ...base,
    id,
    title,
    phases: [],
    subjects: [{ id: subjectId, name: subjectName }],
    threads: [{ id: `${subjectId}-t`, subject: subjectId, title: subjectName }],
    days: days.map((day, idx) => ({
      ...base.days[0],
      id: `D${idx + 1}`,
      subject: subjectId,
      phase: undefined,
      minutes: undefined,
      threads: [`${subjectId}-t`],
      title: day.title,
      blocks: [{ id: day.id, title: day.title, steps: day.steps }],
    })),
  });

  const finderPlan = makePlan('anticipa-finder', 'Finder', 'a', 'Finder', [
    {
      id: 'b1',
      title: 'Finder blocco 1',
      steps: [
        { id: 'f1a', text: 'Finder passo 1a', minutes: 30 },
        { id: 'f1b', text: 'Finder passo 1b', minutes: 30 },
      ],
    },
    { id: 'b2', title: 'Finder blocco 2', steps: [{ id: 'f2', text: 'Finder passo 2', minutes: 60 }] },
    { id: 'b3', title: 'Finder blocco 3', steps: [{ id: 'f3', text: 'Finder passo 3', minutes: 60 }] },
  ]);
  const chimicaPlan = makePlan('anticipa-chimica', 'Chimica', 'b', 'Chimica', [
    { id: 'b1', title: 'Chimica blocco 1', steps: [{ id: 'c1', text: 'Chimica passo 1', minutes: 60 }] },
    { id: 'b2', title: 'Chimica blocco 2', steps: [{ id: 'c2', text: 'Chimica passo 2', minutes: 60 }] },
    { id: 'b3', title: 'Chimica blocco 3', steps: [{ id: 'c3', text: 'Chimica passo 3', minutes: 60 }] },
  ]);

  const finderFile = join(inbox, 'anticipa-finder.json');
  const chimicaFile = join(inbox, 'anticipa-chimica.json');
  await writeFile(finderFile, JSON.stringify(finderPlan));
  await writeFile(chimicaFile, JSON.stringify(chimicaPlan));

  const db = new DatabaseSync(fakeStoragePath('modules', 'study.db'));
  const prevActive = db.prepare('SELECT id FROM plans WHERE active = 1').all();
  const prevPreferences = db.prepare("SELECT weekly_hours, mix FROM preferences WHERE plan_id = '*'").get();
  const prevGlobal = db.prepare("SELECT kind, id, value FROM progress WHERE plan_id = '*'").all();
  db.prepare('UPDATE plans SET active = 0').run();
  db.prepare("DELETE FROM progress WHERE plan_id IN ('anticipa-finder', 'anticipa-chimica', '*')").run();

  try {
    expect((await pc.post('/trpc/study.activate', { data: { name: 'anticipa-finder.json' } })).ok()).toBe(true);
    expect((await pc.post('/trpc/study.activate', { data: { name: 'anticipa-chimica.json' } })).ok()).toBe(true);
    // 7 days/week, 17.5 h/week -> 150 min/day -> today gets Chimica 1 + Finder 1, tomorrow starts with Chimica 2 before Finder 2.
    expect(
      (
        await pc.post('/trpc/study.setAvailability', { data: { weekdays: [0, 1, 2, 3, 4, 5, 6], maxSubjects: 2 } })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await pc.post('/trpc/study.setMix', {
          data: { hours: 17.5, mix: { 'anticipa-finder:a': 40, 'anticipa-chimica:b': 60 } },
        })
      ).ok(),
    ).toBe(true);

    const placement = (await (await pc.get('/trpc/study.placement')).json()).result.data;
    expect(placement.days[0].date).toBe(placement.today);
    expect(placement.days[0].blocks.map((block: { title: string }) => block.title)).toEqual([
      'Chimica blocco 1',
      'Finder blocco 1',
    ]);
    expect(placement.days[1].blocks.map((block: { title: string }) => block.title)).toEqual([
      'Chimica blocco 2',
      'Finder blocco 2',
    ]);

    await page.goto('/desk/studio');
    await page.getByRole('button', { name: 'Finder blocco 1', exact: true }).click();
    await expect(page.getByRole('checkbox', { name: 'Finder passo 1a' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Anticipa / })).toHaveCount(0);

    // Completing only one of Finder's two steps today must not offer Anticipa yet.
    const firstSaved = page.waitForResponse((response) => response.url().includes('study.setStep') && response.ok());
    await page.getByRole('checkbox', { name: 'Finder passo 1a' }).check();
    await firstSaved;
    await expect(page.getByRole('checkbox', { name: 'Finder passo 1a' })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: 'Finder passo 1b' })).not.toBeChecked();
    await expect(page.getByRole('button', { name: /^Anticipa / })).toHaveCount(0);

    // Completing Finder's last step today offers the next open Finder block, never Chimica, even while Chimica is open today.
    const secondSaved = page.waitForResponse((response) => response.url().includes('study.setStep') && response.ok());
    await page.getByRole('checkbox', { name: 'Finder passo 1b' }).check();
    await secondSaved;
    const advanceFinder = page.getByRole('button', { name: 'Anticipa Finder blocco 2', exact: true });
    await expect(advanceFinder).toBeVisible();
    await expect(page.getByRole('button', { name: /Anticipa Chimica/ })).toHaveCount(0);

    // Switching to Chimica (still open today) hides Anticipa.
    await page.getByRole('button', { name: 'Chimica blocco 1', exact: true }).click();
    await expect(page.getByRole('checkbox', { name: 'Chimica passo 1' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Anticipa / })).toHaveCount(0);

    // Switching back to Finder and clicking Anticipa opens the next Finder block.
    await page.getByRole('button', { name: 'Finder blocco 1', exact: true }).click();
    await expect(advanceFinder).toBeVisible();
    await advanceFinder.click();
    await expect(page.getByRole('checkbox', { name: 'Finder passo 2' })).toBeVisible();
  } finally {
    db.prepare("DELETE FROM progress WHERE plan_id IN ('anticipa-finder', 'anticipa-chimica', '*')").run();
    db.prepare("DELETE FROM preferences WHERE plan_id = '*'").run();
    if (prevPreferences) {
      db.prepare("INSERT INTO preferences (plan_id, weekly_hours, mix) VALUES ('*', ?, ?)").run(
        prevPreferences.weekly_hours,
        prevPreferences.mix,
      );
    }
    const restoreGlobal = db.prepare("INSERT INTO progress (plan_id, kind, id, value) VALUES ('*', ?, ?, ?)");
    for (const row of prevGlobal) restoreGlobal.run(row.kind, row.id, row.value);
    db.prepare("DELETE FROM days WHERE plan_id IN ('anticipa-finder', 'anticipa-chimica')").run();
    db.prepare("DELETE FROM plans WHERE id IN ('anticipa-finder', 'anticipa-chimica')").run();
    const restorePlan = db.prepare('UPDATE plans SET active = 1 WHERE id = ?');
    for (const row of prevActive) if (typeof row.id === 'string') restorePlan.run(row.id);
    db.close();
    await rm(finderFile, { force: true });
    await rm(chimicaFile, { force: true });
  }
});
