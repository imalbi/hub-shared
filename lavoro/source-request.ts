import { fetchBounded, readBoundedText } from './bounded-fetch.ts';
import { desktopHeaders } from './desktop-headers.ts';
import { isPublicHostname } from './public-host.ts';
import type { SourceContext } from './source.ts';

export const DEFAULT_WAIT_MS = 30_000;

/** Milliseconds a `Retry-After` header asks for (seconds or an HTTP date); the default when it is absent or odd. */
export function retryAfter(header: string | null, now: number) {
  const value = header?.trim() ?? '';
  const ms = /^\d+$/u.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isFinite(ms) && ms >= 0 ? ms : DEFAULT_WAIT_MS;
}

export function publicSourceUrl(value: string, base?: string): string {
  const url = new URL(value, base);
  if (url.protocol !== 'https:' || !isPublicHostname(url.hostname) || url.username || url.password || url.port)
    throw new Error('invalid public URL');
  url.hash = '';
  return url.href;
}

/** One clock per collection, shared by listing, detail and retry requests. */
export function sourceRequest(site: string, context: SourceContext, requestTimeoutMs = 20_000) {
  let last = Number.NEGATIVE_INFINITY;
  /** `emptyPage`: some sites answer a filter that matches nothing with a 404 carrying the normal, empty results page. */
  return async (url: string, init: RequestInit = {}, emptyPage?: (body: string) => boolean): Promise<string> => {
    let timeout: AbortSignal | undefined;
    try {
      publicSourceUrl(url);
      const headers = new Headers(desktopHeaders);
      new Headers(init.headers).forEach((value, name) => headers.set(name, value));
      for (let attempt = 0; ; attempt++) {
        const delay = last + 1000 - context.now();
        if (delay > 0) await context.sleep(delay);
        context.signal.throwIfAborted();
        // Wall-clock on purpose: guards a hung connection, not driven by the fake clock.
        timeout = AbortSignal.timeout(requestTimeoutMs);
        const response = await fetchBounded(context.fetch, url, {
          ...init,
          headers,
          signal: AbortSignal.any([context.signal, timeout]),
        }).finally(() => {
          last = context.now();
        });
        if (response.status === 429) {
          await response.body?.cancel();
          const wait = retryAfter(response.headers.get('retry-after'), context.now());
          if (attempt >= 2 || wait > 120_000) throw new Error('HTTP 429');
          timeout = undefined;
          context.reportWait?.(site, Math.ceil(wait / 1000));
          try {
            await context.sleep(wait);
          } finally {
            context.reportWait?.(site, null);
          }
          continue;
        }
        if (!response.ok) {
          if (response.status === 404 && emptyPage) {
            const body = await readBoundedText(response);
            if (emptyPage(body)) return body;
          } else await response.body?.cancel();
          throw new Error(`HTTP ${response.status}`);
        }
        return await readBoundedText(response);
      }
    } catch (error) {
      if (context.signal.aborted) throw error;
      const status =
        error instanceof Error && /^HTTP \d{3}$/u.test(error.message)
          ? error.message
          : timeout?.aborted
            ? 'request timed out'
            : 'request failed';
      // Raw fetch errors may contain private URLs; only the safe category reaches job logs.
      // oxlint-disable-next-line preserve-caught-error
      throw new Error(`${site}: ${status}`);
    }
  };
}
