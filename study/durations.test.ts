import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCapabilityRegistry } from '../../apps/server/src/core/module.ts';
import { studyDurations } from './durations.ts';

void test('uses live Pomodoro durations or reports default assumptions when absent', () => {
  const capabilities = createCapabilityRegistry();
  assert.deepEqual(studyDurations(capabilities), {
    durations: { focusMinutes: 25, shortBreakMinutes: 5, longBreakMinutes: 15, longBreakEvery: 4 },
    defaulted: true,
  });
  const durations = { focusMinutes: 50, shortBreakMinutes: 10, longBreakMinutes: 20, longBreakEvery: 2 };
  capabilities.register('pomodoro-durations', { get: () => durations, subscribe: () => () => {} });
  assert.deepEqual(studyDurations(capabilities), { durations, defaulted: false });
});
