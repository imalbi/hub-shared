import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { pinnedRequest } from '../../apps/server/src/core/module.ts';
import { isPrivateOrLoopbackIp, isPublicHostname } from '../../apps/server/src/core/public-host.ts';

export function createSiteFetch(
  resolve: (hostname: string, options: { all: true }) => Promise<Array<{ address: string; family: number }>> = lookup,
  request = pinnedRequest,
): typeof fetch {
  return async (input, init) => {
    let url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    const signal = init?.signal ?? AbortSignal.timeout(10_000);
    const method = init?.method === 'GET' ? 'GET' : 'HEAD';
    for (let hop = 0; hop <= 5; hop++) {
      signal.throwIfAborted();
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        !isPublicHostname(url.hostname) ||
        url.username ||
        url.password ||
        url.port
      )
        throw new Error('Public HTTP address required');
      let abort: (() => void) | undefined;
      const cancelled = new Promise<never>((_resolve, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
      });
      const addresses = await Promise.race([resolve(url.hostname, { all: true }), cancelled]).finally(() => {
        if (abort) signal.removeEventListener('abort', abort);
      });
      if (!addresses.length || addresses.some(({ address }) => isPrivateOrLoopbackIp(address)))
        throw new Error('Private address refused');
      const address = addresses[0]?.address;
      const family = address ? isIP(address) : 0;
      if (!address || (family !== 4 && family !== 6)) throw new Error('Invalid address');
      // Pin the validated address; resolving again would allow DNS rebinding.
      const response = await request(url, { address, family }, { signal, method, statusOnly: true }).catch(
        (error: unknown) => {
          signal.throwIfAborted();
          throw error;
        },
      );
      if (response.status < 300 || response.status >= 400)
        return new Response(null, { status: response.status, headers: response.headers });
      const location = response.headers.get('location');
      if (!location) return new Response(null, { status: response.status, headers: response.headers });
      url = new URL(location, url);
    }
    throw new Error('Too many redirects');
  };
}

export const siteFetch = createSiteFetch();
