import { useModuleEnabled } from '../../apps/web/src/lib/module-enabled.ts';
import { LoadingSkeleton } from '../../apps/web/src/components/ui/loading-skeleton.tsx';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createTRPCOptionsProxy, useSubscription, type ofFeatureFlags } from '@trpc/tanstack-react-query';
import type { sitesModule } from './server.ts';
import { createModuleClient } from '../../apps/web/src/lib/module-client.ts';
import { Panel } from '../../apps/web/src/components/panel.tsx';
import { m } from './copy.ts';

type SitesRouter = ReturnType<typeof sitesModule.create>['router'];
const client = createModuleClient<typeof sitesModule>('sites');
function useSitesTRPC() {
  const queryClient = useQueryClient();
  return createTRPCOptionsProxy<SitesRouter, ofFeatureFlags<{ keyPrefix: true }>>({
    client,
    queryClient,
    keyPrefix: 'sites',
  });
}
export function useSites() {
  const trpc = useSitesTRPC();
  return useSubscription(trpc.onState.subscriptionOptions());
}
export function useSitesConfigured(enabled: boolean) {
  const trpc = useSitesTRPC();
  return useQuery(
    trpc.configured.queryOptions(undefined, {
      enabled,
      retry: false,
      staleTime: Infinity,
      meta: { inlineError: true },
    }),
  );
}
export function SitesWidget() {
  const sites = useSites();
  const down = sites.data?.filter((site) => site.latest && (site.latest.status === null || site.latest.status >= 400));
  return (
    <Panel title={m.sites_title()} className="h-full">
      {sites.error ? (
        m.sites_error()
      ) : !down ? (
        <LoadingSkeleton label={m.tile_loading()} rows={2} />
      ) : down.length ? (
        <ul>
          {down.map((site) => (
            <li key={site.url}>{site.name}</li>
          ))}
        </ul>
      ) : (
        m.sites_no_down()
      )}
    </Panel>
  );
}

export function useSitesAvailable() {
  return useSitesConfigured(useModuleEnabled('sites')).data === true;
}

export function useSitesPending() {
  return useSitesConfigured(useModuleEnabled('sites')).isPending;
}
