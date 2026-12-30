import { Textarea } from '../../apps/web/src/components/ui/textarea.tsx';
import { useEffect, useReducer, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { m } from './copy.ts';
import { useStudyTRPC } from './use-study.ts';

import { getDraft, type Draft } from './today-note-draft.ts';

function updateDraftText(draft: Draft, text: string, send: () => void) {
  draft.text = text;
  if (draft.timer) clearTimeout(draft.timer);
  if (!draft.failed) draft.timer = setTimeout(send, 1000);
}

function sendDraft(
  draft: Draft,
  mutate: (text: string) => Promise<unknown>,
  invalidate: () => void,
  refresh: () => void,
) {
  if (draft.pending || draft.text === draft.saved) return;
  if (draft.timer) clearTimeout(draft.timer);
  const text = draft.text;
  draft.pending = true;
  draft.failed = false;
  refresh();
  void mutate(text).then(
    () => {
      draft.saved = text;
      draft.pending = false;
      invalidate();
      if (draft.text !== draft.saved) sendDraft(draft, mutate, invalidate, refresh);
      refresh();
    },
    () => {
      draft.pending = false;
      draft.failed = true;
      refresh();
    },
  );
}

export function TodayNote({ dayKey, initial }: { dayKey: string; initial: string }) {
  const trpc = useStudyTRPC();
  const queries = useQueryClient();
  const save = useMutation(trpc.setNote.mutationOptions({ meta: { inlineError: true } }));
  const [, refresh] = useReducer((count: number) => count + 1, 0);
  const draft = getDraft(dayKey, initial);
  const sendRef = useRef<() => void>(() => {});
  const send = () => {
    sendDraft(
      draft,
      (text) => save.mutateAsync({ key: dayKey, text }),
      () => void queries.invalidateQueries({ queryKey: trpc.progress.queryKey() }),
      refresh,
    );
  };
  useEffect(() => {
    sendRef.current = send;
  });
  useEffect(
    () => () => {
      if (draft.timer) clearTimeout(draft.timer);
      if (!draft.failed) sendRef.current();
    },
    [draft],
  );
  return (
    <div className="flex flex-col gap-xs">
      <Textarea
        id="study-note"
        label={m.study_notes()}
        minRows={2}
        value={draft.text}
        onChange={(event) => {
          updateDraftText(draft, event.target.value, send);
          refresh();
        }}
        onBlur={() => {
          if (!draft.failed) send();
        }}
      />
      {draft.failed ? (
        <div role="alert">
          {m.study_save_failed()}{' '}
          <button type="button" className="underline" onClick={send}>
            {m.study_retry()}
          </button>
        </div>
      ) : (
        draft.text === draft.saved && <span className="text-caption text-muted-foreground">{m.study_saved()}</span>
      )}
    </div>
  );
}
