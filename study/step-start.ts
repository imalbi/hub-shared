import { useMutation } from '@tanstack/react-query';
import { useTRPC } from '../../apps/web/src/lib/trpc.ts';
import { usePomodoro } from '../../apps/web/src/modules/pomodoro/use-pomodoro.ts';

/** Starts the shared Pomodoro on one step; allowed only while the timer is idle, as the block button is. */
export function useStepStart() {
  const core = useTRPC();
  const timer = usePomodoro();
  const start = useMutation(core.pomodoro.startTagged.mutationOptions({ meta: { inlineError: true } }));
  return {
    start: (tag: string) => start.mutate({ tag }),
    disabled: timer.phase !== 'idle' || timer.connectionLost || start.isPending,
    error: start.isError,
  };
}
