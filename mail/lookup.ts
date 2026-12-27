import type { Run } from '../../apps/server/src/core/exec.ts';
import type { MailMessage, z } from '../../apps/server/src/core/module.ts';
import {
  envelopesSchema,
  himalaya,
  searchArgs,
  toMessage,
  type MailFailure,
  type MailFilter,
  type MailResult,
} from './himalaya.ts';

/** Below this many header matches the text of the messages is searched too. */
export const FEW_ROWS = 3;
/** A text search can be slow over IMAP: past this the headers' answer goes out, marked partial. */
export const BODY_TIMEOUT_MS = 8_000;

const HEADERS = 'subject and sender or recipient';

export type SearchBox = {
  account: string;
  label: string;
  /** null: the account has no such folder, so there is nothing to search. */
  mailbox: Promise<MailResult<string | null>>;
  counterpart: 'from' | 'to';
};

type Envelope = z.output<typeof envelopesSchema>['envelopes'][number];
type Hit = { box: SearchBox; mailbox: string; envelope: Envelope; message: MailMessage };
/** `headers`: at least one of the subject and sender (or recipient) searches did not answer. */
type Missed = { account: string; missed: 'headers' | 'body' };

const newestFirst = (a: Hit, b: Hit) =>
  (Date.parse(b.message.date ?? '') || 0) - (Date.parse(a.message.date ?? '') || 0) ||
  a.box.account.localeCompare(b.box.account) ||
  a.message.id.localeCompare(b.message.id);

const keyOf = (hit: Hit) => JSON.stringify([hit.box.account, hit.mailbox, hit.message.id]);

/**
 * Subject and sender (or recipient), for the assistant and the palette; with `text`, the text of the messages too when
 * those give few rows. himalaya combines filters with AND, so each part is its own search and they are joined here.
 * `failure` is set only when no box answered at all.
 */
export async function lookupMail(
  run: Run,
  boxes: readonly SearchBox[],
  query: string,
  /** `size` rows are asked of each search, `keep` come back. */
  { size, keep, text }: { size: number; keep: number; text: boolean },
) {
  const search = async (box: SearchBox, mailbox: string, filter: MailFilter, timeoutMs?: number) => {
    const args = searchArgs(box.account, mailbox, 1, size, filter);
    const result = await himalaya(run, args, envelopesSchema, timeoutMs);
    if (!result.ok) return result;
    const hits = result.value.envelopes.map((envelope): Hit => ({
      box,
      mailbox,
      envelope,
      message: toMessage(envelope),
    }));
    return { ok: true as const, value: hits };
  };

  const headers = new Map<string, Hit>();
  const partial = new Map<string, Missed>();
  const miss = (box: SearchBox, missed: Missed['missed']) =>
    partial.set(JSON.stringify([box.account, missed]), { account: box.label, missed });
  const searchable: { box: SearchBox; mailbox: string }[] = [];
  let answered = 0;
  let failure: MailFailure | undefined;

  await Promise.all(
    boxes.map(async (box) => {
      const listed = await box.mailbox;
      if (!listed.ok) {
        failure ??= listed.failure;
        miss(box, 'headers');
        return;
      }
      const mailbox = listed.value;
      if (mailbox === null) {
        answered++;
        return;
      }
      const pages = await Promise.all(
        [{ subject: query }, { [box.counterpart]: query }].map((filter) => search(box, mailbox, filter)),
      );
      for (const page of pages) {
        if (page.ok) for (const hit of page.value) headers.set(keyOf(hit), hit);
        else {
          failure ??= page.failure;
          miss(box, 'headers');
        }
      }
      if (pages.some((page) => page.ok)) {
        answered++;
        searchable.push({ box, mailbox });
      }
    }),
  );

  const body = new Map<string, Hit>();
  let bodySearched = false;
  if (text && headers.size < FEW_ROWS) {
    await Promise.all(
      searchable.map(async ({ box, mailbox }) => {
        const page = await search(box, mailbox, { body: query }, BODY_TIMEOUT_MS);
        if (page.ok) {
          bodySearched = true;
          for (const hit of page.value) if (!headers.has(keyOf(hit))) body.set(keyOf(hit), hit);
        } else miss(box, 'body');
      }),
    );
  }

  // A header match is never pushed out by newer text matches: those only fill what is left.
  const kept = [...headers.values()].toSorted(newestFirst).slice(0, keep);
  kept.push(...[...body.values()].toSorted(newestFirst).slice(0, keep - kept.length));
  return {
    failure: answered === 0 ? failure : undefined,
    total: headers.size + body.size,
    hits: kept.toSorted(newestFirst),
    searched: bodySearched ? ('subject, sender or recipient, and body' as const) : HEADERS,
    partial: [...partial.values()].toSorted((a, b) => a.account.localeCompare(b.account)),
  };
}
