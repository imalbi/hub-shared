import { XIcon } from '@phosphor-icons/react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { HoldButton } from '../../apps/web/src/components/hold-button.tsx';
import { Input } from '../../apps/web/src/components/ui/input.tsx';
import { Select } from '../../apps/web/src/components/ui/select.tsx';
import { TagInput, type TagInputTag } from '../../apps/web/src/components/ui/tag-input.tsx';
import { Textarea } from '../../apps/web/src/components/ui/textarea.tsx';
import { toast } from '../../apps/web/src/components/ui/toast-stack.tsx';
import { createDraftStore, useDraft } from '../../apps/web/src/lib/drafts.ts';
import { z } from '../../apps/web/src/lib/zod-csp.ts';
import { tagCopy } from '../../apps/web/src/settings/field-copy.ts';
import { copy } from './copy.ts';
import { useMailTRPC } from './use-mail.ts';

const address = z.email();
const BODY_MAX = 20_000;
const serverError = z.object({ data: z.object({ code: z.string() }) });

export const toTags = (addresses: readonly string[]): TagInputTag[] => addresses.map((value) => ({ id: value, value }));
export const valid = (tags: readonly TagInputTag[]) => tags.filter((tag) => !tag.error).map((tag) => tag.value);

// On a phone the label sits above its control, so the control has the whole width.
export const ROW = 'flex gap-sm max-md:flex-col max-md:items-stretch max-md:gap-2xs';
export const ROW_LABEL = 'w-label-col shrink-0 text-body text-muted-foreground max-md:w-auto max-md:text-label';
// TagInput clips a long address hard: on a phone it ends in dots inside its tag. Its hidden ruler (a direct span) is
// as wide as the typed text, which would let the pane scroll sideways.
const TAG_DOTS =
  'max-md:**:data-token-label:max-w-none max-md:**:data-token-label:min-w-0 max-md:**:data-token-label:truncate max-md:[&_[data-token-label]_span]:inline max-md:[&>span]:max-w-full max-md:[&>span]:overflow-hidden';

/** One address row: its label at the left, chips for the addresses, each checked as an address. */
export function AddressRow({
  label,
  tags,
  onChange,
  tallLabel = false,
}: {
  label: string;
  tags: TagInputTag[];
  onChange: (tags: TagInputTag[]) => void;
  /** The phone's label line is as tall as a button that sits on it. */
  tallLabel?: boolean;
}) {
  return (
    <div className={`${ROW} items-start`}>
      <span
        className={`${ROW_LABEL} pt-sm max-md:pt-0 ${tallLabel ? 'max-md:flex max-md:min-h-touch max-md:items-center' : ''}`}
      >
        {label}
      </span>
      <div className="min-w-0 flex-1 max-md:flex-none">
        <TagInput
          className={TAG_DOTS}
          label={label}
          copy={tagCopy}
          allowCreate
          normalize={(value) => value.trim().toLowerCase()}
          validate={(value) => (address.safeParse(value).success ? null : copy.addressInvalid)}
          value={tags}
          onValueChange={onChange}
        />
      </div>
    </div>
  );
}

/** Only an answer that is not a timeout proves the mail did not leave; a lost connection proves nothing either. */
function sendProblem(error: unknown) {
  const answered = serverError.safeParse(error);
  return answered.success && answered.data.data.code !== 'TIMEOUT' ? copy.sendError : copy.sendUnknown;
}

export function warnMissingCopy({ copySaved }: { copySaved: boolean }) {
  if (!copySaved) toast(copy.sentWithoutCopy, { id: 'mail-copy' });
}

/** The hold that sends. A form problem throws before any request, so the hold shows its error and nothing is sent. */
export function SendHold({
  name,
  onSend,
  onError,
}: {
  name: string;
  /** Returns the form's problem as a line, or sends and resolves. */
  onSend: () => Promise<string | null>;
  onError: (line: string | null) => void;
}) {
  return (
    <HoldButton
      label={name}
      className="max-md:w-full"
      idle={copy.sendHold}
      done={copy.sendDone}
      onConfirm={async () => {
        onError(null);
        // One Italian line, the form and its text stay.
        const problem = await onSend().catch(sendProblem);
        if (problem) {
          onError(problem);
          throw new Error(problem);
        }
      }}
    />
  );
}

