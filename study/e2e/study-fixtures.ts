import type { DatabaseSync } from 'node:sqlite';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, type APIRequestContext } from '../../../apps/e2e/tests/fixtures.ts';
import { fakeStoragePath } from '../../../apps/e2e/tests/hosts.ts';

const longPath =
  'Botanica/01 Teoria e Slide/Slide Ufficiali Prof/Capitolo 03 - La struttura delle foglie e dei tessuti.pdf';
const exercisePath = 'Botanica/03_Esercizi_e_Calcolo/Esercitazioni_Ufficiali_Prof/2_Anatomia_vegetale_DV.pdf';

/** The shape of a real plan that read badly: three blocks, no phases, long nested paths with spaces, steps with and without files. */
export const legibleDay = {
  id: 'A01',
  subject: 'a',
  title: 'La foglia',
  threads: ['plants'],
  recall: [],
  kind: 'study',
  minutes: 90,
  materials: [{ path: 'dispensa.pdf', page: 5, label: 'Dispensa' }, { path: 'Botanica/Errata Verificati.pdf' }],
  blocks: [
    {
      id: 'A01.m',
      title: 'Mattino',
      steps: [
        {
          id: 'A01.m.1',
          text: 'Leggi il capitolo sui tessuti e annota i termini nuovi.',
          file: { path: longPath, page: 34 },
          minutes: 40,
        },
        { id: 'A01.m.2', text: 'Rileggi gli esempi come riscontro.', file: { path: exercisePath, page: 18 } },
      ],
    },
    {
      id: 'A01.p',
      title: 'Pomeriggio',
      steps: [
        { id: 'A01.p.1', text: 'Svolgi gli esercizi da 1 a 11.', file: { path: 'dispensa.pdf', page: 3 }, minutes: 30 },
        { id: 'A01.p.2', text: 'Confronta con le soluzioni.', file: { path: exercisePath } },
        { id: 'A01.p.3', text: 'Rivedi gli errori della giornata.' },
      ],
    },
    { id: 'A01.c', title: 'Chiusura', steps: [{ id: 'A01.c.1', text: 'Scrivi tre righe di sintesi.', minutes: 10 }] },
  ],
  check: 'Spiega a voce la struttura di una foglia senza appunti.',
};

/** Short, multiline and single-step blocks exercise both separator levels. */
export const separatorDay = {
  ...legibleDay,
  blocks: legibleDay.blocks.map((block) => ({
    ...block,
    steps: block.steps.map((step) => ({
      ...step,
      text:
        step.id === 'A01.p.1'
          ? 'Osserva la struttura della foglia, confronta nervature e tessuti con il disegno e descrivi le differenze prima di controllare la soluzione. '
              .repeat(6)
              .trim()
          : step.text,
    })),
  })),
};

/** The example plan with one subject, no phases and the day above as its first day. */
export async function legiblePlan(day: typeof legibleDay | typeof separatorDay = legibleDay) {
  const plan = JSON.parse(await readFile(new URL('../fixtures/example.json', import.meta.url), 'utf8'));
  plan.subjects = [plan.subjects[0]];
  plan.threads = [plan.threads[0]];
  plan.phases = [];
  plan.days = [
    day,
    ...plan.days.slice(1).map((day: object) => ({ ...day, subject: 'a', phase: undefined, threads: ['plants'] })),
  ];
  return plan;
}

/**
 * Computed days need weekly hours, a mix and weekdays: study today, equal shares over the active subjects.
 * `everyDay` keeps the same hours a day on all seven, for a test that must survive midnight: the server's today moves.
 */
export async function setUpAvailability(pc: APIRequestContext, mix?: Record<string, number>, everyDay = false) {
  let shares = mix;
  if (!shares) {
    const body: { result: { data: { id: string; subjects: { id: string }[] }[] } } = await (
      await pc.get('/trpc/study.active')
    ).json();
    const active = body.result.data;
    const keys = active.flatMap((plan) => plan.subjects.map((subject) => `${plan.id}:${subject.id}`));
    shares = Object.fromEntries(
      keys.map((key, index) => [key, Math.floor(100 / keys.length) + (index === 0 ? 100 % keys.length : 0)]),
    );
  }
  const mixed = await pc.post('/trpc/study.setMix', { data: { hours: everyDay ? 70 : 10, mix: shares } });
  const days = await pc.post('/trpc/study.setAvailability', {
    data: { weekdays: everyDay ? [0, 1, 2, 3, 4, 5, 6] : [new Date().getDay()], maxSubjects: 2 },
  });
  if (!mixed.ok() || !days.ok()) throw new Error('Availability was not saved');
}

const localIso = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

/**
 * A fuller example for the narrow layout (plan 247): Oggi with the long day, an error log, library resources and a backlog.
 * Rows are added through the module database; the returned function undoes them.
 */
