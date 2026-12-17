import type { BriefSourceCapability } from '../../apps/server/src/core/capabilities.ts';
import type { WeatherReading } from './weather.ts';

// Open-Meteo WMO interpretation codes, one short Italian label each.
const labels: Record<number, string> = {
  0: 'sereno',
  1: 'quasi sereno',
  2: 'parzialmente nuvoloso',
  3: 'coperto',
  45: 'nebbia',
  48: 'nebbia gelata',
  51: 'pioggerella debole',
  53: 'pioggerella moderata',
  55: 'pioggerella intensa',
  56: 'pioggerella gelata debole',
  57: 'pioggerella gelata intensa',
  61: 'pioggia debole',
  63: 'pioggia moderata',
  65: 'pioggia forte',
  66: 'pioggia gelata debole',
  67: 'pioggia gelata forte',
  71: 'neve debole',
  73: 'neve moderata',
  75: 'neve forte',
  77: 'neve cristallina',
  80: 'rovesci deboli',
  81: 'rovesci moderati',
  82: 'rovesci violenti',
  85: 'rovesci di neve deboli',
  86: 'rovesci di neve forti',
  95: 'temporale',
  96: 'temporale con grandine debole',
  97: 'temporale con grandine forte',
  99: 'temporale con grandine intensa',
};

export function weatherLabel(code: number): string {
  return labels[code] ?? 'tempo variabile';
}

export function createWeatherBriefSource(
  weather: { peek: () => WeatherReading | null },
  today: () => string,
): BriefSourceCapability {
  return {
    items(day) {
      const reading = weather.peek();
      if (!reading || reading.stale || day !== today()) return [];
      return [
        {
          text: `Meteo a ${reading.name}: ${weatherLabel(reading.code)}, da ${Math.round(reading.min)} a ${Math.round(reading.max)} gradi`,
          time: null,
        },
      ];
    },
  };
}
