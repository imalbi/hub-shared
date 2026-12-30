import * as React from 'react';
import { useMutation, type QueryClient } from '@tanstack/react-query';
import { copy } from './copy.ts';
import type { DetailPosting, PostingRow } from './server.ts';
import { launcherErrorMessage } from './ui-common.tsx';
import { lavoroClient } from './use-lavoro-state.ts';
import { lavoroListKey, optimisticListMutation, patchLoadedLists } from './optimistic-list.ts';

const EMPTY_JOBS: PostingRow[] = [];

type SetFlagInput = {
  keys: string[];
  flag: 'archived' | 'deleted' | 'applied';
  value: boolean;
  nowMs: number;
};

type PostingActionsParams = {
  queryClient: QueryClient;
  now: number;
  openPostingKey: string | undefined;
  navJobs: PostingRow[];
  updateSearch: (patch: Record<string, string | undefined>, replace?: boolean) => void;
  showToast: (message: string, undo?: () => Promise<void>, type?: 'default' | 'error') => void;
  showErrorToast: () => void;
};

/** Mutations, confirmation states and handlers for posting actions on the Ricerca page. */
export function useLavoroPostingActions({
  queryClient,
  now,
  openPostingKey,
  navJobs,
  updateSearch,
  showToast,
  showErrorToast,
}: PostingActionsParams) {
  const setFlagMutation = useMutation(
    optimisticListMutation<SetFlagInput, void>(queryClient, {
      mutationFn: async ({ keys, flag, value }) => {
        for (let i = 0; i < keys.length; i += 500) {
          const chunk = keys.slice(i, i + 500);
          await lavoroClient.setFlag.mutate({
            keys: chunk,
            flag,
            value,
            ...(flag === 'applied' && !value && { confirmed: true }),
          });
        }
      },
      patch: (current, { keys, flag, value, nowMs }) => {
        const keySet = new Set(keys);
        const nextJobs = current.jobs.map((job) => {
          if (!keySet.has(job.key)) return job;
          if (flag === 'archived') {
            return { ...job, archivedAt: value ? nowMs : null };
          }
          if (flag === 'deleted') {
            return { ...job, deletedAt: value ? nowMs : null };
          }
          return {
            ...job,
            application: value
              ? {
                  appliedAt: nowMs,
                  status: 'pending' as const,
                  closedAt: null,
                  reason: null,
                  notes: null,
                  interviews: [],
                }
              : null,
          };
        });
        // Other rows of the same company are not all loaded, so their companyApplications wait for the refetch.
        return { ...current, jobs: nextJobs };
      },
      onError: showErrorToast,
    }),
  );

  const purgeMutation = useMutation(
    optimisticListMutation<string[], void>(queryClient, {
      mutationFn: async (keys) => {
        for (let i = 0; i < keys.length; i += 500) {
          const chunk = keys.slice(i, i + 500);
          await lavoroClient.purge.mutate({ keys: chunk, confirmed: true });
        }
      },
      patch: (current, keys) => {
        const keySet = new Set(keys);
        return { ...current, jobs: current.jobs.filter((j) => !keySet.has(j.key)) };
      },
      onError: showErrorToast,
    }),
  );

  const importReadMutation = useMutation({
    mutationFn: (url: string) => lavoroClient.importRead.mutate({ url }),
    meta: { inlineError: true },
  });

  const importSaveMutation = useMutation({
    mutationFn: (job: Parameters<typeof lavoroClient.importSave.mutate>[0]['job']) =>
      lavoroClient.importSave.mutate({ job }),
    meta: { inlineError: true },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: lavoroListKey }),
  });

  const editMutation = useMutation({
    mutationFn: (input: Parameters<typeof lavoroClient.edit.mutate>[0]) => lavoroClient.edit.mutate(input),
    meta: { inlineError: true },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: lavoroListKey }),
  });

  const raccogliMutation = useMutation({
    mutationFn: () => lavoroClient.raccogli.mutate(),
    meta: { inlineError: true },
  });

  const pareriMancantiMutation = useMutation({
    mutationFn: () => lavoroClient.pareriMancanti.mutate(),
    meta: { inlineError: true },
  });

  const openCvFolderMutation = useMutation({
    mutationFn: (key: string) => lavoroClient.openCvFolder.mutate({ key }),
    meta: { inlineError: true },
  });

  const openCandidaturaMutation = useMutation({
    mutationFn: (key: string) => lavoroClient.openCandidatura.mutate({ key }),
    meta: { inlineError: true },
  });

  const refetchDescriptionMutation = useMutation({
    mutationFn: (key: string) => lavoroClient.refetchDescription.mutate({ key }),
    meta: { inlineError: true },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: lavoroListKey }),
  });

  const handleOpenCvFolder = async (key: string) => {
    try {
      await openCvFolderMutation.mutateAsync(key);
    } catch (error) {
      showToast(launcherErrorMessage(error, copy.actions.cv_error), undefined, 'error');
    }
  };

  const [purgeKeys, setPurgeKeys] = React.useState<string[]>([]);
  const purgeKeySet = purgeKeys.length ? new Set(purgeKeys) : null;
  const purgeJobsList = purgeKeySet ? navJobs.filter((j) => purgeKeySet.has(j.key)).slice(0, 5) : EMPTY_JOBS;

  const [groupConfirm, setGroupConfirm] = React.useState<{
    action: 'archive' | 'restore';
    keys: string[];
  } | null>(null);

  const handleSetFlag = async (
    keys: string[],
    flag: 'archived' | 'deleted' | 'applied',
    value: boolean,
    toastMsg: string,
    reverseMsg: string,
  ) => {
    const keySet = new Set(keys);
    const nowMs = now;

    // If open posting leaves the list due to this action, advance detail to next job first
    if (openPostingKey && keySet.has(openPostingKey) && (flag === 'archived' || flag === 'deleted') && value) {
      const currentIndex = navJobs.findIndex((j) => j.key === openPostingKey);
      const nextJob = navJobs[currentIndex + 1] ?? navJobs[currentIndex - 1];
      if (nextJob && !keySet.has(nextJob.key)) {
        updateSearch({ job: nextJob.key }, true);
      } else {
        updateSearch({ job: undefined }, true);
      }
    }

    const undoFn = async () => {
      await handleSetFlag(keys, flag, !value, reverseMsg, toastMsg);
    };

    showToast(toastMsg, undoFn);

    try {
      await setFlagMutation.mutateAsync({ keys, flag, value, nowMs });
    } catch {
      // Rollback and error toast are handled by setFlagMutation.onError.
    }
  };

  // The panel only changes the application, so that is all the loaded copies take.
  const handleUpdateJob = (updated: DetailPosting) => {
    patchLoadedLists(
      queryClient,
      (current) => ({
        ...current,
        jobs: current.jobs.map((j) => (j.key === updated.key ? { ...j, application: updated.application } : j)),
      }),
      null,
    );
  };

  const handlePurge = async (keys: string[]) => {
    const keySet = new Set(keys);

    if (openPostingKey && keySet.has(openPostingKey)) {
      const currentIndex = navJobs.findIndex((j) => j.key === openPostingKey);
      const nextJob = navJobs[currentIndex + 1] ?? navJobs[currentIndex - 1];
      if (nextJob && !keySet.has(nextJob.key)) {
        updateSearch({ job: nextJob.key }, true);
      } else {
        updateSearch({ job: undefined }, true);
      }
    }

    setPurgeKeys([]);
    showToast(copy.actions.toast_purged(keys.length));

    try {
      await purgeMutation.mutateAsync(keys);
    } catch {
      // Rollback and error toast are handled by purgeMutation.onError.
    }
  };

  // Import and Edit handlers
  const handleImportRead = async (url: string) => {
    return await importReadMutation.mutateAsync(url);
  };

  const handleImportSave = async (job: Parameters<typeof lavoroClient.importSave.mutate>[0]['job']) => {
    const res = await importSaveMutation.mutateAsync(job);
    showToast(copy.import.toast_imported);
    return res;
  };

  const handleEditSave = async (key: string, updated: Parameters<typeof lavoroClient.edit.mutate>[0]['job']) => {
    await editMutation.mutateAsync({ key, job: updated });
    showToast(copy.edit.toast_edited);
  };

  const handleSetFlagSilent = async (keys: string[], flag: 'archived' | 'deleted' | 'applied', value: boolean) => {
    try {
      await setFlagMutation.mutateAsync({ keys, flag, value, nowMs: now });
      return true;
    } catch {
      // Rollback and error toast are handled by setFlagMutation.onError.
      return false;
    }
  };

  const handlePrepareCandidatura = async (key: string) => {
    try {
      await openCandidaturaMutation.mutateAsync(key);
      showToast(copy.detail.toast_candidatura_opened);
    } catch (error) {
      showToast(launcherErrorMessage(error, copy.actions.toast_error), undefined, 'error');
    }
  };

  const handleRaccogli = async () => {
    await raccogliMutation.mutateAsync();
  };

  const handlePareriMancanti = async () => {
    await pareriMancantiMutation.mutateAsync();
  };

  const handleRefetchDescription = async (key: string) => {
    await refetchDescriptionMutation.mutateAsync(key);
  };

  return {
    purgeKeys,
    setPurgeKeys,
    purgeJobsList,
    groupConfirm,
    setGroupConfirm,
    handleOpenCvFolder,
    handleSetFlag,
    handleUpdateJob,
    handlePurge,
    handleImportRead,
    handleImportSave,
    handleEditSave,
    handleSetFlagSilent,
    handlePrepareCandidatura,
    handleRaccogli,
    handlePareriMancanti,
    handleRefetchDescription,
  };
}
