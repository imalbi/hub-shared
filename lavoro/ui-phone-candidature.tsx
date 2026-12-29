import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DotsThreeIcon } from '@phosphor-icons/react';
import { IconButton } from '../../apps/web/src/components/ui/button.tsx';
import { Badge } from '../../apps/web/src/components/ui/badge.tsx';
import { EmptyState } from '../../apps/web/src/components/ui/empty-state.tsx';
import { Bone } from '../../apps/web/src/components/ui/loading-skeleton.tsx';
import { PillSelect } from '../../apps/web/src/components/ui/pill-select.tsx';
import { Sheet } from '../../apps/web/src/components/ui/sheet.tsx';
import { Textarea } from '../../apps/web/src/components/ui/textarea.tsx';
import { toast } from '../../apps/web/src/components/ui/toast-stack.tsx';
import { createModuleClient } from '../../apps/web/src/lib/module-client.ts';
import { useAutosave } from '../../apps/web/src/lib/use-autosave.ts';
import { useNavigate, useSearch } from '../../apps/web/src/lib/zone-search.ts';
import { applicationStatuses, type ApplicationStatus } from './application-status.ts';
import { effectiveApplicationStatus } from './applications.ts';
import { segmentCounts, selectApplications, type CandidatureSegment } from './candidature-view.ts';
import { copy } from './copy.ts';
import { formatRelativeDate } from './filters.ts';
import type { MailCheckState } from './mail-check.ts';
import { lavoroApplicationsKey, lavoroListKey } from './optimistic-list.ts';
import { matchesFreeSearch, parseFreeSearch } from './search.ts';
import type definition from './server.ts';
import type { PostingRow } from './server.ts';
import { applicationDrafts } from './ui-application-panel.tsx';
import { annunciSearchSchema, formatJobTitle } from './ui-common.tsx';
import { UnapplyDialog } from './ui-dialogs.tsx';
import { MailProposals } from './ui-mail-proposals.tsx';
import { MailSection } from './ui-mail-section.tsx';
import { Preparation } from './ui-notes.tsx';
import { lavoroClient } from './use-lavoro-state.ts';
import { daysSince } from './waiting.ts';

const NO_APPLICATIONS: PostingRow[] = [];

const statusOptions = [
  { value: 'any', label: copy.candidature.status_any },
  ...applicationStatuses.map((value) => ({ value, label: copy.candidature.status[value] })),
];

const appStatusOptions = applicationStatuses.map((value) => ({
  value,
  label: copy.candidature.status[value],
}));

const sortOptions = [
  { value: 'applied_date', label: copy.candidature.sort_applied_date },
  { value: 'type', label: copy.candidature.sort_type },
  { value: 'score', label: copy.sort.score },
  { value: 'company', label: copy.sort.company },
  { value: 'title', label: copy.sort.title },
];

const statusOrder: Record<ApplicationStatus, number> = {
  offer: 0,
  interviewing: 1,
  pending: 2,
  expired: 3,
  rejected: 4,
  withdrawn: 5,
};

function statusTone(status: ApplicationStatus): 'primary' | 'neutral' | 'success' | 'danger' | 'warning' {
  switch (status) {
    case 'interviewing':
      return 'primary';
    case 'offer':
      return 'success';
    case 'rejected':
      return 'danger';
    case 'withdrawn':
      return 'neutral';
    case 'expired':
      return 'warning';
    case 'pending':
    default:
      return 'neutral';
  }
}

function isApplicationStatus(value: string): value is ApplicationStatus {
  return (
    value === 'pending' ||
    value === 'interviewing' ||
    value === 'offer' ||
    value === 'rejected' ||
    value === 'withdrawn' ||
    value === 'expired'
  );
}

function isCandidatureSegment(value: string): value is CandidatureSegment {
  return value === 'all' || value === 'pending' || value === 'interview' || value === 'closed';
}

