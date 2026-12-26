import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, type APIRequestContext } from '../../../apps/e2e/tests/fixtures.ts';
import { controlSockets } from '../../../apps/e2e/tests/sockets.ts';
import { PC_URL, fakeStoragePath } from '../../../apps/e2e/tests/hosts.ts';
import { setUpAvailability } from './study-fixtures.ts';

async function activateExample(pc: APIRequestContext) {
  const inbox = fakeStoragePath('study', 'in-arrivo');
  await mkdir(inbox, { recursive: true });
  await copyFile(new URL('../fixtures/example.json', import.meta.url), join(inbox, 'example.json'));
  expect((await pc.post('/trpc/study.activate', { data: { name: 'example.json' } })).ok()).toBe(true);
}

test('activates a plan and lists its computed blocks in Piano', async ({ page, pc }) => {
  const inbox = fakeStoragePath('study', 'in-arrivo');
  await mkdir(inbox, { recursive: true });
  await page.goto(`${PC_URL}/desk/studio?tab=piani`);
  await expect(page.getByText('Nuovo piano trovato')).not.toBeVisible();
  await copyFile(new URL('../fixtures/example.json', import.meta.url), join(inbox, 'example.json'));
  await expect(page.getByText('Nuovo piano trovato')).toBeVisible();
  await page.getByRole('button', { name: 'Attiva' }).click();
  await expect(page.getByRole('heading', { name: 'Piano di esempio', level: 2 })).toBeVisible();
  const hours = page.getByRole('spinbutton', { name: 'Ore a settimana' });
  expect((await hours.boundingBox())?.width).toBeGreaterThan(200);
  await setUpAvailability(pc);
  // Set from outside the page, so an open page sees it only after its 30 s of cache.
  await page.reload();
  await page.getByRole('tab', { name: 'Piano', exact: true }).click();
  const blocks = page.getByRole('button', { name: /^[A-Za-z]+ \d+(,\d+)? min · \d+\/\d+$/ });
  await expect(page.getByRole('heading', { name: 'Giornate calcolate' })).toBeVisible();
  await expect(blocks).toHaveCount(4);
  await expect(blocks.first()).toHaveAttribute('aria-expanded', 'false');
  await blocks.first().click();
  await expect(page.getByText('Descrivi una foglia.')).toBeVisible();
  await blocks.first().click();
  await expect(page.getByText('Descrivi una foglia.')).not.toBeVisible();
  const subjects = page.getByRole('toolbar', { name: 'Materie' });
  await subjects.getByRole('button', { name: 'Astronomia' }).click();
  await expect(blocks).toHaveCount(1);
  await subjects.getByRole('button', { name: 'Tutte' }).click();
  await expect(blocks).toHaveCount(4);
  // A finished block leaves the "Da finire" view.
  expect((await pc.post('/trpc/study.setStep', { data: { key: 'example/A01', id: 'A01.m.1', done: true } })).ok()).toBe(
    true,
  );
  await page.reload();
  const unfinished = page.getByRole('button', { name: 'Da finire' });
  await expect(unfinished).toHaveAttribute('aria-pressed', 'false');
  await unfinished.click();
  await expect(blocks).toHaveCount(3);
  // On the phone the subjects are a select, on one row with "Da finire".
  await page.setViewportSize({ width: 375, height: 812 });
  const picker = page.getByRole('button', { name: /^Materie: Tutte/ });
  const row = [await picker.boundingBox(), await unfinished.boundingBox()].map((box) => box?.y);
  expect(row[0]).toBeDefined();
  expect(row[0]).toBe(row[1]);
  await picker.click();
  await page.getByRole('option', { name: 'Astronomia' }).click();
  await expect(blocks).toHaveCount(1);
});

