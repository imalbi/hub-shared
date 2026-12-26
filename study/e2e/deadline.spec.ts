import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pickDay } from '../../../apps/e2e/tests/day-field.ts';
import { expect, test } from '../../../apps/e2e/tests/fixtures.ts';
import { fakeStoragePath } from '../../../apps/e2e/tests/hosts.ts';

function shiftIso(iso: string, days: number) {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

test('deadline flows: unreachable alternatives, explicit apply, Oggi line, past, partial and incomplete', async ({
  page,
  pc,
}) => {
  test.setTimeout(90000);
  const inbox = fakeStoragePath('study', 'in-arrivo');
  await mkdir(inbox, { recursive: true });
  const base = JSON.parse(await readFile(new URL('../fixtures/example.json', import.meta.url), 'utf8'));

  const makePlan = (id: string, title: string, subjectId: string, subjectName: string, blocks: number) => ({
    ...base,
    id,
    title,
    phases: [],
    subjects: [{ id: subjectId, name: subjectName }],
    threads: [{ id: `${subjectId}-t`, subject: subjectId, title: subjectName }],
    days: Array.from({ length: blocks }, (_, idx) => ({
      ...base.days[0],
      id: `D${idx + 1}`,
      subject: subjectId,
      phase: undefined,
      minutes: undefined,
      threads: [`${subjectId}-t`],
      title: `${subjectName} blocco ${idx + 1}`,
      blocks: [
        {
          id: `b${idx + 1}`,
          title: `${subjectName} blocco ${idx + 1}`,
          steps: [{ id: `s${idx + 1}`, text: `Passo ${idx + 1}`, minutes: 60 }],
        },
      ],
    })),
  });

  const planA = makePlan('deadline-a', 'Finder', 'a', 'Finder', 4);
  const planB = makePlan('deadline-b', 'Chimica', 'b', 'Chimica', 4);
  const fileA = join(inbox, 'deadline-a.json');
  const fileB = join(inbox, 'deadline-b.json');
  await writeFile(fileA, JSON.stringify(planA));
  await writeFile(fileB, JSON.stringify(planB));

  const db = new DatabaseSync(fakeStoragePath('modules', 'study.db'));
  const prevActive = db.prepare('SELECT id FROM plans WHERE active = 1').all();
  const prevPreferences = db.prepare("SELECT weekly_hours, mix FROM preferences WHERE plan_id = '*'").get();
  const prevGlobal = db.prepare("SELECT kind, id, value FROM progress WHERE plan_id = '*'").all();
  db.prepare('UPDATE plans SET active = 0').run();
  db.prepare("DELETE FROM progress WHERE plan_id IN ('deadline-a', 'deadline-b', '*')").run();

  try {
    expect((await pc.post('/trpc/study.activate', { data: { name: 'deadline-a.json' } })).ok()).toBe(true);
    expect((await pc.post('/trpc/study.activate', { data: { name: 'deadline-b.json' } })).ok()).toBe(true);
    // 7 days/week, 21 h/week -> 3 h/day, 50/50 mix -> 1.5 h/day each -> 4 blocks of 60 min (+breaks) take 4 days.
    expect(
      (
        await pc.post('/trpc/study.setAvailability', { data: { weekdays: [0, 1, 2, 3, 4, 5, 6], maxSubjects: 2 } })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await pc.post('/trpc/study.setMix', {
          data: { hours: 21, mix: { 'deadline-a:a': 50, 'deadline-b:b': 50 } },
        })
      ).ok(),
    ).toBe(true);

    const initialPlacement = (await (await pc.get('/trpc/study.placement')).json()).result.data;
    const today: string = initialPlacement.today;
    const tightDeadline = shiftIso(today, 2); // 3 days available -> 3 blocks done at 50/50, 1 block gap; mix or hours can close it.

    await page.goto('/desk/studio?tab=piano');
    await page.getByRole('button', { name: 'Finder', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Aggiungi scadenza' })).toBeVisible();

    await page.getByRole('button', { name: 'Aggiungi scadenza' }).click();
    const desk = page.viewportSize() ?? { width: 1920, height: 1080 };
    for (const viewport of [
      { width: 375, height: 812 },
      { width: 3840, height: 2160 },
    ]) {
      await page.setViewportSize(viewport);
      const trigger = page.getByRole('button', { name: 'Scadenza · Finder: ' });
      await trigger.click();
      await expect(
        page.getByRole('textbox', { name: 'Oppure scrivi un giorno' }).locator('xpath=../..'),
      ).toBeInViewport({
        ratio: 0.99,
      });
      const dir = process.env.HUB_E2E_SHOTS;
      if (dir) await page.screenshot({ path: `${dir}/deadline-${viewport.width}.png` });
      await trigger.click();
    }
    await page.setViewportSize(desk);
    const editor = page.locator('form');
    const dateField = editor.getByRole('button', { name: 'Scadenza · Finder: ' });
    await expect(editor.getByRole('button', { name: 'Salva', exact: true })).toBeDisabled();
    await dateField.click();
    await editor.getByRole('textbox', { name: 'Oppure scrivi un giorno' }).press('Escape');
    await expect(dateField).toHaveAttribute('aria-expanded', 'false');
    await pickDay(editor, 'Scadenza · Finder', tightDeadline);
    await page.getByRole('button', { name: 'Salva', exact: true }).click();

    const card = page.getByRole('region', { name: 'Stato scadenza' });
    await expect(card).toBeVisible();
    await expect(card.getByText(/Non raggiungibile: mancano/)).toBeVisible();
    await expect(card.getByText(/Ore a settimana: 21 h →/)).toBeVisible();
    await expect(card.getByText(/Mix: Finder 50% →/)).toBeVisible();
    await expect(card.getByText(/Sposta la scadenza al/)).toBeVisible();
    await expect(card.getByText('Più giorni a parità di ore non aggiunge tempo.')).toBeVisible();

    // Setting a deadline never mutates weekly hours or mix on its own.
    const afterSet = (await (await pc.get('/trpc/study.placement')).json()).result.data;
    expect(afterSet.settings.hours).toBe(21);
    expect(afterSet.settings.mix['deadline-a:a']).toBe(50);

    // Oggi shows the hairline-separated deadline line inside Fine stimata.
    await page.getByRole('tab', { name: 'Oggi', exact: true }).click();
    const forecastCard = page.getByRole('region', { name: 'Fine stimata' });
    await expect(forecastCard.getByText(/Finder: non raggiungibile entro il/)).toBeVisible();

    // Back in Piano, applying the mix alternative updates the mix and makes Finder reachable.
    await page.getByRole('tab', { name: 'Piano', exact: true }).click();
    await page.getByRole('button', { name: 'Finder', exact: true }).click();
    await page.getByRole('button', { name: /^Applica: Mix Finder/ }).click();
    await expect(
      page.getByRole('region', { name: 'Stato scadenza' }).getByRole('heading', { name: /Raggiungibile/ }),
    ).toBeVisible();

    // Restore 50/50 mix and apply the hours alternative.
    expect(
      (
        await pc.post('/trpc/study.setMix', {
          data: { hours: 21, mix: { 'deadline-a:a': 50, 'deadline-b:b': 50 } },
        })
      ).ok(),
    ).toBe(true);
    await page.reload();
    await page.getByRole('button', { name: 'Finder', exact: true }).click();
    await page.getByRole('button', { name: /^Applica: Ore a settimana/ }).click();
    await expect(
      page.getByRole('region', { name: 'Stato scadenza' }).getByRole('heading', { name: /Raggiungibile/ }),
    ).toBeVisible();
    const afterHours = (await (await pc.get('/trpc/study.placement')).json()).result.data;
    expect(afterHours.settings.hours).toBeGreaterThan(21);

    // Reset hours to 21 and apply the move-deadline alternative.
    expect(
      (
        await pc.post('/trpc/study.setMix', {
          data: { hours: 21, mix: { 'deadline-a:a': 50, 'deadline-b:b': 50 } },
        })
      ).ok(),
    ).toBe(true);
    await page.reload();
    await page.getByRole('button', { name: 'Finder', exact: true }).click();
    await page.getByRole('button', { name: /^Applica: Sposta la scadenza/ }).click();
    await expect(
      page.getByRole('region', { name: 'Stato scadenza' }).getByRole('heading', { name: /Raggiungibile/ }),
    ).toBeVisible();

    // Past deadline state: Sposta opens editor, Rimuovi clears deadline.
    expect(
      (await pc.post('/trpc/study.setDeadline', { data: { plan: 'deadline-a', date: shiftIso(today, -2) } })).ok(),
    ).toBe(true);
    await page.reload();
    await page.getByRole('button', { name: 'Finder', exact: true }).click();
    const pastCard = page.getByRole('region', { name: 'Stato scadenza' });
    await expect(pastCard.getByRole('heading', { name: 'Scadenza passata' })).toBeVisible();
    await pastCard.getByRole('button', { name: 'Sposta la scadenza di Finder' }).click();
    await expect(page.getByRole('button', { name: 'Scadenza · Finder: ' })).toBeVisible();
    await pastCard.getByRole('button', { name: 'Rimuovi la scadenza di Finder' }).click();
    await expect(page.getByRole('button', { name: 'Aggiungi scadenza' })).toBeVisible();

    // Partial estimate state blocks reachable.
    const d1Row = db.prepare("SELECT data FROM days WHERE plan_id = 'deadline-a' AND id = 'D1'").get();
    if (typeof d1Row?.data !== 'string') throw new Error('Missing D1');
    const d1Parsed = JSON.parse(d1Row.data);
    d1Parsed.blocks[0].steps.push({ id: 's-missing', text: 'Passo senza stima' });
    db.prepare("UPDATE days SET data = ? WHERE plan_id = 'deadline-a' AND id = 'D1'").run(JSON.stringify(d1Parsed));
    expect(
      (await pc.post('/trpc/study.setDeadline', { data: { plan: 'deadline-a', date: shiftIso(today, 20) } })).ok(),
    ).toBe(true);
    await page.reload();
    await page.getByRole('button', { name: 'Finder', exact: true }).click();
    const partialCard = page.getByRole('region', { name: 'Stato scadenza' });
    await expect(partialCard.getByText('Non posso dire se è raggiungibile: 1 passo senza stima')).toBeVisible();
    await expect(page.getByRole('button', { name: /da stimare · 1 passo/ })).toBeVisible();

    // Incomplete availability state shows weeks/action and navigates to Materie.
    expect((await pc.post('/trpc/study.setAvailability', { data: { weekdays: [], maxSubjects: 2 } })).ok()).toBe(true);
    await page.reload();
    await page.getByRole('button', { name: 'Finder', exact: true }).click();
    const incompleteCard = page.getByRole('region', { name: 'Disponibilità incompleta' });
    await expect(incompleteCard).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Prossimi blocchetti' })).toBeVisible();
    await incompleteCard.getByRole('button', { name: 'Imposta disponibilità in Materie' }).click();
    await expect(page.getByRole('group', { name: 'Giorni di studio' })).toBeVisible();
  } finally {
    db.prepare("DELETE FROM progress WHERE plan_id IN ('deadline-a', 'deadline-b', '*')").run();
    db.prepare("DELETE FROM preferences WHERE plan_id = '*'").run();
    if (prevPreferences) {
      db.prepare("INSERT INTO preferences (plan_id, weekly_hours, mix) VALUES ('*', ?, ?)").run(
        prevPreferences.weekly_hours,
        prevPreferences.mix,
      );
    }
    const restoreGlobal = db.prepare("INSERT INTO progress (plan_id, kind, id, value) VALUES ('*', ?, ?, ?)");
    for (const row of prevGlobal) restoreGlobal.run(row.kind, row.id, row.value);
    db.prepare("DELETE FROM days WHERE plan_id IN ('deadline-a', 'deadline-b')").run();
    db.prepare("DELETE FROM plans WHERE id IN ('deadline-a', 'deadline-b')").run();
    const restorePlan = db.prepare('UPDATE plans SET active = 1 WHERE id = ?');
    for (const row of prevActive) if (typeof row.id === 'string') restorePlan.run(row.id);
    db.close();
    await rm(fileA, { force: true });
    await rm(fileB, { force: true });
  }
});

test('days off: toggle in Piano skips the day, shifts forecast, shows in Oggi and restores', async ({ page, pc }) => {
  test.setTimeout(90000);
  const inbox = fakeStoragePath('study', 'in-arrivo');
  await mkdir(inbox, { recursive: true });
  const base = JSON.parse(await readFile(new URL('../fixtures/example.json', import.meta.url), 'utf8'));
  const plan = {
    ...base,
    id: 'days-off-e2e',
    title: 'Finder',
    phases: [],
    subjects: [{ id: 'a', name: 'Finder' }],
    threads: [{ id: 'a-t', subject: 'a', title: 'Finder' }],
    days: Array.from({ length: 3 }, (_, idx) => ({
      ...base.days[0],
      id: `D${idx + 1}`,
      subject: 'a',
      phase: undefined,
      minutes: undefined,
      threads: ['a-t'],
      title: `Finder blocco ${idx + 1}`,
      blocks: [
        {
          id: `b${idx + 1}`,
          title: `Finder blocco ${idx + 1}`,
          steps: [{ id: `s${idx + 1}`, text: `Passo ${idx + 1}`, minutes: 60 }],
        },
      ],
    })),
  };
  const file = join(inbox, 'days-off-e2e.json');
  await writeFile(file, JSON.stringify(plan));

  const db = new DatabaseSync(fakeStoragePath('modules', 'study.db'));
  const prevActive = db.prepare('SELECT id FROM plans WHERE active = 1').all();
  const prevPreferences = db.prepare("SELECT weekly_hours, mix FROM preferences WHERE plan_id = '*'").get();
  const prevGlobal = db.prepare("SELECT kind, id, value FROM progress WHERE plan_id = '*'").all();
  db.prepare('UPDATE plans SET active = 0').run();
  db.prepare("DELETE FROM progress WHERE plan_id IN ('days-off-e2e', '*')").run();

  try {
    expect((await pc.post('/trpc/study.activate', { data: { name: 'days-off-e2e.json' } })).ok()).toBe(true);
    expect(
      (
        await pc.post('/trpc/study.setAvailability', { data: { weekdays: [0, 1, 2, 3, 4, 5, 6], maxSubjects: 2 } })
      ).ok(),
    ).toBe(true);
    expect((await pc.post('/trpc/study.setMix', { data: { hours: 7, mix: { 'days-off-e2e:a': 100 } } })).ok()).toBe(
      true,
    );

    const initial = (await (await pc.get('/trpc/study.placement')).json()).result.data;
    const today: string = initial.today;
    const tomorrow = shiftIso(today, 1);
    const originalEnd: string = initial.days.at(-1).date;
    const shiftedEnd = shiftIso(originalEnd, 1);
    const looseDeadline = shiftIso(originalEnd, 2);
    expect(
      (await pc.post('/trpc/study.setDeadline', { data: { plan: 'days-off-e2e', date: looseDeadline } })).ok(),
    ).toBe(true);

    const longDate = (iso: string) =>
      new Date(`${iso}T12:00:00`).toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long' });
    const todayLabel = longDate(today);
    const tomorrowLabel = longDate(tomorrow);
    const capTomorrow = tomorrowLabel.charAt(0).toUpperCase() + tomorrowLabel.slice(1);

    await page.goto('/desk/studio?tab=piano');
    await expect(page.getByRole('button', { name: `Segna ${todayLabel} come giorno senza studio` })).toHaveCount(0);
    const markTomorrow = page.getByRole('button', { name: `Segna ${tomorrowLabel} come giorno senza studio` });
    await expect(markTomorrow).toBeVisible();

    const saveOff = page.waitForResponse((response) => response.url().includes('study.setDayOff') && response.ok());
    await markTomorrow.click();
    await saveOff;

    const offRegion = page.getByRole('region', { name: `${capTomorrow}, giorno senza studio` });
    await expect(offRegion).toBeVisible();
    await expect(offRegion.getByText('Non studio')).toBeVisible();
    await expect(offRegion.getByText('Blocchi spostati ai giorni successivi')).toBeVisible();
    await expect(page.getByText(/1 giorno senza studio/).first()).toBeVisible();
    await expect(page.getByRole('region', { name: 'Stato scadenza' }).getByText(/spostata di 1 giorno/)).toBeVisible();

    const afterOff = (await (await pc.get('/trpc/study.placement')).json()).result.data;
    expect(afterOff.settings.daysOff).toEqual([tomorrow]);
    expect(afterOff.days.some((day: { date: string }) => day.date === tomorrow)).toBe(false);
    expect(afterOff.days.at(-1).date).toBe(shiftedEnd);

    // Oggi reflects the day off in Fine stimata and Prossimi giorni.
    await page.getByRole('tab', { name: 'Oggi', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Fine stimata' }).getByText(/1 giorno senza studio/)).toBeVisible();
    const nextSection = page.locator('[data-study-next]');
    const restoreInOggi = nextSection.getByRole('button', { name: `Ripristina studio per ${tomorrowLabel}` });
    const offItem = nextSection.locator('li', {
      has: page.getByRole('button', { name: `Ripristina studio per ${tomorrowLabel}` }),
    });
    await expect(offItem.getByText('Non studio', { exact: true })).toBeVisible();
    await expect(offItem.getByText(/^Blocchi spostati a /)).toBeVisible();
    await expect(restoreInOggi).toBeVisible();
    await expect(
      nextSection.getByRole('button', { name: /^Segna .* come giorno senza studio$/ }).first(),
    ).toBeVisible();

    // Toggle back in Piano and confirm the day and original forecast return.
    await page.getByRole('tab', { name: 'Piano', exact: true }).click();
    const saveRestore = page.waitForResponse((response) => response.url().includes('study.setDayOff') && response.ok());
    await page.getByRole('button', { name: `Ripristina studio per ${tomorrowLabel}` }).click();
    await saveRestore;

    await expect(offRegion).toHaveCount(0);
    await expect(markTomorrow).toBeVisible();
    const restored = (await (await pc.get('/trpc/study.placement')).json()).result.data;
    expect(restored.settings.daysOff).toEqual([]);
    expect(restored.days.some((day: { date: string }) => day.date === tomorrow)).toBe(true);
    expect(restored.days.at(-1).date).toBe(originalEnd);
  } finally {
    db.prepare("DELETE FROM progress WHERE plan_id IN ('days-off-e2e', '*')").run();
    db.prepare("DELETE FROM preferences WHERE plan_id = '*'").run();
    if (prevPreferences) {
      db.prepare("INSERT INTO preferences (plan_id, weekly_hours, mix) VALUES ('*', ?, ?)").run(
        prevPreferences.weekly_hours,
        prevPreferences.mix,
      );
    }
    const restoreGlobal = db.prepare("INSERT INTO progress (plan_id, kind, id, value) VALUES ('*', ?, ?, ?)");
    for (const row of prevGlobal) restoreGlobal.run(row.kind, row.id, row.value);
    db.prepare("DELETE FROM days WHERE plan_id = 'days-off-e2e'").run();
    db.prepare("DELETE FROM plans WHERE id = 'days-off-e2e'").run();
    const restorePlan = db.prepare('UPDATE plans SET active = 1 WHERE id = ?');
    for (const row of prevActive) if (typeof row.id === 'string') restorePlan.run(row.id);
    db.close();
    await rm(file, { force: true });
  }
});
