// The widget renders these classes too, so the stylesheet loads with the file that uses it, not with the lazy zone.
import './style.css';
import { FilePdfIcon, PlayIcon, WarningCircleIcon } from '@phosphor-icons/react';
import { MaterialAction } from './material.tsx';
import { Badge } from '../../apps/web/src/components/ui/badge.tsx';
import { Checkbox } from '../../apps/web/src/components/ui/checkbox.tsx';
import { Tooltip } from '../../apps/web/src/components/ui/tooltip.tsx';
import { useNarrow } from '../../apps/web/src/lib/use-narrow.ts';
import { m } from './copy.ts';
import type { StudyDayBody as Body, StudyHeader } from './use-study.ts';

type StepFileData = NonNullable<Body['blocks'][number]['steps'][number]['file']>;

const fileName = (path: string) => path.split('/').at(-1) ?? path;

/** The day's materials first, then each step file once; the first page seen for a path wins. */
export function filesToOpen(body: Body) {
  const seen = new Set<string>();
  return [
    ...(body.materials ?? []),
    ...body.blocks.flatMap((block) =>
      block.steps.flatMap((step) => (step.file ? [{ ...step.file, label: undefined }] : [])),
    ),
  ].filter((file) => !seen.has(file.path) && !!seen.add(file.path));
}

export function DayBody({
  body,
  header,
  checked,
  pending,
  onStep,
  onError,
  onStart,
  startDisabled = false,
  startAlways = false,
  instrument = false,
}: {
  body: Body;
  header: StudyHeader;
  checked?: Set<string>;
  pending?: ReadonlySet<string>;
  onStep?: (id: string, done: boolean) => void;
  /** Starts an error entry on a step (Oggi only). */
  onError?: (step: Body['blocks'][number]['steps'][number]) => void;
  /** Starts a focus tagged with the step; a step already ticked never offers it. */
  onStart?: (tag: string) => void;
  startDisabled?: boolean;
  /** Always visible (the deck has no hover). */
  startAlways?: boolean;
  instrument?: boolean;
}) {
  const narrow = useNarrow();
  const files = filesToOpen(body);
  const allSteps = body.blocks.flatMap((block) => block.steps);
  const current = allSteps.find((step) => !checked?.has(step.id))?.id;
  const threads = header.threads.filter((thread) => body.threads.includes(thread.id));
  return (
    <div className="flex flex-col gap-md">
      {threads.length > 0 && (
        <div className="flex flex-wrap items-center gap-sm">
          {threads.map((thread) => (
            <Badge key={thread.id} outline>
              {thread.title}
            </Badge>
          ))}
        </div>
      )}
      {!instrument && files.length > 0 && (
        <fieldset aria-label={m.study_to_open()} className="flex min-w-0 flex-wrap items-center gap-sm">
          <span aria-hidden="true" className="text-caption text-muted-foreground uppercase">
            {m.study_to_open()}
          </span>
          {files.map((file) => (
            <MaterialAction
              key={file.path}
              path={file.path}
              page={file.page}
              label={file.label ?? fileName(file.path).replace(/\.pdf$/i, '')}
              icon={<FilePdfIcon aria-hidden="true" className="size-icon-sm" />}
            />
          ))}
        </fieldset>
      )}
      <div className="flex flex-col gap-md">
        {body.blocks.map((block) => (
          <section
            key={block.id}
            className="flex min-w-0 flex-col gap-xs border-t border-dashed border-border pt-md first:border-t-0 first:pt-0"
          >
            <h4
              // Oggi's open block already names itself in its card header: the heading stays for assistive tech only.
              className={instrument ? 'sr-only' : 'text-caption text-muted-foreground uppercase'}
            >
              {block.title}
            </h4>
            <ul className="flex flex-col gap-sm">
              {block.steps.map((step) => (
                <li
                  key={step.id}
                  data-current={(instrument && current === step.id) || undefined}
                  className={
                    instrument
                      ? 'study-step group flex flex-wrap items-center gap-sm text-body md:flex-nowrap'
                      : 'study-row flex items-center gap-sm text-body'
                  }
                >
                  {instrument && (
                    <span className="text-figure text-muted-foreground">
                      {String(allSteps.findIndex((item) => item.id === step.id) + 1).padStart(2, '0')}
                    </span>
                  )}
                  {onStep ? (
                    <Checkbox
                      aria-label={step.text}
                      touch={narrow}
                      checked={checked?.has(step.id) ?? false}
                      disabled={pending?.has(step.id)}
                      onCheckedChange={(done) => onStep(step.id, done)}
                    />
                  ) : (
                    <span
                      aria-hidden="true"
                      className="mt-2xs size-icon-sm shrink-0 rounded-full border border-border"
                    />
                  )}
                  <span className="min-w-0 flex-1 max-md:basis-0">{step.text}</span>
                  {(step.minutes || step.file || onError || (onStart && !checked?.has(step.id))) && (
                    <div className="flex shrink-0 items-center gap-sm max-md:ml-auto max-md:max-w-full max-md:shrink max-md:flex-wrap">
                      {step.file && <StepFile file={step.file} />}
                      {step.minutes && (
                        <span className="text-caption text-muted-foreground tabular-nums">
                          {m.study_minutes({ minutes: step.minutes })}
                        </span>
                      )}
                      {onStart && !checked?.has(step.id) && (
                        <Tooltip content={m.study_step_start()}>
                          <button
                            type="button"
                            aria-label={m.study_step_start_named({ step: step.text })}
                            data-always={startAlways || undefined}
                            disabled={startDisabled}
                            onClick={() => onStart(`study/${body.planId}/${body.id}/${block.id}/${step.id}`)}
                            className="study-start flex size-icon shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-not-allowed max-md:min-h-touch max-md:min-w-touch"
                          >
                            <PlayIcon aria-hidden="true" className="size-icon-sm" />
                          </button>
                        </Tooltip>
                      )}
                      {onError && (
                        <Tooltip content={m.study_error_add()}>
                          <button
                            type="button"
                            // The visible "Errore" alone would not say which step it is about.
                            aria-label={m.study_error_step({ step: step.text })}
                            onClick={() => onError(step)}
                            className={
                              instrument
                                ? 'study-error cursor-pointer rounded-full border border-border px-sm text-label focus-visible:opacity-100 max-md:min-h-touch'
                                : 'flex size-icon shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none'
                            }
                          >
                            {instrument ? (
                              m.study_error_short()
                            ) : (
                              <WarningCircleIcon aria-hidden="true" className="size-icon-sm" />
                            )}
                          </button>
                        </Tooltip>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <p className="text-body">
        <span className="text-caption text-muted-foreground uppercase">{m.study_check()}</span> {body.check}
      </p>
    </div>
  );
}

/** One compact link: "Apri p. 34", named after the file for assistive tech. */
export function StepFile({ file }: { file: StepFileData }) {
  const label = file.page ? m.study_open_page({ page: file.page }) : m.study_open_material();
  return (
    <MaterialAction
      path={file.path}
      page={file.page}
      label={label}
      name={m.study_open_named({ label, name: fileName(file.path) })}
    />
  );
}
