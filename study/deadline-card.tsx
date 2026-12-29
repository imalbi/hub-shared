import { ArrowRightIcon, CalendarBlankIcon, CheckCircleIcon, PlusIcon, WarningCircleIcon } from '@phosphor-icons/react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { DayField } from '../../apps/web/src/components/day-field.tsx';
import { RegistryButton } from '../../apps/web/src/components/registry-button.tsx';
import { useNarrow } from '../../apps/web/src/lib/use-narrow.ts';
import { Badge } from '../../apps/web/src/components/ui/badge.tsx';
import { Select } from '../../apps/web/src/components/ui/select.tsx';
import { createDraftStore, useDraft } from '../../apps/web/src/lib/drafts.ts';
import { m } from './copy.ts';
import { PhoneDrawer, SubmitButton } from './form-parts.tsx';
import { minutesLabel } from './format-minutes.ts';
import { useStudyTRPC, type StudyPlacement, type StudyPlanDeadline } from './use-study.ts';

const MAX_HOURS_MINUTES = 168 * 60;

export function formatShortDate(iso: string) {
  return new Date(`${iso}T12:00:00`).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' });
}

export function formatWeekdayShortDate(iso: string) {
  return new Date(`${iso}T12:00:00`).toLocaleDateString('it-IT', { weekday: 'short', day: 'numeric', month: 'short' });
}

export function formatLongDate(iso: string) {
  return new Date(`${iso}T12:00:00`).toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long' });
}

export function DeadlinePill({
  target,
  showPlanName,
  expanded,
  onToggle,
}: {
  target: StudyPlanDeadline;
  showPlanName: boolean;
  expanded: boolean;
  onToggle: () => void;
}) {
  const hasDate = target.deadline !== null;
  const isPast = target.status === 'past';
  const label = !hasDate
    ? m.study_deadline_add()
    : showPlanName
      ? m.study_deadline_pill_named({ plan: target.planTitle, date: formatShortDate(target.deadline!) })
      : m.study_deadline_pill({ date: formatShortDate(target.deadline!) });
  const toneClass = expanded
    ? 'border-accent bg-accent/15 text-accent'
    : !hasDate
      ? 'border-dashed border-border bg-surface text-muted-foreground hover:text-foreground'
      : isPast
        ? 'border-danger/40 bg-danger/10 text-danger'
        : 'border-border bg-surface text-foreground hover:bg-background';
  const iconClass = expanded
    ? 'size-icon-sm text-accent'
    : isPast
      ? 'size-icon-sm text-danger'
      : 'size-icon-sm text-muted-foreground';
  return (
    <button
      // raw-button: deadline pill, the colour says how urgent it is
      type="button"
      aria-expanded={expanded}
      onClick={onToggle}
      className={`inline-flex h-touch cursor-pointer items-center gap-xs rounded-full border px-md text-label focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none ${toneClass}`}
    >
      {hasDate || expanded ? (
        <CalendarBlankIcon className={iconClass} aria-hidden="true" />
      ) : (
        <PlusIcon className={iconClass} aria-hidden="true" />
      )}
      <span>{label}</span>
    </button>
  );
}

const deadlineDrafts = createDraftStore<string>();

