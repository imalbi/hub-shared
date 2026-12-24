import { rmSync, writeFileSync } from 'node:fs';
import { openPalette, settled } from '../../../apps/e2e/tests/dock.ts';
import { expect, test } from '../../../apps/e2e/tests/fixtures.ts';
import { SERVER_URL } from '../../../apps/e2e/tests/hosts.ts';
import { llmOffFile, opinionHoldFile } from './hold.ts';
import { z } from '../../../apps/server/src/core/module.ts';
import { fakePostings, listRows } from './fake-postings.ts';
import { holdButton } from './support.ts';

test.describe('Annunci grouped by Possibilità', () => {
  type Possibility = 'alta' | 'media' | 'bassa' | 'fuori';
  const fixture: {
    title: string;
    company: string;
    total: number;
    possibility: Possibility;
    unverified?: string[];
    applied?: boolean;
  }[] = [
    { title: 'Gruppo Alfa uno', company: 'Alfa Srl', total: 20, possibility: 'alta' },
    { title: 'Gruppo Alfa due', company: 'Beta Srl', total: 22, possibility: 'alta' },
    { title: 'Gruppo Media uno', company: 'Gamma Srl', total: 12, possibility: 'media', unverified: ['RAL'] },
    { title: 'Gruppo Media due', company: 'Delta Srl', total: 18, possibility: 'media', unverified: ['RAL'] },
    { title: 'Gruppo Bassa uno', company: 'Zeta Srl', total: 30, possibility: 'bassa' },
    { title: 'Gruppo Bassa due', company: 'Eta Srl', total: 7, possibility: 'bassa' },
    { title: 'Gruppo Fuori uno', company: 'Iota Srl', total: 28, possibility: 'fuori' },
    { title: 'Gruppo Gia candidato', company: 'Theta Srl', total: 25, possibility: 'fuori', applied: true },
  ];

  test('bulk archive requires a hold and archives only the collapsed fuori group', async ({ page, pc }) => {
    await page.setViewportSize({ width: 3840, height: 2160 });
    const schema = z.object({
      result: z.object({
        data: z.object({
          jobs: z.array(
            z.object({
              key: z.string(),
              archivedAt: z.number().nullable(),
              deletedAt: z.number().nullable(),
              application: z.unknown().nullable(),
            }),
          ),
        }),
      }),
    });
    const readJobs = async () => schema.parse(await (await pc.get('/trpc/lavoro.list')).json()).result.data.jobs;
    const keys: string[] = [];
    for (let index = 0; index < 5; index++) {
      const response = await pc.post('/trpc/lavoro.importSave', {
        data: {
          job: {
            title: `Archiviazione gruppo ${index}`,
            company: 'Fixture Srl',
            url: `https://example.com/bulk-archive-${index}`,
          },
        },
      });
      expect(response.ok()).toBe(true);
      const result = z
        .object({ result: z.object({ data: z.object({ key: z.string() }) }) })
        .parse(await response.json());
      keys.push(result.result.data.key);
    }
    const outsideKeys = keys.slice(0, 2);
    const possibilities = ['fuori', 'fuori', 'alta', 'media', 'bassa'] as const;
    await fakePostings(page, async () =>
      (await listRows(pc))
        .filter((job) => keys.includes(job.key))
        .map((job) => ({
          ...job,
          opinion: {
            verdict: possibilities[keys.indexOf(job.key)],
            possibility: possibilities[keys.indexOf(job.key)],
            codes: [],
            unverified: [],
            outdated: false,
          },
        })),
    );
    try {
      await page.goto('/desk/ricerca');
      const group = page.getByRole('region', { name: 'Fuori dai vincoli 2' });
      await expect(group.getByRole('button', { name: 'Mostra' })).toBeVisible();
      await expect(group.locator('[data-posting-key]')).toHaveCount(0);
      const archive = group.getByRole('button', {
        name: 'Tieni premuto per archiviare tutti gli annunci fuori dai vincoli',
      });
      let requests = 0;
      page.on('request', (request) => {
        if (request.url().includes('lavoro.setFlag')) requests++;
      });
      await archive.click();
      expect(requests).toBe(0);
      await expect(group.getByRole('heading', { name: 'Fuori dai vincoli 2' })).toBeVisible();
      expect((await readJobs()).filter((job) => keys.includes(job.key) && job.archivedAt !== null)).toHaveLength(0);
      await expect(group).toHaveScreenshot('lavoro-fuori-bulk-archive.png');
      await holdButton(page, archive);
      await expect(group).toHaveCount(0);
      await expect
        .poll(async () =>
          (await readJobs())
            .filter((job) => keys.includes(job.key) && job.archivedAt !== null)
            .map((job) => job.key)
            .toSorted(),
        )
        .toEqual(outsideKeys.toSorted());
      for (const name of ['Possibilità alta 1', 'Possibilità media 1', 'Possibilità bassa 1']) {
        const otherGroup = page.getByRole('region', { name, exact: true });
        await expect(otherGroup.getByRole('heading', { name, exact: true })).toBeVisible();
        await expect(otherGroup.getByRole('button', { name: /Tieni premuto per archiviare tutti/ })).toHaveCount(0);
      }
    } finally {
      await pc.post('/trpc/lavoro.setFlag', { data: { keys, flag: 'deleted', value: true } });
    }
  });

  test('scrolling loads the next page inside its own group, above the closed Fuori', async ({ page, pc }) => {
    await page.setViewportSize({ width: 3840, height: 2160 });
    await page.goto('/desk/ricerca');
    await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
    await expect(page.getByRole('button', { name: /^Da valutare \d+$/ })).toBeVisible({ timeout: 10000 });
    await fakePostings(page, async () => {
      const [base] = await listRows(pc);
      if (!base) return [];
      return Array.from({ length: 122 }, (_, i) => {
        const possibility = i < 120 ? ('bassa' as const) : ('fuori' as const);
        return {
          ...base,
          key: `scroll-fixture-${i}`,
          title: `Scorrimento ${i}`,
          total: 200 - i,
          archivedAt: null,
          deletedAt: null,
          blacklistRule: null,
          application: null,
          companyApplications: [],
          opinion: { verdict: possibility, possibility, codes: [], unverified: [], outdated: false },
        };
      });
    });
    // The second page fails once: the list must offer a manual retry instead of asking again in a loop.
    let failures = 0;
    await page.route('**/trpc/*', async (route) => {
      const url = decodeURIComponent(route.request().url());
      if (failures === 0 && url.includes('lavoro.page') && url.includes('"offset":50')) {
        failures++;
        return route.abort();
      }
      return route.fallback();
    });
    await page.reload();
    const low = page.getByRole('region', { name: 'Possibilità bassa 120', exact: true });
    const outside = page.getByRole('region', { name: 'Fuori dai vincoli 2', exact: true });
    const cards = low.locator('[data-posting-key]');
    await expect(cards).toHaveCount(50);
    const retry = page.getByRole('button', { name: 'Mostra altri annunci', exact: true });
    await expect(retry).toHaveCount(0);

    await cards.last().scrollIntoViewIfNeeded();
    await outside.scrollIntoViewIfNeeded();
    await expect(retry).toBeVisible();
    const [retryBox, outsideBox] = [await retry.boundingBox(), await outside.boundingBox()];
    expect(retryBox!.y + retryBox!.height).toBeLessThanOrEqual(outsideBox!.y);
    await retry.click();
    await expect(cards).toHaveCount(100);

    await outside.scrollIntoViewIfNeeded();
    await expect(cards).toHaveCount(120);
    await expect(page.getByText('Carico altri annunci')).toHaveCount(0);
    await expect(outside.locator('[data-posting-key]')).toHaveCount(0);
  });

  test('groups with their counts, the sort switch, closed groups and navigation order', async ({ page, pc }) => {
    await page.setViewportSize({ width: 3840, height: 2160 });
    // The list is rewritten in the browser so the groups do not depend on what other specs left in the shared database.
    const openWithFixture = async () => {
      await page.goto('/desk/ricerca');
      await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
      await expect(page.getByRole('button', { name: /^Da valutare \d+$/ })).toBeVisible({ timeout: 10000 });
      await fakePostings(page, async () => {
        const [base] = await listRows(pc);
        if (!base) return [];
        return fixture.map((row, i) => ({
          ...base,
          key: `group-fixture-${i}`,
          title: row.title,
          company: row.company,
          total: row.total,
          score: row.total,
          firstSeen: 1000 + i,
          postedAt: 1000 + i,
          archivedAt: null,
          deletedAt: null,
          blacklistRule: null,
          application: null,
          companyApplications: row.applied ? [{ title: 'Altro ruolo', appliedAt: 5, status: 'pending' as const }] : [],
          opinion: {
            verdict: row.possibility,
            possibility: row.possibility,
            codes: [],
            unverified: row.unverified ?? [],
            outdated: false,
          },
        }));
      });
      await page.evaluate(() => sessionStorage.clear());
      await page.reload();
      await expect(page.getByRole('heading', { name: /^Possibilità alta/ })).toBeVisible();
    };
    await openWithFixture();

    // P7: default sort name and the Interesse badge
    await expect(page.getByRole('button', { name: 'Ordina: Possibilità, poi interesse' })).toBeVisible();
    await expect(page.getByRole('img', { name: 'Interesse 22' })).toBeVisible();

    // P5: each count equals its cards; bassa is open, fuori is closed, and no Già candidato group exists
    const section = (name: RegExp) => page.getByRole('region', { name });
    await expect(page.getByRole('heading', { name: 'Possibilità alta 2' })).toBeVisible();
    await expect(section(/^Possibilità alta/).locator('[data-posting-key]')).toHaveCount(2);
    await expect(page.getByRole('heading', { name: 'Possibilità media 2' })).toBeVisible();
    await expect(section(/^Possibilità media/).locator('[data-posting-key]')).toHaveCount(2);
    await expect(page.getByRole('heading', { name: 'Possibilità bassa 2' })).toBeVisible();
    await expect(section(/^Possibilità bassa/).locator('[data-posting-key]')).toHaveCount(2);
    await expect(page.getByRole('heading', { name: 'Fuori dai vincoli 2' })).toBeVisible();
    await expect(page.getByRole('heading', { name: /^Già candidato/ })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: /Senza parere/ })).toHaveCount(0);

    // P6: the missing-fact line is "Non detto", the old line is gone
    await expect(section(/^Possibilità media/).getByText('Non detto: RAL', { exact: true })).toHaveCount(2);
    await expect(page.getByText(/Da chiedere/)).toHaveCount(0);

    // Inside a group: Interesse descending, even in bassa
    await expect(section(/^Possibilità alta/).getByRole('heading', { level: 4 })).toHaveText([
      'Gruppo Alfa due',
      'Gruppo Alfa uno',
    ]);
    await expect(section(/^Possibilità bassa/).getByRole('heading', { level: 4 })).toHaveText([
      'Gruppo Bassa uno',
      'Gruppo Bassa due',
    ]);

    // Closed on load, Mostra opens both fuori postings (keeping the Già candidato badge), and reload keeps it open
    await expect(page.getByText('Gruppo Fuori uno')).toHaveCount(0);
    await expect(page.getByText('Gruppo Gia candidato')).toHaveCount(0);
    await section(/^Fuori dai vincoli/)
      .getByRole('button', { name: 'Mostra' })
      .click();
    await expect(page.getByText('Gruppo Fuori uno')).toBeVisible();
    await expect(section(/^Fuori dai vincoli/).getByText('Gruppo Gia candidato')).toBeVisible();
    await expect(section(/^Fuori dai vincoli/).getByText('Già candidato')).toHaveCount(1);
    await page.reload();
    await expect(page.getByText('Gruppo Fuori uno')).toBeVisible();
    await section(/^Fuori dai vincoli/)
      .getByRole('button', { name: 'Nascondi' })
      .click();
    await expect(page.getByText('Gruppo Fuori uno')).toHaveCount(0);
    await expect(page.getByText('Gruppo Gia candidato')).toHaveCount(0);

    // The arrows follow the visible order and skip the closed groups
    await page.getByText('Gruppo Alfa uno').click();
    const dialog = page.locator('dialog[open]');
    await expect(dialog.getByText('2 di 6')).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await expect(dialog.getByText('3 di 6')).toBeVisible();
    await expect(dialog.getByRole('heading', { name: 'Gruppo Media due' })).toBeVisible();
    await page.keyboard.press('Escape');

    // Choosing Interesse removes the headings and gives a flat list by score
    await page.getByRole('button', { name: 'Ordina: Possibilità, poi interesse' }).click();
    await page.getByRole('option', { name: 'Interesse', exact: true }).click();
    await expect(page.getByRole('heading', { name: /Possibilità alta/ })).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 4 }).first()).toHaveText('Gruppo Bassa uno');
  });
});

