import { useMutation, type QueryClient } from '@tanstack/react-query';
import { useNavigate } from '../../apps/web/src/lib/zone-search.ts';
import { blacklistMatchTypes, type BlacklistField } from './blacklist.ts';
import { copy } from './copy.ts';
import type { PostingRow, RuleRow } from './server.ts';
import { lavoroClient } from './use-lavoro-state.ts';
import { optimisticListMutation, patchLoadedLists } from './optimistic-list.ts';

let nextTempRuleId = -1;

function takeTempRuleId(): number {
  return nextTempRuleId--;
}

type RuleInput = {
  field: BlacklistField;
  matchType: (typeof blacklistMatchTypes)[number];
  value: string;
  note: string;
  enabled: boolean;
};

type RuleUpdateInput = RuleInput & { id: number };

type PrefilledRule = {
  field: BlacklistField;
  matchType: (typeof blacklistMatchTypes)[number];
  value: string;
  note?: string;
};

type RuleActionsParams = {
  queryClient: QueryClient;
  now: number;
  rules: RuleRow[];
  closeDetail: () => void;
  onPrefillRule: (rule: PrefilledRule | null) => void;
  showToast: (message: string, undo?: () => Promise<void>, type?: 'default' | 'error') => void;
  showErrorToast: () => void;
};

