import { ArchiveIcon, EnvelopeOpenIcon, StarIcon } from '@phosphor-icons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { setCurrentRecord } from '../../apps/web/src/lib/current-record.ts';
import { RecordNotes } from '../../apps/web/src/components/record-notes.tsx';
import { Panel } from '../../apps/web/src/components/panel.tsx';
import { RegistryButton } from '../../apps/web/src/components/registry-button.tsx';
import { LoadingSkeleton } from '../../apps/web/src/components/ui/loading-skeleton.tsx';
import { copy } from './copy.ts';
import { splitLinks } from './links.ts';
import { mailDate } from './mail-date.ts';
import { ReplyForm } from './reply-form.tsx';
import { useMailTRPC, type InboxRow } from './use-mail.ts';

const ICON_BUTTON =
  'flex size-touch cursor-pointer items-center justify-center rounded-full border border-border hover:bg-surface focus-visible:outline focus-visible:outline-accent disabled:opacity-50';

export function MailReader({
  message,
  accountLabel,
  onArchive,
  onSent,
  narrow = false,
}: {
  message: InboxRow;
  accountLabel: string;
  onArchive: () => Promise<unknown>;
  onSent: () => void;
  narrow?: boolean;
}) {
  const trpc = useMailTRPC();
  const client = useQueryClient();
  const { account } = message;
  const recordId = message.recordId;
  useEffect(() => {
    if (!recordId) return;
    setCurrentRecord({ source: 'mail-messages', id: recordId, title: message.subject });
    return () => setCurrentRecord(null);
  }, [recordId, message.subject]);
  const read = useQuery(
    trpc.read.queryOptions(
      { account, id: message.id, mailbox: message.mailbox ?? 'INBOX' },
      { retry: false, meta: { inlineError: true } },
    ),
  );
  const seen = useMutation(trpc.setSeen.mutationOptions());
  const flagged = useMutation(trpc.setFlagged.mutationOptions());
  const [replying, setReplying] = useState(false);
  const [sent, setSent] = useState(false);
  // `record` too: a message opened from search or a link is read from it, not from the list.
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: trpc.inbox.pathKey() }),
      client.invalidateQueries({ queryKey: trpc.record.pathKey() }),
    ]);
  const sender = message.from?.name || message.from?.email;
  const actions =
    replying || (message.mailbox && message.mailbox !== 'INBOX') ? undefined : (
      <div className="flex shrink-0 flex-wrap items-center gap-xs">
        <button
          type="button"
          aria-label={message.seen ? copy.markUnread : copy.markRead}
          aria-pressed={message.seen}
          disabled={seen.isPending}
          className={ICON_BUTTON}
          onClick={() =>
            seen.mutate({ account, ids: [message.id], seen: !message.seen }, { onSuccess: () => void refresh() })
          }
        >
          <EnvelopeOpenIcon aria-hidden weight={message.seen ? 'fill' : 'regular'} className="size-icon-sm" />
        </button>
        <button
          type="button"
          aria-label={copy.star}
          aria-pressed={message.flagged}
          disabled={flagged.isPending}
          className={ICON_BUTTON}
          onClick={() =>
            flagged.mutate(
              { account, ids: [message.id], flagged: !message.flagged },
              { onSuccess: () => void refresh() },
            )
          }
        >
          <StarIcon aria-hidden weight={message.flagged ? 'fill' : 'regular'} className="size-icon-sm" />
        </button>
        {narrow ? (
          <>
            <RegistryButton secondary label={copy.archive} action={onArchive} />
            <button
              type="button"
              onClick={() => {
                setSent(false);
                setReplying(true);
              }}
              className="ml-auto min-h-touch cursor-pointer rounded-full bg-primary px-lg text-label font-medium text-primary-foreground focus-visible:outline focus-visible:outline-accent"
            >
              {copy.reply}
            </button>
          </>
        ) : (
          <>
            <RegistryButton
              secondary
              iconOnly
              label={copy.archive}
              icon={<ArchiveIcon aria-hidden />}
              action={onArchive}
            />
            <button
              type="button"
              onClick={() => {
                setSent(false);
                setReplying(true);
              }}
              className="min-h-touch cursor-pointer rounded-full bg-primary px-lg text-label font-medium text-primary-foreground focus-visible:outline focus-visible:outline-accent"
            >
              {copy.reply}
            </button>
          </>
        )}
      </div>
    );
  return (
    <Panel
      title={message.subject}
      subtitle={[sender, mailDate(message.date), accountLabel].filter(Boolean).join(' · ')}
      className={`min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-gutter:stable] clip-card ${
        narrow ? 'px-md pb-phone-clear' : 'px-xl'
      }`}
      action={narrow ? undefined : actions}
    >
      <hr className="border-t border-border" />
      {(seen.isError || flagged.isError) && <p className="text-body text-danger">{copy.error}</p>}
      {sent && <output className="text-body text-muted-foreground">{copy.sentLine}</output>}
      {replying ? (
        <Reply preview={read.data?.text}>
          <ReplyForm
            account={account}
            accountLabel={accountLabel}
            id={message.id}
            narrow={narrow}
            onClose={() => setReplying(false)}
            onSent={() => {
              setReplying(false);
              setSent(true);
              onSent();
            }}
          />
        </Reply>
      ) : read.isError ? (
        <div className="flex items-center justify-between gap-md">
          <p className="text-body text-muted-foreground">{copy.error}</p>
          <RegistryButton secondary label={copy.retry} action={() => read.refetch()} />
        </div>
      ) : read.data ? (
        <p className="max-w-prose text-body break-words whitespace-pre-wrap">
          <LinkedText text={read.data.text} narrow={narrow} />
        </p>
      ) : (
        <LoadingSkeleton label={copy.tileLoading} rows={5} className="max-w-prose" />
      )}
      {!replying && read.data?.truncated && <p className="text-caption text-muted-foreground">{copy.truncated}</p>}
      {recordId && <RecordNotes record={{ source: 'mail-messages', id: recordId, title: message.subject }} />}
      {narrow && actions && <div className="mt-auto border-t border-border pt-sm">{actions}</div>}
    </Panel>
  );
}

/** Addresses show as their site. On a phone the padding widens the thumb target without moving the lines. */
function LinkedText({ text, narrow }: { text: string; narrow: boolean }) {
  return splitLinks(text).map((part, index) =>
    typeof part === 'string' ? (
      part
    ) : (
      <a
        // eslint-disable-next-line react/no-array-index-key -- the parts of one fixed text never reorder
        key={index}
        href={part.href}
        title={part.href}
        aria-label={part.href}
        target="_blank"
        rel="noopener noreferrer"
        className={`text-accent underline underline-offset-2 focus-visible:outline focus-visible:outline-accent ${
          narrow ? '-mx-xs px-xs py-sm' : ''
        }`}
      >
        {part.site}
      </a>
    ),
  );
}

/** The message shrinks to one line above its reply form. */
function Reply({ preview, children }: { preview: string | undefined; children: ReactNode }) {
  return (
    <>
      <p className="shrink-0 truncate text-body text-muted-foreground">{preview?.replace(/\s+/g, ' ')}</p>
      {children}
    </>
  );
}
