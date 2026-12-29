import { fileURLToPath } from 'node:url';
import type { Run } from '../../apps/server/src/core/exec.ts';
import { defineModule, type NewMailEvent } from '../../apps/server/src/core/module.ts';
import { router } from '../../apps/server/src/core/trpc.ts';
import { configSchema } from './config.ts';
import {
  envelopesSchema,
  himalaya,
  listArgs,
  PAGE_SIZE,
  toMessage,
  messageViewSchema,
  plainTextOf,
  readArgs,
} from './himalaya.ts';
import { createEnvelopeCache } from './envelope-cache.ts';
import { createMailLive } from './live.ts';
import { watchNewMail } from './notify.ts';
import { createMailRouter, listThreadEntries } from './router.ts';
import { createMailSearchSource } from './search-source.ts';
import { threadOf } from './thread.ts';

export function createMailModule({ run: overrideRun }: { run?: Run } = {}) {
  return defineModule({
    name: 'mail',
    benefit: 'la posta dei tuoi account, con ricerca e risposte',
    personalData: { label: 'Posta', holds: 'Messaggi degli account collegati' },
    tools: ['himalaya'],
    provides: ['mail'],
    config: configSchema,
    migrations: fileURLToPath(new URL('./drizzle', import.meta.url)),
    // A cache of the mailbox: after a takeover the server's copy stays.
    mergeRules: { inbox_envelopes: { serverWins: true } },
    create({ run, config, log, capabilities, db, desktopNotify }) {
      // Absent means off: no accounts to read, so no procedure answers, no poller starts, and no capability publishes.
      if (!config) return { router: router({}) };
      const { accounts, notify } = config;
      const effectiveRun = overrideRun ?? run;
      const cache = createEnvelopeCache(db, async (account, page) => {
        const result = await himalaya(effectiveRun, listArgs(account, 'INBOX', page, PAGE_SIZE), envelopesSchema);
        return result.ok ? { ok: true, value: result.value.envelopes.map(toMessage) } : result;
      });
      const live = createMailLive(effectiveRun, accounts);
      const listeners = new Set<(event: NewMailEvent) => void>();
      let closed = false;
      let stopWatching: (() => Promise<void>) | undefined;
      function startWatching() {
        if (closed || stopWatching || accounts.length === 0) return;
        stopWatching = watchNewMail(live, desktopNotify, {
          notify,
          onNewMail(event) {
            void cache.refreshCached(event.account);
            for (const listener of listeners) {
              try {
                listener(event);
              } catch {
                log.warn('Mail listener failed');
              }
            }
          },
        });
      }
      if (notify) startWatching();
      capabilities.register('mail', {
        onNewMail(listener) {
          if (!closed) {
            listeners.add(listener);
            startWatching();
          }
          return () => {
            listeners.delete(listener);
            if (!notify && listeners.size === 0) {
              void stopWatching?.();
              stopWatching = undefined;
            }
          };
        },
        accounts: () => accounts,
        listThreadEntries: (account, after) => listThreadEntries(effectiveRun, account, after),
        readMessageText: async (account, mailbox, id) => {
          const result = await himalaya(effectiveRun, readArgs(account, mailbox, id), messageViewSchema);
          return result.ok ? plainTextOf(result.value) : null;
        },
        threadOf,
      });
      return {
        search: createMailSearchSource(db),
        router: createMailRouter({
          run: effectiveRun,
          accounts,
          archiveMailbox: config.archiveMailbox,
          live,
          cache,
          log,
        }),
        close: async () => {
          closed = true;
          listeners.clear();
          await stopWatching?.();
          await cache.close();
        },
      };
    },
  });
}

export const mailModule = createMailModule();
export type MailModuleDefinition = typeof mailModule;
