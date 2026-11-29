import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mailRecordId, parseMailRecordId, resolveMailRecord } from './record-ref.ts';
import type { MailMessage } from './himalaya.ts';
const row: MailMessage = {
  id: '1',
  messageId: '<one@example.test>',
  subject: 'Subject',
  from: { name: 'Sender', email: 'sender@example.test' },
  date: '2026-11-15T10:00:00Z',
  seen: false,
  flagged: false,
  hasAttachment: false,
};
void test('moved envelopes preserve identity and resolve the current folder and id', () => {
  const id = mailRecordId('work', row);
  const moved = { ...row, id: '99', mailbox: 'archive', account: 'work' };
  assert.equal(mailRecordId('work', moved), id);
  assert.equal(resolveMailRecord(parseMailRecordId(id), [moved])?.id, '99');
  assert.equal(resolveMailRecord(parseMailRecordId(id), []), null);
});
void test('missing and duplicate Message-IDs resolve only a unique fingerprint', () => {
  const missing = { ...row, messageId: null };
  const moved = { ...missing, account: 'work', id: '7', mailbox: 'archive' };
  assert.equal(resolveMailRecord(parseMailRecordId(mailRecordId('work', missing)), [moved])?.id, '7');
  const duplicate = { ...row, account: 'work', mailbox: 'INBOX' };
  const other = { ...duplicate, id: '8', subject: 'Other' };
  const ref = parseMailRecordId(mailRecordId('work', row));
  assert.equal(resolveMailRecord(ref, [duplicate, other])?.id, '1');
  assert.equal(resolveMailRecord(ref, [other]), null, 'a deleted duplicate must not retarget another envelope');
  assert.equal(resolveMailRecord(ref, [duplicate, { ...duplicate, id: '9' }]), null);
  assert.equal(resolveMailRecord(ref, [{ ...duplicate, account: 'personal' }]), null);
  assert.throws(() => parseMailRecordId('work:1'));
});
