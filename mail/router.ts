import type { Run } from '../../apps/server/src/core/exec.ts';
import {
  TRPCError,
  z,
  type DiscoveredDeps,
  type MailMessage,
  type MailThreadAnswer,
} from '../../apps/server/src/core/module.ts';
import { isOwner, type Client } from '../../apps/server/src/core/auth.ts';
import { loopbackProcedure, protectedProcedure, router } from '../../apps/server/src/core/trpc.ts';
import type { MailAccount } from './config.ts';
import { mailRecordId, parseMailRecordId, resolveMailRecord } from './record-ref.ts';
import { nextFeed } from './feed.ts';
import type { EnvelopeCache } from './envelope-cache.ts';
import {
  bodySchema,
  capText,
  composeArgs,
  envelopesSchema,
  filterSchema,
  filterTokens,
  flagArgs,
  flagResultSchema,
  himalaya,
  himalayaDone,
  himalayaSend,
  idSchema,
  listArgs,
  mailboxSchema,
  messageViewSchema,
  moveArgs,
  PAGE_SIZE,
  plainTextOf,
  queryValueSchema,
  readArgs,
  recipientsSchema,
  replyArgs,
  replyDraftArgs,
  replyDraftSchema,
  searchArgs,
  subjectSchema,
  THREAD_WINDOW,
  toMessage,
  type MailFailure,
  type MailResult,
} from './himalaya.ts';
import { readMailState, type MailLive, type MailState, type MailSnapshot } from './live.ts';
import { mailDateLong } from './mail-date.ts';
import { threadOf, type ThreadEntry } from './thread.ts';

// Messages are never inbox-only for threads: the sent mailbox is the owner's side of the conversation.
const SENT = 'sent';
const INBOX = 'INBOX';
const MAX_IDS = 50;
const FIND_LIMIT = 10;

// Each failure reads the same to the owner whatever himalaya said: no address, subject or body in the message.
function unwrap<T>(result: MailResult<T>): T {
  if (result.ok) return result.value;
  const errors: Record<MailFailure, TRPCError> = {
    timeout: new TRPCError({ code: 'TIMEOUT', message: 'The mail account did not answer in time' }),
    failed: new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'The mail account is not available' }),
    unreadable: new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'The mail account answered unexpectedly' }),
  };
  throw errors[result.failure];
}

/** Hub answers only for accounts in its own config; a name from the client is never passed to himalaya unchecked. */
function findAccount(accounts: readonly MailAccount[], name: string): MailAccount {
  const found = accounts.find((item) => item.account === name);
  if (!found) throw new TRPCError({ code: 'NOT_FOUND', message: 'Mail account not configured' });
  return found;
}

const accountInput = z.string().min(1).max(60);
const pageInput = z.number().int().min(1).max(500).default(1);

/** Threads are built per account from both mailboxes; the window starts the day before `days` ago (`after` excludes its day). */
export function windowStart(days: number, now: Date): string {
  return new Date(now.getTime() - (days + 1) * 86_400_000).toISOString().slice(0, 10);
}

export async function listThreadEntries(
  run: Run,
  account: string,
  after: string,
): Promise<{ entries: ThreadEntry[]; truncated: boolean }> {
  const fetchSide = async (mailbox: string, side: 'inbox' | 'sent') => {
    const result = await himalaya(run, searchArgs(account, mailbox, 1, THREAD_WINDOW, { after }), envelopesSchema);
    const { envelopes } = unwrap(result);
    const entries = envelopes.map((envelope): ThreadEntry => {
      const message = toMessage(envelope);
      return {
        mailbox: side,
        id: message.id,
        messageId: message.messageId,
        inReplyTo: envelope['in-reply-to'],
        subject: message.subject,
        date: message.date,
        counterpart: (side === 'inbox' ? envelope.from[0]?.email : envelope.to[0]?.email)?.toLowerCase() ?? null,
      };
    });
    return { entries, truncated: envelopes.length >= THREAD_WINDOW };
  };
  const [inbox, sent] = await Promise.all([fetchSide(INBOX, 'inbox'), fetchSide(SENT, 'sent')]);
  return { entries: [...inbox.entries, ...sent.entries], truncated: inbox.truncated || sent.truncated };
}

