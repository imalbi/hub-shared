import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { AGY_HOSTS } from './model-door.ts';
import { killLiveGroups, preparePosting } from './prepare.ts';

function usage(): void {
  process.stderr.write(
    'usage: node run.ts --material <folder> --posting <file> --agent <command> --out <folder> [--company <name>] [--role <name>] [--lang IT|EN] [--track dev|tecnico] [--key <id>] [--timeout <ms>] [--agy-home <folder with its login>]\n',
  );
  process.exitCode = 2;
}

const { values } = parseArgs({
  options: {
    material: { type: 'string' },
    posting: { type: 'string' },
    agent: { type: 'string' },
    out: { type: 'string' },
    company: { type: 'string' },
    role: { type: 'string' },
    lang: { type: 'string' },
    track: { type: 'string' },
    key: { type: 'string' },
    timeout: { type: 'string' },
    'agy-home': { type: 'string' },
  },
});

if (!values.material || !values.posting || !values.agent || !values.out) {
  usage();
} else {
  const outDir = resolve(values.out);
  if (existsSync(outDir) && readdirSync(outDir).length > 0) {
    process.stderr.write(`refusing to write into non-empty folder: ${outDir}\n`);
    process.exitCode = 2;
  } else if (values.lang && values.lang !== 'IT' && values.lang !== 'EN') {
    process.stderr.write('--lang must be IT or EN\n');
    process.exitCode = 2;
  } else if (values.track && values.track !== 'dev' && values.track !== 'tecnico') {
    process.stderr.write('--track must be dev or tecnico\n');
    process.exitCode = 2;
  } else {
    const timeoutMs = values.timeout ? Number(values.timeout) : undefined;
    if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
      process.stderr.write('--timeout must be a positive number of milliseconds\n');
      process.exitCode = 2;
    } else {
      for (const signal of ['SIGINT', 'SIGTERM'] as const) {
        process.once(signal, () => {
          killLiveGroups();
          process.exit(1);
        });
      }
      const lang = values.lang === 'IT' || values.lang === 'EN' ? values.lang : undefined;
      const track = values.track === 'dev' || values.track === 'tecnico' ? values.track : undefined;
      const postingPath = resolve(values.posting);
      const state = await preparePosting({
        postingKey: values.key ?? basename(postingPath),
        postingText: readFileSync(postingPath, 'utf8'),
        materialDir: resolve(values.material),
        outDir,
        agentCommand: resolve(values.agent),
        ...(values['agy-home']
          ? {
              agentHome: resolve(values['agy-home']),
              modelHosts: AGY_HOSTS,
              agentArgs: ['--model', 'gemini-helium-high', '--dangerously-skip-permissions', '-p'],
            }
          : {}),
        ...(values.company ? { targetCompany: values.company } : {}),
        ...(values.role ? { targetRole: values.role } : {}),
        ...(lang ? { lang } : {}),
        ...(track ? { track } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      });
      process.stdout.write(`${JSON.stringify(state, null, 2)}\n`);
      process.exitCode = state.status === 'ready' ? 0 : 1;
    }
  }
}
