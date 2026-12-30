import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { emptyConfig } from '../../apps/server/src/core/config.ts';
import { buildServer } from '../../apps/server/src/server.ts';
import { daily } from './fake-forecast.ts';

void test('weather without a location makes no request and has no value', async (t) => {
  let requests = 0;
  const app = buildServer({
    dbPath: ':memory:',
    moduleRoots: [fileURLToPath(new URL('../', import.meta.url))],
    onlyModules: ['weather'],
    deps: {
      fetch: async () => {
        requests++;
        throw new Error('unexpected');
      },
    },
  });
  t.after(() => app.close());
  const response = await app.inject({ method: 'GET', url: '/trpc/weather.state' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json().result.data, { configured: false, current: null });
  assert.equal(requests, 0);
});

void test('weather reports a configured location when its first request fails', async (t) => {
  const app = buildServer({
    dbPath: ':memory:',
    moduleRoots: [fileURLToPath(new URL('../', import.meta.url))],
    onlyModules: ['weather'],
    config: { ...emptyConfig, modules: { weather: { name: 'Esempio', latitude: 1, longitude: 2 } } },
    deps: {
      fetch: async () => {
        throw new Error('offline');
      },
    },
  });
  t.after(() => app.close());
  const response = await app.inject({ method: 'GET', url: '/trpc/weather.state' });
  assert.deepEqual(response.json().result.data, { configured: true, current: null });
});

void test('C1: weather.summary is an assistantRead query off registry.list and answers weather questions', async (t) => {
  const bodies: Array<{
    tools?: Array<{ function: { name: string } }>;
    messages: Array<{ role: string; content: string }>;
  }> = [];
  const app = buildServer({
    dbPath: ':memory:',
    moduleRoots: [fileURLToPath(new URL('../', import.meta.url))],
    onlyModules: ['weather'],
    config: {
      ...emptyConfig,
      assistant: { ...emptyConfig.assistant, enabled: true },
      modules: { weather: { name: 'Torino', latitude: 45.07, longitude: 7.69 } },
    },
    deps: {
      fetch: async (url, init) => {
        const href = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
        if (href.includes('open-meteo')) {
          return Response.json({
            current: { temperature_2m: 12.4, weather_code: 1 },
            daily: daily([5.2], [16.8]),
          });
        }
        const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}');
        bodies.push(body);
        if (bodies.length === 1) {
          return Response.json({
            usage: { prompt_tokens: 100 },
            choices: [
              { message: { content: '', tool_calls: [{ function: { name: 'weather_summary', arguments: {} } }] } },
            ],
          });
        }
        return Response.json({
          usage: { prompt_tokens: 150 },
          choices: [{ message: { content: 'Oggi a Torino è quasi sereno con 12 gradi.' } }],
        });
      },
    },
  });
  t.after(() => app.close());

  const registry: unknown = (await app.inject({ method: 'GET', url: '/trpc/registry.list' })).json().result.data;
  assert.ok(Array.isArray(registry));
  assert.equal(
    registry.some(
      (entry) => typeof entry === 'object' && entry !== null && 'path' in entry && entry.path === 'weather.summary',
    ),
    false,
  );

  const direct = (await app.inject({ method: 'GET', url: '/trpc/weather.summary' })).json().result.data;
  assert.equal(direct.configured, true);
  assert.equal(direct.condition, 'quasi sereno');
  assert.match(direct.text, /Torino: quasi sereno, 12 gradi/);

  const ask = await app.inject({
    method: 'POST',
    url: '/trpc/assistant.ask',
    payload: { text: 'che tempo fa domani?' },
  });
  assert.equal(ask.statusCode, 200);
  const answer = ask.json().result.data;
  assert.ok(bodies[0]?.tools?.some((tool) => tool.function.name === 'weather_summary'));
  assert.equal(answer.steps[0]?.path, 'weather.summary');
  assert.equal(answer.steps[0]?.status, 'done');
});

void test('weather.summary stays out when weather is closed in Privacy', async (t) => {
  const bodies: Array<{ tools?: Array<{ function: { name: string } }> }> = [];
  const app = buildServer({
    dbPath: ':memory:',
    moduleRoots: [fileURLToPath(new URL('../', import.meta.url))],
    onlyModules: ['weather'],
    config: {
      ...emptyConfig,
      assistant: { ...emptyConfig.assistant, enabled: true },
      privacy: { ...emptyConfig.privacy, closedToAssistant: ['weather'] },
      modules: { weather: { name: 'Torino', latitude: 45.07, longitude: 7.69 } },
    },
    deps: {
      fetch: async (url, init) => {
        const href = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
        if (href.includes('open-meteo')) {
          return Response.json({
            current: { temperature_2m: 12, weather_code: 0 },
            daily: daily([5], [16]),
          });
        }
        bodies.push(JSON.parse(typeof init?.body === 'string' ? init.body : '{}'));
        return Response.json({
          usage: { prompt_tokens: 100 },
          choices: [{ message: { content: 'Modulo chiuso.' } }],
        });
      },
    },
  });
  t.after(() => app.close());

  await app.inject({ method: 'POST', url: '/trpc/assistant.ask', payload: { text: 'che tempo fa domani?' } });
  assert.equal(
    bodies[0]?.tools?.some((tool) => tool.function.name === 'weather_summary'),
    false,
  );
  assert.equal(
    bodies[0]?.tools?.some((tool) => tool.function.name === 'hub_closedModule'),
    true,
  );
});

void test('B1: the next days come with their weekday, past the end of the year, and a day already gone is left out', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 9) });
  const asked: URL[] = [];
  const app = buildServer({
    dbPath: ':memory:',
    moduleRoots: [fileURLToPath(new URL('../', import.meta.url))],
    onlyModules: ['weather'],
    config: { ...emptyConfig, modules: { weather: { name: 'Esempio', latitude: 1, longitude: 2 } } },
    deps: {
      fetch: async (url) => {
        asked.push(new URL(url instanceof Request ? url.url : url));
        return Response.json({
          current: { temperature_2m: 4, weather_code: 3 },
          daily: daily([1, 2, 3, 4, 5, 6, 7], [8, 9, 10, 11, 12, 13, 14.6], '2026-12-29'),
        });
      },
    },
  });
  t.after(() => app.close());
  const read = async () => (await app.inject({ method: 'GET', url: '/trpc/weather.summary' })).json().result.data.days;
  const days = await read();
  assert.equal(asked[0]?.searchParams.get('forecast_days'), '7');
  assert.deepEqual(
    days.map(({ day, weekday }: { day: string; weekday: string }) => `${weekday} ${day}`),
    [
      'mercoledì 2026-12-30',
      'giovedì 2026-12-31',
      'venerdì 2027-01-01',
      'sabato 2027-01-02',
      'domenica 2027-01-03',
      'lunedì 2027-01-04',
    ],
  );
  assert.deepEqual(days[3], {
    day: '2027-01-02',
    weekday: 'sabato',
    condition: 'pioggia debole',
    min: 5,
    max: 12,
    rain: 40,
  });
});
