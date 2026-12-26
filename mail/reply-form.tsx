import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LoadingSkeleton } from '../../apps/web/src/components/ui/loading-skeleton.tsx';
import type { TagInputTag } from '../../apps/web/src/components/ui/tag-input.tsx';
import { createDraftStore, useDraft } from '../../apps/web/src/lib/drafts.ts';
import { z } from '../../apps/web/src/lib/zod-csp.ts';
import { AddressRow, BodyField, ROW_LABEL, SendHold, toTags, valid, warnMissingCopy } from './compose.tsx';
import { copy } from './copy.ts';
import { useMailTRPC } from './use-mail.ts';

const replyTarget = z.object({ account: z.string(), id: z.string() });

type Draft = { to: string[]; cc: string[]; subject: string | null; quoted: string };
type ReplyDraft = { to: TagInputTag[]; cc: TagInputTag[]; showCc: boolean; body: string; problem: string | null };
// One per message, kept until it is sent or the owner presses Annulla.
const replyDrafts = createDraftStore<ReplyDraft>();

/** The form under a message: recipients, `Re:` subject and quote come from himalaya, the owner writes above the quote. */
export function ReplyForm({
  account,
  accountLabel,
  id,
  narrow = false,
  onClose,
  onSent,
}: {
  account: string;
  accountLabel: string;
  id: string;
  narrow?: boolean;
  onClose: () => void;
  onSent: () => void;
}) {
  const trpc = useMailTRPC();
  const draft = useQuery(
    trpc.replyDraft.queryOptions({ account, id }, { retry: false, gcTime: 0, meta: { inlineError: true } }),
  );
  if (draft.isError) return <p className="text-body text-danger">{copy.error}</p>;
  if (!draft.data) {
    return <LoadingSkeleton label={copy.replyLoading} rows={5} className={narrow ? '-mr-md pr-md' : '-mr-xl pr-xl'} />;
  }
  return (
    <ReplyFields
      draft={draft.data}
      account={account}
      accountLabel={accountLabel}
      id={id}
      narrow={narrow}
      onClose={onClose}
      onSent={onSent}
    />
  );
}

// Mounted once the draft is there, so the fields start from it without an effect copying it into state.
function ReplyFields({
  draft,
  account,
  accountLabel,
  id,
  narrow,
  onClose,
  onSent,
}: {
  draft: Draft;
  account: string;
  accountLabel: string;
  id: string;
  narrow: boolean;
  onClose: () => void;
  onSent: () => void;
}) {
  const trpc = useMailTRPC();
  const client = useQueryClient();
  const reply = useMutation(trpc.reply.mutationOptions());
  const key = JSON.stringify([account, id]);
  const kept = useDraft<ReplyDraft>(replyDrafts, key, {
    to: toTags(draft.to),
    cc: toTags(draft.cc),
    showCc: draft.cc.length > 0,
    body: '',
    problem: null,
  });
  const { to, cc, showCc, body, problem } = kept.value;
  // Read from the store, not from this render: a send resolves after the form may have changed or closed.
  const patch = (next: Partial<ReplyDraft>) => kept.set({ ...(replyDrafts.get(key) ?? kept.value), ...next });
  const quotedLines = draft.quoted.split('\n').length;
  async function send() {
    // A form reopened during a send must not send the same reply again.
    const sending = client.isMutating({
      mutationKey: trpc.reply.mutationKey(),
      predicate: (mutation) => {
        const sent = replyTarget.safeParse(mutation.state.variables);
        return sent.success && sent.data.account === account && sent.data.id === id;
      },
    });
    if (sending) return copy.sendPending;
    if ([...to, ...cc].some((tag) => tag.error)) return copy.addressInvalid;
    if (valid(to).length === 0) return copy.recipientsMissing;
    if (!body.trim()) return copy.bodyMissing;
    const sent = await reply.mutateAsync({
      account,
      id,
      body,
      to: valid(to),
      cc: valid(cc).length > 0 ? valid(cc) : undefined,
      confirmed: true,
    });
    warnMissingCopy(sent);
    kept.clear();
    onSent();
    return null;
  }
  return (
    <form
      aria-label={copy.reply}
      onSubmit={(event) => event.preventDefault()}
      // On a phone the message panel around the form is the one that scrolls.
      className={`flex flex-col gap-md ${
        narrow ? 'shrink-0' : '-mr-xl min-h-0 flex-1 overflow-y-auto overscroll-contain pr-xl'
      }`}
    >
      <div className="relative flex items-start gap-xs">
        <div className="min-w-0 flex-1">
          <AddressRow label={copy.to} tags={to} onChange={(tags) => patch({ to: tags })} tallLabel />
        </div>
        {!showCc && (
          <button
            type="button"
            onClick={() => patch({ showCc: true })}
            className="min-h-touch cursor-pointer rounded-full px-md text-label text-muted-foreground hover:text-foreground focus-visible:outline focus-visible:outline-accent max-md:absolute max-md:top-0 max-md:right-0"
          >
            {copy.addCc}
          </button>
        )}
      </div>
      {showCc && <AddressRow label={copy.cc} tags={cc} onChange={(tags) => patch({ cc: tags })} />}
      <p className="flex items-center gap-sm text-body">
        <span className={ROW_LABEL}>{copy.subject}</span>
        {draft.subject}
      </p>
      <BodyField label={copy.replyText} value={body} onChange={(value) => patch({ body: value })} />
      <details className="text-caption text-muted-foreground">
        <summary className="cursor-pointer">{copy.quoted(quotedLines)}</summary>
        <p className="mt-sm break-words whitespace-pre-wrap">{draft.quoted}</p>
      </details>
      {problem && (
        <p role="alert" className="text-body text-danger">
          {problem}
        </p>
      )}
      <div className="flex items-center gap-md max-md:flex-col max-md:items-stretch">
        <SendHold name={copy.sendReplyName} onSend={send} onError={(line) => patch({ problem: line })} />
        <button
          type="button"
          onClick={() => {
            kept.clear();
            onClose();
          }}
          className="min-h-touch cursor-pointer rounded-full border border-border px-lg text-label hover:bg-surface focus-visible:outline focus-visible:outline-accent"
        >
          {copy.cancel}
        </button>
        <span className="ml-auto text-caption text-muted-foreground max-md:ml-0 max-md:text-center">
          {copy.replyVia(accountLabel)}
        </span>
      </div>
    </form>
  );
}