export function DeadlineForm({
  open,
  deadlines,
  selectedPlanId,
  allowPlanSwitch,
  onSelectPlan,
  onClose,
}: {
  open: boolean;
  deadlines: StudyPlanDeadline[];
  selectedPlanId: string;
  allowPlanSwitch: boolean;
  onSelectPlan: (planId: string) => void;
  onClose: () => void;
}) {
  const narrow = useNarrow();
  const trpc = useStudyTRPC();
  const queries = useQueryClient();
  const current = deadlines.find((item) => item.planId === selectedPlanId) ?? deadlines[0];
  const draft = useDraft(deadlineDrafts, current?.planId ?? '', current?.deadline ?? '');
  const setDeadline = useMutation(
    trpc.setDeadline.mutationOptions({ meta: { inlineError: true }, onSuccess: () => queries.invalidateQueries() }),
  );
  if (!current) return null;
  const save = async () => {
    if (!draft.value) return;
    await setDeadline.mutateAsync({ plan: current.planId, date: draft.value });
    draft.clear();
    onClose();
  };
  const remove = async () => {
    await setDeadline.mutateAsync({ plan: current.planId, date: null });
    draft.clear();
    onClose();
  };
  const title = m.study_deadline_field({ plan: current.planTitle });
  return (
    <PhoneDrawer open={open} onClose={onClose} title={title}>
      <form onSubmit={(event) => event.preventDefault()} className="flex flex-wrap items-start gap-md">
        {allowPlanSwitch && deadlines.length > 1 && (
          <div className="min-w-number-field">
            <Select
              label={m.study_deadline_plan_select()}
              value={current.planId}
              onValueChange={onSelectPlan}
              options={deadlines.map((item) => ({ value: item.planId, label: item.planTitle }))}
            />
          </div>
        )}
        <div className="max-w-calendar min-w-number-field flex-1 max-md:max-w-none max-md:basis-full">
          <DayField label={title} hideLabel={narrow} inset={!narrow} value={draft.value} onValueChange={draft.set} />
        </div>
        <div className="flex flex-col gap-xs">
          {/* An empty label line keeps the buttons level with the field while its picker is open. */}
          <span className="text-label max-md:hidden" aria-hidden="true">
            &nbsp;
          </span>
          <div className="flex items-center gap-sm">
            <SubmitButton label={m.study_save()} disabled={!draft.value} action={save} />
            {current.deadline && (
              <RegistryButton
                secondary
                label={m.study_deadline_remove()}
                name={m.study_deadline_remove_named({ plan: current.planTitle })}
                action={remove}
              />
            )}
          </div>
        </div>
        <p className="w-full text-caption text-muted-foreground">{m.study_deadline_hint()}</p>
      </form>
    </PhoneDrawer>
  );
}

