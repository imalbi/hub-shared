// The page a search result points at: its text over Libreria, a dialog on the PC and a bottom sheet on the phone.
import { useState, type ReactNode } from 'react';
import { skipToken, useQuery } from '@tanstack/react-query';
import { CaretLeftIcon, CaretRightIcon } from '@phosphor-icons/react';
import { ActionButton } from '../../apps/web/src/components/ui/action-button.tsx';
import { Dialog } from '../../apps/web/src/components/ui/dialog.tsx';
import { LoadingSkeleton } from '../../apps/web/src/components/ui/loading-skeleton.tsx';
import { Sheet } from '../../apps/web/src/components/ui/sheet.tsx';
import { useNarrow } from '../../apps/web/src/lib/use-narrow.ts';
import { useNavigate, useSearch, zoneSearch } from '../../apps/web/src/lib/zone-search.ts';
import { z } from '../../apps/web/src/lib/zod-csp.ts';
import { m } from './copy.ts';
import { MaterialAction } from './material.tsx';
import { useStudyTRPC } from './use-study.ts';

/** `pdf` is `<folder index>:<path>`. A broken value opens nothing, a broken page opens the first. */
const pageSearch = zoneSearch.extend({
  pdf: z
    .string()
    .regex(/^\d+:./)
    .optional()
    .catch(undefined),
  page: z.number().int().min(1).catch(1),
});

// Outside the component: a new function at each render would run again and lose the reader's place.
const showFirstLine = (element: HTMLElement | null) => element?.scrollIntoView();

export function MaterialPage() {
  const { pdf, page } = pageSearch.parse(useSearch({ strict: false }));
  const narrow = useNarrow();
  const navigate = useNavigate();
  const trpc = useStudyTRPC();
  // Kept after the params are gone, so the panel still has its content while it closes.
  const [last, setLast] = useState({ pdf, page });
  if (pdf && (pdf !== last.pdf || page !== last.page)) setLast({ pdf, page });
  const shown = pdf ? { pdf, page } : last;
  const colon = shown.pdf?.indexOf(':') ?? -1;
  const file = shown.pdf ? { folder: Number(shown.pdf.slice(0, colon)), path: shown.pdf.slice(colon + 1) } : null;
  const query = useQuery(
    trpc.materialPage.queryOptions(file ? { ...file, page: shown.page } : skipToken, {
      retry: false,
      meta: { inlineError: true },
    }),
  );
  if (!file) return null;

  const show = (next: { pdf?: string; page?: number }) =>
    void navigate({ to: '.', search: { tab: 'libreria', ...next }, replace: true, resetScroll: false });
  const close = () => show({});
  const gone = query.error?.data?.code === 'NOT_FOUND';
  const title = <span className="break-words">{file.path.split('/').at(-1)}</span>;
  const position = query.data && m.study_page_of(query.data);

  // Not ActionButton: it always carries a text label and shows a result after each press.
  const arrow = (label: string, to: number, disabled: boolean, icon: ReactNode) => (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={() => show({ pdf: shown.pdf, page: to })}
      className="flex size-touch cursor-pointer items-center justify-center rounded-full border border-border hover:bg-muted disabled:cursor-default disabled:opacity-45"
    >
      {icon}
    </button>
  );
  const arrows = (
    <div className="flex gap-sm">
      {arrow(m.study_page_prev(), shown.page - 1, shown.page <= 1, <CaretLeftIcon className="size-icon-sm" />)}
      {arrow(
        m.study_page_next(),
        shown.page + 1,
        !query.data || shown.page >= query.data.pages,
        <CaretRightIcon className="size-icon-sm" />,
      )}
    </div>
  );
  const open = !gone && <MaterialAction {...file} page={shown.page} label={m.study_open_pdf()} />;
  const body = gone ? (
    <p role="alert">{m.study_page_gone()}</p>
  ) : query.isError ? (
    <div role="alert" className="flex flex-col items-start gap-sm">
      <p>{m.study_page_failed()}</p>
      <ActionButton variant="outline" onClick={() => void query.refetch()}>
        {m.study_retry()}
      </ActionButton>
    </div>
  ) : !query.data ? (
    <LoadingSkeleton label={m.study_page_loading()} rows={8} />
  ) : query.data.text ? (
    // A new page starts from its first line, not where the last one was left.
    <p key={shown.page} ref={showFirstLine} className="text-body break-words whitespace-pre-wrap">
      {query.data.text}
    </p>
  ) : (
    <p className="text-muted-foreground">{m.study_page_no_text()}</p>
  );

  const props = {
    open: Boolean(pdf),
    onOpenChange: (next: boolean) => {
      if (!next) close();
    },
    title,
    closeLabel: m.study_backlog_close(),
  };
  return narrow ? (
    <Sheet
      {...props}
      side="bottom"
      bar={
        !gone && (
          <div className="flex items-center justify-between gap-md pb-sm">
            <p className="text-label text-muted-foreground">{position}</p>
            {arrows}
          </div>
        )
      }
      footer={open || undefined}
    >
      {body}
    </Sheet>
  ) : (
    <Dialog
      {...props}
      size="lg"
      description={position}
      footer={
        gone ? undefined : (
          <>
            {arrows}
            {open}
          </>
        )
      }
    >
      {body}
    </Dialog>
  );
}