test('the agent read queries are in the registry and out of the command palette', async ({ page, pc }) => {
  const registry = (await (await pc.get('/trpc/registry.list')).json()).result.data;
  for (const path of ['lavoro.posting', 'lavoro.shortlist', 'lavoro.shortlistPage'])
    expect(registry.some((item: { path: string; kind: string }) => item.path === path && item.kind === 'query')).toBe(
      true,
    );
  await page.goto('/desk');
  const { dock, field } = await openPalette(page);
  for (const label of ['Leggi annuncio', 'Elenco breve', 'Elenco paginato']) {
    await field.fill(label);
    await expect(dock.getByRole('option', { name: new RegExp(label) })).toHaveCount(0);
  }
});

test.describe('Candidature cards: days sent, last mail, next interview', () => {
  // Pinned so the interview time reads the same on any machine: 14:00 UTC is 15:00 in Rome.
  test.use({ timezoneId: 'Europe/Rome' });
  const day = 86_400_000;
  const now = Date.UTC(2026, 10, 16, 12);
  const interviewAt = Date.UTC(2026, 10, 19, 14);
  const application = (daysAgo: number, extra: object = {}) => ({
    appliedAt: now - daysAgo * day,
    status: 'pending',
    closedAt: null,
    reason: null,
    notes: null,
    interviews: [],
    lastMail: null,
    ...extra,
  });
  const fixture = [
    { title: 'Scheda quattro giorni', application: application(4) },
    {
      title: 'Scheda con mail',
      application: application(3, { lastMail: { at: now - day, kind: 'invito' } }),
    },
    {
      title: 'Scheda con colloquio',
      application: application(9, {
        status: 'interviewing',
        interviews: [{ id: 1, key: 'card-fixture-2', scheduledAt: interviewAt, label: 'Colloquio tecnico' }],
      }),
    },
    { title: 'Scheda sedici giorni', application: application(16) },
    { title: 'Scheda dieci giorni', application: application(10) },
  ];

  test('the card says how long ago, what came back and what is next, without the score', async ({ page }) => {
    await page.setViewportSize({ width: 3840, height: 2160 });
    await page.clock.install({ time: now });
    // The list is rewritten in the browser so the cards do not depend on what other specs left in the database.
    await page.route('**/trpc/*lavoro.applications*', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      const replies = Array.isArray(body) ? body : [body];
      for (const reply of replies) {
        const jobs = reply.result?.data?.jobs;
        if (!Array.isArray(jobs) || jobs.length === 0) continue;
        reply.result.data.jobs = fixture.map((row, i) => ({
          ...jobs[0],
          key: `card-fixture-${i}`,
          title: row.title,
          company: 'Esempio Srl',
          location: 'Exampleville',
          total: 22,
          score: 22,
          description: 'Retribuzione: 1.800 - 2.000 €/mese.',
          application: row.application,
        }));
      }
      await route.fulfill({ response, json: body });
    });
    await page.goto('/desk/ricerca?tab=candidature&candidature=all');
    const card = (title: string) =>
      page.locator('div.group').filter({ has: page.getByRole('heading', { name: title }) });

    // C1: the age is the large text under "Inviata", and it moves with the clock.
    const four = card('Scheda quattro giorni');
    await expect(four.getByText('Inviata')).toBeVisible();
    await expect(four.getByText('4 giorni fa', { exact: true })).toBeVisible();

    // C2: no score on the card, no chips (the salary line is in the posting, not here).
    await expect(four.getByText('22', { exact: true })).toHaveCount(0);
    await expect(four.getByText(/€/)).toHaveCount(0);

    // C3: the newest linked mail by day and kind; none reads "nessuna".
    await expect(card('Scheda con mail').getByText('Ultima mail')).toBeVisible();
    await expect(card('Scheda con mail').getByText('ieri, invito', { exact: true })).toBeVisible();
    await expect(four.getByText('nessuna', { exact: true })).toBeVisible();

    // C4: a planned interview takes the right fact.
    const interview = card('Scheda con colloquio');
    await expect(interview.getByText('Prossimo', { exact: true })).toBeVisible();
    await expect(interview.getByText('gio 19, 15:00 Colloquio tecnico', { exact: true })).toBeVisible();
    await expect(interview.getByText('Ultima mail')).toHaveCount(0);

    // C6: the closing line only in the last week of the 21 days, in plain text.
    await expect(card('Scheda sedici giorni').getByText('si chiude tra 5 giorni')).toBeVisible();
    await expect(card('Scheda dieci giorni').getByText(/si chiude/)).toHaveCount(0);
    await expect(four.getByText(/si chiude/)).toHaveCount(0);

    // C1, the clock moved one day.
    await page.clock.fastForward(day);
    await expect(four.getByText('5 giorni fa', { exact: true })).toBeVisible();
  });
});