export function DeadlineStatusCard({
  item,
  allDeadlines,
  placement,
  onOpenEditor,
}: {
  item: StudyPlanDeadline;
  allDeadlines: StudyPlanDeadline[];
  placement: StudyPlacement;
  onOpenEditor: (planId: string) => void;
}) {
  const trpc = useStudyTRPC();
  const queries = useQueryClient();
  const navigate = useNavigate();
  const setMix = useMutation(
    trpc.setMix.mutationOptions({ meta: { inlineError: true }, onSuccess: () => queries.invalidateQueries() }),
  );
  const setDeadline = useMutation(
    trpc.setDeadline.mutationOptions({
      meta: { inlineError: true },
      onSuccess: () => queries.invalidateQueries(),
    }),
  );

  if (item.status === 'none') return null;

  const hoursText = placement.settings.hours !== null ? minutesLabel(placement.settings.hours * 60) : null;
  const daysOffCount = placement.settings.daysOff.length;

  if (item.status === 'incomplete' && item.incomplete) {
    const missing = item.incomplete.missing;
    const heading =
      missing === 'weekdays'
        ? item.incomplete.estimatedWeeks !== null
          ? m.study_deadline_incomplete_weeks_weekdays({ weeks: item.incomplete.estimatedWeeks })
          : m.study_deadline_incomplete_weekdays_only()
        : missing === 'hours'
          ? m.study_deadline_incomplete_hours()
          : m.study_deadline_incomplete_both();
    const body =
      missing === 'weekdays' ? m.study_deadline_incomplete_body_weekdays() : m.study_deadline_incomplete_body_hours();
    const totalOpen = allDeadlines.reduce((sum, entry) => sum + entry.openMinutes, 0);
    const pendingWithDeadline = allDeadlines.filter((entry) => entry.deadline !== null);
    return (
      <section
        aria-label={m.study_deadline_incomplete_region()}
        className="flex flex-col gap-md rounded-lg border border-accent/30 bg-surface p-lg"
      >
        <div className="flex flex-wrap items-center justify-between gap-md">
          <div className="flex flex-wrap items-center gap-sm">
            <Badge tone="warning" dot>
              {m.study_deadline_incomplete_badge()}
            </Badge>
            <h3 className="text-title">{heading}</h3>
          </div>
          <span className="text-caption text-muted-foreground tabular-nums">
            {m.study_deadline_incomplete_meta({ open: minutesLabel(totalOpen), hours: hoursText })}
          </span>
        </div>
        <p className="text-body text-muted-foreground">{body}</p>
        <div className="flex flex-wrap items-center gap-md pt-xs">
          <RegistryButton
            label={m.study_deadline_set_availability()}
            name={m.study_deadline_set_availability_named()}
            action={async () => {
              await navigate({ to: '/desk/studio', search: { tab: 'piani' } });
            }}
          />
          {pendingWithDeadline.map((entry) => (
            <span key={entry.planId} className="text-caption text-muted-foreground">
              {m.study_deadline_pending_check({
                plan: entry.planTitle,
                date: formatShortDate(entry.deadline!),
              })}
            </span>
          ))}
        </div>
      </section>
    );
  }

  if (item.status === 'past' && item.past && item.deadline) {
    return (
      <section
        aria-label={m.study_deadline_status_region()}
        className="flex flex-col gap-md rounded-lg border border-danger/30 bg-surface p-lg"
      >
        <div className="flex flex-wrap items-center justify-between gap-md">
          <div className="flex flex-wrap items-center gap-sm">
            <Badge tone="danger" dot>
              {m.study_deadline_past_badge()}
            </Badge>
            <h3 className="text-title">{m.study_deadline_past_badge()}</h3>
          </div>
          <span className="text-caption text-muted-foreground tabular-nums">
            {m.study_deadline_today_is({ date: formatLongDate(placement.today) })}
          </span>
        </div>
        <p className="text-body text-muted-foreground">
          {m.study_deadline_past_body({ date: formatWeekdayShortDate(item.deadline) })}
        </p>
        <div className="flex flex-wrap items-start gap-xl border-t border-dashed border-border pt-md">
          <div className="flex flex-col gap-3xs">
            <span className="text-caps text-muted-foreground">{m.study_deadline_stat_deadline()}</span>
            <span className="text-title text-danger tabular-nums">{formatWeekdayShortDate(item.deadline)}</span>
            <span className="text-caption text-muted-foreground">
              {m.study_deadline_days_ago({ days: item.past.daysPast })}
            </span>
          </div>
          <div className="flex flex-col gap-3xs">
            <span className="text-caps text-muted-foreground">{m.study_forecast()}</span>
            <span className="text-title tabular-nums">
              {item.estimatedEnd ? formatWeekdayShortDate(item.estimatedEnd) : m.study_deadline_completed()}
            </span>
            <span className="text-caption text-muted-foreground">
              {[
                m.study_forecast_open({ minutes: minutesLabel(item.openMinutes) }),
                hoursText && `${hoursText} a settimana`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-sm pt-xs">
          <RegistryButton
            label={m.study_deadline_move_btn()}
            name={m.study_deadline_move_named({ plan: item.planTitle })}
            action={async () => {
              onOpenEditor(item.planId);
            }}
          />
          <RegistryButton
            secondary
            label={m.study_deadline_remove()}
            name={m.study_deadline_remove_named({ plan: item.planTitle })}
            action={() => setDeadline.mutateAsync({ plan: item.planId, date: null })}
          />
        </div>
      </section>
    );
  }

  if (item.status === 'partial' && item.partial && item.deadline) {
    const { missingSteps, incompatibleBlocks } = item.partial;
    const title =
      missingSteps > 0 && incompatibleBlocks.length > 0
        ? m.study_deadline_partial_title_both({ steps: missingSteps, blocks: incompatibleBlocks.length })
        : missingSteps > 0
          ? m.study_deadline_partial_title_steps({ count: missingSteps })
          : m.study_deadline_partial_title_split({ count: incompatibleBlocks.length });
    const body = missingSteps > 0 ? m.study_deadline_partial_body_steps() : m.study_deadline_partial_body_split();
    return (
      <section
        aria-label={m.study_deadline_status_region()}
        className="flex flex-col gap-md rounded-lg border border-accent/30 bg-surface p-lg"
      >
        <div className="flex flex-wrap items-center justify-between gap-md">
          <div className="flex flex-wrap items-center gap-sm">
            <Badge tone="warning" dot>
              {m.study_deadline_partial_badge()}
            </Badge>
            <h3 className="text-title">{title}</h3>
          </div>
          {missingSteps > 0 && (
            <span className="text-caption text-muted-foreground tabular-nums">
              {m.study_deadline_partial_meta({
                estimated: minutesLabel(item.openMinutes),
                steps: missingSteps,
              })}
            </span>
          )}
        </div>
        <p className="text-body text-muted-foreground">{body}</p>
        <div className="flex flex-wrap items-start gap-xl border-t border-dashed border-border pt-md">
          {item.estimatedEnd && (
            <div className="flex flex-col gap-3xs">
              <span className="text-caps text-muted-foreground">{m.study_deadline_partial_end()}</span>
              <span className="text-title tabular-nums">
                {m.study_deadline_at_least({ date: formatWeekdayShortDate(item.estimatedEnd) })}
              </span>
              <span className="text-caption text-muted-foreground">{m.study_deadline_partial_only_estimated()}</span>
            </div>
          )}
          <div className="flex flex-col gap-3xs">
            <span className="text-caps text-muted-foreground">{m.study_deadline_stat_deadline()}</span>
            <span className="text-title tabular-nums">{formatWeekdayShortDate(item.deadline)}</span>
            <span className="text-caption text-muted-foreground">{item.planTitle}</span>
          </div>
        </div>
        <div className="flex items-center pt-xs">
          <a
            href="#passi-da-stimare"
            className="inline-flex h-touch items-center gap-xs text-label text-accent underline underline-offset-4 hover:text-foreground"
          >
            <span>
              {missingSteps > 0
                ? m.study_deadline_go_to_unestimated({ count: missingSteps })
                : m.study_deadline_go_to_days()}
            </span>
            <ArrowRightIcon className="size-icon-sm" aria-hidden="true" />
          </a>
        </div>
      </section>
    );
  }

  if (item.status === 'reachable' && item.reachable && item.deadline) {
    return (
      <section
        aria-label={m.study_deadline_status_region()}
        className="flex flex-col gap-md rounded-lg border border-success/30 bg-surface p-lg"
      >
        <div className="flex flex-wrap items-center justify-between gap-md">
          <div className="flex flex-wrap items-center gap-sm">
            <Badge tone="success" dot>
              {m.study_deadline_reachable_badge()}
            </Badge>
            <h3 className="text-title">{m.study_deadline_reachable_margin({ days: item.reachable.marginDays })}</h3>
          </div>
          <span className="text-caption text-muted-foreground tabular-nums">
            {[
              m.study_forecast_open({ minutes: minutesLabel(item.openMinutes) }),
              hoursText && `${hoursText} a settimana`,
              `${item.planTitle} ${item.planShare}%`,
              daysOffCount > 0 && m.study_days_off_count({ count: daysOffCount }),
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </div>
        <div className="flex flex-wrap items-start gap-xl border-t border-dashed border-border pt-md">
          <div className="flex flex-col gap-3xs">
            <span className="text-caps text-muted-foreground">{m.study_forecast()}</span>
            <span className="text-title tabular-nums">
              {item.estimatedEnd ? formatWeekdayShortDate(item.estimatedEnd) : m.study_deadline_completed()}
            </span>
            <span className="text-caption text-muted-foreground">
              {item.reachable.daysOffShift
                ? m.study_deadline_shifted({
                    days: item.reachable.daysOffShift.days,
                    dates: item.reachable.daysOffShift.dates.map(formatWeekdayShortDate).join(', '),
                  })
                : m.study_deadline_at_pace()}
            </span>
          </div>
          <div className="flex flex-col gap-3xs">
            <span className="text-caps text-muted-foreground">{m.study_deadline_stat_deadline()}</span>
            <span className="text-title tabular-nums">{formatWeekdayShortDate(item.deadline)}</span>
            <span className="text-caption text-muted-foreground">{item.planTitle}</span>
          </div>
          {item.otherPlans.length > 0 && (
            <div className="flex flex-col gap-3xs">
              <span className="text-caps text-muted-foreground">
                {item.otherPlans.length === 1 ? m.study_deadline_other_plan() : m.study_deadline_other_plans()}
              </span>
              {item.otherPlans.map((other) => (
                <div key={other.planId} className="flex flex-col gap-3xs">
                  <span className="text-title tabular-nums">
                    {other.planTitle}
                    {other.estimatedEnd ? ` · ${formatShortDate(other.estimatedEnd)}` : ''}
                  </span>
                  <span className="text-caption text-muted-foreground">
                    {other.deadline
                      ? m.study_deadline_with_deadline({ date: formatShortDate(other.deadline) })
                      : m.study_deadline_no_deadline()}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    );
  }

  if (item.status === 'unreachable' && item.unreachable && item.deadline) {
    const info = item.unreachable;
    const mixSummary = [
      `${item.planTitle} ${item.planShare}%`,
      ...item.otherPlans.map((other) => `${other.planTitle} ${other.share}%`),
    ].join(', ');
    const deadlineShort = formatShortDate(item.deadline);
    const maxHoursLabel = minutesLabel(MAX_HOURS_MINUTES);
    return (
      <section
        aria-label={m.study_deadline_status_region()}
        className="flex flex-col gap-sm rounded-lg border border-danger/30 bg-surface p-md"
      >
        <div className="flex flex-wrap items-center justify-between gap-md">
          <div className="flex flex-wrap items-center gap-sm">
            <Badge tone="danger" dot>
              {m.study_deadline_unreachable_badge()}
            </Badge>
            <h3 className="text-title tabular-nums">
              {info.gapMinutes > 0
                ? m.study_deadline_unreachable_title({ gap: minutesLabel(info.gapMinutes) })
                : m.study_deadline_unreachable_title_plain()}
            </h3>
          </div>
          <span className="text-caption text-muted-foreground tabular-nums">
            {[
              hoursText && `${hoursText} a settimana`,
              mixSummary,
              daysOffCount > 0 && m.study_days_off_count({ count: daysOffCount }),
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </div>

        <div className="flex flex-wrap items-start gap-xl border-t border-dashed border-border pt-sm">
          {item.estimatedEnd && (
            <div className="flex flex-col gap-3xs">
              <span className="text-caps text-muted-foreground">{m.study_forecast()}</span>
              <span className="text-title tabular-nums">{formatWeekdayShortDate(item.estimatedEnd)}</span>
              {info.daysLate !== null && (
                <span className="text-caption text-muted-foreground">
                  {m.study_deadline_days_late({ days: info.daysLate })}
                </span>
              )}
            </div>
          )}
          <div className="flex flex-col gap-3xs">
            <span className="text-caps text-muted-foreground">{m.study_deadline_stat_deadline()}</span>
            <span className="text-title tabular-nums">{formatWeekdayShortDate(item.deadline)}</span>
            <span className="text-caption text-muted-foreground">{item.planTitle}</span>
          </div>
          <div className="flex flex-col gap-3xs">
            <span className="text-caps text-muted-foreground">{m.study_deadline_stat_gap()}</span>
            <span className="text-title text-danger tabular-nums">{minutesLabel(info.gapMinutes)}</span>
            <span className="text-caption text-muted-foreground">
              {m.study_deadline_gap_after({ date: deadlineShort })}
            </span>
          </div>
        </div>

        <div className="flex flex-col gap-xs border-t border-dashed border-border pt-sm">
          <div className="flex flex-wrap items-baseline justify-between gap-sm">
            <p className="text-caps text-muted-foreground">{m.study_deadline_alternatives()}</p>
            <span className="text-caption text-muted-foreground">{m.study_deadline_no_auto_apply()}</span>
          </div>
          {info.noCapacityRemedy && <p className="text-caption text-danger">{m.study_deadline_no_capacity_remedy()}</p>}
          <ul className="flex flex-col">
            <li className="flex flex-wrap items-center justify-between gap-md border-b border-dashed border-border py-xs last:border-b-0">
              {info.hours.possible ? (
                <>
                  <div className="flex min-w-0 flex-1 flex-col gap-3xs">
                    <span className="text-body tabular-nums">
                      {m.study_deadline_alt_hours({
                        from: minutesLabel(info.hours.currentHours * 60),
                        to: minutesLabel(info.hours.neededHours * 60),
                      })}
                    </span>
                    <span className="text-caption text-muted-foreground tabular-nums">
                      {m.study_deadline_alt_hours_note({
                        plan: item.planTitle,
                        end: formatWeekdayShortDate(info.hours.resultingEnd),
                        max: maxHoursLabel,
                      })}
                    </span>
                  </div>
                  <RegistryButton
                    secondary
                    label={m.study_deadline_apply()}
                    name={m.study_deadline_apply_named({
                      detail: `Ore a settimana ${minutesLabel(info.hours.neededHours * 60)}`,
                    })}
                    action={() => {
                      if (!info.hours.possible) return Promise.resolve();
                      return setMix.mutateAsync({ hours: info.hours.neededHours, mix: info.hours.mix });
                    }}
                  />
                </>
              ) : (
                <div className="flex min-w-0 flex-1 flex-col gap-3xs">
                  <span className="text-body text-muted-foreground tabular-nums">
                    {m.study_deadline_alt_hours_impossible({ max: maxHoursLabel, date: deadlineShort })}
                  </span>
                  <span className="text-caption text-muted-foreground tabular-nums">
                    {m.study_deadline_alt_hours_impossible_note({
                      end: info.hours.resultingEnd ? formatWeekdayShortDate(info.hours.resultingEnd) : null,
                    })}
                  </span>
                </div>
              )}
            </li>

            <li className="flex flex-wrap items-center justify-between gap-md border-b border-dashed border-border py-xs last:border-b-0">
              {info.mix.possible ? (
                <>
                  <div className="flex min-w-0 flex-1 flex-col gap-3xs">
                    <span className="text-body tabular-nums">
                      {m.study_deadline_alt_mix({
                        plan: item.planTitle,
                        from: info.mix.currentShare,
                        to: info.mix.neededShare,
                      })}
                    </span>
                    <span className="text-caption text-muted-foreground tabular-nums">
                      {info.mix.otherPlans
                        .map((other) =>
                          other.newEnd === null
                            ? m.study_deadline_alt_mix_paused({ plan: other.planTitle, target: item.planTitle })
                            : other.oldEnd && other.oldEnd !== other.newEnd
                              ? m.study_deadline_alt_mix_impact({
                                  plan: other.planTitle,
                                  newEnd: formatShortDate(other.newEnd),
                                  oldEnd: formatShortDate(other.oldEnd),
                                })
                              : m.study_deadline_alt_mix_same({
                                  plan: other.planTitle,
                                  end: formatShortDate(other.newEnd),
                                }),
                        )
                        .join(' · ')}
                    </span>
                  </div>
                  <RegistryButton
                    secondary
                    label={m.study_deadline_apply()}
                    name={m.study_deadline_apply_named({
                      detail: `Mix ${item.planTitle} ${info.mix.neededShare}%`,
                    })}
                    action={() => {
                      if (!info.mix.possible || placement.settings.hours === null) return Promise.resolve();
                      return setMix.mutateAsync({ hours: placement.settings.hours, mix: info.mix.mix });
                    }}
                  />
                </>
              ) : (
                <div className="flex min-w-0 flex-1 flex-col gap-3xs">
                  <span className="text-body text-muted-foreground tabular-nums">
                    {info.mix.reason === 'single_plan'
                      ? m.study_deadline_alt_mix_single()
                      : m.study_deadline_alt_mix_impossible({ date: deadlineShort })}
                  </span>
                </div>
              )}
            </li>

            {info.move.possible && (
              <li className="flex flex-wrap items-center justify-between gap-md border-b border-dashed border-border py-xs last:border-b-0">
                <div className="flex min-w-0 flex-1 flex-col gap-3xs">
                  <span className="text-body tabular-nums">
                    {m.study_deadline_alt_move({ date: formatShortDate(info.move.newDeadline) })}
                  </span>
                  {hoursText && (
                    <span className="text-caption text-muted-foreground tabular-nums">
                      {m.study_deadline_alt_move_note({ hours: hoursText })}
                    </span>
                  )}
                </div>
                <RegistryButton
                  secondary
                  label={m.study_deadline_apply()}
                  name={m.study_deadline_apply_named({
                    detail: m.study_deadline_alt_move({ date: formatShortDate(info.move.newDeadline) }),
                  })}
                  action={() => {
                    if (!info.move.possible) return Promise.resolve();
                    return setDeadline.mutateAsync({ plan: item.planId, date: info.move.newDeadline });
                  }}
                />
              </li>
            )}
          </ul>
          <p className="text-caption text-muted-foreground">{m.study_deadline_more_days_note()}</p>
        </div>
      </section>
    );
  }

  return null;
}

export function TodayDeadlineLines({ deadlines }: { deadlines: StudyPlanDeadline[] }) {
  const visible = deadlines.filter((entry) => entry.deadline !== null && entry.status !== 'none');
  if (!visible.length) return null;
  return (
    <>
      {visible.map((entry) => {
        const date = formatShortDate(entry.deadline!);
        if (entry.status === 'unreachable' && entry.unreachable) {
          return (
            <p
              key={entry.planId}
              className="flex items-center gap-xs border-t border-dashed border-border pt-sm text-caption text-danger tabular-nums"
            >
              <WarningCircleIcon className="size-icon-sm shrink-0" aria-hidden="true" />
              <span>
                {m.study_today_deadline_unreachable({
                  plan: entry.planTitle,
                  date,
                  gap: entry.unreachable.gapMinutes > 0 ? minutesLabel(entry.unreachable.gapMinutes) : null,
                })}
              </span>
            </p>
          );
        }
        if (entry.status === 'past') {
          return (
            <p
              key={entry.planId}
              className="flex items-center gap-xs border-t border-dashed border-border pt-sm text-caption text-danger tabular-nums"
            >
              <WarningCircleIcon className="size-icon-sm shrink-0" aria-hidden="true" />
              <span>{m.study_today_deadline_past({ plan: entry.planTitle, date })}</span>
            </p>
          );
        }
        if (entry.status === 'partial') {
          return (
            <p
              key={entry.planId}
              className="flex items-center gap-xs border-t border-dashed border-border pt-sm text-caption text-accent tabular-nums"
            >
              <WarningCircleIcon className="size-icon-sm shrink-0" aria-hidden="true" />
              <span>{m.study_today_deadline_partial({ plan: entry.planTitle, date })}</span>
            </p>
          );
        }
        if (entry.status === 'reachable' && entry.reachable) {
          return (
            <p
              key={entry.planId}
              className="flex items-center gap-xs border-t border-dashed border-border pt-sm text-caption text-success tabular-nums"
            >
              <CheckCircleIcon className="size-icon-sm shrink-0" aria-hidden="true" />
              <span>
                {m.study_today_deadline_reachable({
                  plan: entry.planTitle,
                  date,
                  margin: entry.reachable.marginDays,
                })}
              </span>
            </p>
          );
        }
        return (
          <p
            key={entry.planId}
            className="flex items-center gap-xs border-t border-dashed border-border pt-sm text-caption text-accent tabular-nums"
          >
            <WarningCircleIcon className="size-icon-sm shrink-0" aria-hidden="true" />
            <span>{m.study_today_deadline_incomplete({ plan: entry.planTitle, date })}</span>
          </p>
        );
      })}
    </>
  );
}
