import { join } from 'node:path';
import { fakeStoragePath } from '../../../apps/e2e/tests/hosts.ts';

// In the answering server's own folder, so a flag left behind goes with it. Inside that server the folder is in the
// environment; a spec reads which one is answering.
function holdPath(name: string) {
  const own = process.env.HUB_E2E_STORAGE;
  return own ? join(own, name) : fakeStoragePath(name);
}

/** While this file exists the fake sources wait, so a spec can press Annulla mid-collection under any load. */
export const holdFile = () => holdPath('lavoro-hold-collection');

export const opinionHoldFile = () => holdPath('lavoro-hold-opinion');

export const llmOffFile = () => holdPath('lavoro-llm-off');
