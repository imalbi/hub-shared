import { capLines, MAX_CONTEXT_SUMMARY_CHARS } from '../../apps/server/src/core/assistant-context.ts';
import type { DiscoveredDeps } from '../../apps/server/src/core/module.ts';
import { and, desc, eq, gt, isNull, ne } from '../../apps/server/src/core/module-db.ts';
import type { Db } from '../../apps/server/src/db/index.ts';
import { applicationStatusLabels } from './application-status.ts';
import { possibilityOf, storedOpinionSchema } from './opinion-prompt.ts';
import {
  jobApplied,
  jobArchive,
  jobDeleted,
  jobs,
  mailChecked,
  mailProposals,
  opinions,
  recapState,
} from './schema.ts';
import { openMailCheckedWhere, selectTodos } from './mail-todos.ts';

const DAY_MS = 86_400_000;

const LAVORO_SPECIALIST_PROMPT = [
  'Sei lo specialista Lavoro di Hub: aiuti su annunci raccolti, pareri, candidature, colloqui e posta dei recruiter.',
  'Rispondi in italiano chiaro, diretto e conciso.',
  'Usa prima i dati presenti nel contesto; quando servono dettagli, elenchi completi o modifiche, chiama solo i tool `lavoro.*` disponibili.',
  'Non inventare annunci, aziende, stati o date assenti dai dati o dai risultati dei tool.',
].join('\n');

export function buildLavoroSpecialistContext(db: Db, now = Date.now(), mailClosed = false): string {
  const recap = db.select().from(recapState).where(eq(recapState.id, 1)).get();
  const sinceMs = recap?.lastRecapAt ? recap.lastRecapAt.getTime() : now - DAY_MS;

  const recentPostings = db
    .select({
      company: jobs.company,
      title: jobs.title,
      location: jobs.location,
      workMode: jobs.workMode,
      score: jobs.total,
      verdict: opinions.verdict,
    })
    .from(jobs)
    .leftJoin(opinions, eq(opinions.key, jobs.key))
    .leftJoin(jobArchive, eq(jobArchive.key, jobs.key))
    .leftJoin(jobDeleted, eq(jobDeleted.key, jobs.key))
    .where(and(gt(jobs.firstSeen, new Date(sinceMs)), isNull(jobArchive.key), isNull(jobDeleted.key)))
    .orderBy(desc(jobs.firstSeen), desc(jobs.total))
    .limit(12)
    .all();

  const openApps = db
    .select({
      company: jobs.company,
      title: jobs.title,
      status: jobApplied.status,
    })
    .from(jobApplied)
    .innerJoin(jobs, eq(jobs.key, jobApplied.key))
    .where(isNull(jobApplied.closedAt))
    .orderBy(desc(jobApplied.appliedAt))
    .all();

  const pendingProposals = db
    .select({
      id: mailProposals.id,
      kind: mailProposals.kind,
      status: mailProposals.status,
      label: mailProposals.label,
      company: jobs.company,
      title: jobs.title,
    })
    .from(mailProposals)
    .innerJoin(jobs, eq(jobs.key, mailProposals.key))
    .where(and(isNull(mailProposals.resolution), ne(mailProposals.kind, 'link')))
    .orderBy(desc(mailProposals.id))
    .limit(10)
    .all();

  const openTodos = selectTodos(
    db
      .select()
      .from(mailChecked)
      .where(openMailCheckedWhere(now - 7 * DAY_MS))
      .all(),
    now,
    7,
  );

  const lines: string[] = [];

  lines.push(`Annunci raccolti dall'ultimo recap (${recentPostings.length}):`);
  for (const job of recentPostings.slice(0, 8)) {
    const parsed = job.verdict ? storedOpinionSchema.safeParse(job.verdict) : null;
    const poss = parsed?.success ? ` [${possibilityOf(parsed.data)}]` : '';
    const mode = job.workMode ? `, ${job.workMode}` : '';
    lines.push(`- ${job.company}: ${job.title} (${job.location}${mode})${poss}`);
  }

  const byStatus = new Map<(typeof openApps)[number]['status'], number>();
  for (const app of openApps) {
    byStatus.set(app.status, (byStatus.get(app.status) ?? 0) + 1);
  }
  const counts = [...byStatus.entries()]
    .map(([status, count]) => `${applicationStatusLabels[status]}: ${count}`)
    .join(', ');
  lines.push(`Candidature aperte (${openApps.length})${counts ? `: ${counts}` : ''}.`);
  for (const app of openApps.slice(0, 6)) {
    lines.push(`- ${app.company}, ${app.title} (${applicationStatusLabels[app.status]})`);
  }

  // Both lists quote the owner's mail: closing Posta to the chat closes them here too.
  if (mailClosed) return capLines(lines, MAX_CONTEXT_SUMMARY_CHARS);

  lines.push(`Proposte posta aperte (${pendingProposals.length}):`);
  for (const prop of pendingProposals.slice(0, 5)) {
    const detail =
      prop.kind === 'interview'
        ? `colloquio ${prop.label ?? ''}`.trim()
        : `stato ${prop.status ? applicationStatusLabels[prop.status] : ''}`.trim();
    lines.push(`- #${prop.id} ${prop.company}, ${prop.title}: ${detail}`);
  }

  lines.push(`Mail con richiesta aperta (${openTodos.length}):`);
  for (const todo of openTodos.slice(0, 5)) {
    lines.push(`- #${todo.id} ${todo.sender}: ${todo.ask}`);
  }

  return capLines(lines, MAX_CONTEXT_SUMMARY_CHARS);
}

export const lavoroSpecialist = {
  description: 'Annunci, candidature, colloqui',
  prompt: LAVORO_SPECIALIST_PROMPT,
  context(deps: DiscoveredDeps & { db: Db }) {
    return buildLavoroSpecialistContext(deps.db, Date.now(), deps.isClosedToAssistant?.('mail'));
  },
};
