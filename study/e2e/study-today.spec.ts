import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { APIRequestContext, Locator, Page } from '../../../apps/e2e/tests/fixtures.ts';
import { expect, test } from '../../../apps/e2e/tests/fixtures.ts';
import { fakeStoragePath } from '../../../apps/e2e/tests/hosts.ts';
import { legibleDay, legiblePlan, separatorDay } from './study-fixtures.ts';

async function openToday(page: Page, pc: APIRequestContext, day: typeof legibleDay | typeof separatorDay = legibleDay) {
  const db = new DatabaseSync(fakeStoragePath('modules', 'study.db'));
  db.prepare("DELETE FROM progress WHERE plan_id IN ('example', '*')").run();
  db.prepare("DELETE FROM preferences WHERE plan_id = '*'").run();
  db.close();
  const inbox = fakeStoragePath('study', 'in-arrivo');
  await mkdir(inbox, { recursive: true });
  await writeFile(join(inbox, 'legible.json'), JSON.stringify(await legiblePlan(day)));
  expect((await pc.post('/trpc/study.activate', { data: { name: 'legible.json' } })).ok()).toBe(true);
  expect((await pc.post('/trpc/study.setMix', { data: { hours: 10, mix: { 'example:a': 100 } } })).ok()).toBe(true);
  expect(
    (await pc.post('/trpc/study.setAvailability', { data: { weekdays: [new Date().getDay()], maxSubjects: 1 } })).ok(),
  ).toBe(true);
  await page.goto('/desk/studio');
  await expect(page.getByRole('heading', { name: /Oggi · /, level: 2 })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Mattino', exact: true }).first()).toBeVisible();
}

async function box(locator: Locator) {
  const found = await locator.boundingBox();
  if (!found) throw new Error('Element has no box');
  return found;
}
const intersects = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test('plan and review show the empty state without an active plan', async ({ page }) => {
  const { answerQueries } = await import('../../../apps/e2e/tests/desktop.ts');
  await answerQueries(page, { 'study.active': [], 'study.index': null });
  await page.goto('/desk/studio?tab=piano');
  await expect(page.getByRole('heading', { name: 'Nessun piano attivo' })).toBeVisible();
  await page.getByRole('tab', { name: 'Ripasso', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Nessun piano attivo' })).toBeVisible();
});

test('a tick cannot be pressed again until its save has reached the page', async ({ page, pc }) => {
  await openToday(page, pc);
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/trpc/*study.placement*', async (route) => {
    await held;
    await route.continue();
  });
  const box = page.locator('[data-study-day]').getByRole('checkbox').first();
  try {
    await box.click();
    await expect(box).toBeChecked();
    await expect(box).toBeDisabled();
  } finally {
    release();
  }
  await expect(box).toBeEnabled();
  await box.click();
  await expect(box).not.toBeChecked();
});

test('capture on Studio Oggi refers to the current study day', async ({ page, pc }) => {
  await openToday(page, pc);
  // The current record is set once the day body renders; pressing earlier opens a capture with no reference.
  await expect(page.getByRole('button', { name: 'Registra un errore' }).first()).toBeVisible();
  await page.keyboard.press('n');
  await expect(page.getByRole('dialog', { name: 'Nuovo post-it' }).getByText('Riguarda: G1 · La foglia')).toBeVisible();
});

test('Oggi lists the files to open, day materials first, each file once, and a pill opens its page', async ({
  page,
  pc,
}) => {
  await openToday(page, pc);
  const files = page.getByRole('region', { name: 'Materiali · Mattino' });
  await expect
    .poll(() => files.getByRole('button').evaluateAll((items) => items.map((item) => item.getAttribute('aria-label'))))
    .toEqual([
      'Apri, Dispensa',
      'Apri, Botanica/Errata Verificati.pdf',
      'Apri, Botanica/01 Teoria e Slide/Slide Ufficiali Prof/Capitolo 03 - La struttura delle foglie e dei tessuti.pdf',
      'Apri, Botanica/03_Esercizi_e_Calcolo/Esercitazioni_Ufficiali_Prof/2_Anatomia_vegetale_DV.pdf',
    ]);
  // The material's page wins over the step's page 3 for the same file.
  const popup = page.waitForEvent('popup');
  await files.getByRole('button', { name: 'Apri, Dispensa' }).click();
  const tab = await popup;
  const opened = await tab.waitForEvent('download');
  expect(opened.url()).toMatch(/#page=5$/);
  await tab.close();
});

test('Oggi stacks the blocks and shows a compact link per step instead of the path', async ({ page, pc }) => {
  await openToday(page, pc);
  const rows = page.locator('[data-study-day]');
  const headings = await Promise.all(
    ['Mattino', 'Pomeriggio', 'Chiusura'].map((name) =>
      box(rows.getByRole('button', { name: new RegExp(`^Botanica ${name} `) })),
    ),
  );
  for (const [i, heading] of headings.slice(1).entries()) {
    expect(heading.y).toBeGreaterThan((headings[i]?.y ?? 0) + 40);
    expect(Math.abs(heading.x - (headings[0]?.x ?? 0))).toBeLessThanOrEqual(40);
  }
  const link = page.getByRole('button', { name: /^Apri p\. 34, Capitolo 03 - La struttura/ });
  await expect(link).toBeVisible();
  await expect(link).toContainText('Apri p. 34');
  await expect(page.getByRole('button', { name: /^Apri p\. 18, 2_Anatomia/ })).toContainText('Apri p. 18');
  await page.getByRole('button', { name: 'Pomeriggio', exact: true }).first().click();
  await expect(page.getByRole('button', { name: /^Apri, 2_Anatomia_vegetale_DV\.pdf/ })).toContainText('Apri');
  await expect(page.getByText('Slide Ufficiali Prof')).toHaveCount(0);
  await expect(page.getByText(/Pagina \d+/)).toHaveCount(0);
  await page.getByRole('button', { name: 'Mattino', exact: true }).first().click();
  await expect(page.getByText('40 min', { exact: true })).toBeVisible();
});

test('Oggi header, counters and the next days read cleanly without phases', async ({ page, pc }) => {
  await openToday(page, pc);
  await expect(page.locator('.study-header-actions').getByText(/^Botanica · /)).toBeVisible();
  const count = page.getByRole('button', { name: /^Botanica Mattino .* di 2 passi$/ });
  await expect(count).toContainText('0 di 2 passi');
  await page.getByRole('checkbox', { name: 'Leggi il capitolo sui tessuti e annota i termini nuovi.' }).check();
  await expect(count).toContainText('1 di 2 passi');
});

test('the step error button shows a tooltip on hover and on focus', async ({ page, pc }) => {
  await openToday(page, pc);
  const buttons = page.getByRole('button', { name: /^Registra un errore su: / });
  await expect(buttons).toHaveCount(2);
  const first = buttons.first();
  await first.hover();
  await expect(page.getByRole('tooltip')).toHaveText('Registra un errore');
  await page.mouse.move(0, 0);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  // Keyboard focus shows it too: the step without a file has the start button right before it.
  await page.getByRole('button', { name: 'Pomeriggio', exact: true }).first().click();
  await page.getByRole('button', { name: 'Avvia un Pomodoro su: Rivedi gli errori della giornata.' }).focus();
  await page.keyboard.press('Tab');
  await expect(
    page.getByRole('button', { name: 'Registra un errore su: Rivedi gli errori della giornata.' }),
  ).toBeFocused();
  await expect(page.getByRole('tooltip')).toHaveText('Registra un errore');
});

test('no step error button covers text or another button', async ({ page, pc }) => {
  await openToday(page, pc);
  for (const block of legibleDay.blocks) {
    await page
      .locator('[data-study-day]')
      .getByRole('button', { name: new RegExp(`^Botanica ${block.title} `) })
      .click();
    const buttons = page.getByRole('button', { name: /^Registra un errore su: / });
    await expect(buttons).toHaveCount(block.steps.length);
    const texts = await Promise.all(block.steps.map((step) => box(page.getByText(step.text, { exact: true }))));
    const marks = await Promise.all((await buttons.all()).map((button) => box(button)));
    for (const mark of marks) for (const text of texts) expect(intersects(mark, text)).toBe(false);
    for (const [i, a] of marks.entries()) for (const b of marks.slice(i + 1)) expect(intersects(a, b)).toBe(false);
  }
});

test('instrument columns, ticks, current step and timer follow the study day', async ({ page, pc }) => {
  await openToday(page, pc);
  const steps = page.locator('[data-study-day] li li').filter({ has: page.getByRole('checkbox') });
  await expect(steps).toHaveCount(2);
  for (let index = 0; index < 2; index++)
    await expect(steps.nth(index)).toContainText(String(index + 1).padStart(2, '0'));
  for (const viewport of [
    { width: 3840, height: 2160 },
    { width: 1920, height: 1080 },
  ]) {
    await page.setViewportSize(viewport);
    const day = await box(page.locator('[data-study-day]'));
    const dial = await box(page.locator('[data-study-dial]'));
    const next = await box(page.locator('[data-study-next]'));
    expect(day.x).toBeLessThan(dial.x);
    expect(dial.x).toBeLessThan(next.x);
    expect(Math.abs(day.y - dial.y)).toBeLessThan(8);
    expect(Math.abs(day.y - next.y)).toBeLessThan(8);
  }
  await page.getByRole('checkbox', { name: 'Leggi il capitolo sui tessuti e annota i termini nuovi.' }).check();
  await page.getByRole('checkbox', { name: 'Rileggi gli esempi come riscontro.' }).check();
  await page.getByRole('button', { name: 'Pomeriggio', exact: true }).first().click();
  const current = page.locator('li[data-current]');
  await expect(current).toContainText('Svolgi gli esercizi da 1 a 11.');
  await expect(current.getByRole('button', { name: /^Registra un errore su: / })).toBeVisible();
  await current.getByRole('checkbox').check();
  await expect(page.getByRole('button', { name: /^Botanica Pomeriggio .*1 di 3 passi$/ })).toBeVisible();
  await expect(page.locator('li[data-current]')).toContainText('Confronta con le soluzioni.');
  await page
    .locator('li[data-current]')
    .getByRole('button', { name: /^Registra un errore su: / })
    .click();
  await expect(page.getByRole('textbox', { name: /Riferimento/ })).toBeVisible();
  await expect(page.getByText('Svolgi gli esercizi da 1 a 11.')).not.toHaveCSS('font-family', /JetBrains Mono/);
  await expect(page.getByText('Svolgi gli esercizi da 1 a 11.')).toHaveCSS('font-family', /Urbanist/);
  await expect(page.getByRole('timer', { name: /tempo rimanente/i })).toHaveCSS('font-family', /JetBrains Mono/);
});

test('the instrument timer pauses the server and the subject selector saves its state', async ({ page, pc }) => {
  await openToday(page, pc);
  await expect(page.locator('.study-header-actions').getByText(/^Botanica · /)).toBeVisible();
  try {
    await page.getByRole('button', { name: 'Avvia Pomodoro' }).click();
    const paused = page.waitForResponse((response) => response.url().includes('pomodoro.pause') && response.ok());
    await page.getByRole('button', { name: 'Metti in pausa' }).click();
    await paused;
    const state = (await (await pc.get('/trpc/pomodoro.state')).json()).result.data;
    expect(state.pausedRemainingMs).toBeGreaterThan(0);
    const seconds = Math.ceil(state.pausedRemainingMs / 1000);
    await expect(page.getByRole('timer', { name: 'Tempo rimanente' })).toContainText(
      `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`,
    );
  } finally {
    await pc.post('/trpc/pomodoro.stop', { data: {} });
  }
  const subject = page.getByRole('button', { name: 'Materia: In corso' });
  await subject.click();
  const saved = page.waitForResponse((response) => response.url().includes('study.setSubject') && response.ok());
  await page.getByRole('option', { name: 'In pausa' }).click();
  await saved;
  try {
    await expect(page.getByRole('heading', { name: 'Nessun blocco da studiare oggi', exact: true })).toBeVisible();
    // Still a study day: the hours budget stays in the header.
    await expect(page.getByText(/ · Pomodoro [\d.]+ \+ [\d.]+$/)).toBeVisible();
  } finally {
    await pc.post('/trpc/study.setSubject', { data: { plan: 'example', id: 'a', state: 'active' } });
  }
});

test('on a day off the plan, Studia oggi opens the next open block', async ({ page, pc }) => {
  await openToday(page, pc);
  const tomorrow = (new Date().getDay() + 1) % 7;
  await pc.post('/trpc/study.setAvailability', { data: { weekdays: [tomorrow], maxSubjects: 1 } });
  try {
    await page.reload();
    const title = page.getByRole('heading', { name: 'Oggi non studi', exact: true });
    await expect(title).toBeVisible();
    // There is no day to redo.
    await expect(page.getByRole('button', { name: 'Rifai la giornata' })).toHaveCount(0);
    await expect(page.getByText('Alcuni blocchi sono da stimare')).toBeVisible();
    await expect(page.getByText(/ · Pomodoro [\d.]+ \+ [\d.]+$/)).toHaveCount(0);
    // The note on missing estimates sits on the empty state's axis, not alone at the left.
    const heading = await box(title);
    const note = await box(page.getByText('Alcuni blocchi sono da stimare'));
    expect(Math.abs(note.x + note.width / 2 - (heading.x + heading.width / 2))).toBeLessThan(4);
    // The materials are the next study day's: the card must not read as today's.
    const next = new Date();
    next.setDate(next.getDate() + 1);
    const label = next.toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric' });
    await expect(page.getByRole('heading', { name: `Materiali · Mattino · ${label}`, exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Studia oggi' }).click();
    await expect(title).toHaveCount(0);
    await expect(page.locator('[data-study-day]')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Materiali · Mattino', exact: true })).toBeVisible();
  } finally {
    await pc.post('/trpc/study.setAvailability', { data: { weekdays: [new Date().getDay()], maxSubjects: 1 } });
  }
});

test('the calculated strip replaces the time-of-day ruler', async ({ page, pc }) => {
  await openToday(page, pc);
  await expect(page.locator('[data-day-ruler]')).toHaveCount(0);
  await expect(page.getByText('Botanica · Mattino · in corso', { exact: true })).toBeVisible();
  await expect(page.getByText('Botanica · Pomeriggio', { exact: true })).toBeVisible();
  await expect(page.locator('[data-study-break]').first()).toBeVisible();
});

test('Studio scrolls only as far as its content: the timer digits do not stretch the page', async ({ page, pc }) => {
  await page.setViewportSize({ width: 3840, height: 2160 });
  await openToday(page, pc);
  await page.getByRole('button', { name: 'Avvia Pomodoro' }).click();
  try {
    await expect(page.getByRole('button', { name: 'Metti in pausa' })).toBeVisible();
    const { scroll, content } = await page.locator('[data-page-scroller]').evaluate((scroller) => {
      const panel = scroller.querySelector('[role="tabpanel"]') ?? scroller;
      const top = scroller.getBoundingClientRect().top - scroller.scrollTop;
      return { scroll: scroller.scrollHeight, content: panel.getBoundingClientRect().bottom - top };
    });
    // NumberRoll stacks every digit in a strip about 5000 px tall; the dial clips it (it once added 1600 px of scroll).
    expect(scroll - content).toBeLessThan(200);
  } finally {
    await pc.post('/trpc/pomodoro.stop', { data: {} });
  }
});

for (const tab of ['studio', 'piano']) {
  test(`${tab} shows the open block's steps without overlap, with short and multiline steps`, async ({ page, pc }) => {
    await page.setViewportSize({ width: 3840, height: 2160 });
    await openToday(page, pc, separatorDay);
    await page.getByRole('checkbox', { name: legibleDay.blocks[0].steps[0].text }).check();
    if (tab === 'piano') await page.getByRole('tab', { name: 'Piano', exact: true }).click();
    else {
      await expect(page.locator('li[data-current]')).toContainText('Rileggi gli esempi come riscontro.');
      const error = page.getByRole('button', { name: 'Registra un errore su: Rileggi gli esempi come riscontro.' });
      await error.focus();
      await expect(error).toBeFocused();
      await expect(error).toHaveCSS('opacity', '1');
    }
    const body = tab === 'piano' ? page.getByRole('tabpanel', { name: 'Piano' }) : page.locator('[data-study-day]');
    const heights: Record<string, number> = {};
    for (const block of separatorDay.blocks) {
      const row = body
        .getByRole('button', { name: new RegExp(`^${tab === 'piano' ? '' : 'Botanica '}${block.title}\\b`) })
        .first();
      if ((await row.getAttribute(tab === 'piano' ? 'aria-expanded' : 'aria-pressed')) !== 'true') await row.click();
      // Only the open block is listed, so no dashed boundary between blocks remains.
      const section = body.getByRole('heading', { name: block.title, level: 4 }).locator('..');
      await expect(section).toHaveCSS('border-top-width', '0px');
      const rows = section.locator('li');
      await expect(rows).toHaveCount(block.steps.length);
      await expect(rows.last()).toHaveCSS('border-bottom-width', '0px');
      for (let step = 0; step < block.steps.length - 1; step++) {
        await expect(rows.nth(step)).toHaveCSS('border-bottom-width', tab === 'studio' ? '1px' : '0px');
        if (tab === 'studio') await expect(rows.nth(step)).toHaveCSS('border-bottom-style', 'solid');
      }
      for (const [index, step] of block.steps.entries()) {
        const text = rows.nth(index).locator('span.flex-1');
        const textBox = await box(text);
        const rowBox = await box(rows.nth(index));
        expect(textBox.y).toBeGreaterThanOrEqual(rowBox.y);
        expect(textBox.y + textBox.height).toBeLessThanOrEqual(rowBox.y + rowBox.height + 1);
        expect(await text.evaluate((element) => element.scrollHeight <= element.clientHeight)).toBe(true);
        for (const action of await rows.nth(index).getByRole('button').all()) {
          const actionBox = await box(action);
          expect(intersects(actionBox, textBox)).toBe(false);
          expect(actionBox.x + actionBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 1);
        }
        heights[step.text] = textBox.height;
      }
    }
    const long = separatorDay.blocks.flatMap((block) => block.steps).find((step) => step.text.length > 300);
    expect(heights[long?.text ?? ''] ?? 0).toBeGreaterThan((heights['Scrivi tre righe di sintesi.'] ?? 1) * 2);
  });
}

test('decision 8: study_next shows only on the last block once every today block is done', async ({ page, pc }) => {
  await openToday(page, pc);
  // Keep today's budget tight enough that only legibleDay (Mattino, Pomeriggio, Chiusura) is scheduled today.
  expect((await pc.post('/trpc/study.setMix', { data: { hours: 2, mix: { 'example:a': 100 } } })).ok()).toBe(true);
  await page.reload();
  const nextButton = page.getByRole('button', { name: 'Vai alla prossima giornata', exact: true });
  const studyDay = page.locator('[data-study-day]');
  await expect(studyDay.getByRole('button', { name: /Chiusura/ }).first()).toBeVisible();
  await expect(studyDay.getByRole('button', { name: /Studio/ })).toHaveCount(0);
  const checkAndSync = async (label: string) => {
    await Promise.all([
      page.waitForResponse((response) => response.url().includes('study.setStep') && response.ok()),
      page.getByRole('checkbox', { name: label }).check(),
    ]);
  };

  // Complete last block (Chiusura) while Mattino and Pomeriggio are still open: study_next stays hidden.
  await studyDay
    .getByRole('button', { name: /Chiusura/ })
    .first()
    .click();
  await checkAndSync('Scrivi tre righe di sintesi.');
  await expect(nextButton).toHaveCount(0);

  // Complete first block (Mattino): Pomeriggio still has open steps, so study_next stays hidden.
  await studyDay
    .getByRole('button', { name: /Mattino/ })
    .first()
    .click();
  await checkAndSync('Leggi il capitolo sui tessuti e annota i termini nuovi.');
  await checkAndSync('Rileggi gli esempi come riscontro.');
  await expect(studyDay.getByRole('button', { name: /Mattino.*2 di 2 passi/ })).toBeVisible();
  await expect(nextButton).toHaveCount(0);

  // Complete remaining block (Pomeriggio): not the last block, so study_next stays hidden here too.
  await studyDay
    .getByRole('button', { name: /Pomeriggio/ })
    .first()
    .click();
  await checkAndSync('Svolgi gli esercizi da 1 a 11.');
  await checkAndSync('Confronta con le soluzioni.');
  await checkAndSync('Rivedi gli errori della giornata.');
  await expect(studyDay.getByRole('button', { name: /Pomeriggio.*3 di 3 passi/ })).toBeVisible();
  await expect(nextButton).toHaveCount(0);

  // Return to last block (Chiusura) now that every block is done -> study_next appears once.
  await studyDay
    .getByRole('button', { name: /Chiusura/ })
    .first()
    .click();
  await expect(nextButton).toHaveCount(1);
  await expect(nextButton).toBeVisible();

  // Re-opening an earlier done block must not show study_next on it either.
  await studyDay
    .getByRole('button', { name: /Mattino/ })
    .first()
    .click();
  await expect(nextButton).toHaveCount(0);
});

test('on a phone a long current step never runs under its minutes or buttons', async ({ page, pc }) => {
  const long =
    'Ridisegna la sezione della foglia, nomina epidermide, parenchima a palizzata e lacunoso, poi confronta con la figura.';
  const [first, ...rest] = legibleDay.blocks;
  if (!first) throw new Error('The fixture day has no block');
  const [step, ...steps] = first.steps;
  if (!step) throw new Error('The fixture block has no step');
  await openToday(page, pc, {
    ...legibleDay,
    blocks: [{ ...first, steps: [{ id: step.id, text: long, minutes: 20 }, ...steps] }, ...rest],
  });
  // Resized after opening: openToday waits for the desk block strip.
  await page.setViewportSize({ width: 375, height: 812 });
  const clear = async (row: Locator) => {
    // The glyph boxes, not the element box: words wider than a squeezed column are drawn outside it.
    const lines = await row.getByText(long).evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return [...range.getClientRects()].map(({ x, y, width, height }) => ({ x, y, width, height }));
    });
    const minutes = await box(row.getByText('20 min', { exact: true }));
    const buttons = await Promise.all((await row.getByRole('button').all()).map((button) => box(button)));
    for (const line of lines) for (const other of [minutes, ...buttons]) expect(intersects(line, other)).toBe(false);
    for (const button of buttons) expect(Math.min(button.width, button.height)).toBeGreaterThanOrEqual(44);
  };
  const current = page.locator('li[data-current]');
  await expect(current).toContainText(long);
  await clear(current);
  // Piano draws the same body with its own row layout.
  await page.getByRole('tab', { name: 'Piano', exact: true }).click();
  await page
    .getByRole('button', { name: /^Mattino / })
    .first()
    .click();
  const row = page.locator('li.study-row').filter({ hasText: long });
  await expect(row).toBeVisible();
  await clear(row);
});

test("Oggi names whose shift is in today's calendar, and adds nothing to the owner's events", async ({ page, pc }) => {
  const day = new Date().toLocaleDateString('sv-SE');
  const ids: string[] = [];
  const add = async (data: object) => {
    const response = await pc.post('/trpc/calendar.add', { data: { day, ...data } });
    expect(response.ok()).toBe(true);
    ids.push((await response.json()).result.data.id);
  };
  try {
    await add({ title: 'Turno', kind: 'shift', person: 'Persona A', start: '07:00', end: '15:00' });
    await add({ title: 'Dentista', start: '17:00' });
    await openToday(page, pc);
    await expect(page.getByText('07:00 Turno · Persona A', { exact: true })).toBeVisible();
    await expect(page.getByText('17:00 Dentista', { exact: true })).toBeVisible();
  } finally {
    for (const id of ids) await pc.post('/trpc/calendar.remove', { data: { id } });
  }
});

test('on the phone the first step comes before the appointments and "Rifai la giornata"', async ({ page, pc }) => {
  const day = new Date().toLocaleDateString('sv');
  const added = await pc.post('/trpc/calendar.add', { data: { title: 'Visita di prova', day, start: '09:30' } });
  expect(added.ok()).toBe(true);
  const { result } = await added.json();
  try {
    await openToday(page, pc);
    // After opening: the helper waits for the day strip, which only the desk has.
    await page.setViewportSize({ width: 375, height: 812 });
    const step = await box(page.locator('[data-study-day]').getByRole('checkbox').first());
    const redo = await box(page.getByRole('button', { name: 'Rifai la giornata' }));
    const event = await box(page.getByText('09:30 Visita di prova'));
    expect(step.y).toBeLessThan(812 / 2);
    expect(event.y).toBeGreaterThan(step.y);
    expect(redo.y).toBeGreaterThan(step.y);
    if (process.env.HUB_E2E_SHOTS) await page.screenshot({ path: join(process.env.HUB_E2E_SHOTS, 'today-375.png') });
  } finally {
    await pc.post('/trpc/calendar.remove', { data: { id: result.data.id } });
  }
});
