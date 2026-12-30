import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWeatherBriefSource, weatherLabel } from './brief-source.ts';
import { daily } from './fake-forecast.ts';
import { createWeather } from './weather.ts';

const today = () => '2026-01-05';
const reading = { name: 'Torino', temperature: 7, code: 2, min: 3.4, max: 11.6, stale: false, days: [] };
const sourceOf = (state: typeof reading | null) => createWeatherBriefSource({ peek: () => state }, today);

// Codes documented by Open-Meteo (WMO interpretation codes).
const CODES = [
  0, 1, 2, 3, 45, 48, 51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 71, 73, 75, 77, 80, 81, 82, 85, 86, 95, 96, 97, 99,
];

void test('today gets one untimed item with the place, the sky and the rounded minimum and maximum', () => {
  assert.deepEqual(sourceOf(reading).items('2026-01-05'), [
    { text: 'Meteo a Torino: parzialmente nuvoloso, da 3 a 12 gradi', time: null },
  ]);
});

void test('another day gets nothing, because the Brief speaks of today', () => {
  assert.deepEqual(sourceOf(reading).items('2026-01-06'), []);
});

void test('no reading yet, or a stale one, gets nothing', () => {
  assert.deepEqual(sourceOf(null).items('2026-01-05'), []);
  assert.deepEqual(sourceOf({ ...reading, stale: true }).items('2026-01-05'), []);
});

void test('negative and fractional temperatures round to whole degrees', () => {
  assert.deepEqual(sourceOf({ ...reading, min: -2.4, max: 1.2 }).items('2026-01-05'), [
    { text: 'Meteo a Torino: parzialmente nuvoloso, da -2 a 1 gradi', time: null },
  ]);
  assert.deepEqual(
    sourceOf({ ...reading, min: -0.4, max: 0.4 })
      .items('2026-01-05')[0]
      ?.text.endsWith('da 0 a 0 gradi'),
    true,
  );
});

void test('every documented code has an Italian label, and an unknown one has a neutral fallback', () => {
  const fallback = weatherLabel(4);
  assert.equal(fallback, 'tempo variabile');
  assert.equal(weatherLabel(0), 'sereno');
  assert.equal(weatherLabel(3), 'coperto');
  assert.equal(weatherLabel(45), 'nebbia');
  assert.equal(weatherLabel(95), 'temporale');
  for (const code of CODES) {
    const label = weatherLabel(code);
    assert.ok(label.length > 0, `code ${code}`);
    assert.notEqual(label, fallback, `code ${code} must be known`);
    assert.equal(label, label.toLowerCase(), `code ${code} is lowercase`);
    assert.doesNotMatch(
      label,
      /\b(clear|cloudy|rain|snow|fog|thunderstorm|drizzle|overcast)\b/i,
      `code ${code} is Italian`,
    );
  }
});

void test('the live weather feeds the source once its first reading is in', async (t) => {
  const fetcher: typeof fetch = async () =>
    Response.json({
      current: { temperature_2m: 7, weather_code: 0 },
      daily: daily([3.4], [11.6]),
    });
  const weather = createWeather(fetcher, { name: 'Torino', latitude: 45, longitude: 7 });
  t.after(() => weather.close());
  const source = createWeatherBriefSource(weather, today);
  await weather.read();
  assert.deepEqual(source.items('2026-01-05'), [{ text: 'Meteo a Torino: sereno, da 3 a 12 gradi', time: null }]);
});
