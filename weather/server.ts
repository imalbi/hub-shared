import { z } from '../../apps/server/src/core/module.ts';
import { defineModule } from '../../apps/server/src/core/module.ts';
import { loopbackProcedure, protectedProcedure, router } from '../../apps/server/src/core/trpc.ts';
import { createWeatherBriefSource } from './brief-source.ts';
import { createWeather, locationSchema, searchLocations } from './weather.ts';

// The Brief day is the owner's local one; toISOString would be UTC.
const localToday = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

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
        search: loopbackProcedure
          .input(z.string().trim().min(2).max(100))
          .query(({ input }) => searchLocations(fetch, input)),
      }),
      close: weather.close,
    };
  },
});

export default weatherModule;