// Last of the file on purpose: it adds a posting to Da valutare, which earlier specs count.
test('Aggiungi brings a near miss into Da valutare and it leaves the near-miss list', async ({ page, pc }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/desk/ricerca?tab=statistiche');
  const table = page.getByRole('table', { name: 'Appena sotto soglia' });
  const row = table.getByRole('row', { name: /Addetto manutentore/ });
  await expect(row).toBeVisible({ timeout: 10000 });
  await row.getByRole('button', { name: 'Aggiungi' }).click();
  await expect(table.getByRole('row', { name: /Addetto manutentore/ })).toHaveCount(0);
  await page.goto('/desk/ricerca?sort=score');
  await expect(page.getByRole('button', { name: /^Da valutare \d+$/ })).toBeVisible({ timeout: 10000 });
  await expect(page.getByText('Addetto manutentore').first()).toBeVisible();

  // The near-miss list follows the end of a collection with the page open, no reload (owner had to press Ctrl R).
  await page.goto('/desk/ricerca?tab=statistiche');
  const other = table.getByRole('row', { name: /Tecnico manutentore/ });
  await expect(other).toBeVisible({ timeout: 10000 });
  const added = await pc.post('/trpc/lavoro.addNearMiss', { data: { key: 'near-works-tecnico-manutentore' } });
  expect(added.ok()).toBe(true);
  expect((await pc.post('/trpc/lavoro.raccogli', { data: {} })).ok()).toBe(true);
  await expect(other).toHaveCount(0, { timeout: 15000 });
});

