import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { APIRequestContext, Page } from '../../../apps/e2e/tests/fixtures.ts';
import { expect, test } from '../../../apps/e2e/tests/fixtures.ts';
import { fakeStoragePath } from '../../../apps/e2e/tests/hosts.ts';
import { legibleDay, legiblePlan } from './study-fixtures.ts';

const FIFTY_TEN = { focusMinutes: 50, shortBreakMinutes: 10, longBreakMinutes: 15, longBreakEvery: 0, sound: true };

async function openToday(page: Page, pc: APIRequestContext) {
  const db = new DatabaseSync(fakeStoragePath('modules', 'study.db'));
  db.prepare("DELETE FROM progress WHERE plan_id IN ('example', '*')").run();
  db.prepare("DELETE FROM preferences WHERE plan_id = '*'").run();
  db.close();
  const inbox = fakeStoragePath('study', 'in-arrivo');
  await mkdir(inbox, { recursive: true });
  await writeFile(join(inbox, 'legible.json'), JSON.stringify(await legiblePlan(legibleDay)));
  expect((await pc.post('/trpc/study.activate', { data: { name: 'legible.json' } })).ok()).toBe(true);
  expect((await pc.post('/trpc/study.setMix', { data: { hours: 10, mix: { 'example:a': 100 } } })).ok()).toBe(true);
  expect(
    (await pc.post('/trpc/study.setAvailability', { data: { weekdays: [new Date().getDay()], maxSubjects: 1 } })).ok(),
  ).toBe(true);
  expect((await pc.post('/trpc/pomodoro.configure', { data: FIFTY_TEN })).ok()).toBe(true);
  await page.goto('/desk/studio');
  await expect(page.getByRole('heading', { name: /Oggi · /, level: 2 })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Mattino', exact: true }).first()).toBeVisible();
}

const timeText = (page: Page) => page.getByRole('timer', { name: 'Tempo rimanente' }).locator(':scope > .sr-only');

async function dragDial(page: Page, angles: number[]) {
  const dial = page.getByRole('slider', { name: 'Durata della prossima sessione' });
  await expect(dial).toBeVisible();
  const box = await dial.boundingBox();
  if (!box) throw new Error('Dial has no box');
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const r = box.width * 0.46;
  const point = (deg: number) => {
    const rad = (deg * Math.PI) / 180;
    return { x: cx + r * Math.sin(rad), y: cy - r * Math.cos(rad) };
  };
  const start = point(angles[0]);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  for (const deg of angles.slice(1)) {
    const next = point(deg);
    await page.mouse.move(next.x, next.y, { steps: 4 });
  }
  await page.mouse.up();
}

test('dragging the dial to 40 minutes starts startFor with tag, keeps settings, and goes read-only', async ({
  page,
  pc,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const before = (await (await pc.get('/trpc/pomodoro.state')).json()).result.data.settings;
  await openToday(page, pc);
  try {
    const slider = page.getByRole('slider', { name: 'Durata della prossima sessione' });
    await expect(slider).toBeVisible();
    await expect(slider).toHaveAttribute('aria-valuemin', '5');
    await expect(slider).toHaveAttribute('aria-valuemax', '1440');
    await expect(slider).toHaveAttribute('aria-valuenow', '50');
    await expect(timeText(page)).toHaveText('50:00');
    await expect(page.getByText('prossima sessione', { exact: true })).toBeVisible();

    await dragDial(page, [300, 270, 240]);
    await expect(slider).toHaveAttribute('aria-valuenow', '40');
    await expect(slider).toHaveAttribute('aria-valuetext', '40 minuti');
    await expect(timeText(page)).toHaveText('40:00');
    await expect(page.getByText('solo questa, di solito 50', { exact: true })).toBeVisible();

    const started = page.waitForRequest((req) => req.url().includes('/trpc/pomodoro.startFor'));
    await page.getByRole('button', { name: 'Avvia Pomodoro' }).click();
    const request = await started;
    const body = request.postDataJSON();
    expect(body['0'] ?? body).toMatchObject({ minutes: 40, tag: expect.stringMatching(/^study\//) });

    await expect(page.getByRole('button', { name: 'Metti in pausa' })).toBeVisible();
    await expect(page.getByRole('slider', { name: 'Durata della prossima sessione' })).toHaveCount(0);
    await expect(page.locator('.instrument-dial-hit')).toHaveCount(0);
    await expect(page.locator('.instrument-dial-knob')).toHaveCount(0);

    const running = (await (await pc.get('/trpc/pomodoro.state')).json()).result.data;
    expect(running.phase).toBe('focus');
    expect(running.durationMs).toBe(40 * 60_000);
    expect(running.tag).toMatch(/^study\//);
    expect(running.settings.focusMinutes).toBe(50);

    await page.getByRole('button', { name: 'Ferma' }).click();
    await expect(slider).toHaveAttribute('aria-valuenow', '50');
    await expect(timeText(page)).toHaveText('50:00');
    await expect(page.getByText('prossima sessione', { exact: true })).toBeVisible();
  } finally {
    const state = (await (await pc.get('/trpc/pomodoro.state')).json()).result.data;
    if (state.phase !== 'idle') await pc.post('/trpc/pomodoro.stop', { data: {} });
    await pc.post('/trpc/pomodoro.configure', { data: before });
  }
});

test('dragging across twelve goes past an hour and keyboard controls adjust the duration', async ({ page, pc }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const before = (await (await pc.get('/trpc/pomodoro.state')).json()).result.data.settings;
  await openToday(page, pc);
  try {
    const slider = page.getByRole('slider', { name: 'Durata della prossima sessione' });
    await dragDial(page, [300, 330, 0, 30]);
    await expect(slider).toHaveAttribute('aria-valuenow', '65');
    await expect(timeText(page)).toHaveText('65:00');
    await expect(page.locator('.instrument-dial-lap')).toBeVisible();

    await slider.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(slider).toHaveAttribute('aria-valuenow', '60');
    await page.keyboard.press('PageDown');
    await expect(slider).toHaveAttribute('aria-valuenow', '45');
    await page.keyboard.press('PageUp');
    await expect(slider).toHaveAttribute('aria-valuenow', '60');
    await page.keyboard.press('ArrowUp');
    await expect(slider).toHaveAttribute('aria-valuenow', '65');
    await page.keyboard.press('Home');
    await expect(slider).toHaveAttribute('aria-valuenow', '5');
    await expect(timeText(page)).toHaveText('05:00');
    await page.keyboard.press('ArrowDown');
    await expect(slider).toHaveAttribute('aria-valuenow', '5');
  } finally {
    await pc.post('/trpc/pomodoro.configure', { data: before });
  }
});

test('Oggi waits for the day instead of saying there is nothing to study', async ({ page, pc }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/study\.daysById/, async (route) => {
    await held;
    await route.continue();
  });
  await openToday(page, pc);
  // The blocks are known, their steps are not here yet.
  await expect(page.getByRole('status', { name: 'Caricamento' }).first()).toBeVisible();
  await expect(page.getByText('Nessun blocco da studiare oggi')).toHaveCount(0);
  await expect(page.getByRole('slider', { name: 'Durata della prossima sessione' })).toHaveCount(0);
  release();
  await expect(page.getByRole('slider', { name: 'Durata della prossima sessione' })).toBeVisible();
});

test('starting without dragging calls startTagged, and the dial center does not block scrolling', async ({
  page,
  pc,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const before = (await (await pc.get('/trpc/pomodoro.state')).json()).result.data.settings;
  await openToday(page, pc);
  try {
    const slider = page.getByRole('slider', { name: 'Durata della prossima sessione' });
    const hitInfo = await slider.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const center = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      const r = rect.width * 0.46;
      const topEdge = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2 - r);
      return {
        centerIsHit: center?.classList.contains('instrument-dial-hit') ?? false,
        topEdgeIsHit: topEdge?.classList.contains('instrument-dial-hit') ?? false,
      };
    });
    expect(hitInfo).toEqual({ centerIsHit: false, topEdgeIsHit: true });

    let calledStartFor = false;
    page.on('request', (req) => {
      if (req.url().includes('/trpc/pomodoro.startFor')) calledStartFor = true;
    });
    const tagged = page.waitForRequest((req) => req.url().includes('/trpc/pomodoro.startTagged'));
    await page.getByRole('button', { name: 'Avvia Pomodoro' }).click();
    await tagged;
    expect(calledStartFor).toBe(false);
  } finally {
    const state = (await (await pc.get('/trpc/pomodoro.state')).json()).result.data;
    if (state.phase !== 'idle') await pc.post('/trpc/pomodoro.stop', { data: {} });
    await pc.post('/trpc/pomodoro.configure', { data: before });
  }
});