test('a large plan loads day bodies only for the block that is opened', async ({ page, pc }) => {
  const inbox = fakeStoragePath('study', 'in-arrivo');
  await mkdir(inbox, { recursive: true });
  const plan = JSON.parse(await readFile(new URL('../fixtures/example.json', import.meta.url), 'utf8'));
  plan.days = Array.from({ length: 500 }, (_, i) => ({
    ...plan.days[0],
    id: `day-${i}`,
    recall: [],
    blocks: [
      {
        id: `block-${i}`,
        title: 'Studio',
        steps: Array.from({ length: 10 }, (_, n) => ({ id: `step-${i}-${n}`, text: 'Studia', minutes: 6 })),
      },
    ],
  }));
  await writeFile(join(inbox, 'large.json'), JSON.stringify(plan));
  expect((await pc.post('/trpc/study.activate', { data: { name: 'large.json' } })).ok()).toBe(true);
  await setUpAvailability(pc);
  const calls: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('study.daysById')) calls.push(decodeURIComponent(request.url()));
  });
  await page.goto(`${PC_URL}/desk/studio?tab=piano`);
  const first = page.getByRole('button', { name: /^Studio \d+ min · 0\/10$/ }).first();
  await expect(first).toBeVisible();
  expect(calls).toHaveLength(0);
  await first.click();
  await expect.poll(() => calls.length).toBe(1);
  expect(calls[0]).toContain('example/day-0');
  expect(calls[0]).not.toContain('day-1"');
});