test('Scarta removes one near miss and Scarta tutti confirms before clearing the rest', async ({ page, pc }) => {
  // Two of the four leave first, so "Scarta tutti" confirms on exactly one.
  for (const key of ['near-works-tecnico-manutentore', 'near-works-addetto-manutentore'])
    expect((await pc.post('/trpc/lavoro.addNearMiss', { data: { key } })).ok()).toBe(true);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/desk/ricerca?tab=statistiche');
  const table = page.getByRole('table', { name: 'Appena sotto soglia' });
  const third = table.getByRole('row', { name: /Cablatore quadri/ });
  const fourth = table.getByRole('row', { name: /Perito elettrotecnico/ });
  await expect(third).toBeVisible({ timeout: 10000 });
  await expect(fourth).toBeVisible();
  await expect(third.getByText(/stabile:/)).toHaveCount(0);

  await third.getByRole('button', { name: 'Scarta' }).click();
  await expect(third).toHaveCount(0);
  await expect(fourth).toBeVisible();

  await page.getByRole('button', { name: 'Scarta tutti' }).click();
  await expect(page.getByText(/Scartare definitivamente 1 annunci appena sotto soglia/)).toBeVisible();
  await page.getByRole('button', { name: 'Scarta tutti' }).click();
  await expect(page.getByText('Nessun annuncio appena sotto soglia.')).toBeVisible();
});

