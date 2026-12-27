import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from '../../../apps/e2e/tests/fixtures.ts';
import { DECK_STATE, PHONE_URL, fakeStoragePath } from '../../../apps/e2e/tests/hosts.ts';

test('Oggi shows a loading state while the index is pending', async ({ page }) => {
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/trpc/*', async (route) => {
    if (!decodeURIComponent(route.request().url()).includes('study.index')) return route.fallback();
    await pending;
    await route.continue();
  });
  try {
    await page.goto('/desk/studio');
    await expect(page.getByRole('status', { name: 'Caricamento' }).first()).toBeVisible();
  } finally {
    release();
  }
});

test('Piano shows a loading state while the index is pending', async ({ page }) => {
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/trpc/*', async (route) => {
    if (!decodeURIComponent(route.request().url()).includes('study.index')) return route.fallback();
    await pending;
    await route.continue();
  });
  try {
    await page.goto('/desk/studio?tab=piano');
    await expect(page.getByRole('status', { name: 'Caricamento' }).first()).toBeVisible();
  } finally {
    release();
  }
});

test('computed days, availability and the deck follow the same work', async ({ browser, page, pc }) => {
  test.setTimeout(90000);
  // A tick is locked while it saves (e594f85): an uncheck right after a check was ignored under load.
  const tick = async (name: string, checked: boolean) => {
    const box = page.getByRole('checkbox', { name });
    const saved = page.waitForResponse((response) => response.url().includes('study.setStep') && response.ok());
    // Not setChecked: it reads the box right after the click, and under load React draws the change a moment later.
    await expect(box).toBeChecked({ checked: !checked });
    await box.click();
    await saved;
    await expect(box).toBeChecked({ checked });
  };
  const inbox = fakeStoragePath('study', 'in-arrivo');
  await mkdir(inbox, { recursive: true });
  const plan = JSON.parse(await readFile(new URL('../fixtures/example.json', import.meta.url), 'utf8'));
  plan.id = 'placement-e2e';
  plan.subjects = [plan.subjects[0]];
  plan.threads = [plan.threads[0]];
  plan.phases = [];
  plan.days = [
    {
      ...plan.days[0],
      phase: undefined,
      materials: [{ path: 'manuale.pdf', page: 42, label: 'Manuale' }],
      blocks: [
        {
          id: 'first',
          title: 'Primo blocco',
          steps: [{ id: 'first-step', text: 'Prima attività', minutes: 30, file: { path: 'manuale.pdf', page: 50 } }],
        },
        {
          id: 'second',
          title: 'Secondo blocco',
          steps: [
            { id: 'second-step', text: 'Seconda attività', minutes: 30, file: { path: 'esercizi.pdf', page: 8 } },
          ],
        },
        { id: 'third', title: 'Terzo blocco', steps: [{ id: 'third-step', text: 'Terza attività', minutes: 30 }] },
      ],
    },
  ];
  const file = join(inbox, 'placement-e2e.json');
  await writeFile(file, JSON.stringify(plan));
  const db = new DatabaseSync(fakeStoragePath('modules', 'study.db'));
  const active = db.prepare('SELECT id FROM plans WHERE active = 1').all();
  const preferences = db.prepare("SELECT weekly_hours, mix FROM preferences WHERE plan_id = '*'").get();
  const global = db.prepare("SELECT kind, id, value FROM progress WHERE plan_id = '*'").all();
  db.prepare('UPDATE plans SET active = 0').run();
  db.prepare("DELETE FROM progress WHERE plan_id = '*'").run();
  const calendarIds: string[] = [];
  try {
    expect((await pc.post('/trpc/study.activate', { data: { name: 'placement-e2e.json' } })).ok()).toBe(true);
    const todayDate = (await (await pc.get('/trpc/study.placement')).json()).result.data.today;
    const tomorrowDate = new Date(`${todayDate}T12:00:00`);
    tomorrowDate.setDate(tomorrowDate.getDate() + 1);
    for (const [title, day] of [
      ['Evento di oggi', todayDate],
      ['Evento di domani', tomorrowDate.toLocaleDateString('en-CA')],
    ]) {
      // Another person's timed event shows in In calendario oggi without cutting the owner's 66-min budget.
      const response = await pc.post('/trpc/calendar.add', {
        data: { title, day, start: '10:00', person: 'Persona A' },
      });
      expect(response.ok()).toBe(true);
      calendarIds.push((await response.json()).result.data.id);
    }
    expect(
      (
        await pc.post('/trpc/study.saveResource', {
          data: {
            planId: 'placement-e2e',
            subjectId: 'a',
            kind: 'note',
            title: 'Scheda fissata',
            body: 'Appunti',
            pinned: true,
          },
        })
      ).ok(),
    ).toBe(true);
    expect((await pc.post('/trpc/study.setMix', { data: { hours: 0.1, mix: { 'placement-e2e:a': 100 } } })).ok()).toBe(
      true,
    );
    await page.goto('/desk/studio');
    await expect(page.getByText('Completa la disponibilità per calcolare le giornate.').first()).toBeVisible();
    await expect(page.locator('[data-study-dial]')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Apri Materie' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Materiali · Primo blocco' })).toBeVisible();
    await expect(page.getByText('Scheda fissata')).toBeVisible();
    const weekday = new Date(`${todayDate}T12:00:00`).getDay();
    expect((await pc.post('/trpc/study.setAvailability', { data: { weekdays: [weekday], maxSubjects: 2 } })).ok()).toBe(
      true,
    );
    await page.goto('/desk/studio');
    await expect(page.getByText(/Primo blocco.*da dividere/i)).toBeVisible();
    expect((await pc.post('/trpc/study.setMix', { data: { hours: 1.1, mix: { 'placement-e2e:a': 100 } } })).ok()).toBe(
      true,
    );
    expect((await pc.post('/trpc/study.setAvailability', { data: { weekdays: [weekday], maxSubjects: 2 } })).ok()).toBe(
      true,
    );
    await page.goto('/desk/studio');
    await expect(page.getByText('Primo blocco').first()).toBeVisible();
    await expect(page.getByText('In calendario oggi')).toBeVisible();
    await expect(page.getByText('10:00 Evento di oggi')).toBeVisible();
    await expect(page.getByText('Evento di domani')).toHaveCount(0);
    await expect(page.locator('[data-day-ruler]')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: /^Oggi · / })).toBeVisible();
    await expect(page.getByText(/^1 h 06 · .* di blocchetti e pause · Pomodoro [\d.]+ \+ [\d.]+$/)).toBeVisible();
    await expect(page.getByText(/al ritmo di 1 h 06 a settimana/)).toBeVisible();
    await expect(page.locator('[data-study-break]')).toHaveCount(1);
    await expect(page.locator('[data-study-strip]').getByText('Primo blocco')).toBeVisible();
    await expect(page.locator('[data-study-strip]').getByText('Secondo blocco')).toBeVisible();
    await expect(page.locator('[data-study-strip]').getByText(/min liberi/)).toBeVisible();
    await expect(page.getByRole('progressbar', { name: /giorno di studio/i }).first()).toBeVisible();
    await expect(
      page
        .locator('[data-study-day] > ul > li')
        .filter({ has: page.getByRole('button', { name: /Primo blocco/ }) })
        .getByRole('checkbox', { name: 'Prima attività' }),
    ).toBeVisible();
    const timer = (await (await pc.get('/trpc/pomodoro.state')).json()).result.data.settings;
    try {
      expect((await pc.post('/trpc/pomodoro.configure', { data: { ...timer, shortBreakMinutes: 7 } })).ok()).toBe(true);
      await expect(page.getByText(new RegExp(`Pomodoro ${timer.focusMinutes} \\+ 7$`))).toBeVisible();
    } finally {
      await pc.post('/trpc/pomodoro.configure', { data: timer });
    }

    const materials = page.getByRole('region', { name: 'Materiali · Primo blocco' });
    await expect(materials.getByRole('button', { name: 'Apri, Manuale' })).toHaveCount(1);
    await expect(materials.getByText('PDF · da pagina 42')).toBeVisible();
    await expect(materials.getByText('esercizi.pdf')).toHaveCount(0);
    await expect(materials.getByText('Scheda fissata')).toBeVisible();
    await expect(materials.getByText('Nota', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Secondo blocco', exact: true }).first().click();
    await expect(page.getByRole('region', { name: 'Materiali · Secondo blocco' })).toBeVisible();
    await expect(page.getByText('PDF · da pagina 8')).toBeVisible();
    await expect(page.getByText('Scheda fissata')).toBeVisible();
    await page.getByRole('tab', { name: 'Piano', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Tutte', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Da finire', exact: true })).toBeVisible();
    await expect(page.locator('[data-plan-strip]')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Giornate calcolate' })).toBeVisible();
    await expect(page.getByText('6 min liberi', { exact: false }).first()).toBeVisible();
    let releaseDetails = () => {};
    const pendingDetails = new Promise<void>((resolve) => {
      releaseDetails = resolve;
    });
    await page.route('**/trpc/*study.daysById*', async (route) => {
      await pendingDetails;
      await route.continue();
    });
    // The wait is for a device with nothing kept: with a copy the last answer would show instead.
    const address = page.url();
    await page.goto('/icon.svg');
    await page.evaluate(() => void indexedDB.deleteDatabase('hub-kept'));
    await page.goto(address);
    await page.getByRole('button', { name: 'Terzo blocco' }).click();
    await expect(page.getByRole('status', { name: 'Caricamento' })).toBeVisible();
    releaseDetails();
    await page.getByRole('checkbox', { name: 'Terza attività' }).check();
    // The finished block moves to Completati and mounts closed: open it only once it is there.
    await expect(page.getByRole('button', { name: /^Terzo blocco .*1\/1$/ })).toBeVisible();
    await page.getByRole('button', { name: 'Terzo blocco' }).click();
    await page.getByRole('checkbox', { name: 'Terza attività' }).uncheck();
    await expect(page.getByRole('checkbox', { name: 'Terza attività' })).not.toBeChecked();
    await page.getByRole('tab', { name: 'Oggi', exact: true }).click();
    const saved = page.waitForResponse((response) => response.url().includes('study.setStep') && response.ok());
    await page.getByRole('checkbox', { name: 'Prima attività' }).check();
    await saved;
    await expect(page.getByRole('button', { name: /^Botanica Primo blocco .*1 di 1 passo$/ })).toBeVisible();
    await page.getByRole('button', { name: 'Secondo blocco', exact: true }).first().click();
    await tick('Seconda attività', true);
    await page.getByRole('button', { name: 'Anticipa Terzo blocco' }).click({ timeout: 8000 });
    await expect(page.getByRole('checkbox', { name: 'Terza attività' })).toBeVisible();
    await tick('Terza attività', true);
    await tick('Terza attività', false);
    await page.getByRole('button', { name: 'Secondo blocco', exact: true }).first().click();
    await tick('Seconda attività', false);
    await page.getByRole('button', { name: 'Primo blocco', exact: true }).first().click();
    await tick('Prima attività', false);
    await page.getByRole('tab', { name: 'Materie', exact: true }).click();
    await expect(page.getByRole('group', { name: 'Giorni di studio' })).toBeVisible();
    await expect(page.getByRole('spinbutton', { name: 'Materie al giorno' })).toBeVisible();
    const phone = await browser.newContext({
      baseURL: PHONE_URL,
      storageState: DECK_STATE,
      viewport: { width: 375, height: 812 },
    });
    try {
      const deck = await phone.newPage();
      await deck.goto('/deck');
      await deck.getByRole('button', { name: 'Vai a Sistema' }).click({ timeout: 8000 });
      await deck.getByRole('button', { name: /^Studio: Primo blocco/ }).click({ timeout: 8000 });
      await expect(deck.getByText('Dopo: Secondo blocco')).toBeVisible();
      await expect(deck.getByRole('button', { name: 'Avvia Pomodoro su Primo blocco' })).toBeVisible();
      await deck.getByRole('checkbox', { name: 'Prima attività' }).check();
      await expect(deck.getByRole('checkbox', { name: 'Prima attività' })).toBeChecked();
    } finally {
      await phone.close();
    }
  } finally {
    for (const id of calendarIds) await pc.post('/trpc/calendar.remove', { data: { id } });
    db.prepare("DELETE FROM progress WHERE plan_id IN ('placement-e2e', '*')").run();
    db.prepare("DELETE FROM preferences WHERE plan_id = '*'").run();
    if (preferences)
      db.prepare("INSERT INTO preferences (plan_id, weekly_hours, mix) VALUES ('*', ?, ?)").run(
        preferences.weekly_hours,
        preferences.mix,
      );
    const restoreGlobal = db.prepare("INSERT INTO progress (plan_id, kind, id, value) VALUES ('*', ?, ?, ?)");
    for (const row of global) restoreGlobal.run(row.kind, row.id, row.value);
    db.prepare("DELETE FROM days WHERE plan_id = 'placement-e2e'").run();
    db.prepare("DELETE FROM resources WHERE plan_id = 'placement-e2e'").run();
    db.prepare("DELETE FROM plans WHERE id = 'placement-e2e'").run();
    const restore = db.prepare('UPDATE plans SET active = 1 WHERE id = ?');
    for (const row of active) if (typeof row.id === 'string') restore.run(row.id);
    db.close();
    await rm(file, { force: true });
  }
});
