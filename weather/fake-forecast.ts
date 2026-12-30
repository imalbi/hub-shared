/** The `daily` block Open-Meteo answers with, for tests: one entry per minimum given, from `first` on. */
export function daily(min: number[], max: number[], first = '2027-01-01') {
  const start = Date.parse(`${first}T12:00:00Z`);
  return {
    time: min.map((_, i) => new Date(start + i * 86_400_000).toISOString().slice(0, 10)),
    weather_code: min.map((_, i) => (i === 0 ? 3 : 61)),
    temperature_2m_min: min,
    temperature_2m_max: max,
    precipitation_probability_max: min.map((_, i) => (i === 0 ? null : i * 10)),
  };
}
