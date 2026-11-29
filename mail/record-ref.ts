import { createHash } from 'node:crypto';
import { z } from '../../apps/server/src/core/module.ts';
import type { MailMessage } from './himalaya.ts';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const fingerprint = (row: MailMessage) =>
  digest(JSON.stringify([row.subject, row.date, row.from?.email?.toLowerCase() ?? null]));
const parsedSchema = z.object({
  account: z.string().min(1).max(60),
  message: z.string().regex(/^(?:-|[a-f0-9]{64})$/),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
});
type MailRef = z.infer<typeof parsedSchema>;

/** Envelope ids and folders change on move; metadata distinguishes reused or absent Message-IDs. */
export function mailRecordId(account: string, row: MailMessage): string {
  return `v1.${Buffer.from(account).toString('base64url')}.${row.messageId?.trim() ? digest(row.messageId.trim()) : '-'}.${fingerprint(row)}`;
}
export function parseMailRecordId(id: string): MailRef {
  const parts = id.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('Invalid mail record reference');
  return parsedSchema.parse({
    account: Buffer.from(parts[1] ?? '', 'base64url').toString('utf8'),
    message: parts[2],
    fingerprint: parts[3],
  });
}
export function resolveMailRecord<T extends MailMessage & { account: string; mailbox: string }>(
  ref: MailRef,
  rows: readonly T[],
): T | null {
  const matches = rows.filter(
    (row) =>
      row.account === ref.account &&
      (ref.message === '-' ? !row.messageId?.trim() : row.messageId && digest(row.messageId.trim()) === ref.message),
  );
  const exact = matches.filter((row) => fingerprint(row) === ref.fingerprint);
  return exact.length === 1 ? (exact[0] ?? null) : null;
}
