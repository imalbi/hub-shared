import { z } from '../../apps/server/src/core/module.ts';
import { defineModule } from '../../apps/server/src/core/module.ts';
import { loopbackProcedure, protectedProcedure, router } from '../../apps/server/src/core/trpc.ts';
import { createWeatherBriefSource, weatherLabel } from './brief-source.ts';
import { createWeather, locationSchema, searchLocations } from './weather.ts';

// The Brief day is the owner's local one; toISOString would be UTC.
const localToday = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

const weekday = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString('it-IT', { weekday: 'long' });

export const weatherModule = defineModule({
  name: 'weather',
  benefit: 'le previsioni del tempo per la tua città',
  config: locationSchema.optional(),
  setupNote: (config) => (config ? undefined : 'manca la città'),
  create({ config, fetch, capabilities }) {
    const weather = createWeather(fetch, config);
    capabilities.register('brief:weather', createWeatherBriefSource(weather, localToday));
    return {
      router: router({
        state: protectedProcedure.query(async () => ({ configured: Boolean(config), current: await weather.read() })),
        summary: protectedProcedure
          .meta({
            label: 'Meteo',
            description:
              'Read the configured location weather: the current temperature and, for today and the next 6 days, condition, min/max and chance of rain (%). Each day carries its date and weekday: answer about the day asked. For a day that is not in the list say the forecast does not reach it.',
            pageOnly: true,
            assistantRead: true,
          })
          .query(async () => {
            if (!config) return { configured: false as const, text: 'Meteo non configurato: manca la città.' };
            const reading = await weather.read();
            if (!reading) return { configured: true as const, text: 'Previsioni meteo non disponibili al momento.' };
            const stale = reading.stale ? ' (dato non aggiornato)' : '';
            return {
              configured: true as const,
              name: reading.name,
              temperature: reading.temperature,
              min: reading.min,
              max: reading.max,
              condition: weatherLabel(reading.code),
              stale: reading.stale,
              // A reading kept while Open-Meteo is unreachable may start in the past.
              days: reading.days
                .filter(({ day }) => day >= localToday())
                .map(({ day, code, min, max, rain }) => ({
                  day,
                  weekday: weekday(day),
                  condition: weatherLabel(code),
                  min: Math.round(min),
                  max: Math.round(max),
                  rain,
                })),
              text: `${reading.name}: ${weatherLabel(reading.code)}, ${Math.round(reading.temperature)} gradi (min ${Math.round(reading.min)}, max ${Math.round(reading.max)})${stale}.`,
            };
          }),
        search: loopbackProcedure
          .input(z.string().trim().min(2).max(100))
          .query(({ input }) => searchLocations(fetch, input)),
      }),
      close: weather.close,
    };
  },
});

export default weatherModule;