/** Mutations and undo handlers for blacklist rule actions on the Ricerca page. */
export function useLavoroRuleActions({
  queryClient,
  now,
  rules,
  closeDetail,
  onPrefillRule,
  showToast,
  showErrorToast,
}: RuleActionsParams) {
  const navigate = useNavigate();

  const createRuleMutation = useMutation(
    optimisticListMutation(queryClient, {
      mutationFn: ({ tempId: _tempId, ...input }: RuleInput & { tempId: number }) =>
        lavoroClient.rules.create.mutate(input),
      patch: (current, { tempId, ...input }) => ({
        ...current,
        rules: [...current.rules, { id: tempId, ...input, createdAt: now }],
      }),
      onSuccess: (res, { tempId }) => {
        patchLoadedLists(
          queryClient,
          (current) => ({
            ...current,
            rules: current.rules.map((r) => (r.id === tempId ? { ...r, id: res.id } : r)),
          }),
          null,
        );
      },
      onError: showErrorToast,
    }),
  );

  const updateRuleMutation = useMutation(
    optimisticListMutation(queryClient, {
      mutationFn: (input: RuleUpdateInput) => lavoroClient.rules.update.mutate(input),
      patch: (current, input) => ({
        ...current,
        rules: current.rules.map((r) => (r.id === input.id ? { ...r, ...input } : r)),
      }),
      onError: showErrorToast,
    }),
  );

  const deleteRuleMutation = useMutation(
    optimisticListMutation(queryClient, {
      mutationFn: (id: number) => lavoroClient.rules.delete.mutate({ id, confirmed: true }),
      patch: (current, id) => ({
        jobs: current.jobs.map((job) => (job.blacklistRule === id ? { ...job, blacklistRule: null } : job)),
        rules: current.rules.filter((r) => r.id !== id),
      }),
      onError: showErrorToast,
    }),
  );

  const toggleRuleEnabledMutation = useMutation(
    optimisticListMutation(queryClient, {
      mutationFn: (input: { id: number; enabled: boolean }) => lavoroClient.rules.setEnabled.mutate(input),
      patch: (current, { id, enabled }) => ({
        ...current,
        rules: current.rules.map((r) => (r.id === id ? { ...r, enabled } : r)),
      }),
      onError: showErrorToast,
    }),
  );

  const includeRuleMutation = useMutation(
    optimisticListMutation(queryClient, {
      mutationFn: (key: string) => lavoroClient.rules.include.mutate({ key }),
      patch: (current, key) => ({
        jobs: current.jobs.map((job) => (job.key === key ? { ...job, blacklistRule: null } : job)),
        rules: current.rules.filter((r) => !(r.field === 'key' && r.value === key)),
      }),
      onError: showErrorToast,
    }),
  );

  // Rules handlers with Undo
  const handleCreateRule = async (input: RuleInput) => {
    const res = await createRuleMutation.mutateAsync({ ...input, tempId: takeTempRuleId() });
    showToast(copy.rules.toast_created, async () => {
      try {
        await deleteRuleMutation.mutateAsync(res.id);
      } catch {
        // Rollback and error toast are handled by deleteRuleMutation.onError.
      }
    });
  };

  const handleUpdateRule = async (input: RuleUpdateInput) => {
    await updateRuleMutation.mutateAsync(input);
    showToast(copy.rules.toast_updated);
  };

  const handleDeleteRule = async (id: number) => {
    const target = rules.find((r) => r.id === id);
    try {
      await deleteRuleMutation.mutateAsync(id);
    } catch {
      return;
    }
    if (target) {
      showToast(copy.rules.toast_deleted, async () => {
        try {
          await createRuleMutation.mutateAsync({
            tempId: takeTempRuleId(),
            field: target.field,
            matchType: target.matchType,
            value: target.value,
            note: target.note,
            enabled: target.enabled,
          });
        } catch {
          // Rollback and error toast are handled by createRuleMutation.onError.
        }
      });
    }
  };

  const handleToggleRuleEnabled = async (id: number, enabled: boolean) => {
    try {
      await toggleRuleEnabledMutation.mutateAsync({ id, enabled });
    } catch {
      // Rollback and error toast are handled by toggleRuleEnabledMutation.onError.
    }
  };

  const handleIncludeAgain = async (key: string) => {
    try {
      await includeRuleMutation.mutateAsync(key);
    } catch {
      return;
    }
    showToast(copy.rules.toast_included, async () => {
      try {
        await createRuleMutation.mutateAsync({
          tempId: takeTempRuleId(),
          field: 'key',
          matchType: 'equals',
          value: key,
          note: 'Esclusione ripristinata',
          enabled: true,
        });
      } catch {
        // Rollback and error toast are handled by createRuleMutation.onError.
      }
    });
  };

  const handleExcludeCompany = async (comp: string) => {
    try {
      const res = await createRuleMutation.mutateAsync({
        tempId: takeTempRuleId(),
        field: 'company',
        matchType: 'equals',
        value: comp,
        note: `Esclusione ${comp}`,
        enabled: true,
      });
      showToast(copy.rules.toast_blacklisted, async () => {
        try {
          await deleteRuleMutation.mutateAsync(res.id);
        } catch {
          // Rollback and error toast are handled by deleteRuleMutation.onError.
        }
      });
    } catch {
      // Rollback and error toast are handled by createRuleMutation.onError.
    }
  };

  const handleExcludePosting = async (key: string, title: string) => {
    try {
      const res = await createRuleMutation.mutateAsync({
        tempId: takeTempRuleId(),
        field: 'key',
        matchType: 'equals',
        value: key,
        note: `Esclusione ${title}`,
        enabled: true,
      });
      showToast(copy.rules.toast_blacklisted, async () => {
        try {
          await deleteRuleMutation.mutateAsync(res.id);
        } catch {
          // Rollback and error toast are handled by deleteRuleMutation.onError.
        }
      });
    } catch {
      // Rollback and error toast are handled by createRuleMutation.onError.
    }
  };

  const handleExcludeText = async (value: string) => {
    try {
      const res = await createRuleMutation.mutateAsync({
        tempId: takeTempRuleId(),
        field: 'description',
        matchType: 'contains',
        value,
        note: '',
        enabled: true,
      });
      showToast(copy.rules.toast_created_value(value), async () => {
        try {
          await deleteRuleMutation.mutateAsync(res.id);
        } catch {
          // Rollback and error toast are handled by deleteRuleMutation.onError.
        }
      });
    } catch {
      // Rollback and error toast are handled by createRuleMutation.onError.
    }
  };

  const handleCustomRule = (posting: PostingRow) => {
    onPrefillRule({
      field: 'company',
      matchType: 'equals',
      value: posting.company,
      note: `Esclusione da ${posting.title}`,
    });
    closeDetail();
    void navigate({
      to: '.',
      search: (prev: Record<string, unknown>) => ({ ...prev, tab: 'regole' }),
      replace: true,
    });
  };

  const handleViewRulePostings = (ruleId: number) => {
    void navigate({
      to: '.',
      search: (prev: Record<string, unknown>) => ({
        ...prev,
        tab: undefined,
        segment: 'blacklisted',
        rule: String(ruleId),
      }),
      replace: true,
    });
  };

  const handleExcludePostingRaw = async (key: string, title: string): Promise<number | null> => {
    try {
      const res = await createRuleMutation.mutateAsync({
        tempId: takeTempRuleId(),
        field: 'key',
        matchType: 'equals',
        value: key,
        note: `Esclusione ${title}`,
        enabled: true,
      });
      return res.id;
    } catch {
      return null;
    }
  };

  const handleExcludeCompanyRaw = async (comp: string): Promise<number | null> => {
    try {
      const res = await createRuleMutation.mutateAsync({
        tempId: takeTempRuleId(),
        field: 'company',
        matchType: 'equals',
        value: comp,
        note: `Esclusione ${comp}`,
        enabled: true,
      });
      return res.id;
    } catch {
      return null;
    }
  };

  const handleDeleteRuleRaw = async (id: number) => {
    try {
      await deleteRuleMutation.mutateAsync(id);
    } catch {
      // Rollback and error toast are handled by deleteRuleMutation.onError.
    }
  };

  return {
    handleCreateRule,
    handleUpdateRule,
    handleDeleteRule,
    handleToggleRuleEnabled,
    handleIncludeAgain,
    handleExcludeCompany,
    handleExcludePosting,
    handleExcludeText,
    handleCustomRule,
    handleViewRulePostings,
    handleExcludePostingRaw,
    handleExcludeCompanyRaw,
    handleDeleteRuleRaw,
  };
}