/** The body takes focus when the form opens, so the owner can type at once. */
export function BodyField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => field.current?.focus(), []);
  return (
    <Textarea
      aria-label={label}
      minRows={5}
      maxRows={10}
      maxLength={BODY_MAX}
      showCount={false}
      // The field's own 13.5px is for a form; a letter reads at the body size.
      textareaClassName="sm:text-body!"
      value={value}
      onValueChange={onChange}
      ref={field}
    />
  );
}

// The problem is kept too: reopening must still say that a cut send may have left.
type ComposeDraft = { account?: string; to: TagInputTag[]; subject: string; body: string; problem: string | null };
const EMPTY: ComposeDraft = { to: [], subject: '', body: '', problem: null };
const composeDrafts = createDraftStore<ComposeDraft>();

/** "Nuova mail": the same form as a reply with every field empty. Closed by the X, or by the parent once sent. */
export function ComposeForm({
  accounts,
  defaultAccount,
  onClose,
  onSent,
  insetBottom = false,
}: {
  accounts: { account: string; label: string }[];
  defaultAccount: string;
  onClose: () => void;
  onSent: () => void;
  insetBottom?: boolean;
}) {
  const trpc = useMailTRPC();
  const client = useQueryClient();
  const compose = useMutation(trpc.compose.mutationOptions());
  const draft = useDraft(composeDrafts, 'new', EMPTY);
  const { account = defaultAccount, to, subject, body, problem } = draft.value;
  // Read from the store, not from this render: a send resolves after the form may have changed or closed.
  const patch = (next: Partial<ComposeDraft>) => draft.set({ ...(composeDrafts.get('new') ?? draft.value), ...next });
  async function send() {
    // A form reopened during a send must not send the same mail again.
    if (client.isMutating({ mutationKey: trpc.compose.mutationKey() })) return copy.sendPending;
    const recipients = valid(to);
    if (to.some((tag) => tag.error)) return copy.addressInvalid;
    if (recipients.length === 0) return copy.recipientsMissing;
    if (!subject.trim()) return copy.subjectMissing;
    if (!body.trim()) return copy.bodyMissing;
    warnMissingCopy(
      await compose.mutateAsync({ account, to: recipients, subject: subject.trim(), body, confirmed: true }),
    );
    draft.clear();
    onSent();
    return null;
  }
  return (
    <form
      aria-label={copy.newMail}
      onSubmit={(event) => event.preventDefault()}
      // On a phone the pane around the form scrolls, so that the card itself fades above the floating bar.
      className={`flex flex-col gap-md ${
        insetBottom ? 'shrink-0' : '-mr-lg min-h-0 flex-1 overflow-y-auto overscroll-contain pr-lg'
      }`}
    >
      <div className="flex items-center justify-between gap-md">
        <h2 className="text-title">{copy.newMail}</h2>
        <button
          type="button"
          aria-label={copy.close}
          onClick={onClose}
          className="flex size-touch cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-surface hover:text-foreground focus-visible:outline focus-visible:outline-accent"
        >
          <XIcon aria-hidden className="size-icon" />
        </button>
      </div>
      <div className={`${ROW} items-center border-b border-dashed border-border pb-md`}>
        <span className={ROW_LABEL}>{copy.fromAccount}</span>
        <Select
          label={copy.fromAccount}
          hideLabel
          options={accounts.map((item) => ({ value: item.account, label: item.label }))}
          value={account}
          onValueChange={(value) => patch({ account: value })}
        />
      </div>
      <AddressRow label={copy.to} tags={to} onChange={(tags) => patch({ to: tags })} />
      <div className={`${ROW} items-center`}>
        <span className={ROW_LABEL}>{copy.subject}</span>
        <div className="min-w-0 flex-1 max-md:flex-none">
          <Input
            aria-label={copy.subject}
            value={subject}
            onValueChange={(value) => patch({ subject: value })}
            maxLength={300}
          />
        </div>
      </div>
      <BodyField label={copy.composeText} value={body} onChange={(value) => patch({ body: value })} />
      {problem && (
        <p role="alert" className="text-body text-danger">
          {problem}
        </p>
      )}
      <div className="flex items-center gap-md max-md:flex-col max-md:items-stretch">
        <SendHold name={copy.sendNewName} onSend={send} onError={(line) => patch({ problem: line })} />
        <span className="ml-auto text-caption text-muted-foreground max-md:ml-0 max-md:text-center">
          {copy.saveCopy}
        </span>
      </div>
    </form>
  );
}