test('missing descriptions distinguish imports, preserve stale-flag text and support targeted retry', async ({
  page,
  pc,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  let refetched = false;
  await fakePostings(page, async () => {
    const [base] = await listRows(pc);
    if (!base) return [];
    return [
      {
        ...base,
        key: 'refetch-empty-review',
        importedAt: null,
        title: 'Offerta vuota da valutare',
        company: 'Alpha Srl',
        site: 'indeed',
        url: 'https://example.com/jobs/1',
        description: refetched ? 'Testo recuperato dal sito.' : null,
        descriptionHtml: refetched ? '<p>Testo recuperato dal sito.</p>' : null,
        detailsMissing: !refetched,
        application: null,
        archivedAt: null,
        deletedAt: null,
        blacklistRule: null,
      },
      {
        ...base,
        key: 'refetch-filled-review',
        title: 'Offerta con testo',
        company: 'Beta Srl',
        site: 'indeed',
        url: 'https://example.com/jobs/2',
        description: 'Descrizione già presente.',
        descriptionHtml: null,
        detailsMissing: true,
        application: null,
        archivedAt: null,
        deletedAt: null,
        blacklistRule: null,
      },
      {
        ...base,
        key: 'refetch-empty-applied',
        importedAt: 1000,
        title: 'Candidatura vuota',
        company: 'Gamma Srl',
        site: 'indeed',
        url: 'https://example.com/jobs/3',
        description: null,
        descriptionHtml: null,
        detailsMissing: true,
        application: {
          appliedAt: 1000,
          status: 'pending',
          closedAt: null,
          reason: null,
          notes: null,
          interviews: [],
          lastMail: null,
        },
        archivedAt: null,
        deletedAt: null,
        blacklistRule: null,
      },
    ];
  });
  await page.route('**/trpc/*lavoro.refetchDescription*', async (route) => {
    refetched = true;
    const payload = { result: { data: { updated: true, key: 'refetch-empty-review' } } };
    await route.fulfill({ json: route.request().url().includes('batch=1') ? [payload] : payload });
  });

  await page.goto('/desk/ricerca?sort=score');
  await page.getByText('Offerta con testo').first().click();
  const detail = page.locator('dialog[open]').first();
  await expect(detail.getByText('Descrizione già presente.')).toBeVisible();
  await expect(detail.getByRole('button', { name: 'Riprova scaricamento' })).toHaveCount(0);
  await detail.getByRole('button', { name: 'Chiudi', exact: true }).click();

  await page.getByText('Offerta vuota da valutare').first().click();
  await expect(detail.getByRole('button', { name: 'Riprova scaricamento' })).toBeVisible();
  await detail.getByRole('button', { name: 'Riprova scaricamento' }).click();
  await expect(detail.getByText('Testo recuperato dal sito.')).toBeVisible({ timeout: 10000 });
  await expect(detail.getByRole('button', { name: 'Riprova scaricamento' })).toHaveCount(0);
  await detail.getByRole('button', { name: 'Chiudi', exact: true }).click();

  await page.goto('/desk/ricerca?tab=candidature&candidature=all');
  await page.getByText('Candidatura vuota').first().click();
  await expect(
    detail.getByText('Questa candidatura è stata importata senza la descrizione dell’annuncio.'),
  ).toBeVisible();
  await expect(detail.getByText('Dettagli completi non disponibili dal sito sorgente.')).toHaveCount(0);
  await expect(detail.getByRole('button', { name: 'Riprova scaricamento' })).toBeVisible();
  await expect(
    detail.getByText('Questa candidatura è stata importata senza la descrizione dell’annuncio.').locator('..'),
  ).toHaveScreenshot('lavoro-imported-description-empty.png');
});

test('manual opinion has one core activity and cancels without a late verdict', async ({ page, pc }) => {
  await page.setViewportSize({ width: 3840, height: 2160 });
  await pc.post(`${SERVER_URL}/__fake/player`, { data: { gone: true } });
  writeFileSync(opinionHoldFile(), '');
  const pending = pc.post('/trpc/lavoro.requestOpinion', { data: { key: 'fake-interview-key', redo: true } });
  try {
    await page.goto('/desk/system?tab=jobs');
    const ball = page.getByRole('button', { name: 'Richiedi parere', exact: true });
    await expect(ball).toBeVisible();
    await ball.click();
    await expect(page.getByRole('button', { name: 'Apri', exact: true })).toHaveCount(1);
    await page.getByRole('button', { name: 'Apri', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Richiedi parere In esecuzione' })).toBeVisible();
    await page.keyboard.press('Escape');
    await holdButton(page, page.getByRole('button', { name: 'Tieni premuto per annullare job' }));
    await expect(page.getByRole('button', { name: 'Richiedi parere Annullato' }).first()).toBeVisible();
    expect((await pending).status()).toBe(499);
    await expect(ball).toHaveCount(0);
  } finally {
    rmSync(opinionHoldFile(), { force: true });
    await pending;
    await pc.post(`${SERVER_URL}/__fake/player`, { data: { gone: false } });
  }
});

test('Annunci keeps X2 controls in two rows at Desk sizes', async ({ page, pc }) => {
  expect((await pc.post('/trpc/lavoro.raccogli', { data: {} })).ok()).toBe(true);
  await expect
    .poll(async () => (await (await pc.get('/trpc/lavoro.list')).json()).result.data.jobs.length, { timeout: 15000 })
    .toBeGreaterThanOrEqual(6);
  for (const width of [3840, 1920, 1440]) {
    await page.setViewportSize({ width, height: width === 3840 ? 2160 : width === 1440 ? 900 : 1080 });
    await page.goto('/desk/ricerca');
    const tabs = page.getByRole('tab', { name: 'Annunci', exact: true });
    const search = page.getByRole('searchbox', { name: 'Cerca annunci' });
    const lastRun = page.getByRole('button', { name: 'Ultima raccolta' });
    const segment = page.getByRole('button', { name: /^Da valutare/ });
    const collect = page.getByRole('button', { name: 'Raccogli', exact: true });
    await expect(search).toBeVisible();
    await expect(collect).toBeVisible();
    await expect(lastRun).toBeVisible();
    await expect(page.getByText(/^Ultima raccolta:/)).toHaveCount(0);
    await lastRun.hover();
    await expect(page.getByRole('tooltip', { name: /^Ultima raccolta:/ })).toBeVisible();
    await page.mouse.move(0, 0);
    // The island widens on arrival: measure once it rests.
    await settled(page);
    const boxes = await Promise.all([tabs, search, lastRun, segment, collect].map((locator) => locator.boundingBox()));
    const [tabBox, searchBox, lastRunBox, segmentBox, collectBox] = boxes;
    if (!tabBox || !searchBox || !lastRunBox || !segmentBox || !collectBox) throw new Error('Missing Annunci controls');
    expect(searchBox.width, `Search at ${width}`).toBeGreaterThanOrEqual(90);
    expect(Math.abs(tabBox.y + tabBox.height / 2 - searchBox.y - searchBox.height / 2)).toBeLessThan(8);
    expect(Math.abs(tabBox.y + tabBox.height / 2 - lastRunBox.y - lastRunBox.height / 2)).toBeLessThan(8);
    expect(Math.abs(segmentBox.y + segmentBox.height / 2 - collectBox.y - collectBox.height / 2)).toBeLessThan(8);
    for (const [index, box] of boxes.entries()) {
      if (!box) throw new Error('Missing control bounds');
      expect(box.x + box.width, `Control ${index} at ${width}`).toBeLessThanOrEqual(width - 48);
    }
    await search.fill('engineer');
    await expect(page).toHaveURL(/q=engineer/);
    const filledSearch = await search.boundingBox();
    expect(filledSearch?.width, `Filled search at ${width}`).toBeGreaterThanOrEqual(90);
    await search.fill('');
    await expect(page).not.toHaveURL(/q=/);
    await expect(page.getByText('Caricamento').first()).toHaveCount(0);
    await page.screenshot({ path: `/tmp/149bd-lavoro-${width}.png`, animations: 'disabled' });
  }
});

test('Plan 229: with no IA lane configured, AI controls show IA non impostata while list and search still work', async ({
  page,
  pc,
}) => {
  expect((await pc.post('/trpc/lavoro.raccogli', { data: {} })).ok()).toBe(true);
  await expect
    .poll(async () => (await (await pc.get('/trpc/lavoro.list')).json()).result.data.jobs.length, { timeout: 15000 })
    .toBeGreaterThanOrEqual(6);
  writeFileSync(llmOffFile(), '');
  try {
    await page.setViewportSize({ width: 3840, height: 2160 });
    await page.goto('/desk/ricerca');
    await expect(page.getByRole('searchbox', { name: 'Cerca annunci' })).toBeVisible();
    await expect(page.getByText('IA non impostata').first()).toBeVisible();
    await page.locator('[data-posting-key]').first().click();
    const dialog = page.locator('dialog[open]');
    const block = dialog.getByRole('region', { name: 'Parere IA' });
    await expect(block.getByText('IA non impostata')).toBeVisible();
    await expect(block.getByRole('button', { name: /^(Chiedi parere|Rifai)$/ })).toBeDisabled();
    await page.keyboard.press('Escape');

    await page.goto('/desk/ricerca?tab=candidature&candidature=all');
    const candidature = page.getByRole('tabpanel', { name: 'Candidature' });
    const mailButton = candidature.getByRole('button', { name: 'Controlla posta', exact: true });
    await expect(mailButton).toBeDisabled();
    await expect(candidature.getByText('IA non impostata')).toBeVisible();

    await page.goto('/desk/ricerca?tab=statistiche');
    const stats = page.getByRole('tabpanel', { name: 'Statistiche' });
    await expect(stats.getByRole('heading', { name: 'Parere e esiti' })).toBeVisible();
    await expect(stats.getByText('IA non impostata')).toBeVisible();
  } finally {
    rmSync(llmOffFile(), { force: true });
  }
});
