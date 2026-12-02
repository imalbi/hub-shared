import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { LoadingSkeleton } from '../../apps/web/src/components/ui/loading-skeleton.tsx';
import { DayBody } from './day-body.tsx';
import { m } from './copy.ts';
import {
  useStudySteps,
  useStudyTRPC,
  type StudyDayBody,
  type StudyHeader,
  type StudyIndex,
  type StudyProgressRow,
} from './use-study.ts';

export type ComputedBlock = {
  id: string;
  key: string;
  planId: string;
  dayId: string;
  title: string;
  minutes: number;
  missing: number;
  totalSteps: number;
  openSteps: number;
  subject: string;
};

export function ComputedBlockRow({
  block,
  headers,
  index,
  records,
}: {
  block: ComputedBlock;
  headers: StudyHeader[];
  index: StudyIndex;
  records: StudyProgressRow[];
}) {
  const [open, setOpen] = useState(false);
  const trpc = useStudyTRPC();
  const key = `${block.planId}/${block.dayId}`;
  const body = useQuery(trpc.daysById.queryOptions({ keys: [key] }, { enabled: open }));
  const header = headers.find((item) => item.id === block.planId);
  return (
    <li className="border-b border-dashed border-border py-sm last:border-b-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex min-h-touch w-full cursor-pointer items-center justify-between gap-md text-left text-body focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <span>{block.title}</span>
        <span className="text-caption text-muted-foreground">
          {block.minutes} min · {block.totalSteps - block.openSteps}/{block.totalSteps}
        </span>
      </button>
      {open && body.isError && <p role="alert">{m.study_error()}</p>}
      {open && body.isPending && <LoadingSkeleton rows={3} label={m.tile_loading()} />}
      {open && body.data?.[0] && header && (
        <ComputedBlockBody block={block} day={body.data[0]} header={header} index={index} records={records} />
      )}
    </li>
  );
}

export function ComputedBlockBody({
  block,
  day,
  header,
  index,
  records,
}: {
  block: ComputedBlock;
  day: StudyDayBody;
  header: StudyHeader;
  index: StudyIndex;
  records: StudyProgressRow[];
}) {
  const filtered = { ...day, blocks: day.blocks.filter((item) => item.id === block.id) };
  const { checked, failed, saveStep } = useStudySteps(filtered, records);
  return (
    <>
      <DayBody
        body={filtered}
        header={header}
        titles={new Map([...index.days, ...index.hiddenDays].map((item) => [item.key, item]))}
        checked={checked}
        onStep={saveStep}
        notes={
          new Map(
            records.filter((row) => row.planId === day.planId && row.kind === 'note').map((row) => [row.id, row.value]),
          )
        }
      />
      {Object.entries(failed).map(([id, done]) => (
        <p role="alert" key={id}>
          {m.study_save_failed()}{' '}
          <button type="button" onClick={() => saveStep(id, done)}>
            {m.study_retry()}
          </button>
        </p>
      ))}
    </>
  );
}
