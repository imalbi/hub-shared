import { Bone, LoadingSkeleton } from '../../apps/web/src/components/ui/loading-skeleton.tsx';
import { EmptyState } from '../../apps/web/src/components/ui/empty-state.tsx';
import { StatusBars, type DayStatus, type StatusBarsCopy } from '../../apps/web/src/components/ui/status-bars.tsx';
import { m } from './copy.ts';
import { useSites } from './sites.tsx';

function statusLabel(status: DayStatus) {
  return { operational: m.sites_operational, degraded: m.sites_degraded, major: m.sites_major, none: m.sites_none }[
    status
  ]();
}

function overall(status: DayStatus) {
  return { operational: m.sites_all, degraded: m.sites_some_degraded, major: m.sites_some_down, none: m.sites_unknown }[
    status
  ]();
}

const copy: StatusBarsCopy = {
  overall,
  status: statusLabel,
  day: (date, status, minutes) => m.sites_day({ date, status: statusLabel(status), minutes }),
  help: m.sites_help(),
  latency: (ms) => m.sites_latency({ ms }),
  uptime: m.sites_uptime(),
  daysAgo: (days) => m.sites_ago({ days }),
  today: m.sites_today(),
  services: m.sites_title(),
};

export function SitesSection() {
  const sites = useSites();
  if (sites.error) return <p>{m.sites_error()}</p>;
  if (!sites.data) return <LoadingSkeleton label={m.tile_loading()} rows={4} />;
  if (!sites.data.length) return <EmptyState title={m.sites_empty()} />;
  const services = sites.data.map((site) => {
    const status: DayStatus = !site.latest
      ? 'none'
      : site.latest.status === null || site.latest.status >= 400
        ? 'major'
        : 'operational';
    return {
      id: site.url,
      name: site.name,
      status,
      latency: site.latest?.latency ?? null,
      uptime: site.uptime,
      days: site.days.map((day, index) => ({ ...day, status: index === site.days.length - 1 ? status : day.status })),
    };
  });
  return <StatusBars services={services} copy={copy} />;
}

export function SitesPendingPage() {
  return (
    <output aria-label={m.tile_loading()} className="@container block rounded-xl border border-border bg-background">
      <h2 className="flex items-center gap-sm border-b border-border p-lg text-title">
        <span aria-hidden className="relative">
          <span className="invisible">{m.sites_unknown()}</span>
          <Bone className="absolute inset-0 rounded-sm" />
        </span>
      </h2>
      <section aria-label={m.sites_title()} className="px-lg">
        <article className="border-b border-border py-md">
          <Bone className="block h-md w-3xl rounded-sm" />
          <Bone className="mt-sm block h-touch rounded-sm" />
        </article>
      </section>
    </output>
  );
}
