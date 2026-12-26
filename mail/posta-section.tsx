import { ArrowClockwiseIcon, CaretLeftIcon, PencilSimpleIcon } from '@phosphor-icons/react';
import { useInfiniteQuery, useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { m } from '../../apps/web/src/paraglide/messages.js';
import { useRef, useState } from 'react';
import { RegistryButton } from '../../apps/web/src/components/registry-button.tsx';
import { ButtonGroup } from '../../apps/web/src/components/ui/button-group.tsx';
import { Crossfade } from '../../apps/web/src/components/ui/crossfade.tsx';
import { PillSelect } from '../../apps/web/src/components/ui/pill-select.tsx';
import { toast } from '../../apps/web/src/components/ui/toast-stack.tsx';
import { useNarrow } from '../../apps/web/src/lib/use-narrow.ts';
import { useSearch } from '../../apps/web/src/lib/zone-search.ts';
import { HideTabBar, TabBarActions, TabBarRow } from '../../apps/web/src/shell/header-slot.tsx';
import { ComposeForm } from './compose.tsx';
import { copy } from './copy.ts';
import { FilterPopover } from './filters.tsx';
import { InboxList, rowKey } from './inbox-list.tsx';
import { MailReader } from './reader.tsx';
import { postaSearch } from './search.ts';
import { useMail, useMailAccounts, useMailTRPC, type InboxRow, type MailFilter } from './use-mail.ts';

const ALL = 'all';
const UNDO_MS = 8000;
type Archived = { account: string; messageId: string; subject: string };

export function PostaSection() {
  const narrow = useNarrow();
  const trpc = useMailTRPC();
  const mail = useMail();
  const mailAccounts = useMailAccounts();
  const queryClient = useQueryClient();
  const [chosen, setChosen] = useState(ALL);
  const [selected, setSelected] = useState('');
  const [filter, setFilter] = useState<MailFilter>({});
  const [composing, setComposing] = useState(false);
  const inboxScrollerRef = useRef<HTMLDivElement>(null);
  // A palette link: search the subject in every account and select the message it names. Adjusted while rendering
  // (state derived from the URL), not in an effect, so the first paint already shows the search.
  const { message: linked, subject: linkedSubject } = postaSearch.parse(useSearch({ strict: false }));
  const link = linked === undefined && linkedSubject === undefined ? null : `${linked}|${linkedSubject}`;
  const [appliedLink, setAppliedLink] = useState<string | null>(null);
  if (link !== null && link !== appliedLink) {
    setAppliedLink(link);
    setChosen(ALL);
    setFilter(linkedSubject ? { subject: linkedSubject } : {});
    setSelected(linked ?? '');
    setComposing(false);
  }
  // The configured accounts come from the config at once; the live state reads every mailbox and comes later.
  const accounts = mailAccounts.data ?? mail.data?.accounts ?? [];
  const labels = new Map(accounts.map((item) => [item.account, item.label]));
  const merged = accounts.length > 1;
  const account =
    merged && chosen === ALL ? undefined : (accounts.find((item) => item.account === chosen) ?? accounts[0])?.account;
  // Reopening Posta shows the last list at once and reads the mailbox again only after a minute; new mail also
  // arrives through the live state and the refresh button.
  const inbox = useInfiniteQuery(
    trpc.inbox.infiniteQueryOptions(
      { account, filter },
      {
        enabled: accounts.length > 0,
        getNextPageParam: (last) => last.cursor ?? undefined,
        retry: false,
        staleTime: 60_000,
        gcTime: 30 * 60_000,
        refetchInterval: (query) => (query.state.data?.pages.some((page) => page.refreshing) ? 500 : false),
        meta: { inlineError: true },
      },
    ),
  );
  const rows = inbox.data?.pages.flatMap((page) => page.rows) ?? [];
  const target = useQuery(
    trpc.record.queryOptions(
      { id: linked ?? '' },
      { enabled: !!linked?.startsWith('v1.') && selected === linked, retry: false },
    ),
  );
  const selectedRow =
    selected === linked && linked?.startsWith('v1.') ? target.data : rows.find((row) => rowKey(row) === selected);
  const seen = useMutation(trpc.setSeen.mutationOptions());
  const archive = useMutation(trpc.archive.mutationOptions());
  const unarchive = useMutation(trpc.unarchive.mutationOptions());
  const reload = () => queryClient.invalidateQueries({ queryKey: trpc.inbox.pathKey() });

  async function archiveRow(row: InboxRow) {
    await archive.mutateAsync({ account: row.account, id: row.id });
    if (rowKey(row) === selected) setSelected('');
    if (row.messageId) {
      const last: Archived = { account: row.account, messageId: row.messageId, subject: row.subject };
      toast(copy.archived, {
        id: 'mail-undo',
        duration: UNDO_MS,
        action: { label: copy.undo, onClick: () => void undoArchive(last).catch(() => undefined) },
      });
    }
    await reload();
  }
  async function undoArchive(last: Archived) {
    await unarchive.mutateAsync(last);
    await reload();
  }
  // Aggiorna starts over from the first page, like a new search, instead of rereading every page loaded.
  async function refresh() {
    queryClient.setQueryData(trpc.inbox.infiniteQueryKey({ account, filter }), (data) =>
      data ? { pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) } : data,
    );
    // Asked by hand: it must reach the mail server every time, never the cache.
    await queryClient.fetchQuery(trpc.refresh.queryOptions({}, { staleTime: 0 }));
    await inbox.refetch();
  }
  const pick = (next: string) => {
    setChosen(next);
    setSelected('');
  };
  const narrowDetail = narrow && (composing || Boolean(selectedRow));
  const detail = composing ? (
    <ComposePanel
      accounts={accounts}
      defaultAccount={account ?? accounts[0]?.account ?? ''}
      insetBottom={narrow}
      onClose={() => setComposing(false)}
      onSent={() => {
        setComposing(false);
        void reload();
      }}
    />
  ) : selectedRow ? (
    <Crossfade subject={rowKey(selectedRow)} className="min-h-0 flex-1">
      <MailReader
        key={rowKey(selectedRow)}
        message={selectedRow}
        accountLabel={labels.get(selectedRow.account) ?? ''}
        narrow={narrow}
        onArchive={() => archiveRow(selectedRow)}
        onSent={() => void reload()}
      />
    </Crossfade>
  ) : (
    <div data-panel="" className="flex min-h-0 flex-1 items-center justify-center rounded-lg bg-muted p-lg">
      <p className="text-body text-muted-foreground">
        {selected === linked && linked?.startsWith('v1.')
          ? target.isPending
            ? copy.tileLoading
            : m.mail_ref_missing()
          : copy.pick}
      </p>
    </div>
  );
  const inboxList = (
    <InboxList
      status={{
        rows,
        pending: inbox.isPending && !inbox.isError,
        error: inbox.isError || !!inbox.data?.pages.some((page) => page.failure),
        hasMore: inbox.hasNextPage,
        loadingMore: inbox.isFetchingNextPage,
        loadMoreFailed: inbox.isFetchNextPageError,
        loadMore: () => void inbox.fetchNextPage(),
        retry: refresh,
        refresh,
      }}
      filter={filter}
      scope={`${account}|${JSON.stringify(filter)}`}
      onFilter={(next) => {
        setFilter(next);
        setSelected('');
      }}
      labels={labels}
      showAccount={!account}
      selected={selected}
      onSelect={(row) => {
        setSelected(rowKey(row));
        setComposing(false);
      }}
      onToggleSeen={(row) =>
        seen.mutate({ account: row.account, ids: [row.id], seen: !row.seen }, { onSuccess: () => void reload() })
      }
      onArchive={(row) => void archiveRow(row).catch(() => undefined)}
      insetBottom={narrow}
      narrow={narrow}
      scrollerRef={inboxScrollerRef}
    />
  );

  return (
    <>
      {!narrowDetail && (
        <TabBarActions>
          {!narrow && merged && (
            <ButtonGroup
              label={copy.account}
              size="md"
              items={[
                { id: ALL, label: copy.all, active: !account, onClick: () => pick(ALL) },
                ...accounts.map((item) => ({
                  id: item.account,
                  label: item.label,
                  active: account === item.account,
                  onClick: () => pick(item.account),
                })),
              ]}
            />
          )}
          {narrow ? (
            <button
              type="button"
              aria-label={copy.write}
              title={copy.write}
              onClick={() => setComposing(true)}
              className="ml-auto flex size-touch shrink-0 cursor-pointer items-center justify-center rounded-full bg-primary text-primary-foreground focus-visible:outline focus-visible:outline-accent"
            >
              <PencilSimpleIcon aria-hidden className="size-icon" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setComposing(true)}
              className="ml-auto min-h-touch cursor-pointer rounded-full bg-primary px-lg text-label font-medium text-primary-foreground focus-visible:outline focus-visible:outline-accent"
            >
              {copy.write}
            </button>
          )}
        </TabBarActions>
      )}
      {narrow && !narrowDetail && (
        <TabBarRow>
          <div className="flex items-center gap-xs pb-xs">
            {merged && (
              <PillSelect
                label={copy.account}
                size="md"
                value={chosen}
                onValueChange={pick}
                options={[
                  { value: ALL, label: copy.allAccounts },
                  ...accounts.map((item) => ({ value: item.account, label: item.label })),
                ]}
              />
            )}
            <div className="ml-auto flex items-center gap-xs">
              <FilterPopover
                filter={filter}
                align="end"
                onApply={(next) => {
                  setFilter(next);
                  setSelected('');
                }}
              />
              <RegistryButton
                secondary
                iconOnly
                label={copy.refresh}
                icon={<ArrowClockwiseIcon aria-hidden />}
                action={async () => {
                  inboxScrollerRef.current?.scrollTo(0, 0);
                  await refresh();
                }}
              />
            </div>
          </div>
        </TabBarRow>
      )}
      {!narrow && !narrowDetail && (
        <p className="mb-md text-caption text-muted-foreground">
          {m.mail_order_bound()} {m.mail_ref_bound()}
        </p>
      )}
      {narrow ? (
        narrowDetail ? (
          <div className="flex min-h-0 flex-1 flex-col gap-xs">
            <HideTabBar />
            <div className="flex shrink-0 items-center pt-xs">
              <button
                type="button"
                onClick={() => {
                  setComposing(false);
                  setSelected('');
                }}
                className="-ml-xs flex min-h-touch cursor-pointer items-center gap-xs rounded-full px-sm text-body text-foreground hover:bg-muted focus-visible:outline focus-visible:outline-accent"
              >
                <CaretLeftIcon aria-hidden="true" className="size-icon" />
                <span>{copy.back}</span>
              </button>
            </div>
            <div className="flex min-h-0 flex-1 flex-col">{detail}</div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">{inboxList}</div>
        )
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-12 gap-lg">
          <div className="col-span-4 flex min-h-0 flex-col">{inboxList}</div>
          <div className="col-span-8 flex min-h-0 flex-col">{detail}</div>
        </div>
      )}
      {(archive.isError || unarchive.isError) && (
        <p role="alert" className="text-body text-danger">
          {archive.isError ? copy.archiveError : copy.unarchiveError}
        </p>
      )}
    </>
  );
}

function ComposePanel(props: React.ComponentProps<typeof ComposeForm>) {
  return (
    <div
      data-panel=""
      className={`flex min-h-0 flex-1 flex-col rounded-lg bg-muted p-lg clip-card ${
        props.insetBottom ? 'overflow-y-auto overscroll-contain pb-phone-clear' : ''
      }`}
    >
      <ComposeForm {...props} />
    </div>
  );
}
