import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { WarningCircleIcon } from '@phosphor-icons/react';
import { ActionButton } from '../../apps/web/src/components/ui/action-button.tsx';
import { ApprovalCard } from '../../apps/web/src/components/ui/approval-card.tsx';
import { localDay } from '../../apps/web/src/lib/day.ts';
import type { ProposalCardProps } from '../../apps/web/src/lib/module-ui.ts';
import { useTRPC } from '../../apps/web/src/lib/trpc.ts';
import { m } from './copy.ts';
import { hoursLabel, redoReceipt } from './redo-labels.ts';
import { RedoResult, RedoWaiting } from './redo-sheet.tsx';
import { useInvalidateToday } from './today.tsx';
import { studySubjects, useStudyTRPC } from './use-study.ts';
import './style.css';

/** "Rifai la giornata" asked in chat (plan 272 B): what the sheet in Oggi shows, for the minutes the sentence gave. */
export function RedoCard({ input, status, onApprove, onDeny, onExpire }: ProposalCardProps) {
  const trpc = useStudyTRPC();
  const core = useTRPC();
  const invalidateToday = useInvalidateToday();
  const minutes = typeof input.minutes === 'number' ? input.minutes : 0;
  const pending = status === 'pending';
  const [today] = useState(() => localDay(new Date()));
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  // Taken at the tap: once saved, the preview is read again and has nothing left to move.
  const [receipt, setReceipt] = useState<string>();
  const preview = useQuery(
    trpc.redoPreview.queryOptions({ minutes }, { enabled: pending, staleTime: 0, meta: { inlineError: true } }),
  );
  const headers = useQuery(trpc.active.queryOptions(undefined, { enabled: pending }));
  const calendar = useQuery(
    core.calendar.range.queryOptions({ from: today, to: today, who: 'all' }, { enabled: pending }),
  );
  const moved = preview.data?.moved.flatMap((day) => day.blocks.map((block) => block.key)) ?? [];
  const added = preview.data?.stay.filter((block) => block.from !== null).length ?? 0;
  const dates = preview.data?.moved.flatMap((day) => (day.date ? [day.date] : [])) ?? [];
  const title = minutes ? m.study_redo_card_title({ time: hoursLabel(minutes) }) : m.study_redo_card_none();

  // The answer makes the card taller after the chat has scrolled: bring the buttons back above the message field.
  const buttons = useRef<HTMLDivElement>(null);
  const settled = preview.isSuccess && !headers.isPending && !calendar.isPending;
  useEffect(() => {
    if (settled || preview.isError || failed) buttons.current?.scrollIntoView({ block: 'end' });
  }, [settled, preview.isError, failed]);

  async function save() {
    setSaving(true);
    setFailed(false);
    setReceipt(redoReceipt(minutes, { moved, dates, added }));
    async function attempt() {
      try {
        await onApprove();
        invalidateToday();
      } catch {
        setFailed(true);
      }
    }
    await attempt().finally(() => {
      setSaving(false);
    });
  }

  return (
    <ApprovalCard
      title={status === 'approved' && receipt ? receipt : title}
      status={status}
      labels={{
        pending: m.study_redo_card_label(),
        approved: m.study_redo_card_saved(),
        denied: m.study_redo_card_denied(),
        expired: m.study_redo_card_expired(),
        neededPrefix: m.study_redo_card_open(),
      }}
      editing
      editor={
        <div className="mt-sm flex flex-col gap-md">
          {preview.isError ? (
            <p role="alert">{m.study_redo_unavailable()}</p>
          ) : preview.data ? (
            <RedoResult
              preview={preview.data}
              subjects={studySubjects(headers.data ?? [])}
              appointments={(calendar.data ?? []).filter((event) => event.start && event.whose === 'owner')}
            />
          ) : (
            <RedoWaiting />
          )}
          {failed && (
            <p role="alert" className="flex items-start gap-xs text-caption text-danger">
              <WarningCircleIcon className="size-icon-sm shrink-0" aria-hidden="true" />
              <span>{m.study_redo_refused()}</span>
            </p>
          )}
          <div ref={buttons} className="flex scroll-mb-md flex-wrap justify-end gap-xs">
            <ActionButton variant="outline" onClick={onDeny}>
              {m.study_redo_leave()}
            </ActionButton>
            {preview.isError ? (
              <ActionButton onClick={() => void preview.refetch()}>{m.study_retry()}</ActionButton>
            ) : (
              <ActionButton
                onClick={() => void save()}
                disabled={!preview.data || (!moved.length && !added)}
                status={saving ? 'pending' : 'idle'}
              >
                {!preview.data
                  ? m.study_redo_confirm()
                  : moved.length
                    ? m.study_redo_move({ count: moved.length })
                    : added
                      ? m.study_redo_add({ count: added })
                      : m.study_redo_nothing()}
              </ActionButton>
            )}
          </div>
        </div>
      }
      onDeny={onDeny}
      onExpire={onExpire}
    />
  );
}
