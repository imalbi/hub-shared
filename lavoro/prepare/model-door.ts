import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** All agy needs to answer and to renew its login. No general Google address: a hostile posting could upload there. */
export const AGY_HOSTS = [
  'daily-cloudcode-pa.googleapis.com',
  'cloudcode-pa.googleapis.com',
  'aicode.googleapis.com',
  'oauth2.googleapis.com',
];

const PORT = 18_080;

// Runs inside the jail, where the only network is its own empty loopback: it carries bytes to the socket and starts the agent.
const CARRIER = `import { spawn } from 'node:child_process';
import { connect, createServer } from 'node:net';
const [socketPath, bin, ...args] = process.argv.slice(2);
const server = createServer((client) => {
  const door = connect(socketPath);
  client.on('error', () => door.destroy());
  door.on('error', () => client.destroy());
  client.pipe(door).pipe(client);
});
server.listen(${PORT}, '127.0.0.1', () => {
  const child = spawn(bin, args, { stdio: 'inherit' });
  child.on('error', () => process.exit(127));
  child.on('exit', (code) => process.exit(code ?? 1));
});
`;

export type ModelDoor = {
  /** The folder with the socket and the carrier, to show read-only in the jail. */
  dir: string;
  command: (bin: string, args: readonly string[]) => string[];
  env: Record<string, string>;
  /** Addresses asked for and refused. */
  refused: ReadonlySet<string>;
  close: () => Promise<void>;
};

/** A way out of the jail that reaches only `hosts` on 443: no Hub, no home network, no address from the posting. */
export async function openModelDoor(hosts: readonly string[] = AGY_HOSTS): Promise<ModelDoor> {
  const dir = mkdtempSync(join(tmpdir(), 'hub-door-'));
  const socketPath = join(dir, 'door.sock');
  const carrier = join(dir, 'carrier.mjs');
  writeFileSync(carrier, CARRIER);
  const allowed = new Set(hosts.map((host) => `${host}:443`));
  const refused = new Set<string>();
  const server = createServer((request, response) => {
    if (refused.size < 50) refused.add((request.url ?? '').slice(0, 200));
    response.writeHead(403).end();
  });
  server.on('connect', (request, client, head) => {
    const target = request.url ?? '';
    client.on('error', () => client.destroy());
    if (!allowed.has(target)) {
      if (refused.size < 50) refused.add(target.slice(0, 200));
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const upstream = connect(443, target.slice(0, -':443'.length), () => {
      client.write('HTTP/1.1 200 OK\r\n\r\n');
      upstream.write(head);
      upstream.pipe(client).pipe(upstream);
    });
    upstream.on('error', () => client.destroy());
    client.on('close', () => upstream.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolve);
  });
  const proxy = `http://127.0.0.1:${PORT}`;
  return {
    dir,
    command: (bin, args) => [carrier, socketPath, bin, ...args],
    env: { HTTPS_PROXY: proxy, HTTP_PROXY: proxy, https_proxy: proxy, http_proxy: proxy, NO_PROXY: '' },
    refused,
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          rmSync(dir, { recursive: true, force: true });
          resolve();
        });
        server.closeAllConnections();
      }),
  };
}