const fullDayFormat = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'long' });
const interviewFormat = new Intl.DateTimeFormat('it-IT', {
  weekday: 'short',
  day: 'numeric',
  month: 'long',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const rowInterviewFormat = new Intl.DateTimeFormat('it-IT', {
  weekday: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function sentAgeLabel(appliedAt: number, now: number): string {
  const days = daysSince(appliedAt, now);
  if (days <= 0) return copy.candidature.card.today;
  if (days === 1) return copy.candidature.card.yesterday;
  return copy.candidature.card.days_ago(days);
}

export function usePhoneCandidatureState(now: number) {
  const navigate = useNavigate();
  const rawSearch = useSearch({ strict: false });
  const { candidature: segment, status } = annunciSearchSchema.parse(rawSearch);

  const query = useQuery({
    queryKey: lavoroApplicationsKey,
    queryFn: () => lavoroClient.applications.query(),
    // Collections and mail checks change it on the server with no push.
    staleTime: 0,
    retry: false,
    meta: { inlineError: true },
  });

  const jobs: PostingRow[] = query.data?.jobs ?? NO_APPLICATIONS;
  const appliedJobs = React.useMemo(() => jobs.filter((j) => j.application !== null), [jobs]);
  const counts = segmentCounts(appliedJobs, { status, now });
  const segmentFiltered = selectApplications(appliedJobs, { status, now, segment });

  const setSegment = (next: CandidatureSegment) => {
    void navigate({
      to: '.',
      search: (prev: Record<string, unknown>) => ({ ...prev, candidature: next === 'pending' ? undefined : next }),
      replace: true,
      resetScroll: false,
    });
  };

  const setStatus = (next: string) => {
    void navigate({
      to: '.',
      search: (prev: Record<string, unknown>) => ({ ...prev, status: next === 'any' ? undefined : next }),
      replace: true,
      resetScroll: false,
    });
  };

  return {
    query,
    segment,
    status: status ?? 'any',
    counts,
    segmentFiltered,
    setSegment,
    setStatus,
  };
}

export function PhoneCandidatureControls({
  segment,
  counts,
  onSelectSegment,
}: {
  segment: CandidatureSegment;
  counts: { all: number; pending: number; interview: number; closed: number };
  onSelectSegment: (next: CandidatureSegment) => void;
}) {
  const options = [
    { value: 'all', label: `${copy.candidature.segment_all} (${counts.all})` },
    { value: 'pending', label: `${copy.candidature.segment_pending} (${counts.pending})` },
    { value: 'interview', label: `${copy.candidature.segment_interview} (${counts.interview})` },
    { value: 'closed', label: `${copy.candidature.segment_closed} (${counts.closed})` },
  ];
  return (
    <PillSelect
      size="md"
      label={copy.phone.list_label}
      options={options}
      value={segment}
      onValueChange={(v) => {
        if (isCandidatureSegment(v)) onSelectSegment(v);
      }}
    />
  );
}

export function PhoneCandidatureList({
  query,
  segmentFiltered,
  searchQuery,
  sortOption,
  now,
  mailCheck,
  onChanged,
  onOpenPosting,
  onOpenCvFolder,
  onUnapply,
}: {
  query: ReturnType<typeof useQuery<{ jobs: PostingRow[] }>>;
  segmentFiltered: PostingRow[];
  searchQuery: string;
  sortOption: string;
  now: number;
  mailCheck: MailCheckState | null;
  onChanged: () => void;
  onOpenPosting: (key: string) => void;
  onOpenCvFolder: (key: string) => Promise<void>;
  onUnapply: (key: string) => Promise<void>;
}) {
  const [selectedKey, setSelectedKey] = React.useState<string | null>(null);
  const parsedSearch = React.useMemo(() => parseFreeSearch(searchQuery), [searchQuery]);
  const sortedJobs = React.useMemo(() => {
    return segmentFiltered
      .filter((j) => matchesFreeSearch(j, parsedSearch))
      .toSorted((a, b) => {
        const appA = a.application!;
        const appB = b.application!;
        if (sortOption === 'applied_date') return appB.appliedAt - appA.appliedAt;
        if (sortOption === 'type') {
          const diff =
            statusOrder[effectiveApplicationStatus(appA, now)] - statusOrder[effectiveApplicationStatus(appB, now)];
          return diff !== 0 ? diff : appB.appliedAt - appA.appliedAt;
        }
        if (sortOption === 'score') return b.total - a.total;
        if (sortOption === 'company') return a.company.localeCompare(b.company);
        if (sortOption === 'title') return a.title.localeCompare(b.title);
        return 0;
      });
  }, [segmentFiltered, parsedSearch, sortOption, now]);

  // From every application, not the shown ones: a new status may leave this list while its sheet is open.
  const selectedJob = query.data?.jobs.find((j) => j.key === selectedKey && j.application) ?? null;

  return (
    <div className="flex flex-col gap-md pb-xl">
      {query.isPending ? (
        <output aria-label={copy.phone.loading_applications} className="flex flex-col gap-xs">
          <div className="rounded-xl border border-border bg-surface px-md py-2xs">
            <ul className="divide-y divide-dashed divide-border">
              {[0, 1, 2].map((i) => (
                <li key={i} className="flex flex-col gap-xs py-sm">
                  <div className="flex items-center justify-between gap-sm">
                    <Bone className="h-md w-2/3 rounded-sm" />
                    <Bone className="h-md w-2xl rounded-full" />
                  </div>
                  <Bone className="h-sm w-1/2 rounded-sm" />
                  <Bone className="h-sm w-1/3 rounded-sm" />
                </li>
              ))}
            </ul>
          </div>
        </output>
      ) : (
        <>
          <MailProposals
            check={mailCheck}
            onChanged={onChanged}
            dismissLabel={copy.phone.ignore}
            primaryFirst
            stacked
          />
          {query.isError ? (
            <EmptyState
              scene="offline"
              title={copy.phone.error_applications_title}
              description={copy.phone.error_description}
              action={{ label: copy.error.retry, onAction: () => void query.refetch() }}
            />
          ) : sortedJobs.length === 0 ? (
            <EmptyState
              scene="inbox"
              title={query.data.jobs.length > 0 ? copy.empty.filtered_title : copy.candidature.empty_all_title}
              description={query.data.jobs.length > 0 ? undefined : copy.candidature.empty_all_description}
            />
          ) : (
            <div className="rounded-xl border border-border bg-surface px-md py-2xs">
              <ul className="divide-y divide-dashed divide-border">
                {sortedJobs.map((job) => {
                  const app = job.application!;
                  const effStatus = effectiveApplicationStatus(app, now);
                  const nextInterview = (app.interviews ?? [])
                    .filter((iv) => iv.scheduledAt >= now - 3_600_000)
                    .toSorted((a, b) => a.scheduledAt - b.scheduledAt)[0];
                  const subLine = nextInterview
                    ? `${rowInterviewFormat.format(nextInterview.scheduledAt)} ${nextInterview.label}`.trim()
                    : `${copy.candidature.card.last_mail}: ${
                        app.lastMail
                          ? [
                              formatRelativeDate(app.lastMail.at, now),
                              ...(app.lastMail.kind ? [copy.candidature.card.mail_kind[app.lastMail.kind]] : []),
                            ].join(', ')
                          : copy.candidature.card.no_mail
                      }`;
                  return (
                    <li key={job.key}>
                      <button
                        type="button"
                        data-app-key={job.key}
                        onClick={() => setSelectedKey(job.key)}
                        className="flex min-h-touch w-full cursor-pointer flex-col gap-2xs py-sm text-left"
                      >
                        <span className="flex w-full items-start gap-sm">
                          <span className="line-clamp-2 min-w-0 flex-1 text-body font-semibold text-foreground">
                            {formatJobTitle(job.title)}
                          </span>
                          <Badge size="sm" tone={statusTone(effStatus)}>
                            {copy.candidature.status[effStatus]}
                          </Badge>
                        </span>
                        <span className="block w-full truncate text-label text-muted-foreground">
                          {[job.company, job.location].filter(Boolean).join(' · ')}
                        </span>
                        <span className="block w-full text-label text-foreground">{subLine}</span>
                        <span className="text-caption text-muted-foreground">
                          {`${copy.phone.sent_label} ${sentAgeLabel(app.appliedAt, now)}`}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </>
      )}

      <PhoneApplicationSheet
        job={selectedJob}
        now={now}
        onClose={() => setSelectedKey(null)}
        onChanged={onChanged}
        onOpenPosting={(key) => {
          setSelectedKey(null);
          onOpenPosting(key);
        }}
        onOpenCvFolder={onOpenCvFolder}
        onUnapply={async (key) => {
          setSelectedKey(null);
          await onUnapply(key);
        }}
      />
    </div>
  );
}

function PhoneApplicationSheet({
  job,
  now,
  onClose,
  onChanged,
  onOpenPosting,
  onOpenCvFolder,
  onUnapply,
}: {
  job: PostingRow | null;
  now: number;
  onClose: () => void;
  onChanged: () => void;
  onOpenPosting: (key: string) => void;
  onOpenCvFolder: (key: string) => Promise<void>;
  onUnapply: (key: string) => Promise<void>;
}) {
  const client = React.useMemo(() => createModuleClient<typeof definition>('lavoro'), []);
  const [moreOpen, setMoreOpen] = React.useState(false);
  const app = job?.application ?? null;
  const [status, setStatus] = React.useState<ApplicationStatus>(app?.status ?? 'pending');
  const [syncedApp, setSyncedApp] = React.useState(app);
  const [confirming, setConfirming] = React.useState<PostingRow | null>(null);
  const queryClient = useQueryClient();
  const jobKey = job?.key ?? '';
  const notes = useAutosave({
    store: applicationDrafts,
    key: `notes:${jobKey}`,
    saved: app?.notes ?? '',
    save: async (text) => {
      await client.setApplication.mutate({ key: jobKey, notes: text });
      await queryClient.invalidateQueries({ queryKey: lavoroListKey });
    },
    onError: () => toast(copy.actions.toast_error, { id: 'lavoro', type: 'error', duration: 6000 }),
  });

  if (app !== syncedApp) {
    setSyncedApp(app);
    setStatus(app?.status ?? 'pending');
  }

  const handleStatusChange = async (next: ApplicationStatus) => {
    if (!job || !app) return;
    const prev = status;
    setStatus(next);
    const closedMs = ['rejected', 'withdrawn', 'expired'].includes(next) ? (app.closedAt ?? now) : null;
    try {
      await client.setApplication.mutate({ key: job.key, status: next, closedAt: closedMs });
      onChanged();
    } catch {
      setStatus(prev);
      toast(copy.actions.toast_error, { id: 'lavoro', type: 'error', duration: 6000 });
    }
  };

  return (
    <>
      <Sheet
        open={job !== null}
        onOpenChange={(next) => {
          if (!next) {
            setMoreOpen(false);
            onClose();
          }
        }}
        side="bottom"
        closeLabel={copy.detail.close}
        ariaLabel={job ? formatJobTitle(job.title) : copy.candidature.panel.title}
      >
        {job && app && (
          <div className="flex flex-col gap-md pb-md">
            <div className="flex items-start gap-sm">
              <div className="min-w-0 flex-1">
                <h2 className="text-title font-semibold text-foreground">{formatJobTitle(job.title)}</h2>
                <p className="text-label text-muted-foreground">
                  {[job.company, job.location].filter(Boolean).join(' · ')}
                </p>
              </div>
              <IconButton variant="outline" label={copy.phone.more_actions} onClick={() => setMoreOpen(true)}>
                <DotsThreeIcon className="size-icon" weight="bold" aria-hidden="true" />
              </IconButton>
            </div>

            <div className="grid grid-cols-2 gap-sm border-t border-border pt-md">
              <div className="flex flex-col gap-2xs">
                <span className="text-caption text-muted-foreground">{copy.phone.status_label}</span>
                <PillSelect
                  size="md"
                  block
                  label={copy.phone.status_label}
                  options={appStatusOptions}
                  value={status}
                  onValueChange={(v) => {
                    if (isApplicationStatus(v)) void handleStatusChange(v);
                  }}
                />
              </div>
              <div className="flex flex-col gap-2xs">
                <span className="text-caption text-muted-foreground">{copy.phone.sent_label}</span>
                <span className="text-body leading-touch text-foreground">{fullDayFormat.format(app.appliedAt)}</span>
              </div>
            </div>

            <section className="flex flex-col gap-xs border-t border-border pt-md">
              <h3 className="text-label font-semibold text-foreground">{copy.candidature.interviews.title}</h3>
              {(app.interviews ?? []).length === 0 ? (
                <p className="text-label text-muted-foreground">{copy.candidature.empty_interview_description}</p>
              ) : (
                <ul className="flex flex-col divide-y divide-dashed divide-border">
                  {(app.interviews ?? []).map((iv) => (
                    <li key={iv.id} className="py-xs">
                      <p className="text-body text-foreground">{interviewFormat.format(iv.scheduledAt)}</p>
                      <p className="text-label text-muted-foreground">{iv.label}</p>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <Preparation jobKey={job.key} />

            <MailSection job={{ ...job, descriptionHtml: null }} />

            <section className="flex flex-col gap-xs border-t border-border pt-md">
              <h3 className="text-label font-semibold text-foreground">{copy.phone.notes_label}</h3>
              <Textarea
                aria-label={copy.phone.notes_label}
                value={notes.value}
                minRows={2}
                textareaClassName="sm:text-body!"
                placeholder={copy.candidature.panel.notes_placeholder}
                onValueChange={notes.set}
                onBlur={notes.flush}
              />
            </section>
          </div>
        )}
      </Sheet>

      <Sheet
        open={moreOpen && job !== null}
        onOpenChange={setMoreOpen}
        side="bottom"
        closeLabel={copy.detail.close}
        title={job ? <span className="block truncate">{formatJobTitle(job.title)}</span> : copy.phone.more_actions}
      >
        {job && (
          <div className="flex flex-col divide-y divide-dashed divide-border">
            <button
              type="button"
              className="flex min-h-touch w-full cursor-pointer items-center py-sm text-left text-body text-foreground"
              onClick={() => {
                setMoreOpen(false);
                onOpenPosting(job.key);
              }}
            >
              {copy.phone.open_posting}
            </button>
            <button
              type="button"
              className="flex min-h-touch w-full cursor-pointer items-center py-sm text-left text-body text-foreground"
              onClick={() => {
                setMoreOpen(false);
                void onOpenCvFolder(job.key);
              }}
            >
              {copy.actions.open_cv_folder}
            </button>
            <button
              type="button"
              className="flex min-h-touch w-full cursor-pointer items-center py-sm text-left text-body text-danger"
              onClick={() => {
                setMoreOpen(false);
                setConfirming(job);
              }}
            >
              {copy.candidature.panel.unapply}
            </button>
          </div>
        )}
      </Sheet>

      <UnapplyDialog job={confirming} onClose={() => setConfirming(null)} onConfirm={onUnapply} />
    </>
  );
}

export function PhoneAppsFiltersSheet({
  open,
  onOpenChange,
  status,
  sortOption,
  onStatusChange,
  onSortChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  status: string;
  sortOption: string;
  onStatusChange: (next: string) => void;
  onSortChange: (next: string) => void;
}) {
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      side="bottom"
      closeLabel={copy.detail.close}
      title={copy.phone.apps_filters_title}
    >
      <div className="flex flex-col gap-lg pt-xs">
        <div className="flex flex-col gap-xs">
          <span className="text-label text-muted-foreground">{copy.candidature.filter_status}</span>
          <PillSelect
            size="md"
            block
            label={copy.candidature.filter_status}
            options={statusOptions}
            value={status}
            onValueChange={onStatusChange}
          />
        </div>
        <div className="flex flex-col gap-xs">
          <span className="text-label text-muted-foreground">{copy.topbar.sort}</span>
          <PillSelect
            size="md"
            block
            label={copy.topbar.sort}
            options={sortOptions}
            value={sortOption}
            onValueChange={onSortChange}
          />
        </div>
      </div>
    </Sheet>
  );
}
