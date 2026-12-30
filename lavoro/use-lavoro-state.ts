import * as React from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { createModuleClient } from '../../apps/web/src/lib/module-client.ts';
import type definition from './server.ts';
import type { LavoroState } from './server.ts';

export const lavoroClient = createModuleClient<typeof definition>('lavoro');
export const lavoroStateKey = ['lavoro', 'state'] as const;

type SubscriptionEntry = {
  count: number;
  stop: () => void;
};

const stateSubscriptions = new WeakMap<QueryClient, SubscriptionEntry>();

function retainStateSubscription(queryClient: QueryClient) {
  let entry = stateSubscriptions.get(queryClient);
  if (!entry) {
    if (queryClient.getQueryData(lavoroStateKey) !== undefined) {
      void queryClient.invalidateQueries({ queryKey: lavoroStateKey });
    }
    const sub = lavoroClient.onState.subscribe(undefined, {
      onData(next: LavoroState) {
        // A read still in flight holds an older state: left alone, its answer would replace this one for good.
        void queryClient.cancelQueries({ queryKey: lavoroStateKey });
        queryClient.setQueryData(lavoroStateKey, next);
      },
    });
    entry = {
      count: 0,
      stop: () => sub.unsubscribe(),
    };
    stateSubscriptions.set(queryClient, entry);
  }
  entry.count += 1;
  return () => {
    const current = stateSubscriptions.get(queryClient);
    if (!current) return;
    current.count -= 1;
    if (current.count <= 0) {
      stateSubscriptions.delete(queryClient);
      current.stop();
    }
  };
}

/** Shared live state of the Lavoro module: one query seeded by `state` and pushed by one `onState` subscription. */
export function useLavoroState(): LavoroState | null {
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: lavoroStateKey,
    queryFn: () => lavoroClient.state.query(),
    staleTime: Infinity,
  });

  React.useEffect(() => retainStateSubscription(queryClient), [queryClient]);

  return data ?? null;
}
