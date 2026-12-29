import { fileURLToPath } from 'node:url';
import { defineModule, z } from '../../apps/server/src/core/module.ts';
import { createLiveHub } from '../../apps/server/src/core/live.ts';
import { agentOrLoopbackProcedure, protectedProcedure, router } from '../../apps/server/src/core/trpc.ts';
import { isPublicHostname } from '../../apps/server/src/core/public-host.ts';
import { siteFetch } from './site-fetch.ts';
import { createSiteAlerts, probe, readSites, recordCheck } from './sites.ts';

export const sitesModule = defineModule({
  name: 'sites',
  benefit: 'il controllo che i tuoi siti siano raggiungibili',
  migrations: fileURLToPath(new URL('./drizzle', import.meta.url)),
  // Both nodes check the sites by themselves: the server's results stay on the way back from a takeover.
  mergeRules: { site_checks: { serverWins: true }, site_days: { serverWins: true }, site_alerts: { serverWins: true } },
  config: z
    .array(
      z.object({
        name: z.string().trim().min(1).meta({ title: 'Nome', description: 'Nome mostrato per il sito.' }),
        url: z
          .url()
          .refine((value) => {
            const url = new URL(value);
            return (
              ['http:', 'https:'].includes(url.protocol) &&
              isPublicHostname(url.hostname) &&
              !url.username &&
              !url.password &&
              !url.port
            );
          }, 'Inserisci un indirizzo HTTP o HTTPS pubblico, senza credenziali o porte personalizzate.')
          .meta({ title: 'Indirizzo', description: 'Indirizzo pubblico del sito da controllare.' }),
      }),
    )
    .default([])
    .meta({ title: 'Siti', description: 'Siti controllati; lascia vuoto per non controllarne nessuno.' }),
  create({ config, db, fetch, log, inbox }) {
    const alert = createSiteAlerts(db, inbox);
    const read = async () => readSites(db, config);
    const live = createLiveHub(read, null);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    async function poll() {
      const started = Date.now();
      try {
        const checks = await Promise.all(
          config.map((site) => probe(fetch === globalThis.fetch ? siteFetch : fetch, site.url)),
        );
        const rounds = config.flatMap((site, index) => {
          const check = checks[index];
          return check ? [{ site, check }] : [];
        });
        for (const { site, check } of rounds) recordCheck(db, site.url, check);
        alert(rounds);
        await live.notify();
      } catch {
        log.warn('Site checks could not be stored');
      }
      if (!closed && config.length)
        timer = setTimeout(
          () => {
            pending = poll();
          },
          Math.max(0, 5 * 60_000 - (Date.now() - started)),
        );
    }
    let pending = poll();
    return {
      router: router({
        // Answered from the config, so the web can decide whether Siti is on without waiting for a check.
        configured: protectedProcedure.query(() => config.length > 0),
        // Names and URLs stay on the PC and its agents: the deck reads only `configured`.
        state: agentOrLoopbackProcedure.query(async () => {
          await pending;
          return read();
        }),
        summary: agentOrLoopbackProcedure
          .meta({
            label: 'Stato siti',
            description:
              'Read the latest health check status (up/down, HTTP status or error, latency and 90-day uptime) for each configured site.',
            pageOnly: true,
            assistantRead: true,
          })
          .query(async () => {
            await pending;
            const rows = await read();
            if (rows.length === 0) return { count: 0, sites: [] };
            return {
              count: rows.length,
              sites: rows.slice(0, 20).map((site) => ({
                name: site.name,
                up: site.latest ? site.latest.status !== null && site.latest.status < 400 : null,
                status: site.latest?.status ?? null,
                error: site.latest?.error ?? null,
                latencyMs: site.latest?.latency ?? null,
                uptime: site.uptime === null ? null : Math.round(site.uptime * 10) / 10,
              })),
            };
          }),
        onState: agentOrLoopbackProcedure.subscription(({ signal }) => live.subscribe(signal)),
      }),
      close: async () => {
        closed = true;
        clearTimeout(timer);
        await pending;
      },
    };
  },
});

export default sitesModule;
