import type { JobRow, RuleRow } from './server.ts';

export type LavoroListData = {
  jobs: JobRow[];
  rules: RuleRow[];
};

export const lavoroListKey = ['lavoro', 'list'] as const;
export const lavoroListMutationKey = ['lavoro', 'list'] as const;
export const lavoroListScope = { id: 'lavoro-list' } as const;

export type OptimisticListCache = {
  cancelQueries(filters: { queryKey: readonly unknown[] }): Promise<void>;
  getQueryData(queryKey: readonly unknown[]): LavoroListData | undefined;
  setQueryData(
    queryKey: readonly unknown[],
    updater: LavoroListData | ((old: LavoroListData | undefined) => LavoroListData | undefined),
  ): unknown;
  invalidateQueries(filters: { queryKey: readonly unknown[] }): Promise<void>;
  isMutating(filters: { mutationKey: readonly unknown[] }): number;
};

export type OptimisticListContext = {
  previous: LavoroListData | undefined;
};

/**
 * Shared mutation options for optimistic patches against `['lavoro', 'list']`:
 * cancels in-flight list reads, snapshots and patches the cache, rolls back on error,
 * and invalidates the list once the last queued list mutation settles.
 */
export function optimisticListMutation<TVariables, TData>(
  queryClient: OptimisticListCache,
  options: {
    mutationFn: (variables: TVariables) => Promise<TData>;
    patch: (current: LavoroListData, variables: TVariables) => LavoroListData;
    onSuccess?: (data: TData, variables: TVariables) => void;
    onError?: (error: unknown, variables: TVariables) => void;
  },
) {
  return {
    mutationKey: lavoroListMutationKey,
    scope: lavoroListScope,
    mutationFn: options.mutationFn,
    async onMutate(variables: TVariables): Promise<OptimisticListContext> {
      await queryClient.cancelQueries({ queryKey: lavoroListKey });
      const previous = queryClient.getQueryData(lavoroListKey);
      if (previous !== undefined) {
        queryClient.setQueryData(lavoroListKey, (current) => (current ? options.patch(current, variables) : current));
      }
      return { previous };
    },
    onSuccess(data: TData, variables: TVariables) {
      options.onSuccess?.(data, variables);
    },
    onError(error: unknown, variables: TVariables, context: OptimisticListContext | undefined) {
      if (context?.previous !== undefined && queryClient.isMutating({ mutationKey: lavoroListMutationKey }) <= 1) {
        queryClient.setQueryData(lavoroListKey, context.previous);
      }
      options.onError?.(error, variables);
    },
    onSettled() {
      if (queryClient.isMutating({ mutationKey: lavoroListMutationKey }) <= 1) {
        void queryClient.invalidateQueries({ queryKey: lavoroListKey });
      }
    },
  };
}
