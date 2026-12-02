import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSiteFetch } from './site-fetch.ts';

void test('public requests pin the checked IP and validate each redirect', async () => {
  const seen: string[] = [];
  const fetcher = createSiteFetch(
    async () => [{ address: '93.184.216.34', family: 4 }],
    async (url, target, options) => {
      seen.push(url.href);
      assert.deepEqual(target, { address: '93.184.216.34', family: 4 });
      assert.equal(options?.statusOnly, true);
      assert.equal(options?.method, 'HEAD');
      return { status: 302, headers: new Headers({ location: 'http://127.0.0.1/admin' }), text: '' };
    },
  );
  await assert.rejects(fetcher('https://example.com'), /Public HTTP/);
  assert.deepEqual(seen, ['https://example.com/']);
});

void test('mixed public and private DNS answers are refused before connecting', async () => {
  let requests = 0;
  const fetcher = createSiteFetch(
    async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ],
    async () => {
      requests++;
      throw new Error('Must not connect');
    },
  );
  await assert.rejects(fetcher('https://example.com'), /Private address/);
  assert.equal(requests, 0);
});

void test('public redirects work and redirect loops are bounded', async () => {
  let requests = 0;
  const fetcher = createSiteFetch(
    async () => [{ address: '93.184.216.34', family: 4 }],
    async () => {
      requests++;
      return { status: 302, headers: new Headers({ location: 'https://other.example.com' }), text: '' };
    },
  );
  await assert.rejects(fetcher('https://example.com'), /Too many redirects/);
  assert.equal(requests, 6);
});

void test('the request deadline also bounds DNS resolution', async () => {
  const fetcher = createSiteFetch(() => new Promise(() => {}));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException('Timeout', 'TimeoutError')), 20);
  try {
    await assert.rejects(fetcher('https://example.com', { signal: controller.signal }), { name: 'TimeoutError' });
  } finally {
    clearTimeout(timer);
  }
});

void test('a valid public redirect reaches its final status', async () => {
  const hosts: string[] = [];
  const fetcher = createSiteFetch(
    async (host) => {
      hosts.push(host);
      return [{ address: '93.184.216.34', family: 4 }];
    },
    async (url) => ({
      status: url.hostname === 'example.com' ? 301 : 200,
      headers: new Headers({ location: 'https://other.example.com' }),
      text: '',
    }),
  );
  assert.equal((await fetcher('https://example.com')).status, 200);
  assert.deepEqual(hosts, ['example.com', 'other.example.com']);
});

void test('a pinned transport timeout keeps the timeout classification', async () => {
  const controller = new AbortController();
  const fetcher = createSiteFetch(
    async () => [{ address: '93.184.216.34', family: 4 }],
    async () => {
      controller.abort(new DOMException('Timeout', 'TimeoutError'));
      throw new Error('Transport aborted');
    },
  );
  await assert.rejects(fetcher('https://example.com', { signal: controller.signal }), { name: 'TimeoutError' });
});
