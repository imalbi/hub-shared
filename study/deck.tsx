import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { BookOpenIcon } from '@phosphor-icons/react';
import { Tile } from '../../apps/web/src/components/tile.tsx';
import { Dialog } from '../../apps/web/src/components/ui/dialog.tsx';
import { useTRPC } from '../../apps/web/src/lib/trpc.ts';
import { ComputedBlockBody } from './computed-block.tsx';
import { m } from './copy.ts';
import { useStudyTRPC } from './use-study.ts';

export function StudyTile() {
  const trpc = useStudyTRPC();
  const core = useTRPC();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const placement = useQuery(trpc.placement.queryOptions());
  const headers = useQuery(trpc.active.queryOptions());
  const index = useQuery(trpc.index.queryOptions());
  const progress = useQuery(trpc.progress.queryOptions());
  const today = placement.data?.days.find((day) => day.date === placement.data?.today);
  const next = today?.blocks.find((item) => item.openSteps > 0);
  const block = open ? placement.data?.blocks.find((item) => item.key === selected) : next;
  const following = today?.blocks
    .slice((today.blocks.findIndex((item) => item.key === block?.key) ?? -1) + 1)
    .find((item) => item.openSteps > 0);
  const key = block ? `${block.planId}/${block.dayId}` : '';
  const body = useQuery(trpc.daysById.queryOptions({ keys: key ? [key] : [] }, { enabled: open && !!key }));
  const start = useMutation(core.pomodoro.startTagged.mutationOptions());
  const header = headers.data?.find((item) => item.id === block?.planId);
  const state = block
    ? block.title
    : placement.data?.incomplete
      ? m.study_availability_missing()
      : m.study_all_steps_done();
  return (
    <>
      <Tile
        icon={BookOpenIcon}
        label={m.zone_study()}
        state={state}
        status={block ? `${block.totalSteps - block.openSteps}/${block.totalSteps}` : undefined}
        onPress={() => {
          setSelected(next?.key ?? null);
          setOpen(true);
        }}
      />
      <Dialog open={open} onOpenChange={setOpen} title={state} closeLabel={m.study_backlog_close()}>
        {block && header && body.data?.[0] && index.data && progress.data && (
          <ComputedBlockBody
            block={block}
            day={body.data[0]}
            header={header}
            index={index.data}
            records={progress.data}
          />
        )}
        {today && <p>{m.study_free({ minutes: today.free })}</p>}
        {following && <p>{m.study_after_block({ title: following.title })}</p>}
        {block && (
          <button
            type="button"
            className="min-h-touch rounded-full bg-primary px-lg text-primary-foreground"
            onClick={() => start.mutate({ tag: `study/${block.planId}/${block.dayId}/${block.id}` })}
          >
            {m.study_start_block({ title: block.title })}
          </button>
        )}
        {start.isError && <p role="alert">{m.study_error()}</p>}
      </Dialog>
    </>
  );
}