test('a second plan is active next to the first, filters by plan and pauses from Piani', async ({ page, pc }) => {
  const inbox = fakeStoragePath('study', 'in-arrivo');
  await mkdir(inbox, { recursive: true });
  const base = JSON.parse(await readFile(new URL('../fixtures/example.json', import.meta.url), 'utf8'));
  await copyFile(new URL('../fixtures/example.json', import.meta.url), join(inbox, 'first.json'));
  // One subject, the same day ids as the first plan: days are told apart by plan (decision 15).
  const second = {
    ...base,
    id: 'second',
    title: 'Secondo corso',
    subjects: [{ id: 'a', name: 'Geologia' }],
    threads: [{ id: 'plants', subject: 'a', title: 'Rocce' }],
    phases: [],
    days: base.days.map((day: { id: string }) => ({
      ...day,
      subject: 'a',
      phase: undefined,
      threads: ['plants'],
      title: `Rocce ${day.id}`,
    })),
  };
  await writeFile(join(inbox, 'second.json'), JSON.stringify(second));
  const db = new DatabaseSync(fakeStoragePath('modules', 'study.db'));
  try {
    await page.goto(`${PC_URL}/desk/studio?tab=piani`);
    for (const name of ['Piano di esempio', 'Secondo corso']) {
      const found = page.getByRole('region', { name: 'Nuovo piano trovato' }).filter({ hasText: name });
      await found.getByRole('button', { name: 'Attiva' }).click();
      await expect(found).not.toBeVisible();
    }
    await expect(page.getByRole('heading', { name: 'Piano di esempio' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Secondo corso' })).toBeVisible();
    await setUpAvailability(pc, { 'example:a': 50, 'example:b': 25, 'second:a': 25 });
    await page.getByRole('tab', { name: 'Piano', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Piano · Piano di esempio, Secondo corso' })).toBeVisible();
    const blocks = page.getByRole('button', { name: /^[A-Za-z]+ \d+(,\d+)? min · \d+\/\d+$/ });
    await expect(blocks.first()).toBeVisible();
    const all = await blocks.count();
    const subjects = page.getByRole('toolbar', { name: 'Materie' });
    await subjects.getByRole('button', { name: 'Secondo corso' }).click();
    await expect.poll(() => blocks.count()).toBeLessThan(all);
    await expect(blocks.first()).toBeVisible();
    await page.getByRole('tab', { name: 'Materie', exact: true }).click();
    await page
      .getByRole('region', { name: 'Secondo corso' })
      .getByRole('button', { name: 'Metti in pausa il piano' })
      .click();
    const pausedPlans = page.getByRole('region', { name: 'Piani in pausa' });
    await expect(pausedPlans.getByText('Secondo corso')).toBeVisible();
    await pausedPlans.getByRole('button', { name: 'Riprendi' }).click();
    await expect(page.getByRole('heading', { name: 'Secondo corso' })).toBeVisible();
  } finally {
    for (const table of ['plans', 'progress', 'preferences'])
      db.prepare(`DELETE FROM ${table} WHERE ${table === 'plans' ? 'id' : 'plan_id'} IN ('second', '*')`).run();
    db.prepare("DELETE FROM days WHERE plan_id = 'second'").run();
    db.close();
  }
});

test('Oggi tracks steps, notes and autonomy of the open block', async ({ page, pc }) => {
  const inbox = fakeStoragePath('study', 'in-arrivo');
  await mkdir(inbox, { recursive: true });
  await copyFile(new URL('../fixtures/example.json', import.meta.url), join(inbox, 'today.json'));
  const db = new DatabaseSync(fakeStoragePath('modules', 'study.db'));
  db.prepare("DELETE FROM progress WHERE plan_id IN ('example', '*')").run();
  db.close();
  expect((await pc.post('/trpc/study.activate', { data: { name: 'today.json' } })).ok()).toBe(true);
  await setUpAvailability(pc);
  await page.goto(`${PC_URL}/desk/studio`);
  await expect(page.getByRole('heading', { name: /^Oggi · / })).toBeVisible();
  await page.getByRole('button', { name: 'Piante: Da valutare' }).click();
  await page.getByRole('option', { name: 'Verde' }).click();
  await page.getByRole('textbox', { name: 'Note' }).fill('Nota di esempio');
  await page.getByRole('textbox', { name: 'Note' }).blur();
  await expect(page.getByText('Salvato')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Note' })).toHaveValue('Nota di esempio');
  const tick = page.getByRole('checkbox', { name: 'Descrivi una foglia.' });
  const saved = page.waitForResponse((response) => response.url().includes('study.setStep') && response.ok());
  await tick.check();
  await saved;
  await expect(tick).toBeChecked();
  await expect(page.getByRole('button', { name: 'Piante: Verde' })).toBeVisible();
  await page.goto(`${PC_URL}/desk/studio?tab=piano`);
  await expect(page.getByRole('button', { name: /^Studio \d+ min · 1\/1$/ })).toBeVisible();
  await page.getByRole('button', { name: 'Da finire' }).click();
  await expect(page.getByRole('button', { name: /^Studio \d+ min · 1\/1$/ })).not.toBeVisible();
});

test('a subject or autonomy change that fails says so', async ({ page, pc }) => {
  const inbox = fakeStoragePath('study', 'in-arrivo');
  await mkdir(inbox, { recursive: true });
  await copyFile(new URL('../fixtures/example.json', import.meta.url), join(inbox, 'today.json'));
  const db = new DatabaseSync(fakeStoragePath('modules', 'study.db'));
  db.prepare("DELETE FROM progress WHERE plan_id IN ('example', '*')").run();
  db.close();
  expect((await pc.post('/trpc/study.activate', { data: { name: 'today.json' } })).ok()).toBe(true);
  await setUpAvailability(pc);
  await page.route(/\/trpc\/study\.(setAutonomy|setSubject)/, (route) => route.abort());
  await page.goto(`${PC_URL}/desk/studio`);
  await expect(page.getByRole('heading', { name: /^Oggi · / })).toBeVisible();
  const failure = page.getByText('Non è andata. Riprova.');
  await page.getByRole('button', { name: 'Piante: Da valutare' }).click();
  await page.getByRole('option', { name: 'Verde' }).click();
  await expect(failure).toBeVisible();
  await page.reload();
  await expect(failure).toHaveCount(0);
  await page.getByRole('button', { name: /^Materia:/ }).click();
  await page.getByRole('option', { name: 'In pausa' }).click();
  await expect(failure).toBeVisible();
});

test('Oggi preserves a failed tick until retry and passed subjects can be resumed', async ({ page, pc }) => {
  const db = new DatabaseSync(fakeStoragePath('modules', 'study.db'));
  db.prepare("DELETE FROM progress WHERE plan_id IN ('example', '*')").run();
  db.close();
  const inbox = fakeStoragePath('study', 'in-arrivo');
  await mkdir(inbox, { recursive: true });
  await copyFile(new URL('../fixtures/example.json', import.meta.url), join(inbox, 'retry.json'));
  expect((await pc.post('/trpc/study.activate', { data: { name: 'retry.json' } })).ok()).toBe(true);
  await setUpAvailability(pc, undefined, true);
  await page.goto(`${PC_URL}/desk/studio`);
  await expect(page.getByRole('heading', { name: /^Oggi · / })).toBeVisible();
  await page.route('**/trpc/study.setStep*', async (route) => {
    await route.abort();
  });
  const tick = page.getByRole('checkbox', { name: 'Descrivi una foglia.' });
  await tick.check();
  await expect(page.getByRole('alert')).toContainText('Salvataggio non riuscito');
  await expect(tick).toBeChecked();
  await page.unroute('**/trpc/study.setStep*');
  await page.getByRole('button', { name: 'Riprova' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  const state = page.getByRole('button', { name: 'Materia: In corso' });
  await expect(state).toContainText('Materia');
  await expect(state).toContainText('In corso');
  await state.click();
  await page.getByRole('option', { name: 'Superato' }).click();
  await page.getByRole('tab', { name: 'Materie', exact: true }).click();
  await page.getByRole('button', { name: 'Riprendi' }).click();
  await expect(page.getByRole('button', { name: 'Segna superato' }).first()).toBeVisible();
  await page.getByRole('tab', { name: 'Piano', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Verifica \d+ min/ })).toBeVisible();
});

test('Oggi keeps a failed note through navigation and saves it on retry', async ({ page, pc }) => {
  const db = new DatabaseSync(fakeStoragePath('modules', 'study.db'));
  db.prepare("DELETE FROM progress WHERE plan_id IN ('example', '*')").run();
  db.close();
  await activateExample(pc);
  await setUpAvailability(pc);
  await page.goto(`${PC_URL}/desk/studio`);
  await expect(page.getByRole('heading', { name: /^Oggi · / })).toBeVisible();
  await page.route('**/trpc/study.setNote*', (route) => route.abort());
  await page.getByRole('textbox', { name: 'Note' }).fill('Nota conservata');
  await page.getByRole('textbox', { name: 'Note' }).blur();
  await expect(page.getByRole('alert')).toContainText('Salvataggio non riuscito');
  await page.getByRole('tab', { name: 'Piano', exact: true }).click();
  await page.getByRole('tab', { name: 'Oggi', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Note' })).toHaveValue('Nota conservata');
  await page.unroute('**/trpc/study.setNote*');
  await page.getByRole('button', { name: 'Riprova' }).click();
  await expect(page.getByText('Salvato')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Note' })).toHaveValue('Nota conservata');
});

test('pausing a subject removes its blocks from Oggi and Piano', async ({ page, pc }) => {
  const db = new DatabaseSync(fakeStoragePath('modules', 'study.db'));
  db.prepare("DELETE FROM progress WHERE plan_id IN ('example', '*')").run();
  db.prepare("DELETE FROM preferences WHERE plan_id = '*'").run();
  db.close();
  await activateExample(pc);
  await setUpAvailability(pc);
  await page.goto(`${PC_URL}/desk/studio`);
  await expect(page.getByRole('heading', { name: /^Oggi · / })).toBeVisible();
  await expect(page.getByText(/^Astronomia · Studio/)).toBeVisible();
  await page.getByRole('tab', { name: 'Materie', exact: true }).click();
  const astronomy = page.getByRole('listitem').filter({ hasText: 'Astronomia' });
  await astronomy.getByRole('button', { name: 'Metti in pausa' }).click();
  await page.getByRole('tab', { name: 'Oggi', exact: true }).click();
  await expect(page.locator('.study-header-actions').getByText(/^Botanica · Studio/)).toBeVisible();
  await expect(page.getByText(/^Astronomia · Studio/)).toHaveCount(0);
  await page.getByRole('tab', { name: 'Piano', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Astronomia', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Studio \d+ min · 0\/1$/ })).toHaveCount(1);
});

test('mix and weekly hours update estimates and keep today open', async ({ page, pc }) => {
  const inbox = fakeStoragePath('study', 'in-arrivo');
  const plan = JSON.parse(await readFile(new URL('../fixtures/example.json', import.meta.url), 'utf8'));
  plan.days.push(
    ...['B02', 'B03'].map((id) => ({
      ...plan.days[1],
      id,
      title: `Stelle ${id}`,
      blocks: [{ id: `${id}.m`, title: 'Studio', steps: [{ id: `${id}.s`, text: 'Studia le stelle' }] }],
    })),
  );
  await writeFile(join(inbox, 'mix.json'), JSON.stringify(plan));
  const db = new DatabaseSync(fakeStoragePath('modules', 'study.db'));
  db.prepare("DELETE FROM progress WHERE plan_id IN ('example', '*')").run();
  db.prepare("DELETE FROM preferences WHERE plan_id = '*'").run();
  db.close();
  expect((await pc.post('/trpc/study.activate', { data: { name: 'mix.json' } })).ok()).toBe(true);
  await setUpAvailability(pc);
  await page.goto(`${PC_URL}/desk/studio`);
  await expect(page.getByRole('heading', { name: /^Oggi · / })).toBeVisible();
  await page.goto(`${PC_URL}/desk/studio?tab=piani`);
  await page.getByRole('spinbutton', { name: 'Ore a settimana' }).fill('4');
  await page.getByRole('spinbutton', { name: 'Botanica · Quota %' }).fill('20');
  await page.getByRole('spinbutton', { name: 'Astronomia · Quota %' }).fill('80');
  await page.getByRole('button', { name: 'Salva', exact: true }).click();
  await expect(page.getByText('80% · 3,2 ore a settimana')).toBeVisible();
  await page.getByRole('tab', { name: 'Oggi', exact: true }).click();
  await expect(page.getByRole('heading', { name: /^Oggi · / })).toBeVisible();
  await page.getByRole('tab', { name: 'Materie', exact: true }).click();
  await page.getByRole('spinbutton', { name: 'Ore a settimana' }).fill('8');
  await page.getByRole('button', { name: 'Salva', exact: true }).click();
  await expect(page.getByText('80% · 6,4 ore a settimana')).toBeVisible();
  await page.getByRole('tab', { name: 'Oggi', exact: true }).click();
  await expect(page.getByRole('heading', { name: /^Oggi · / })).toBeVisible();
});

test('Ripasso lists threads, half days, open steps and errors, and ticking there updates Oggi', async ({
  page,
  pc,
}) => {
  const db = new DatabaseSync(fakeStoragePath('modules', 'study.db'));
  const inbox = fakeStoragePath('study', 'in-arrivo');
  await mkdir(inbox, { recursive: true });
  const plan = JSON.parse(await readFile(new URL('../fixtures/example.json', import.meta.url), 'utf8'));
  plan.days[0].blocks[0].steps.push(
    { id: 'A01.m.2', text: 'Disegna una foglia.', file: { path: 'dispensa.pdf', page: 4 } },
    { id: 'A01.m.3', text: 'Nomina le parti.' },
  );
  await writeFile(join(inbox, 'review.json'), JSON.stringify(plan));
  try {
    db.prepare("DELETE FROM progress WHERE plan_id IN ('example', '*')").run();
    db.prepare("DELETE FROM preferences WHERE plan_id = '*'").run();
    expect((await pc.post('/trpc/study.activate', { data: { name: 'review.json' } })).ok()).toBe(true);
    await setUpAvailability(pc);
    await page.goto(`${PC_URL}/desk/studio?tab=ripasso`);
    await expect(page.getByRole('heading', { name: 'Niente da riprendere' })).toBeVisible();
    await pc.post('/trpc/study.setAutonomy', { data: { plan: 'example', id: 'plants', value: 'red' } });
    await pc.post('/trpc/study.setAutonomy', { data: { plan: 'example', id: 'stars', value: 'yellow' } });
    await pc.post('/trpc/study.setStep', { data: { key: 'example/A01', id: 'A01.m.1', done: true } });

    // An error entry from a step: the reference starts from the step's file and page, only reference and cause are needed.
    await page.getByRole('tab', { name: 'Oggi', exact: true }).click();
    await expect(page.getByRole('heading', { name: /^Oggi · / })).toBeVisible();
    await page.getByRole('button', { name: 'Registra un errore su: Disegna una foglia.' }).click();
    const form = page.getByRole('form', { name: 'Registra un errore' });
    await expect(form.getByRole('textbox', { name: 'Riferimento' })).toHaveValue('dispensa.pdf, p. 4');
    await form.getByRole('textbox', { name: 'Riferimento' }).fill('Foglio 1, es. 3');
    await expect(form.getByRole('button', { name: 'Salva errore' })).toBeDisabled();
    await form.getByRole('button', { name: /^Causa/ }).click();
    await page.getByRole('option', { name: 'Calcolo' }).click();
    await form.getByRole('button', { name: 'Salva errore' }).click();
    await expect(page.getByText('Errori: Foglio 1, es. 3 · Calcolo')).toBeVisible();

    await page.getByRole('tab', { name: 'Ripasso', exact: true }).click();
    await expect(page.getByText('4 da riprendere')).toBeVisible();
    const threads = page.getByRole('region', { name: 'Argomenti da riprendere' });
    await expect(threads.getByText('Piante')).toBeVisible();
    await expect(threads.getByText('Rosso')).toBeVisible();
    await expect(threads.getByText('Stelle')).toBeVisible();
    await expect(threads.getByText('Giallo')).toBeVisible();
    const half = page.getByRole('region', { name: 'Giorni a metà' });
    await expect(half.getByText('La foglia')).toBeVisible();
    await expect(half.getByText('2 di 3 passi ancora da fare')).toBeVisible();
    const errors = page.getByRole('region', { name: 'Errori da riprovare' });
    await expect(errors.getByText('Foglio 1, es. 3')).toBeVisible();
    await expect(page.getByText(/in ritardo|giorni trascorsi|scadut/i)).toHaveCount(0);

    // Filters.
    await page.getByRole('button', { name: 'Giallo', exact: true }).click();
    await expect(threads.getByText('Piante')).not.toBeVisible();
    await expect(threads.getByText('Stelle')).toBeVisible();
    await expect(half).not.toBeVisible();
    await page.getByRole('button', { name: 'Tutte', exact: true }).click();

    // A failed tick says so and keeps the step in the list.
    await page.route('**/trpc/study.setStep*', (route) => route.abort());
    await page.getByRole('checkbox', { name: 'Disegna una foglia.' }).click();
    await expect(page.getByRole('alert')).toContainText('Salvataggio non riuscito');
    await expect(page.getByRole('checkbox', { name: 'Disegna una foglia.' })).toHaveCount(1);
    await page.unroute('**/trpc/study.setStep*');

    // Ticking a carried step updates Oggi.
    // The row leaves the list once saved, so the checkbox cannot hold the new state: click, do not check.
    await page.getByRole('checkbox', { name: 'Disegna una foglia.' }).click();
    await expect(page.getByRole('checkbox', { name: 'Disegna una foglia.' })).toHaveCount(0);
    await expect(half.getByText('1 di 3 passi ancora da fare')).toBeVisible();
    await page.getByRole('tab', { name: 'Oggi', exact: true }).click();
    await expect(page.getByRole('checkbox', { name: 'Disegna una foglia.' })).toBeChecked();

    // Editing: solving an entry takes it out of the retry list.
    await page.getByRole('tab', { name: 'Ripasso', exact: true }).click();
    await errors.getByRole('button', { name: 'Modifica: Foglio 1, es. 3' }).click();
    const edit = errors.getByRole('form', { name: 'Registra un errore' });
    await edit.getByRole('textbox', { name: 'Cosa ho provato' }).fill('Ho diviso per due');
    await edit.getByRole('button', { name: /^Giorno per riprovare/ }).click();
    await page.getByRole('option', { name: 'G2 · Il cielo' }).click();
    await edit.getByRole('button', { name: 'Salva errore' }).click();
    await expect(edit).not.toBeVisible();
    await expect(errors.getByText('Ho diviso per due')).toBeVisible();
    await expect(errors.getByText(/Da riprovare in G2/)).toBeVisible();
    await errors.getByRole('button', { name: 'Modifica: Foglio 1, es. 3' }).click();
    await errors.getByRole('button', { name: /^Risultato/ }).click();
    await page.getByRole('option', { name: 'Risolto senza aiuto' }).click();
    await errors.getByRole('button', { name: 'Salva errore' }).click();
    await expect(errors.getByText('Foglio 1, es. 3')).not.toBeVisible();
    await expect(page.getByText('1 risolti senza aiuto')).toBeVisible();

    // Oggi no longer repeats recalled days and their errors (owner, 2026-12-02): they live in Ripasso only.
    await page.getByRole('tab', { name: 'Oggi', exact: true }).click();
    await page.getByRole('button', { name: /^Botanica Confronto / }).click();
    await expect(page.getByText(/^Richiamo:/)).toHaveCount(0);

    // Each thread links to its day.
    await page.getByRole('tab', { name: 'Ripasso', exact: true }).click();
    await threads.getByRole('button', { name: 'Apri G1' }).first().click();
    await expect(page.getByRole('heading', { name: /^Oggi · / })).toBeVisible();
  } finally {
    db.prepare("DELETE FROM progress WHERE plan_id IN ('example', '*')").run();
    db.close();
  }
});

test('the Studio tab bar names what each tab holds, and an old Materie link still opens it', async ({ page }) => {
  await page.goto(`${PC_URL}/desk/studio`);
  await expect(page.getByRole('tab').first()).toBeVisible();
  await expect(page.getByRole('tab')).toHaveText(['Oggi', 'Piano', 'Ripasso', 'Libreria', 'Materie', 'Backlog']);
  await page.goto(`${PC_URL}/desk/studio?tab=piani`);
  await expect(page.getByRole('tab', { name: 'Materie', exact: true })).toHaveAttribute('aria-selected', 'true');
});

test('revisiting a clean note adopts another client text before the next edit', async ({ page, pc }) => {
  const inbox = fakeStoragePath('study', 'in-arrivo');
  await mkdir(inbox, { recursive: true });
  await copyFile(new URL('../fixtures/example.json', import.meta.url), join(inbox, 'note.json'));
  expect((await pc.post('/trpc/study.activate', { data: { name: 'note.json' } })).ok()).toBe(true);
  const db = new DatabaseSync(fakeStoragePath('modules', 'study.db'));
  db.prepare("DELETE FROM progress WHERE plan_id IN ('example', '*')").run();
  db.prepare("DELETE FROM preferences WHERE plan_id = '*'").run();
  db.close();
  await setUpAvailability(pc);
  await page.goto(`${PC_URL}/desk/studio`);
  await expect(page.getByRole('heading', { name: /^Oggi · / })).toBeVisible();
  const note = page.getByRole('textbox', { name: 'Note' });
  await note.fill('Prima nota');
  await note.blur();
  await expect(page.getByText('Salvato')).toBeVisible();
  expect((await pc.post('/trpc/study.setNote', { data: { key: 'example/A01', text: 'Da altro client' } })).ok()).toBe(
    true,
  );
  await page.getByRole('tab', { name: 'Piano', exact: true }).click();
  await page.getByRole('tab', { name: 'Oggi', exact: true }).click();
  await expect(note).toHaveValue('Da altro client');
  await note.fill('Da altro client, con aggiunta');
  await note.blur();
  await expect(page.getByText('Salvato')).toBeVisible();
  await page.reload();
  await expect(note).toHaveValue('Da altro client, con aggiunta');
});

test('unavailable inbox preserves active plans and recovers in Materie', async ({ page, pc }) => {
  const inbox = fakeStoragePath('study', 'in-arrivo');
  const backup = fakeStoragePath('study', 'in-arrivo-backup');
  const sockets = await controlSockets(page);
  await mkdir(inbox, { recursive: true });
  await copyFile(new URL('../fixtures/example.json', import.meta.url), join(inbox, 'recovery-seed.json'));
  expect((await pc.post('/trpc/study.activate', { data: { name: 'recovery-seed.json' } })).ok()).toBe(true);
  await mkdir(inbox, { recursive: true });
  await rename(inbox, backup);
  await writeFile(inbox, 'fixture blocker');
  let restored = false;
  try {
    await pc.post('/trpc/study.rereadInbox', { data: {} });
    await page.setViewportSize({ width: 3840, height: 2160 });
    await page.goto(`${PC_URL}/desk/studio?tab=piani`);
    const alert = page.getByRole('alert').filter({ hasText: 'Piani in arrivo non disponibili' });
    await expect(alert).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Piano di esempio', exact: true })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Nuovo piano trovato' })).toHaveCount(0);
    await expect(page.getByText('Nessun piano in arrivo', { exact: true })).toHaveCount(0);
    await expect(page.getByText(/Ultima lettura riuscita:/)).toBeVisible();
    await rm(inbox);
    await rename(backup, inbox);
    restored = true;
    await copyFile(new URL('../fixtures/example.json', import.meta.url), join(inbox, 'recovered.json'));
    await page.getByRole('button', { name: 'Rileggi e riconnetti', exact: true }).click();
    await expect(alert).not.toBeVisible();
    await expect(page.getByRole('region', { name: 'Nuovo piano trovato' })).toBeVisible();
    await sockets.cut();
    const connection = page.getByRole('alert').filter({ hasText: 'Connessione ai piani in arrivo interrotta' });
    await expect(connection).toBeVisible({ timeout: 30000 });
    await expect(page.getByRole('heading', { name: 'Piano di esempio', exact: true })).toBeVisible();
    await sockets.restore();
    await page.getByRole('button', { name: 'Rileggi e riconnetti', exact: true }).click();
    await expect(connection).not.toBeVisible({ timeout: 30000 });
  } finally {
    await sockets.restore();
    if (!restored) {
      await rm(inbox, { recursive: true, force: true });
      await rename(backup, inbox);
    }
    await rm(join(inbox, 'recovered.json'), { force: true });
    await pc.post('/trpc/study.rereadInbox', { data: {} });
  }
});
