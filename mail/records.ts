import type { RecordSource } from '../../apps/web/src/lib/module-ui.ts';
import { copy } from './copy.ts';
import { mailDate } from './mail-date.ts';
import { postaHref } from './search.ts';
import { mailClient } from './use-mail.ts';

/** Posta in the palette (step 64): subjects of every inbox, matched by himalaya on the server, 3 newest rows and the count. */
export const mailMessages: RecordSource = {
  id: 'mail-messages',
  label: () => copy.title,
  get: async (id, signal) => {
    const row = await mailClient.record.query({ id }, { signal });
    return row ? { id, title: row.subject, detail: mailDate(row.date), href: postaHref(row.subject, id) } : null;
  },
  allHref: (query) => postaHref(query),
  search: async (query, signal) => {
    const { total, rows } = await mailClient.searchRecords.query({ query }, { signal });
    return {
      total,
      rows: rows.map((row) => ({
        id: row.recordId,
        title: row.subject,
        detail: [row.from?.name || row.from?.email, mailDate(row.date), row.label].filter(Boolean).join(' · '),
        href: postaHref(row.subject, row.recordId),
      })),
    };
  },
};
