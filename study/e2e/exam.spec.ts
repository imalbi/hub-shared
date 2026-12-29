import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type APIRequestContext, type Page } from '../../../apps/e2e/tests/fixtures.ts';
import { PC_URL, fakeStoragePath } from '../../../apps/e2e/tests/hosts.ts';

const SHOTS = process.env.HUB_E2E_SHOTS;
const QUESTION = /\?$/;

async function arrange(pc: APIRequestContext) {
  const inbox = fakeStoragePath('study', 'in-arrivo');
  await mkdir(inbox, { recursive: true });
  await copyFile(new URL('../fixtures/example.json', import.meta.url), join(inbox, 'example.json'));
  expect((await pc.post('/trpc/study.activate', { data: { name: 'example.json' } })).ok()).toBe(true);
  for (const [index, name] of ['Foglia.pdf', 'Tessuti.pdf'].entries()) {
    await writeFile(fakeStoragePath('study', 'materiali', name), 'invented');
    const saved = await pc.post('/trpc/study.saveResource', {
      data: { planId: 'example', subjectId: 'a', title: `Dispensa ${index}`, kind: 'pdf', path: name, folder: 0 },
    });
    expect(saved.ok()).toBe(true);
  }
}

const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}-${page.viewportSize()?.width}.png`) });
};

const question = (page: Page) => page.getByRole('heading', { level: 2, name: QUESTION });
const answerBox = (page: Page) => page.getByRole('textbox', { name: 'La tua risposta' });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const outcome = (page: Page, name: string) => page.getByRole('heading', { level: 2, name, exact: true });

async function reply(page: Page, text: string) {
  await answerBox(page).fill(text);
  await button(page, 'Rispondi').click();
}

async function errorsOf(pc: APIRequestContext) {
  const body: { result: { data: unknown[] } } = await (await pc.get('/trpc/study.errors')).json();
  return body.result.data;
}

for (const viewport of [
  { width: 375, height: 812 },
  { width: 1440, height: 900 },
]) {
  const phone = viewport.width === 375;

  test(`a whole exam: follow-up skipped, model silent then retried, errors marked, at ${viewport.width}`, async ({
    page,
    pc,
  }) => {
    await arrange(pc);
    await page.setViewportSize(viewport);
    await page.goto(`${PC_URL}/desk/studio?tab=ripasso`);
    await expect(button(page, '5')).toHaveAttribute('aria-pressed', 'true');
    await shot(page, '01-card');
    await button(page, '3').click();
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/trpc/*study.exam.start*', async (route) => {
      await held;
      await route.continue();
    });
    await button(page, 'Inizia').click();
    await expect(page.getByRole('paragraph').filter({ hasText: 'Sto preparando la domanda' })).toBeVisible();
    await shot(page, '02-asking');
    release();
    await expect(question(page)).toBeFocused();
    await expect(page.getByText('Domanda 1 di 3')).toBeAttached();
    await page.unroute('**/trpc/*study.exam.start*');

    // Nothing of the source before he has answered.
    await expect(page.getByText(/«Attraverso/)).toHaveCount(0);
    await expect(button(page, 'Rispondi')).toBeDisabled();
    await answerBox(page).fill('Sotto c’è meno sole, ho detto a metà.');
    await shot(page, '03-question');
    const reply1 = button(page, 'Rispondi');
    const box = await reply1.boundingBox();
    if (!box) throw new Error('Rispondi is not laid out');
    expect(box.height).toBeGreaterThanOrEqual(44);
    if (phone) expect(viewport.height - (box.y + box.height)).toBeLessThanOrEqual(24);

    let judge = () => {};
    const judging = new Promise<void>((resolve) => {
      judge = resolve;
    });
    await page.route('**/trpc/*study.exam.answer*', async (route) => {
      await judging;
      await route.continue();
    });
    await reply1.click();
    await expect(answerBox(page)).not.toBeEditable();
    await shot(page, '04-judging');
    judge();
    await expect(outcome(page, 'Incompleta')).toBeFocused();
    await page.unroute('**/trpc/*study.exam.answer*');
    await expect(page.getByText('Lo scambio dei gas', { exact: false })).toBeVisible();
    await expect(page.getByText(/^«Attraverso gli stomi/)).toBeVisible();
    await expect(page.getByText(/^(Foglia|Tessuti)\.pdf, pagina \d$/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Apri il PDF' })).toHaveCount(phone ? 0 : 1);
    await expect(page.getByText('E di notte, cosa fanno gli stomi?')).toBeVisible();
    await shot(page, '05-judgment-follow-up');

    // The follow-up is skipped: no outcome, the next main question comes.
    await button(page, 'Salta').click();
    await expect(page.getByText('Domanda 2 di 3')).toBeAttached();
    await expect(question(page)).toBeFocused();

    // The model is silent: the answer is kept and judged on the retry.
    await reply(page, 'La risposta di silenzio.');
    await expect(outcome(page, 'Il modello non risponde.')).toBeFocused();
    await expect(page.getByText('La risposta di silenzio.')).toBeVisible();
    await shot(page, '06-model-silent');
    await button(page, 'Riprova').click();
    await expect(outcome(page, 'Sbagliata')).toBeFocused();
    await shot(page, '07-judgment');
    await button(page, 'Prossima domanda').click();

    // A send that fails keeps the text, through a reload too.
    await page.route('**/trpc/*study.exam.answer*', (route) => route.abort());
    await expect(page.getByText('Domanda 3 di 3')).toBeAttached();
    await reply(page, 'So tutto di questa pagina.');
    await expect(page.getByRole('alert')).toContainText('Il testo è ancora qui');
    await shot(page, '08-send-failed');
    await page.unroute('**/trpc/*study.exam.answer*');
    await page.reload();
    await expect(page.getByText("C'è un'interrogazione aperta su Botanica.")).toBeVisible();
    await shot(page, '09-card-open');
    await button(page, 'Continua').click();
    await expect(answerBox(page)).toHaveValue('So tutto di questa pagina.');
    await button(page, 'Rispondi').click();
    await expect(outcome(page, 'Centrata')).toBeFocused();
    await expect(button(page, 'Segna tra gli errori')).toHaveCount(0);
    await button(page, 'Vedi il riepilogo').click();

    await expect(outcome(page, 'Da riguardare')).toBeFocused();
    await expect(page.getByRole('listitem').filter({ hasText: 'Incompleta' })).toContainText(/pagina \d/);
    await expect(page.getByRole('listitem').filter({ hasText: 'Sbagliata' })).toBeVisible();
    await expect(page.getByRole('listitem').filter({ hasText: 'Centrata' })).toBeVisible();
    await expect(page.getByRole('listitem').filter({ hasText: 'E di notte' })).toHaveCount(0);
    await expect(page.getByText(/%|punteggio|risposte giuste/i)).toHaveCount(0);
    await shot(page, '10-summary');
    await button(page, 'Segna tutte tra gli errori').click();
    await expect(button(page, 'Segnate tra gli errori')).toBeDisabled();
    await expect(page.getByRole('listitem').filter({ hasText: 'Segnata tra gli errori' })).toHaveCount(2);
    expect(await errorsOf(pc)).toHaveLength(2);
    await shot(page, '11-summary-saved');
    await button(page, 'Altre 3 domande').click();
    await expect(page.getByText('Domanda 1 di 3')).toBeAttached();
  });

  test(`closing early sums up what was answered, or goes back with nothing, at ${viewport.width}`, async ({
    page,
    pc,
  }) => {
    await arrange(pc);
    await page.setViewportSize(viewport);
    await page.goto(`${PC_URL}/desk/studio?tab=ripasso`);
    await button(page, 'Inizia').click();
    await expect(question(page)).toBeVisible();
    await button(page, "Chiudi l'interrogazione").click();
    await expect(button(page, 'Inizia')).toBeVisible();

    await button(page, 'Inizia').click();
    await expect(question(page)).toBeVisible();
    await button(page, 'Non lo so').click();
    await expect(outcome(page, 'Non lo so')).toBeFocused();
    await shot(page, '12-dont-know');
    // A reload after a judgment shows the next question.
    await page.reload();
    await button(page, 'Continua').click();
    await expect(page.getByText('Domanda 2 di 5')).toBeAttached();
    await button(page, "Chiudi l'interrogazione").click();
    await expect(outcome(page, 'Da riguardare')).toBeVisible();
    await expect(page.getByRole('listitem')).toHaveCount(1);
    await shot(page, '13-closed-early');
    await button(page, 'Chiudi il riepilogo').click();
    await expect(button(page, 'Inizia')).toBeVisible();
  });
}

test('what stops a start is said on the card', async ({ page, pc }) => {
  await arrange(pc);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`${PC_URL}/desk/studio?tab=ripasso`);
  // Astronomia has no PDF among its resources.
  await button(page, 'Astronomia').click();
  await button(page, 'Inizia').click();
  await expect(page.getByRole('alert').first()).toContainText('Per Astronomia non trovo PDF');
  await shot(page, '14-no-material');

  // Another subject opened elsewhere while this page still offers to start.
  const other = await pc.post('/trpc/study.exam.start', { data: { planId: 'example', subjectId: 'a' } });
  expect(other.ok()).toBe(true);
  await button(page, 'Inizia').click();
  await expect(page.getByRole('alert').first()).toContainText("C'è già un'interrogazione aperta");
  await expect(button(page, 'Continua')).toBeVisible();
  await shot(page, '15-conflict');
});

for (const viewport of [
  { width: 375, height: 812 },
  { width: 1440, height: 900 },
])
  test(`a folder instead of a subject, the question read aloud and the answer spoken, at ${viewport.width}`, async ({
    page,
    pc,
  }) => {
    await arrange(pc);
    // The transcription itself is the shell's, tested there; the fake PC has the voice off.
    let heard: string | null = null;
    await page.route('**/trpc/voice.transcribeClip*', (route) =>
      heard === null ? route.abort() : route.fulfill({ json: [{ result: { data: { text: heard } } }] }),
    );
    // The headless browser has no voices: one of the device, and one that would send the question out.
    await page.addInitScript(() => {
      const spoken: string[] = [];
      Object.assign(window, {
        spoken,
        SpeechSynthesisUtterance: class {
          text: string;
          voice: { name: string } | null = null;
          constructor(text: string) {
            this.text = text;
          }
        },
      });
      const voices = [
        { name: 'cloud', lang: 'it-IT', localService: false },
        { name: 'device', lang: 'it-IT', localService: true },
      ];
      Object.defineProperty(window, 'speechSynthesis', {
        value: {
          getVoices: () => voices,
          addEventListener: () => {},
          removeEventListener: () => {},
          cancel: () => {},
          speak: (said: { text: string; voice: { name: string } }) => spoken.push(`${said.voice.name}: ${said.text}`),
        },
      });
    });
    await page.setViewportSize(viewport);
    await page.goto(`${PC_URL}/desk/studio?tab=ripasso`);
    await page.getByRole('button', { name: 'Oppure una cartella' }).click();
    await page.getByRole('option', { name: /PDF$/ }).click();
    await expect(page.getByRole('group', { name: 'Materia' }).getByRole('button', { pressed: true })).toHaveCount(0);
    await shot(page, '20-folder');
    await button(page, '3').click();
    await button(page, 'Inizia').click();
    const asked = await question(page).textContent();

    await button(page, 'Ascolta la domanda').click();
    expect(await page.evaluate(() => Reflect.get(window, 'spoken'))).toEqual([`device: ${asked}`]);

    await answerBox(page).fill('Secondo me');
    await button(page, 'Parla').click();
    // MediaRecorder hands over its first piece after 250 ms.
    await page.waitForTimeout(450);
    await button(page, 'Ferma registrazione').click();
    // A failure is said over the full-screen dialog, and nothing written is lost.
    await expect(page.getByText('Trascrizione non riuscita')).toBeVisible();
    await shot(page, '21-voice-failed');
    await expect(answerBox(page)).toHaveValue('Secondo me');

    // Escape throws the recording away; the exam under it stays open.
    await button(page, 'Parla').click();
    await expect(button(page, 'Ferma registrazione')).toBeFocused();
    await shot(page, '21-voice-recording');
    await page.keyboard.press('Escape');
    await expect(button(page, 'Ferma registrazione')).toHaveCount(0);
    await expect(answerBox(page)).toHaveValue('Secondo me');
    await expect(button(page, 'Parla')).toBeFocused();

    heard = 'le foglie in alto fanno più ombra';
    await button(page, 'Parla').click();
    await expect(button(page, 'Ferma registrazione')).toBeVisible();
    // Typed while it records: the spoken words go after it, not over it.
    await answerBox(page).fill('Secondo me, in breve,');
    await page.waitForTimeout(450);
    await button(page, 'Ferma registrazione').click();
    await expect(answerBox(page)).toHaveValue('Secondo me, in breve, le foglie in alto fanno più ombra');
    await shot(page, '22-spoken');
    await button(page, 'Rispondi').click();
    await expect(page.getByRole('button', { name: /Prossima domanda|Salta/ }).first()).toBeVisible();
    // The error log is kept by study day: a folder has none.
    await expect(button(page, 'Segna tra gli errori')).toHaveCount(0);
  });
