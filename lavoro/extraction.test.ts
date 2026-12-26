import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createCapabilityRegistry } from '../../apps/server/src/core/module.ts';
import { createConfirmations } from '../../apps/server/src/core/confirmations.ts';
import { createExtraction } from '../../apps/server/src/core/extraction.ts';
import { router } from '../../apps/server/src/core/trpc.ts';
import { createExtractionAdapter } from '../../apps/server/src/core/extraction-adapter.ts';
import { createFiles } from '../../apps/server/src/core/files.ts';
import { createJobRunner } from '../../apps/server/src/core/jobs.ts';
import { streamSpawn } from '../../apps/server/src/core/exec.ts';
import { createDeviceSockets } from '../../apps/server/src/core/auth.ts';
import { configSchema } from '../../apps/server/src/core/config.ts';
import { createFocusHistory } from '../../apps/server/src/core/focus-history.ts';
import { openDatabase, openDb } from '../../apps/server/src/db/index.ts';
import { createFakeDesktop } from '../../apps/server/src/testing/fake-desktop.ts';
import { testLlm } from '../../apps/server/src/testing/llm.ts';
import { createFakeExtraction } from '../../apps/server/src/testing/fake-extraction.ts';
import { profileSchema } from './config.ts';
import { inventedProfile } from './invented-profile.ts';
import { silentLog } from './harness.ts';
import { jobs, jobApplied, jobMailLink, jobDeleted } from './schema.ts';
import { createLavoroModule } from './server.ts';

void test('extraction capability binds persisted account/thread links and revisions to live application/interview records', async (t) => {
  const db = openDatabase(':memory:', fileURLToPath(new URL('./drizzle', import.meta.url)));
  const core = openDb(':memory:');
  const files = createFiles();
  const runner = createJobRunner(core, streamSpawn, 1);
  const capabilities = createCapabilityRegistry();
  const fixture = createFakeExtraction();
  capabilities.register('mail', fixture.mail);
  const instance = createLavoroModule().create({
    config: profileSchema.parse(inventedProfile()),
    db,
    capabilities,
    run: createFakeDesktop(),
    fetch: async () => {
      throw new Error('No network');
    },
    log: silentLog,
    zones: new Set(['lavoro']),
    focusHistory: createFocusHistory(core),
    desktopNotify: () => true,
  });
  t.after(async () => {
    await instance.close?.();
    runner.close();
    await files.close();
    db.$client.close();
    core.$client.close();
  });
  db.insert(jobs)
    .values({
      key: 'fixture-job',
      comparisonKey: 'fixture-job',
      title: 'Developer',
      company: 'Example',
      location: 'Example',
      site: 'import',
      url: 'https://example.test/job',
      score: 1,
      total: 1,
      reasons: [],
      categories: [],
      isRemote: false,
      detailsMissing: false,
      firstSeen: new Date(1000),
    })
    .run();
  db.insert(jobApplied)
    .values({ key: 'fixture-job', appliedAt: new Date(1000), notes: 'Owner only' })
    .run();
  db.insert(jobMailLink)
    .values({ key: 'fixture-job', account: 'fixture', messageId: '<extract@example.test>', linkedAt: new Date(1000) })
    .run();
  const cap = capabilities.get('extractionJobs');
  assert.ok(cap);
  assert.deepEqual(cap.linked('other', ['<extract@example.test>']), []);
  assert.deepEqual(cap.linked('fixture', ['<other@example.test>']), []);
  assert.equal(cap.linked('fixture', ['<extract@example.test>'])[0]?.id, 'fixture-job');
  const adapter = createExtractionAdapter(capabilities, 'Europe/Rome');
  const selection = { kind: 'mail', source: 'mail-messages', id: 'fixture:1' } as const;
  const original = await adapter.read(selection);
  assert.equal(original?.targets[0]?.id, 'fixture-job');
  assert.equal(original?.targets.length, 1);
  const revision = await adapter.revision({ source: 'lavoro-postings', id: 'fixture-job' });
  const context = {
    db: core,
    files,
    jobs: runner,
    config: configSchema.parse({}),
    run: createFakeDesktop(),
    client: { kind: 'loopback' } as const,
    sockets: createDeviceSockets(),
    remoteAddress: '',
    restart: () => false,
  };
  const confirmations = createConfirmations();
  const pending: string[] = [];
  t.after(confirmations.subscribe((items) => pending.splice(0, pending.length, ...items.map((item) => item.id))));
  let interview = false;
  const service = createExtraction(
    () => router({ lavoro: instance.router }),
    confirmations,
    adapter,
    { numCtx: 4096 },
    undefined,
    testLlm(async () => {
      return Response.json({
        usage: { prompt_tokens: 100 },
        choices: [
          {
            message: {
              content: JSON.stringify({
                proposals: [
                  {
                    kind: 'job',
                    action: interview ? 'lavoro.addInterview' : 'lavoro.setApplication',
                    input: interview
                      ? {
                          key: 'fixture-job',
                          label: 'Colloquio fixture',
                          scheduledAt: Date.parse('2026-12-02T09:00:00Z'),
                        }
                      : { key: 'fixture-job', status: 'interviewing' },
                    evidence: interview ? '2026-12-02 10:00' : 'Colloquio',
                    unknownFields: [],
                    target: { source: 'lavoro-postings', id: 'fixture-job' },
                    date: interview ? { day: '2026-12-02', time: '10:00', timezone: 'Europe/Rome' } : null,
                  },
                ],
              }),
            },
          },
        ],
      });
    }),
  );
  for (const isInterview of [false, true]) {
    interview = isInterview;
    const review = (await service.preview(context, selection)).reviews[0];
    assert.ok(review);
    assert.equal(review.blocked, null);
    await service.request(context, review.id);
    assert.equal(pending.length, 1);
    assert.ok(pending[0]);
    await confirmations.confirm(pending[0], { kind: 'loopback' });
    assert.equal((await service.reviews(context, [review.id]))[0]?.state, 'done');
  }
  assert.equal(db.select().from(jobApplied).get()?.status, 'interviewing');
  const agent = instance.router.createCaller({ ...context, agentRequest: true });
  await assert.rejects(agent.setApplication({ key: 'fixture-job', notes: 'Injected' }));
  await assert.rejects(agent.setApplication({ key: 'fixture-job', appliedAt: 2000 }));
  assert.notEqual(await adapter.revision({ source: 'lavoro-postings', id: 'fixture-job' }), revision);
  assert.notEqual((await adapter.read(selection))?.revision, original?.revision);
  assert.equal(db.select().from(jobApplied).get()?.notes, 'Owner only');
  assert.equal(db.select().from(jobApplied).get()?.appliedAt.getTime(), 1000);
  db.insert(jobDeleted)
    .values({ key: 'fixture-job', at: new Date(2000) })
    .run();
  assert.equal(cap.read('fixture-job'), null);
  assert.equal(await adapter.revision({ source: 'lavoro-postings', id: 'fixture-job' }), null);
  assert.deepEqual((await adapter.read(selection))?.targets, []);
});
