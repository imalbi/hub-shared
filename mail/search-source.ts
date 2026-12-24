import { createHash } from 'node:crypto';
import { asc } from '../../apps/server/src/core/module-db.ts';
import { localDay, type ModuleSearchSource, type SearchRow } from '../../apps/server/src/core/module.ts';
import type { Db } from '../../apps/server/src/db/index.ts';
import { mailRecordId } from './record-ref.ts';
import { inboxEnvelopes } from './schema.ts';

function envelopeHref(subject: string, messageId: string): string {
  const search = new URLSearchParams({ tab: 'mail', subject, message: messageId });
  return `/desk/messaggi?${search}`;
}

function envelopeDay(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? null : localDay(new Date(parsed));
}

/** Indexes only headers already stored in `mail.db`; never invokes `himalaya` or fetches message bodies. */
export function createMailSearchSource(db: Db): ModuleSearchSource {
  return {
    version(): string {
      const rows = db.select().from(inboxEnvelopes).orderBy(asc(inboxEnvelopes.account)).all();
      return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
    },
    rows(): SearchRow[] {
      const out: SearchRow[] = [];
      for (const accountRow of db.select().from(inboxEnvelopes).orderBy(asc(inboxEnvelopes.account)).all()) {
        for (const message of accountRow.envelopes) {
          const id = mailRecordId(accountRow.account, message);
          const fromPart = [message.from?.name, message.from?.email].filter(Boolean).join(' ');
          const text = [message.subject, fromPart, accountRow.account].filter((part) => part.length > 0).join(' ');
          out.push({
            id,
            title: message.subject || '(senza oggetto)',
            text,
            day: envelopeDay(message.date),
            href: envelopeHref(message.subject, id),
          });
        }
      }
      return out;
    },
  };
}