/** A paired device gets the counts only; the owner's desk (loopback or a paired PC browser) sees names and senders. */
function forClient(state: MailSnapshot, client: Client): MailState {
  return {
    accounts: state.accounts.map(({ window: _window, ...account }, index) =>
      isOwner(client) ? account : { ...account, ...anonymous(index), latest: [] },
    ),
  };
}

const anonymous = (index: number) => ({ account: `#${index + 1}`, label: '' });

export type ThreadAnswer = MailThreadAnswer;

export function logThreadFailure(
  log: { warn: (fields: { kind: string; account: string }, message: string) => void },
  kind: Exclude<ThreadAnswer['status'], 'ok'>,
  account: string,
) {
  log.warn({ kind, account }, 'Mail thread unavailable');
}

// Offsets in the merged inbox cursor: far past any real mailbox, only a bound on the input.
const MAX_OFFSET = PAGE_SIZE * 500;

export function createMailRouter({
  run,
  accounts,
  archiveMailbox,
  live,
  cache,
  log,
}: {
  run: Run;
  accounts: readonly MailAccount[];
  /** Name or alias in himalaya of the folder "Archivia" moves to. */
  archiveMailbox: string;
  live: MailLive;
  cache: EnvelopeCache;
  log: DiscoveredDeps['log'];
}) {
  const setFlag = (account: string, flag: 'seen' | 'flagged', ids: readonly string[], add: boolean) =>
    himalaya(run, flagArgs(account, INBOX, add, flag, ids), flagResultSchema);

  return router({
    // The deck shows the unread count (state); what the mail says stays on the PC (owner, 2026-11-09).
    // Cheap: answers from the config, so the UI may ask on every page whether Posta is configured.
    // A paired phone only learns how many accounts there are (the deck checks that Posta is on), not their names.
    accounts: protectedProcedure.query(({ ctx }) =>
      accounts.map(({ account, label }, index) => (isOwner(ctx.client) ? { account, label } : anonymous(index))),
    ),
    state: protectedProcedure
      .meta({
        label: 'Posta recente',
        description:
          'Read configured mail accounts, unread counts and latest inbox messages (sender, subject, date, seen, flagged). Use this to answer questions about emails or messages waiting for a reply and include the date of each message you mention; never run lavoro.mailCheck.run to answer a question.',
        pageOnly: true,
        assistantRead: true,
      })
      .query(async ({ ctx }) => forClient(await readMailState(run, accounts), ctx.client)),
    refresh: protectedProcedure.input(z.object({})).query(async () => {
      await Promise.all(accounts.map(({ account }) => cache.refresh(account)));
      await live.notify();
      return true;
    }),
    onState: protectedProcedure.subscription(async function* ({ ctx, signal }) {
      for await (const state of live.subscribe(signal)) yield forClient(state, ctx.client);
    }),

    list: loopbackProcedure
      .input(z.object({ account: accountInput, mailbox: mailboxSchema.default(INBOX), page: pageInput }))
      .query(async ({ input }) => {
        const { account } = findAccount(accounts, input.account);
        const { envelopes } = unwrap(
          await himalaya(run, listArgs(account, input.mailbox, input.page, PAGE_SIZE), envelopesSchema),
        );
        return envelopes.map(toMessage);
      }),

    search: loopbackProcedure
      .input(
        z.object({
          account: accountInput,
          mailbox: mailboxSchema.default(INBOX),
          filter: filterSchema,
          page: pageInput,
        }),
      )
      .query(async ({ input }) => {
        const { account } = findAccount(accounts, input.account);
        const { envelopes } = unwrap(
          await himalaya(run, searchArgs(account, input.mailbox, input.page, PAGE_SIZE, input.filter), envelopesSchema),
        );
        return envelopes.map(toMessage);
      }),

    // Step 210: the assistant's mail lookup. `search` above is the UI's paged filter, so this one has its own name.
    // The sent folder is whatever the account lists as such (Gmail and iCloud name it differently); no match, no sent side.
    find: loopbackProcedure
      .meta({
        label: 'Cerca nella posta',
        description:
          'Find mail by words of the subject or of the sender (inbox) or recipient (sent folder). folder is inbox or sent; omit it to search both. Returns total and up to 10 rows, newest first, with account, folder, date, subject and counterpart. Use this to check whether a message arrived or was sent and always include the date of each message you cite.',
        pageOnly: true,
        assistantRead: true,
      })
      .input(z.object({ query: queryValueSchema, folder: z.enum(['inbox', 'sent']).optional() }))
      .query(async ({ input }) => {
        const sides = input.folder ? [input.folder] : (['inbox', 'sent'] as const);
        const settled = await Promise.all(
          accounts.flatMap(({ account, label }) =>
            sides.map(async (side) => {
              let mailbox = INBOX;
              if (side === 'sent') {
                const listed = await himalaya(
                  run,
                  ['--json', '-a', account, 'mailbox', 'list'],
                  z.object({ mailboxes: z.array(z.object({ id: mailboxSchema, role: z.string().nullish() })) }),
                );
                if (!listed.ok) return listed;
                // The folder the server marks as sent first: iCloud also lists an empty "Sent Items" before it.
                const sent =
                  listed.value.mailboxes.find((folder) => folder.role === 'sent') ??
                  listed.value.mailboxes.find((folder) => /sent|inviat/i.test(folder.id));
                if (!sent) return { ok: true as const, found: [] };
                mailbox = sent.id;
              }
              const counterpartKey = side === 'inbox' ? 'from' : 'to';
              const pages = await Promise.all(
                [{ subject: input.query }, { [counterpartKey]: input.query }].map((filter) =>
                  himalaya(run, searchArgs(account, mailbox, 1, FIND_LIMIT, filter), envelopesSchema),
                ),
              );
              const failed = pages.find((page) => !page.ok);
              const answered = pages.flatMap((page) => (page.ok ? page.value.envelopes : []));
              if (failed && !failed.ok && answered.length === 0) return failed;
              return {
                ok: true as const,
                found: answered.map((envelope) => {
                  const row = toMessage(envelope);
                  const other = side === 'inbox' ? envelope.from[0] : envelope.to[0];
                  return {
                    account,
                    label,
                    folder: side,
                    id: row.id,
                    date: row.date,
                    subject: row.subject,
                    counterpart: other?.email?.toLowerCase() ?? null,
                  };
                }),
              };
            }),
          ),
        );
        const failed = settled.find((entry) => !entry.ok);
        const answered = settled.flatMap((entry) => (entry.ok ? [entry.found] : []));
        if (failed && !failed.ok && answered.length === 0) unwrap(failed);
        const unique = new Map(answered.flat().map((row) => [JSON.stringify([row.account, row.folder, row.id]), row]));
        const found = [...unique.values()].toSorted(
          (a, b) =>
            (Date.parse(b.date ?? '') || 0) - (Date.parse(a.date ?? '') || 0) ||
            a.account.localeCompare(b.account) ||
            a.id.localeCompare(b.id),
        );
        return {
          total: found.length,
          rows: found.slice(0, FIND_LIMIT).map((row) => ({ ...row, date: mailDateLong(row.date) })),
        };
      }),

    // Each inbox contributes two bounded pages. Himalaya joins filters with AND, so union on the server.
    searchRecords: loopbackProcedure.input(z.object({ query: queryValueSchema })).query(async ({ input }) => {
      const settled = await Promise.all(
        accounts.flatMap(({ account, label }) =>
          [{ subject: input.query }, { from: input.query }].map(async (filter) => {
            const result = await himalaya(run, searchArgs(account, INBOX, 1, PAGE_SIZE, filter), envelopesSchema);
            return result.ok
              ? {
                  ok: true as const,
                  found: result.value.envelopes.map((envelope) => {
                    const row = toMessage(envelope);
                    return { ...row, account, label, recordId: mailRecordId(account, row) };
                  }),
                }
              : result;
          }),
        ),
      );
      const answered = settled.flatMap((entry) => (entry.ok ? [entry.found] : []));
      const failed = settled.find((entry) => !entry.ok);
      if (failed && !failed.ok && answered.length === 0) unwrap(failed);
      const unique = new Map(answered.flat().map((row) => [JSON.stringify([row.account, row.id]), row]));
      const found = [...unique.values()].toSorted(
        (a, b) =>
          (Date.parse(b.date ?? '') || 0) - (Date.parse(a.date ?? '') || 0) ||
          a.account.localeCompare(b.account) ||
          a.id.localeCompare(b.id),
      );
      return { total: found.length, rows: found.slice(0, 3) };
    }),

    // The inbox of one account or of all of them merged (no `account`), a page at a time: the cursor is what the last
    // answer returned. Reading, replying and archiving then use each row's own `account`.
    inbox: loopbackProcedure
      .input(
        z.object({
          account: accountInput.optional(),
          filter: filterSchema.default({}),
          cursor: z.record(accountInput, z.number().int().min(0).max(MAX_OFFSET)).optional(),
        }),
      )
      .query(async ({ input }) => {
        const names =
          input.account === undefined
            ? accounts.map((item) => item.account)
            : [findAccount(accounts, input.account).account];
        const filtered = filterTokens(input.filter).length > 0;
        const snapshots = new Map<string, Awaited<ReturnType<typeof cache.read>>>();
        if (!filtered)
          await Promise.all(
            names.map(async (account) => {
              snapshots.set(account, await cache.read(account));
            }),
          );
        const result = await nextFeed(names, input.cursor ?? {}, PAGE_SIZE, async (account, page) => {
          const snapshot = snapshots.get(account);
          if (snapshot)
            return snapshot.rows !== null
              ? { ok: true, value: snapshot.rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE) }
              : { ok: false, failure: snapshot.failure ?? 'failed' };
          const args = filtered
            ? searchArgs(account, INBOX, page, PAGE_SIZE, input.filter)
            : listArgs(account, INBOX, page, PAGE_SIZE);
          const listed = await himalaya(run, args, envelopesSchema);
          return listed.ok ? { ok: true, value: listed.value.envelopes.map(toMessage) } : listed;
        });
        const feed = unwrap(result);
        return {
          ...feed,
          refreshing: [...snapshots.values()].some((snapshot) => snapshot.refreshing),
          failure: [...snapshots.values()].find((snapshot) => snapshot.failure)?.failure ?? null,
          rows: feed.rows.map((row) => ({ ...row, recordId: mailRecordId(row.account, row), mailbox: INBOX })),
        };
      }),

    record: loopbackProcedure
      .input(
        z.object({
          id: z
            .string()
            .max(300)
            .refine((id) => {
              try {
                parseMailRecordId(id);
                return true;
              } catch {
                return false;
              }
            }),
        }),
      )
      .query(async ({ input }) => {
        const ref = parseMailRecordId(input.id);
        if (!accounts.some((item) => item.account === ref.account)) return null;
        const after = windowStart(60, new Date());
        const folders = unwrap(
          await himalaya(
            run,
            ['--json', '-a', ref.account, 'mailbox', 'list'],
            z.object({ mailboxes: z.array(z.object({ id: mailboxSchema })) }),
          ),
        );
        const rows: (MailMessage & { account: string; mailbox: string })[] = [];
        for (const mailbox of new Set([INBOX, SENT, ...folders.mailboxes.map((folder) => folder.id)])) {
          const found = unwrap(
            await himalaya(run, searchArgs(ref.account, mailbox, 1, THREAD_WINDOW, { after }), envelopesSchema),
          );
          for (const envelope of found.envelopes.slice(0, THREAD_WINDOW)) {
            const row = toMessage(envelope);
            if (row.date && row.date.slice(0, 10) > after) rows.push({ ...row, account: ref.account, mailbox });
          }
        }
        const resolved = resolveMailRecord(ref, rows);
        return resolved ? { ...resolved, recordId: input.id } : null;
      }),

    // Never `--seen`: opening a message leaves it unread until the owner marks it.
    read: loopbackProcedure
      .input(z.object({ account: accountInput, id: idSchema, mailbox: mailboxSchema.default(INBOX) }))
      .query(async ({ input }) => {
        const { account } = findAccount(accounts, input.account);
        const view = unwrap(await himalaya(run, readArgs(account, input.mailbox, input.id), messageViewSchema));
        return { id: input.id, ...capText(plainTextOf(view)) };
      }),

    threads: loopbackProcedure
      .input(
        z.object({
          links: z
            .array(z.object({ account: accountInput, messageId: z.string().min(1).max(320) }))
            .min(1)
            .max(50),
          days: z.number().int().min(1).max(365).default(60),
        }),
      )
      .query(async ({ input }) => {
        const after = windowStart(input.days, new Date());
        const accountNames = [...new Set(input.links.map((link) => link.account))];
        const sides = await Promise.all(
          accountNames.map(async (name) => {
            const account = accounts.find((item) => item.account === name);
            if (!account) return [name, { status: 'account' as const, entries: [], truncated: false }] as const;
            try {
              const listing = await listThreadEntries(run, name, after);
              const missing = input.links.some(
                (link) => link.account === name && !threadOf(listing.entries, link.messageId),
              );
              if (missing) {
                const folders = unwrap(
                  await himalaya(
                    run,
                    ['--json', '-a', name, 'mailbox', 'list'],
                    z.object({
                      mailboxes: z.array(z.object({ id: mailboxSchema, name: z.string(), role: z.string().nullish() })),
                    }),
                  ),
                );
                // In parallel: each search is about 1.3 s on the owner's accounts and a mailbox has about ten folders.
                const found = await Promise.all(
                  folders.mailboxes
                    .filter(
                      (item) =>
                        !['inbox', 'sent'].includes(item.id.toLowerCase()) &&
                        !['inbox', 'sent'].includes(item.role ?? ''),
                    )
                    .map(async (folder) => ({
                      folder: folder.id,
                      envelopes: unwrap(
                        await himalaya(run, searchArgs(name, folder.id, 1, THREAD_WINDOW, { after }), envelopesSchema),
                      ).envelopes,
                    })),
                );
                for (const { folder, envelopes } of found) {
                  listing.truncated ||= envelopes.length >= THREAD_WINDOW;
                  listing.entries.push(
                    ...envelopes.map((envelope): ThreadEntry => {
                      const message = toMessage(envelope);
                      return {
                        mailbox: 'inbox',
                        folder,
                        id: message.id,
                        messageId: message.messageId,
                        inReplyTo: envelope['in-reply-to'],
                        subject: message.subject,
                        date: message.date,
                        counterpart: envelope.from[0]?.email?.toLowerCase() ?? null,
                      };
                    }),
                  );
                }
              }
              return [name, { ...listing, status: 'ok' as const }] as const;
            } catch (error) {
              return [
                name,
                {
                  status:
                    error instanceof TRPCError && error.code === 'TIMEOUT'
                      ? ('timeout' as const)
                      : ('account' as const),
                  entries: [],
                  truncated: false,
                },
              ] as const;
            }
          }),
        );
        const byAccount = new Map<
          string,
          { status: 'ok' | 'account' | 'timeout'; entries: readonly ThreadEntry[]; truncated: boolean }
        >(sides);
        const answers: ThreadAnswer[] = input.links.map((link) => {
          const side = byAccount.get(link.account);
          const entries = side?.entries ?? [];
          const legacy = entries.filter((entry) => entry.id === link.messageId && entry.messageId);
          const direct = threadOf(entries, link.messageId);
          const resolvedMessageId = !direct && legacy.length === 1 ? (legacy[0]?.messageId ?? undefined) : undefined;
          const thread = direct ?? (resolvedMessageId ? threadOf(entries, resolvedMessageId) : null);
          const status = side?.status !== 'ok' ? (side?.status ?? 'account') : thread ? 'ok' : 'missing';
          if (status !== 'ok')
            logThreadFailure(log, status, accounts.find((account) => account.account === link.account)?.label ?? '');
          return { ...link, thread, status, ...(resolvedMessageId && thread ? { resolvedMessageId } : {}) };
        });
        const truncated = sides.some(([, side]) => side.truncated);
        return { threads: answers, truncated, after };
      }),

    // himalaya builds the reply (recipients, `Re:`, the quote) and this only shows it; nothing is sent.
    replyDraft: loopbackProcedure
      .input(z.object({ account: accountInput, id: idSchema, mailbox: mailboxSchema.default(INBOX) }))
      .query(async ({ input }) => {
        const { account } = findAccount(accounts, input.account);
        const draft = unwrap(await himalaya(run, replyDraftArgs(account, input.mailbox, input.id), replyDraftSchema));
        return { to: draft.to, cc: draft.cc, subject: draft.subject ?? null, quoted: draft.body };
      }),

    // Sending needs the hold (`danger`) and the PC: an agent or a paired phone never gets here.
    reply: loopbackProcedure
      .meta({
        label: 'Rispondi a una mail',
        description: 'Send a reply to one message of a configured mail account',
        danger: true,
        pageOnly: true,
      })
      .input(
        z.object({
          account: accountInput,
          id: idSchema,
          mailbox: mailboxSchema.default(INBOX),
          body: bodySchema,
          to: recipientsSchema.min(1).optional(),
          cc: recipientsSchema.min(1).optional(),
          confirmed: z.literal(true),
        }),
      )
      .mutation(async ({ input }) => {
        const { account } = findAccount(accounts, input.account);
        const sent = unwrap(await himalayaSend(run, replyArgs(account, input.mailbox, input.id, input)));
        void live.notify();
        return sent;
      }),

    compose: loopbackProcedure
      .meta({
        label: 'Scrivi una mail',
        description: 'Send a new mail from one configured mail account to one or more recipients',
        danger: true,
        pageOnly: true,
      })
      .input(
        z.object({
          account: accountInput,
          to: recipientsSchema.min(1),
          cc: recipientsSchema.min(1).optional(),
          subject: subjectSchema.min(1),
          body: bodySchema,
          confirmed: z.literal(true),
        }),
      )
      .mutation(async ({ input }) => {
        const { account } = findAccount(accounts, input.account);
        const sent = unwrap(await himalayaSend(run, composeArgs(account, input)));
        void live.notify();
        return sent;
      }),

    archive: loopbackProcedure
      .meta({
        label: 'Archivia mail',
        pageOnly: true,
        description: 'Move one inbox message of a configured mail account to its archive folder (undoable)',
      })
      .input(z.object({ account: accountInput, id: idSchema }))
      .mutation(async ({ input }) => {
        const { account } = findAccount(accounts, input.account);
        unwrap(await himalayaDone(run, moveArgs(account, INBOX, archiveMailbox, [input.id])));
        await cache.refreshCached(account);
        void live.notify();
      }),

    // The archived message has a new id there, so it is found again by its Message-ID among the archive's listing for
    // its subject (shortcut: with no subject it is looked for in the newest page only).
    unarchive: loopbackProcedure
      .meta({
        label: 'Annulla archiviazione',
        pageOnly: true,
        description: 'Move a message back from the archive folder to the inbox, found by its Message-ID',
      })
      .input(z.object({ account: accountInput, messageId: z.string().min(1).max(320), subject: z.string().max(200) }))
      .mutation(async ({ input }) => {
        const { account } = findAccount(accounts, input.account);
        const filter = input.subject && /^[^\0\r\n]+$/.test(input.subject) ? { subject: input.subject } : {};
        const args =
          Object.keys(filter).length > 0
            ? searchArgs(account, archiveMailbox, 1, PAGE_SIZE, filter)
            : listArgs(account, archiveMailbox, 1, PAGE_SIZE);
        const listed = unwrap(await himalaya(run, args, envelopesSchema));
        const found: MailMessage | undefined = listed.envelopes
          .map(toMessage)
          .find((m) => m.messageId === input.messageId);
        if (!found) throw new TRPCError({ code: 'NOT_FOUND', message: 'The archived message was not found' });
        unwrap(await himalayaDone(run, moveArgs(account, archiveMailbox, INBOX, [found.id])));
        await cache.refreshCached(account);
        void live.notify();
      }),

    setSeen: protectedProcedure
      .meta({
        label: 'Segna come letta',
        description:
          'Mark mail messages in the inbox of one configured account as read, or as unread when seen is false',
      })
      .input(z.object({ account: accountInput, ids: z.array(idSchema).min(1).max(MAX_IDS), seen: z.boolean() }))
      .mutation(async ({ input }) => {
        const { account } = findAccount(accounts, input.account);
        unwrap(await setFlag(account, 'seen', input.ids, input.seen));
        await cache.refreshCached(account);
        void live.notify();
      }),

    setFlagged: protectedProcedure
      .meta({
        label: 'Contrassegna',
        description: 'Star or unstar mail messages in the inbox of one configured account (the flagged flag)',
      })
      .input(z.object({ account: accountInput, ids: z.array(idSchema).min(1).max(MAX_IDS), flagged: z.boolean() }))
      .mutation(async ({ input }) => {
        const { account } = findAccount(accounts, input.account);
        unwrap(await setFlag(account, 'flagged', input.ids, input.flagged));
        await cache.refreshCached(account);
        void live.notify();
      }),
  });
}
