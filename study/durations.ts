import type { CapabilityRegistry } from '../../apps/server/src/core/module.ts';

const defaults = { focusMinutes: 25, shortBreakMinutes: 5, longBreakMinutes: 15, longBreakEvery: 4 };

export function studyDurations(capabilities: CapabilityRegistry) {
  const capability = capabilities.get('pomodoro-durations');
  return { durations: capability?.get() ?? { ...defaults }, defaulted: !capability };
}
