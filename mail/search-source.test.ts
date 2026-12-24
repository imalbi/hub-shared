import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../../apps/server/src/db/index.ts';
import { inboxEnvelopes } from './schema.ts';
import { createMailSearchSource } from './search-source.ts';

const migrations = fileURLToPath(new URL('./drizzle', import.meta.url));

void test('B1: mail indexes only kept envelopes in mail.db with working href', async (t) => {
  const db = openDatabase(':memory:', migrations);
  t.after(() => db.$client.close());

  db.insert(inboxEnvelopes)
    .values({
      account: 'work',
      envelopes: [
        {
          id: '42',
          messageId: '<msg-42@example.test>',
          subject: 'Conferma appuntamento dentista',
          from: { name: 'Studio Verdi', email: 'info@studioverdi.example' },
          date: '2026-10-05T08:30:00.000Z',
          seen: false,
          flagged: false,
          hasAttachment: false,
        },
      ],
    })
    .run();

  const source = createMailSearchSource(db);
  const v1 = await source.version?.();
  const rows = await source.rows();
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.ok(row);
  assert.equal(row.title, 'Conferma appuntamento dentista');
  assert.match(row.text, /Studio Verdi/);
  assert.match(row.text, /info@studioverdi\.example/);
  assert.equal(row.day, '2026-10-05');
  assert.match(row.href, /^\/desk\/messaggi\?tab=mail&subject=Conferma\+appuntamento\+dentista&message=v1\./);

  db.insert(inboxEnvelopes)
    .values({
      account: 'personal',
      envelopes: [],
    })
    .run();
  const v2 = await source.version?.();
  assert.notEqual(v2, v1);
});
