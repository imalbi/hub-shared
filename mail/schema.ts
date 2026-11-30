import { sqliteTable, text } from '../../apps/server/src/core/module-db.ts';
import type { MailMessage } from './himalaya.ts';

export const inboxEnvelopes = sqliteTable('inbox_envelopes', {
  account: text('account').primaryKey(),
  envelopes: text('envelopes', { mode: 'json' }).$type<MailMessage[]>().notNull(),
});