export function seedPhone(db: DatabaseSync) {
  const dayRow = db.prepare("SELECT data FROM days WHERE plan_id = 'example' AND id = 'A01'").get();
  const planRow = db.prepare("SELECT header FROM plans WHERE id = 'example'").get();
  if (typeof dayRow?.data !== 'string' || typeof planRow?.header !== 'string')
    throw new Error('The example plan is not active');
  const header = JSON.parse(planRow.header);
  db.prepare("UPDATE plans SET header = ? WHERE id = 'example'").run(JSON.stringify({ ...header, phases: [] }));
  // Real block titles are longer than "Mattino": one pushed the subject's state past the phone's edge.
  const [first, ...rest] = legibleDay.blocks;
  const phoneDay = { ...legibleDay, blocks: [{ ...first, title: 'Esercizi sui tessuti fogliari 5-8' }, ...rest] };
  db.prepare("UPDATE days SET data = ? WHERE plan_id = 'example' AND id = 'A01'").run(JSON.stringify(phoneDay));
  const progress = db.prepare("INSERT INTO progress (plan_id, kind, id, value) VALUES ('example', ?, ?, ?)");
  const deadline = new Date();
  deadline.setDate(deadline.getDate() + 5);
  progress.run('deadline', 'deadline', localIso(deadline));
  progress.run('autonomy', 'plants', 'red');
  progress.run('autonomy', 'stars', 'yellow');
  const errors = [
    ['phone-error-1', 'Foglio 1, es. 3', 'Ho diviso per due', 'calculation', 'Converti prima le unita'],
    ['phone-error-2', 'Capitolo 3, es. 7', 'Ho scambiato lembo e picciolo', 'concept', 'Rileggi la figura 3.2'],
  ];
  for (const [id, reference, tried, cause, method] of errors)
    progress.run(
      'error',
      id,
      JSON.stringify({ day: 'A01', reference, tried, cause, method, retry: 'example/B01', result: null }),
    );
  const resource = db.prepare(
    "INSERT INTO resources (id, plan_id, subject_id, title, kind, body, url, path, folder, page, pinned) VALUES (?, 'example', 'a', ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  resource.run(
    'phone-note',
    'Scheda foglia',
    'note',
    '# La foglia\n\n- Lembo: raccoglie la luce.',
    '',
    '',
    null,
    null,
    1,
  );
  resource.run('phone-pdf', 'Dispensa di botanica', 'pdf', '', '', 'dispensa.pdf', 0, 2, 1);
  resource.run('phone-link', 'Atlante botanico', 'link', '', 'https://example.com/plants', '', null, null, 0);
  const backlog = db.prepare('INSERT INTO learning_backlog (id, title, note, url, status) VALUES (?, ?, ?, ?, ?)');
  backlog.run(
    'phone-course',
    'Corso di esempio',
    'Un argomento alla volta, quando ho tempo.',
    'https://example.com/c',
    'todo',
  );
  backlog.run('phone-active', 'Riprendere le basi', '', '', 'active');
  backlog.run('phone-done', 'Introduzione completata', '', '', 'completed');
  return () => {
    db.prepare("UPDATE plans SET header = ? WHERE id = 'example'").run(planRow.header);
    db.prepare("UPDATE days SET data = ? WHERE plan_id = 'example' AND id = 'A01'").run(dayRow.data);
    db.prepare("DELETE FROM progress WHERE plan_id = 'example' AND kind = 'error' AND id LIKE 'phone-error-%'").run();
    db.prepare("DELETE FROM progress WHERE plan_id = 'example' AND kind IN ('autonomy', 'deadline')").run();
    db.prepare("DELETE FROM resources WHERE id LIKE 'phone-%'").run();
    db.prepare("DELETE FROM learning_backlog WHERE id LIKE 'phone-%'").run();
  };
}

export const dayFrom = (now: Date, offset: number) => {
  const date = new Date(now);
  date.setDate(date.getDate() + offset);
  return date;
};
const iso = (date: Date) => date.toLocaleDateString('en-CA');

/** Two subjects, 3 hours a day, today: four blocks, the first one half done, and an appointment. */
export async function studyDay(pc: APIRequestContext, now: Date) {
  const plan = await legiblePlan();
  const [first] = plan.days;
  const block = (id: string, title: string, minutes: number[]) => ({
    id,
    title,
    steps: minutes.map((value, index) => ({
      id: `${id}.${index + 1}`,
      text: `${title}, parte ${index + 1}.`,
      minutes: value,
    })),
  });
  plan.subjects = [
    { id: 'a', name: 'Botanica' },
    { id: 'b', name: 'Algebra' },
  ];
  plan.days = [
    {
      ...first,
      blocks: [
        block('A.1', 'Tessuti', [20, 20]),
        block('A.2', 'La foglia', [30]),
        block('A.3', 'Ripasso sui fusti', [40]),
      ],
    },
    {
      ...first,
      id: 'B01',
      subject: 'b',
      title: 'Matrici',
      threads: [],
      blocks: [block('B.1', 'Matrici', [35]), block('B.2', 'Determinanti', [40]), block('B.3', 'Rango', [45])],
    },
  ];
  const inbox = fakeStoragePath('study', 'in-arrivo');
  await mkdir(inbox, { recursive: true });
  await writeFile(join(inbox, 'redo.json'), JSON.stringify(plan));
  const post = async (path: string, data: object) =>
    expect((await pc.post(`/trpc/${path}`, { data })).ok(), path).toBe(true);
  await post('study.activate', { name: 'redo.json' });
  const active: { result: { data: { id: string }[] } } = await (await pc.get('/trpc/study.active')).json();
  for (const { id } of active.result.data) if (id !== plan.id) await post('study.setPlan', { id, active: false });
  await post('study.setMix', { hours: 21, mix: { [`${plan.id}:a`]: 50, [`${plan.id}:b`]: 50 } });
  await post('study.setAvailability', { weekdays: [0, 1, 2, 3, 4, 5, 6], maxSubjects: 2 });
  await post('study.setDeadline', { plan: plan.id, date: iso(dayFrom(now, 1)) });
  await post('study.setStep', { key: `${plan.id}/A01`, id: 'A.1.1', done: true });
  await post('calendar.add', { title: 'Dentista', day: iso(now), start: '17:00' });
}
