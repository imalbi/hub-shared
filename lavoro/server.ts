import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import {
  applyEventChange,
  backfillInterviewEvents,
  INTERVIEW_REF,
  interviewRef,
  syncInterviewEvent,
} from './interview-events.ts';
import {
  applicationHref,
  buildPrepareInterviewPrompt,
  interviewPackDedupeKey,
  maybeWriteInterviewPackNow,
  runInterviewPacks,
} from './interview-pack.ts';
import { createDbMemo } from './db-memo.ts';
import { createKeyedMemo } from './keyed-memo.ts';
import { parseHTML } from 'linkedom';
import { formatInboxOutcome } from '../../apps/server/src/core/inbox.ts';
import { createLiveHub } from '../../apps/server/src/core/live.ts';
import {
  defineModule,
  LlmUnavailableError,
  localDay,
  pinnedRequest,
  PQueue,
  TRPCError,
  z,
  type CalendarCapability,
  type LlmCapability,
  type MailThreadEntry,
} from '../../apps/server/src/core/module.ts';
import { and, desc, eq, gte, inArray, isNotNull, isNull, ne, sql } from '../../apps/server/src/core/module-db.ts';
import { createDiagnosticsRouter } from './diagnostics.ts';
import { createLavoroSearchSource } from './search-source.ts';
import {
  agentOrLoopbackProcedure,
  loopbackProcedure,
  ownerProcedure,
  router,
} from '../../apps/server/src/core/trpc.ts';
import type { Db } from '../../apps/server/src/db/index.ts';
import { LlmGateError } from '../../apps/server/src/core/llm-gate.ts';
import { blacklistFields, blacklistMatchTypes, matchRule } from './blacklist.ts';
import { extractExperience } from './format.ts';
import { extractSalary } from './salary.ts';
import { ruleView, selectPostings } from './select.ts';
import { untilCancelled } from './cancellation.ts';
import { readBando } from './bando.ts';
import type { PdfTextFailureReason } from '../../apps/server/src/core/pdf-text.ts';
import { applicationStatusLabels } from './application-status.ts';
import { effectiveApplicationStatus, isActive } from './applications.ts';
import { cleanHtml } from './clean-html.ts';
import { copy } from './copy.ts';
import {
  applyDescriptionUpdate,
  runCollection,
  type CollectionKind,
  type CollectionOptions,
  type CollectionStatus,
  type Progress,
} from './collect.ts';
import { defaultTerminal, profileSchema, type Profile } from './config.ts';
import { assertPublicTarget, fetchAndParsePosting } from './import-read.ts';
import { createIndeedSource } from './indeed.ts';
import { createInpaSource } from './inpa.ts';
import { createIrenSource } from './iren.ts';
import { createRssSource } from './rss.ts';
import { createAltamiraSource } from './altamira.ts';
import { createSmatSource } from './smat.ts';
import { createAtsSource } from './ats.ts';
import { createIprogrammatoriSource } from './iprogrammatori.ts';
import { createRandstadSource } from './randstad.ts';
import { createAdeccoSource } from './adecco.ts';
import { createGigroupSource } from './gigroup.ts';
import { createUmanaSource } from './umana.ts';
import { createSuccessFactorsSource } from './successfactors.ts';
import { createOracleSource } from './oracle.ts';
import { createAvatureSource } from './avature.ts';
import { createManpowerSource } from './manpower.ts';
import { createSynergieSource } from './synergie.ts';
import { createWorkdaySource } from './workday.ts';
import { createLinkedinSource } from './linkedin.ts';
import { createReteInformaticaSource } from './rete-informatica.ts';
import type { DryRunRow } from './ingest.ts';
import { comparisonKey, postingKey } from './key.ts';
import { postingUrl } from './posting-url.ts';
import { parseMarkdown } from './markdown.ts';
import { plain } from './key.ts';
import {
  classifyLlmFailure,
  fetchOpinion,
  isCloudDown,
  opinionFailure,
  opinionInput,
  PARERE_LIMIT_RETRY_MS,
  PARERE_RESERVE,
  PARERI_TOGETHER,
  possibilityOf,
  storedOpinionSchema,
  type Possibility,
  type StoredOpinion,
} from './opinion-prompt.ts';
import { pointsMissing, suggestWords, type WordSuggestion } from './near-miss.ts';
import { createScorer } from './score.ts';
import { mailAnswerSchema, type MailAnswer } from './mail-prompt.ts';
import { firstResponse } from './stats.ts';
import { openMailCheckedWhere, selectTodos, todoDeadlines } from './mail-todos.ts';
import { createLavoroBriefSource } from './brief-source.ts';
import {
  companyEvidence,
  interviewTimestamp,
  mailDiagnostics,
  proposeFollowUps,
  runMailCheck,
  saveThreadAddresses,
  windowStart,
  type MailCheckState,
} from './mail-check.ts';
import { sameCompanyApplications, type CompanyApplication } from './same-company.ts';
import { buildScoutInboxEntry } from './scout.ts';
import { RECORD_ROWS_MAX, searchApplications, searchPostings } from './records.ts';
import { sortJobs } from './sort.ts';
import { summarizeLavoro } from './widget-summary.ts';
import { tabOf } from './tabs.ts';
import { createWorkModeResolver } from './work-mode.ts';
import {
  askAnsweredOutcome,
  askDismissedOutcome,
  askMailDedupeKey,
  proposalAcceptedOutcome,
  proposalDedupeKey,
  proposalDismissedOutcome,
} from './inbox-proposals.ts';
import { runRecap } from './recap.ts';
import { lavoroSpecialist } from './specialist.ts';
import {
  applicationStatuses,
  applicationAddress,
  bandoTexts,
  blacklistRules,
  collections,
  jobApplied,
  jobArchive,
  jobDeleted,
  jobInterview,
  jobMailLink,
  mailChecked,
  mailProposals,
  jobs,
  nearMisses,
  opinions,
  purgedJobs,
  type ApplicationStatus,
  type ProposalUndoData,
} from './schema.ts';
import { MAX_SCRAPER_BYTES } from './bounded-fetch.ts';
import { defaultClock, type Clock, type Source } from './source.ts';

function postingAddresses(text: string | null) {
  return [
    ...new Set((text?.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? []).map((address) => address.toLowerCase())),
  ].filter((address) => z.email().safeParse(address).success);
}

export type NearMissView = {
  key: string;
  url: string;
  title: string;
  company: string;
  site: string;
  score: number;
  /** Points still needed at the time it was refused: the larger deficit of the two score gates. */
  missing: number;
  reasons: string[];
  lastSeen: number;
};
export type NearMissesState = { rows: NearMissView[]; words: WordSuggestion[] };

export type InterviewRow = {
  id: number;
  key: string;
  scheduledAt: number;
  label?: string;
};

export type ApplicationRow = {
  appliedAt: number;
  status: ApplicationStatus;
  closedAt: number | null;
  reason: string | null;
  notes: string | null;
  interviews?: InterviewRow[];
  /** The newest linked mail (received date, else link date) and the kind the mail check read in it, if it did. */
  lastMail?: { at: number; kind: MailAnswer['kind'] | null } | null;
};

export const importedRowSchema = z
  .object({
    company: z.string().min(1),
    role: z.string().min(1),
    channel: z.enum(['sito', 'linkedin', 'indeed', 'agenzia']),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    status: z.enum(['no_response', 'expired', 'rejected', 'colloquio']),
    closed: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    notes: z.string().optional(),
    url: z.string().min(1).optional(),
    job_id: z.string().optional(),
    interviews: z
      .array(
        z.object({
          date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          time: z
            .string()
            .regex(/^\d{2}:\d{2}$/)
            .optional(),
          type: z.string().min(1),
        }),
      )
      .optional(),
    remote: z.boolean().optional(),
    date_estimated: z.boolean().optional(),
  })
  .loose();

const searchInput = z.object({
  query: z.string().trim().min(1).max(100),
  limit: z.number().int().min(1).max(RECORD_ROWS_MAX).optional(),
});
const applicationSearchInput = z.object({
  query: z.string().trim().max(100).optional(),
  limit: z.number().int().min(1).max(RECORD_ROWS_MAX).optional(),
  status: z.array(z.enum(applicationStatuses)).min(1).optional(),
  order: z.enum(['newest', 'oldest']).optional(),
});

const PAGE_LIMIT_MAX = 50;
const facetSchema = z.array(z.string().max(200)).max(200);
/** Everything that decides which Ricerca rows show: the page URL plus the open Possibilità groups (see select.ts). */
const postingStateSchema = z.object({
  segment: z.enum(['review', 'archive', 'blacklisted', 'trash']),
  globe: z.boolean().default(false),
  rule: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  q: z.string().max(200).default(''),
  advanced: z
    .object({
      mode: z.enum(['all_words', 'exact_phrase', 'identical_field']),
      wholeWordsOnly: z.boolean().optional(),
      fields: z.object({
        title: z.string().max(200).optional(),
        company: z.string().max(200).optional(),
        description: z.string().max(200).optional(),
        location: z.string().max(200).optional(),
        notes: z.string().max(200).optional(),
      }),
    })
    .optional(),
  filters: z
    .object({
      firstSeen: z.enum(['today', '3d', '7d', '30d', 'always', 'custom']).optional(),
      customFrom: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
      customTo: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
      minScore: z.number().min(0).max(1000).optional(),
      workModes: z
        .array(z.enum(['remote', 'hybrid', 'onsite']))
        .max(3)
        .optional(),
      sources: facetSchema.optional(),
      categories: facetSchema.optional(),
      locations: facetSchema.optional(),
      companies: facetSchema.optional(),
    })
    .default({}),
  sort: z.enum(['opinion', 'score', 'newest', 'company', 'title']).default('opinion'),
});
const postingPageInput = postingStateSchema.extend({
  offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
  limit: z.number().int().min(1).max(PAGE_LIMIT_MAX).default(PAGE_LIMIT_MAX),
});
const postingKeyInput = z.object({ key: z.string().min(1).max(500) });
const previewRuleInput = z.object({
  field: z.enum(blacklistFields),
  matchType: z.enum(blacklistMatchTypes),
  value: z.string().trim().min(1).max(500),
});
const PREVIEW_ROWS = 6;

export type JobRow = {
  key: string;
  comparisonKey: string;
  title: string;
  company: string;
  location: string;
  site: string;
  url: string;
  applyUrl: string | null;
  score: number;
  total: number;
  reasons: string[];
  categories: string[];
  description: string | null;
  descriptionHtml: string | null;
  workMode: 'remote' | 'hybrid' | 'onsite' | null;
  isRemote: boolean;
  detailsMissing: boolean;
  hasCv: boolean;
  postedAt: number | null;
  firstSeen: number;
  importedAt: number | null;
  blacklistRule: number | null;
  archivedAt: number | null;
  deletedAt: number | null;
  application: ApplicationRow | null;
  companyApplications: CompanyApplication[];
  opinion: {
    verdict: StoredOpinion['verdict'];
    possibility: Possibility;
    codes: StoredOpinion['codes'];
    unverified: string[];
    outdated: boolean;
    fit?: string[];
    contro?: string[];
  } | null;
};

/** A row without the HTML body: the list never carries it, the detail query does. */
export type Posting = Omit<JobRow, 'descriptionHtml'>;
/** What the web reads: salary and experience are found on the server, so the HTML stays there. */
export type PostingRow = Posting & { salary: string | null; experience: string | null };
/** A row with its HTML body, as the detail panel and the edit dialog show it. */
export type DetailPosting = PostingRow & { descriptionHtml: string | null };

export type RuleRow = {
  id: number;
  enabled: boolean;
  field: (typeof blacklistFields)[number];
  matchType: (typeof blacklistMatchTypes)[number];
  value: string;
  note: string;
  createdAt: number;
};

export type LavoroState =
  | {
      status: 'ready';
      queries: number;
      sources: string[];
      descriptionSources: string[];
      /** The collection running now, with its progress. */
      collection: Progress | null;
      /** The last one that finished, a dry run included. */
      last: {
        kind: CollectionKind;
        finishedAt: number;
        status: CollectionStatus;
        newCount: number;
        excludedCount: number;
      } | null;
      /** What the last dry run would have listed (top 100); gone when a collection starts or the server restarts. */
      dryRun: DryRunRow[] | null;
      /** Stabile postings the last dry run dropped for what they require, by reason; the same lifetime as `dryRun`. */
      dryRunRequirements: Record<string, number> | null;
      pareri: PareriState | null;
      /** The IA mail check: null until the first run since the server started. */
      mailCheck: MailCheckState | null;
      /** True when the IA `llm` capability has at least one configured lane. */
      llmAvailable: boolean;
    }
  | { status: 'invalid-config'; issues: Array<{ path: string; message: string }> };

type PareriState = { running: boolean; done: number; remaining: number; reason: string | null; date: number };

function missingProfile(parere: Profile['parere']) {
  return !parere.profile.trim();
}

/**
 * `sources` is the registry of sources; tests pass fakes and a virtual clock. Discovery loads the default export, built
 * with the real clock and the real sources (Rete Informatica Lavoro and LinkedIn join it in 16e and 16f).
 */
/** Null for an old verdict without codes (unknown, not "no reasons") and for one that no longer parses, so neither blocks a purge. */
function codesToKeep(verdict: unknown) {
  const parsed = storedOpinionSchema.safeParse(verdict);
  if (!parsed.success || typeof verdict !== 'object' || verdict === null || !('codes' in verdict)) return null;
  return JSON.stringify(parsed.data.codes);
}

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Adds an interview; the first one moves a pending application to interviewing. Shared by the action and by a confirmed proposal. */
function scheduleInterview(tx: Tx, input: { key: string; scheduledAt: number; label: string }) {
  const job = tx.select().from(jobs).where(eq(jobs.key, input.key)).get();
  if (!job) {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'Job posting not found' });
  }
  const app = tx.select().from(jobApplied).where(eq(jobApplied.key, input.key)).get();
  if (!app) {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Posting has no application' });
  }
  const existing = tx
    .select({ id: jobInterview.id })
    .from(jobInterview)
    .where(and(eq(jobInterview.key, input.key), isNull(jobInterview.removedAt)))
    .all();

  if (existing.length === 0 && app.status === 'pending') {
    tx.update(jobApplied).set({ status: 'interviewing' }).where(eq(jobApplied.key, input.key)).run();
  }

  const inserted = tx
    .insert(jobInterview)
    .values({ key: input.key, scheduledAt: new Date(input.scheduledAt), label: input.label.trim() })
    .returning({ id: jobInterview.id })
    .get();

  return { id: inserted.id };
}

/** A row may already be there with its block expired, so the newest purge always wins. */
function recordPurged(tx: Tx, row: { key: string; url: string | null; codes: string | null }, now: number) {
  const values = { ...row, purgedAt: new Date(now) };
  tx.insert(purgedJobs).values(values).onConflictDoUpdate({ target: purgedJobs.key, set: values }).run();
}

const missingPaths =
  'Copia `skills/paths.example.json` in `skills/paths.local.json` e metti nel campo `folder` la cartella con i tuoi CV (.tex) e dove scrivere le candidature.';
const missingCandidaturaSkill = 'La skill `candidatura/SKILL.md` non esiste.';

export function postingId(key: string) {
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

const CLAUDE_DISALLOWED_TOOLS = [
  'mcp__hub__settings_save',
  'mcp__hub__settings_saveCore',
  'mcp__hub__settings_restore',
  'mcp__hub__lavoro_importSave',
  'mcp__hub__lavoro_edit',
  'mcp__hub__lavoro_setApplication',
  'mcp__hub__lavoro_deleteApplication',
  'mcp__hub__lavoro_importApplications',
  'mcp__hub__lavoro_setFlag',
  'mcp__hub__lavoro_purge',
  'mcp__hub__lavoro_addNearMiss',
  'mcp__hub__lavoro_raccogli',
  'mcp__hub__lavoro_prova',
  'mcp__hub__lavoro_annulla',
  'mcp__hub__lavoro_requestOpinion',
  'mcp__hub__lavoro_pareriMancanti',
  'mcp__hub__lavoro_rules_create',
  'mcp__hub__lavoro_rules_update',
  'mcp__hub__lavoro_rules_delete',
  'mcp__hub__lavoro_rules_setEnabled',
  'mcp__hub__lavoro_rules_include',
  'mcp__hub__lavoro_links_add',
  'mcp__hub__lavoro_links_remove',
  'mcp__hub__lavoro_addInterview',
  'mcp__hub__lavoro_updateInterview',
  'mcp__hub__lavoro_deleteInterview',
  'mcp__hub__notes_add',
  'mcp__hub__notes_edit',
  'mcp__hub__notes_remove',
  'mcp__hub__notes_restore',
  'mcp__hub__agents_create',
  'mcp__hub__agents_revoke',
  'mcp__hub__devices_revoke',
  'mcp__hub__pairing_createCode',
  'mcp__hub__pairing_redeem',
  'mcp__hub__confirmations_confirm',
  'mcp__hub__confirmations_deny',
  'mcp__hub__backup_run',
  'mcp__hub__layout_save',
  'mcp__hub__layout_reset',
  'mcp__hub__theme_save',
  'mcp__hub__theme_rename',
  'mcp__hub__theme_delete',
  'mcp__hub__system_monitor_toggle',
  'mcp__hub__system_toggleWorkspace',
  'mcp__hub__system_lock',
  'mcp__hub__system_suspend',
  'mcp__hub__system_reboot',
  'mcp__hub__system_powerOff',
] as const;

export function candidaturaClientArgs(
  client: 'claude' | 'codex',
  prompt: string,
  hubMcpUrl: string,
  mcpConfigFile?: string,
): string[] {
  if (client === 'claude') {
    return [
      'claude',
      '--permission-mode',
      'default',
      '--strict-mcp-config',
      '--mcp-config',
      mcpConfigFile ?? JSON.stringify({ mcpServers: { hub: { type: 'http', url: hubMcpUrl } } }),
      '--disallowedTools',
      CLAUDE_DISALLOWED_TOOLS.join(','),
      '--',
      prompt,
    ];
  }
  return [
    'codex',
    '--sandbox',
    'workspace-write',
    '--ask-for-approval',
    'on-request',
    '-c',
    `mcp_servers={hub={url=${JSON.stringify(hubMcpUrl)}}}`,
    '--',
    prompt,
  ];
}

function assertHttpUrl(raw: string, field: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new TRPCError({ code: 'BAD_REQUEST', message: `${field} must be a valid URL` });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new TRPCError({ code: 'BAD_REQUEST', message: `${field} must use http or https` });
  }
  return trimmed;
}

function forbidAgent(ctx: { client: { kind: string }; agentRequest?: boolean }) {
  if (ctx.client.kind === 'agent' || ctx.agentRequest) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'An agent cannot perform this action' });
  }
}

async function candidaturaPrompt(client: 'claude' | 'codex', key: string, skillsDir: string) {
  const id = postingId(key);
  if (client === 'claude') return `/candidatura ${id}`;
  const skillFile = resolve(skillsDir, 'candidatura', 'SKILL.md');
  const skill = await stat(skillFile).catch(() => undefined);
  if (!skill?.isFile()) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: missingCandidaturaSkill });
  return `Leggi e segui le istruzioni nel file SKILL ${JSON.stringify(skillFile)}. Usa l'annuncio con id ${JSON.stringify(id)}.`;
}

/** The CV folder the `candidatura` skill reads from `skills/paths.local.json` (a leading `~` is the home). */
async function candidaturaFolder(skillsDir: string): Promise<string> {
  const refuse = (message: string) => new TRPCError({ code: 'PRECONDITION_FAILED', message });
  const text = await readFile(join(skillsDir, 'paths.local.json'), 'utf8').catch(() => null);
  const parsed = text === null ? undefined : z.object({ folder: z.string().min(1) }).safeParse(safeJson(text));
  if (!parsed?.success) throw refuse(missingPaths);
  const folder = parsed.data.folder.replace(/^~(?=\/|$)/, homedir());
  const found = await stat(folder).catch(() => null);
  if (!found?.isDirectory()) throw refuse('La cartella indicata in `skills/paths.local.json` non esiste.');
  return folder;
}

async function cvDirectory(root: string, directory: string): Promise<string | null> {
  try {
    const dir = await realpath(join(root, directory));
    const rel = relative(root, dir);
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
    if (!(await stat(dir)).isDirectory()) return null;
    for (const name of await readdir(dir)) {
      if (!name.toLowerCase().endsWith('.pdf')) continue;
      const file = await realpath(join(dir, name)).catch(() => null);
      if (!file) continue;
      const relFile = relative(root, file);
      if (!relFile || relFile === '..' || relFile.startsWith(`..${sep}`) || isAbsolute(relFile)) continue;
      if ((await stat(file)).isFile()) return dir;
    }
  } catch {
    return null;
  }
  return null;
}

async function cvDirectories(skillsDir: string): Promise<Set<string>> {
  const directories = new Set<string>();
  try {
    const root = await realpath(join(await candidaturaFolder(skillsDir), 'candidature'));
    for (const name of await readdir(root)) {
      if (await cvDirectory(root, name)) directories.add(name);
    }
  } catch {
    return directories;
  }
  return directories;
}

async function noteFile(skillsDir: string, kind: 'colloquio' | 'lacune', directory = '') {
  try {
    const root = await realpath(join(await candidaturaFolder(skillsDir), 'candidature'));
    const dir = await realpath(join(root, directory));
    const rel = relative(root, dir);
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
    const pattern = new RegExp(`^${kind}-(\\d{4}-\\d{2}-\\d{2})(?:-(\\d+))?\\.md$`);
    const names = (await readdir(dir)).filter((name) => pattern.test(name));
    names.sort((a, b) => {
      const left = pattern.exec(a);
      const right = pattern.exec(b);
      return (right?.[1] ?? '').localeCompare(left?.[1] ?? '') || Number(right?.[2] ?? 1) - Number(left?.[2] ?? 1);
    });
    for (const file of names) {
      const path = await realpath(join(dir, file)).catch(() => null);
      if (!path) continue;
      const relativeFile = relative(root, path);
      if (!relativeFile || relativeFile === '..' || relativeFile.startsWith(`..${sep}`) || isAbsolute(relativeFile))
        continue;
      if (!(await stat(path)).isFile()) continue;
      const date = pattern.exec(file)?.[1];
      if (date) return { file, date, blocks: parseMarkdown(await readFile(path, 'utf8')), path };
    }
  } catch {
    return null;
  }
  return null;
}

function noteDirectory(company: string, title: string) {
  const slug = (value: string) => plain(value).replaceAll(' ', '-');
  return `${slug(company)}_${slug(title)}`;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export const MAIL_EVENT_DEBOUNCE_MS = 5_000;
export const FAILED_RETRY_DELAY_MS = 60 * 60_000;

export function createLavoroModule({
  sources = [],
  mailEventDebounceMs = MAIL_EVENT_DEBOUNCE_MS,
  failedRetryDelayMs = FAILED_RETRY_DELAY_MS,
  clock = defaultClock,
  recapNow = () => clock.now(),
  profile,
  lookup,
  fetch: customFetch,
  llm: customLlm,
  skillsDir = fileURLToPath(new URL('./skills/', import.meta.url)),
}: {
  sources?: readonly Source[];
  mailEventDebounceMs?: number;
  failedRetryDelayMs?: number;
  clock?: Clock;
  /** E2E override for the recap's notion of now (quiet hours); defaults to the clock. */
  recapNow?: () => number;
  profile?: Profile;
  lookup?: (hostname: string) => Promise<string[]> | string[];
  fetch?: typeof fetch;
  /** Test and e2e override for the `llm` capability; defaults to lazy `capabilities.get('llm')`. */
  llm?: () => LlmCapability | undefined;
  /** Where `paths.local.json` lives; tests point it at a temporary folder. */
  skillsDir?: string;
} = {}) {
  return defineModule({
    name: 'lavoro',
    benefit: 'la ricerca di annunci, le candidature e i colloqui',
    personalData: { label: 'Lavoro', holds: 'Annunci, candidature, colloqui e il tuo profilo' },
    tools: ['pdftotext'],
    optional: {
      calendar: 'Ogni colloquio diventa un evento del calendario e le modifiche del calendario tornano al colloquio',
      mail: 'Collega le email dei recruiter alle candidature e propone aggiornamenti automatici',
      llm: 'Pareri e controllo posta',
    },
    // Discovery skips a module whose config fails and says nothing useful, so the slice is accepted as-is here and
    // parsed strictly inside `create`: a bad profile leaves the module loaded and `state` names the offending keys.
    config: z.unknown(),
    // Impostazioni draws its form and checks a save with the strict profile; loading stays tolerant, as above.
    settingsSchema: profileSchema,
    specialist: lavoroSpecialist,
    migrations: fileURLToPath(new URL('./drizzle', import.meta.url)),
    create({
      config,
      db,
      run,
      fetch,
      log,
      capabilities,
      trackJob,
      seedSchedule,
      inbox,
      briefHours,
      onCapability,
      desktopNotify,
      invokeAction,
    }) {
      const mail = capabilities.get('mail');
      // Built-in `ia` registers `llm` after discovered modules are created, so always look it up lazily.
      const getLlm = customLlm ?? (() => capabilities.get('llm'));
      function activeLlm(): LlmCapability | undefined {
        const cap = getLlm();
        if (!cap) return undefined;
        const lanes = cap.lanes();
        return lanes.local || lanes.cloud ? cap : undefined; // guard-private: allow Property access, not a LAN hostname
      }
      let opinionDay = localDay(new Date(clock.now()));
      let opinionUsed = 0;
      function opinionsUsedToday() {
        const today = localDay(new Date(clock.now()));
        if (today !== opinionDay) {
          opinionDay = today;
          opinionUsed = 0;
        }
        const startOfDay = new Date(clock.now());
        startOfDay.setHours(0, 0, 0, 0);
        const persisted =
          db
            .select({ count: sql<number>`count(*)` })
            .from(opinions)
            .where(gte(opinions.createdAt, startOfDay))
            .get()?.count ?? 0;
        return Math.max(opinionUsed, persisted);
      }
      // The built-in calendar registers after the discovered modules are created, so it is looked up on first use
      // (any procedure, or the next tick) rather than here.
      let calendar: CalendarCapability | undefined;
      let unsubscribeCalendar: (() => void) | undefined;
      function attachCalendar() {
        if (calendar) return;
        calendar = capabilities.get('calendar');
        if (!calendar) return;
        unsubscribeCalendar = calendar.onLinkedChange('lavoro:interview:', (change) => {
          applyEventChange(db, change, clock.now());
          if (!change.removed) {
            const id = Number(change.ref.slice(INTERVIEW_REF.length));
            if (Number.isInteger(id) && id > 0) {
              maybeWriteInterviewPackNow({ db, inbox, interviewId: id, now: clock.now() });
            }
          }
        });
        backfillInterviewEvents(db, calendar, clock.now());
      }
      const calendarTimer = setTimeout(attachCalendar, 0);
      calendarTimer.unref();
      // The calendar event follows the interview; the interview follows the event (its listener writes only here).
      function syncInterview(id: number) {
        const row = db.select().from(jobInterview).where(eq(jobInterview.id, id)).get();
        if (row && !row.removedAt) {
          syncInterviewEvent(db, calendar, row);
          maybeWriteInterviewPackNow({ db, inbox, interviewId: id, now: clock.now() });
        }
      }
      // An application that goes away takes its interviews, and their events, with it.
      function unlinkInterviews(keys: string[]) {
        const rows = db.select({ id: jobInterview.id }).from(jobInterview).where(inArray(jobInterview.key, keys)).all();
        for (const row of rows) calendar?.removeLinked(interviewRef(row.id));
      }
      function extractionRecord(id: string) {
        const job = db.select().from(jobs).where(eq(jobs.key, id)).get();
        if (!job || db.select().from(jobDeleted).where(eq(jobDeleted.key, id)).get()) return null;
        return {
          source: 'lavoro-postings',
          id,
          title: `${job.title} · ${job.company}`.slice(0, 200),
          snapshot: {
            job,
            application: db.select().from(jobApplied).where(eq(jobApplied.key, id)).get() ?? null,
            interviews: db
              .select()
              .from(jobInterview)
              .where(and(eq(jobInterview.key, id), isNull(jobInterview.removedAt)))
              .orderBy(jobInterview.id)
              .all(),
          },
        };
      }
      capabilities.register('extractionJobs', {
        read: extractionRecord,
        linked(account, messageIds) {
          if (!messageIds.length) return [];
          const links = db
            .select()
            .from(jobMailLink)
            .where(and(eq(jobMailLink.account, account), inArray(jobMailLink.messageId, [...messageIds])))
            .all();
          return [...new Set(links.map((link) => link.key))].flatMap((key) => {
            const record = extractionRecord(key);
            return record ? [record] : [];
          });
        },
      });
      capabilities.register(
        'brief:lavoro',
        createLavoroBriefSource(() => db.select().from(mailChecked).where(openMailCheckedWhere(null)).all()),
      );
      const parsedProfile = profile ? { success: true as const, data: profile } : profileSchema.safeParse(config);
      const registry = new Map(sources.map((source) => [source.name, source]));
      const cleaner = parseHTML('<!doctype html><html><body></body></html>').document;
      const effectiveFetch = customFetch ?? fetch;
      let active: { controller: AbortController; progress: Progress | null; done: Promise<void> } | undefined;
      let descriptionTurn = Promise.resolve();
      let descriptionNext = 0;
      let dryRun: DryRunRow[] | null = null;
      let dryRunRequirements: Record<string, number> | null = null;
      let pareri: PareriState | null = null;
      let pareriWork: { controller: AbortController; done: Promise<void> } | undefined;
      const manualOpinions = new Map<string, { controller: AbortController; done: Promise<void> }>();
      let mailState: MailCheckState | null = null;
      let mailWork: { controller: AbortController; done: Promise<void> } | undefined;
      let mailEventTimer: NodeJS.Timeout | undefined;
      let mailPendingRecheck = false;
      let failedRetryTimer: NodeJS.Timeout | undefined;
      let closing = false;
      let unsubscribeMail: (() => void) | undefined;

      function clearFailedRetry() {
        clearTimeout(failedRetryTimer);
        failedRetryTimer = undefined;
      }

      async function readState(): Promise<LavoroState> {
        // Paths and zod's messages name the query by index and the key; they never carry the values written.
        if (!parsedProfile.success)
          return {
            status: 'invalid-config',
            issues: parsedProfile.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
          };
        const last = db.select().from(collections).orderBy(desc(collections.id)).limit(1).get();
        return {
          status: 'ready',
          queries: parsedProfile.data.search.queries.length,
          sources: parsedProfile.data.search.sites,
          descriptionSources: sources.filter((source) => source.describe).map((source) => source.name),
          collection: active?.progress ?? null,
          last: last
            ? {
                kind: last.kind,
                finishedAt: last.finishedAt.getTime(),
                status: last.status,
                newCount: last.newCount,
                excludedCount: last.excludedCount,
              }
            : null,
          dryRun,
          dryRunRequirements,
          pareri,
          mailCheck: mailState,
          llmAvailable: Boolean(activeLlm()),
        };
      }
      const live = createLiveHub(readState, null);

      const inputMemo = createKeyedMemo<ReturnType<typeof computeInput>>();
      const listMemo = createDbMemo<ReturnType<typeof readList>>(db.$client);

      function inputFor(job: typeof jobs.$inferSelect, bando: typeof bandoTexts.$inferSelect | null | undefined) {
        const profile = ready();
        const fields = [
          profile.parere,
          job.title,
          job.company,
          job.location,
          job.workMode,
          job.description,
          job.descriptionHtml,
          job.reasons.join('\n'),
          bando?.text,
        ];
        return inputMemo(job.key, fields, () => computeInput(job, bando, profile));
      }

      function computeInput(
        job: typeof jobs.$inferSelect,
        bando: typeof bandoTexts.$inferSelect | null | undefined,
        profile: ReturnType<typeof ready>,
      ) {
        const input = opinionInput(profile.parere.profile, {
          title: job.title,
          company: job.company,
          location: job.location,
          workMode: job.workMode,
          description:
            job.description ?? (job.descriptionHtml ? parseHTML(job.descriptionHtml).document.body.textContent : null),
          reasons: job.reasons,
          ...(bando?.text ? { bando: bando.text } : {}),
        });
        const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
        return { profile: profile.parere, input, hash };
      }

      function opinionFor(key: string) {
        const job = db.select().from(jobs).where(eq(jobs.key, key)).get();
        if (!job) throw new TRPCError({ code: 'NOT_FOUND', message: 'Offerta non trovata' });
        const bando = db.select().from(bandoTexts).where(eq(bandoTexts.key, key)).get();
        const saved = db.select().from(opinions).where(eq(opinions.key, key)).get();
        return { ...inputFor(job, bando), saved };
      }

      function withPossibility(opinion: StoredOpinion) {
        return { ...opinion, possibility: possibilityOf(opinion) };
      }

      function showOpinion(saved: typeof opinions.$inferSelect, hash: string) {
        return {
          model: saved.model || null,
          verdict: withPossibility(storedOpinionSchema.parse(saved.verdict)),
          createdAt: saved.createdAt.getTime(),
          outdated: saved.inputHash !== hash,
        };
      }

      /** Every action refuses unless the profile parsed. */
      function ready() {
        attachCalendar();
        if (!parsedProfile.success) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'invalid-config' });
        return parsedProfile.data;
      }

      // Pareri run together, the calls for tenders are still read from the public site one at a time.
      const bandoReads = new PQueue({ concurrency: 1 });

      async function judge(
        key: string,
        cap: number,
        signal: AbortSignal,
        options?: { reserve?: number; lane?: 'cloud' | 'cloud-first' },
      ) {
        const llm = activeLlm();
        if (!llm) throw new LlmUnavailableError('cloud-first');
        if (opinionsUsedToday() >= cap) throw new LlmGateError('cap');
        let current = opinionFor(key);
        const job = db.select().from(jobs).where(eq(jobs.key, key)).get();
        const cached = db.select().from(bandoTexts).where(eq(bandoTexts.key, key)).get();
        if (job?.site === 'inpa' && !cached) {
          let unreadableReason: PdfTextFailureReason | undefined;
          const text = await untilCancelled(signal, () =>
            bandoReads.add(
              () =>
                readBando(job.url, effectiveFetch, run, {
                  signal,
                  onUnreadable: (reason) => {
                    unreadableReason = reason;
                  },
                }),
              { signal },
            ),
          );
          signal.throwIfAborted();
          if (text) {
            db.insert(bandoTexts)
              .values({ key, text, fetchedAt: new Date(clock.now()) })
              .onConflictDoNothing()
              .run();
            current = opinionFor(key);
          } else {
            log.warn(unreadableReason ? { reason: unreadableReason } : {}, 'Bando text unavailable');
          }
        }
        if (opinionsUsedToday() >= cap) throw new LlmGateError('cap');
        opinionUsed = opinionsUsedToday() + 1;
        let fetched;
        try {
          fetched = await untilCancelled(signal, () =>
            fetchOpinion(llm, current.input, {
              signal,
              reserve: options?.reserve,
              lane: options?.lane,
              now: new Date(clock.now()),
            }),
          );
        } catch (error) {
          opinionUsed = Math.max(0, opinionUsed - 1);
          throw error;
        }
        signal.throwIfAborted();
        const saved = {
          key,
          verdict: fetched.opinion,
          model: fetched.model,
          inputHash: current.hash,
          createdAt: new Date(clock.now()),
        };
        db.insert(opinions).values(saved).onConflictDoUpdate({ target: opinions.key, set: saved }).run();
        return showOpinion(saved, current.hash);
      }

      function startPareri(options?: { skipIfEmpty?: boolean }) {
        if (pareriWork) return false;
        const profile = ready().parere;
        const { jobs: rows, rules } = list();
        const candidates = rows
          .filter((row) => tabOf(row, undefined, rules) === 'review')
          .map((row) => ({ row, opinion: opinionFor(row.key) }))
          .filter(({ opinion }) => !opinion.saved || opinion.saved.inputHash !== opinion.hash)
          .toSorted(
            (a, b) => Number(Boolean(a.opinion.saved)) - Number(Boolean(b.opinion.saved)) || b.row.total - a.row.total,
          );
        if (options?.skipIfEmpty && candidates.length === 0) return false;
        pareri = { running: true, done: 0, remaining: candidates.length, reason: null, date: clock.now() };
        const entry = { controller: new AbortController(), done: Promise.resolve() };
        const job = trackJob('lavoro.pareri', { onCancel: () => entry.controller.abort() });
        let failed = false;
        job.log(`Pareri avviati: ${candidates.length} annunci`);
        pareriWork = entry;
        async function work() {
          if (!pareri) return;
          if (!activeLlm()) {
            pareri.reason = 'IA non impostata';
            return;
          }
          if (missingProfile(profile)) {
            pareri.reason = 'profilo mancante';
            return;
          }
          const batchCap = Math.max(0, profile.dailyCap - profile.manualReserve);
          const { signal } = entry.controller;
          // One alone until the cloud answers: a cloud that is down costs one call, not a batch of them.
          const queue = new PQueue({ concurrency: 1 });
          async function judgeInBatch(current: PareriState, key: string) {
            let lane: 'cloud' | 'cloud-first' = activeLlm()?.lanes().cloud ? 'cloud' : 'cloud-first';
            let retried = false;
            while (!signal.aborted && !current.reason) {
              if (opinionsUsedToday() >= batchCap) {
                current.reason = 'limite giornaliero';
                return;
              }
              try {
                await judge(key, batchCap, signal, { reserve: PARERE_RESERVE, lane });
                queue.concurrency = lane === 'cloud' ? PARERI_TOGETHER : 1;
                current.done++;
                job.log(`Pareri completati: ${current.done}`);
                current.remaining--;
                void live.notify();
                return;
              } catch (error) {
                if (signal.aborted) return;
                job.log(`[parere] ${opinionFailure(error)}`, 'stderr');
                const plan = classifyLlmFailure(error);
                if (lane === 'cloud' && isCloudDown(error) && activeLlm()?.lanes().local) {
                  // The local model takes over, one at a time.
                  queue.concurrency = 1;
                  lane = 'cloud-first';
                  continue;
                }
                if (plan.retry === 'skip') {
                  failed = true;
                  log.warn({ reason: opinionFailure(error) }, 'Parere failed');
                  current.remaining--;
                  void live.notify();
                  return;
                }
                if (plan.retry === 'stop' || retried) {
                  current.reason = plan.reason;
                  return;
                }
                retried = true;
                if (plan.retry === 'after-delay') await clock.sleep(PARERE_LIMIT_RETRY_MS, signal);
              }
            }
          }
          const batch = pareri;
          await Promise.all(candidates.map(({ row }) => queue.add(() => judgeInBatch(batch, row.key))));
        }
        entry.done = work()
          .catch(() => {
            failed = true;
            job.log('Esecuzione pareri interrotta da un errore', 'stderr');
            log.error('Pareri run failed');
          })
          .finally(() => {
            if (pareri?.reason) {
              failed = true;
              job.log(`Pareri interrotti: ${pareri.reason}`, 'stderr');
            }
            if (pareri) {
              pareri.running = false;
              job.log(`Pareri conclusi: ${pareri.done} completati, ${pareri.remaining} rimanenti`);
            }
            job.finish(entry.controller.signal.aborted ? 'cancelled' : failed ? 'failed' : 'completed');
            pareriWork = undefined;
            void live.notify();
          });
        void live.notify();
        return true;
      }

      /** Shared between calls until a write or a new local day: callers must not change the rows. */
      function list(forAgent = false, cvDirs: ReadonlySet<string> = new Set()) {
        ready();
        const key = JSON.stringify([forAgent, [...cvDirs].toSorted(), localDay(new Date(clock.now()))]);
        return listMemo(key, () => readList(forAgent, cvDirs));
      }

      function readList(forAgent: boolean, cvDirs: ReadonlySet<string>): { jobs: JobRow[]; rules: RuleRow[] } {
        const joined = db
          .select({ job: jobs, saved: opinions, bando: bandoTexts })
          .from(jobs)
          .leftJoin(opinions, eq(opinions.key, jobs.key))
          .leftJoin(bandoTexts, eq(bandoTexts.key, jobs.key))
          .all();
        const allJobs = joined.map(({ job }) => job);
        const opinionsByKey = new Map(
          joined.map(({ job, saved, bando }) => {
            const parsed = saved ? storedOpinionSchema.safeParse(saved.verdict) : undefined;
            // An unreadable verdict shows as none: one bad row must not break the whole list.
            if (!saved || !parsed?.success) return [job.key, null] as const;
            const verdict = parsed.data;
            return [
              job.key,
              {
                verdict: verdict.verdict,
                possibility: possibilityOf(verdict),
                codes: verdict.codes,
                unverified: verdict.unverified,
                outdated: saved.inputHash !== inputFor(job, bando).hash,
                fit: verdict.fit,
                contro: verdict.contro,
              },
            ] as const;
          }),
        );
        const allArchives = new Map(
          db
            .select()
            .from(jobArchive)
            .all()
            .map((r) => [r.key, r.at.getTime()]),
        );
        const allDeleteds = new Map(
          db
            .select()
            .from(jobDeleted)
            .all()
            .map((r) => [r.key, r.at.getTime()]),
        );
        const allInterviewsList = db.select().from(jobInterview).where(isNull(jobInterview.removedAt)).all();
        const interviewsByKey = new Map<string, InterviewRow[]>();
        for (const i of allInterviewsList) {
          const item: InterviewRow = {
            id: i.id,
            key: i.key,
            scheduledAt: i.scheduledAt.getTime(),
            // Interview labels can carry meeting URLs/passcodes from mail: hide them from cloud-model MCP agents.
            ...(forAgent ? {} : { label: i.label }),
          };
          const list = interviewsByKey.get(i.key);
          if (list) list.push(item);
          else interviewsByKey.set(i.key, [item]);
        }

        const mailReasonsByKey = new Map<string, Set<string>>();
        if (forAgent) {
          for (const proposal of db
            .select({ key: mailProposals.key, why: mailProposals.why })
            .from(mailProposals)
            .where(and(eq(mailProposals.kind, 'status'), eq(mailProposals.resolution, 'accepted')))
            .all()) {
            const set = mailReasonsByKey.get(proposal.key) ?? new Set<string>();
            set.add(proposal.why.slice(0, 300));
            mailReasonsByKey.set(proposal.key, set);
          }
        }

        // One read for every card: the newest linked mail per application, never a request per card.
        const lastMails = new Map<string, NonNullable<ApplicationRow['lastMail']>>();
        for (const link of db
          .select({
            key: jobMailLink.key,
            receivedAt: mailChecked.receivedAt,
            linkedAt: jobMailLink.linkedAt,
            answer: mailChecked.answer,
          })
          .from(jobMailLink)
          .leftJoin(
            mailChecked,
            and(eq(mailChecked.account, jobMailLink.account), eq(mailChecked.messageId, jobMailLink.messageId)),
          )
          .all()) {
          const at = (link.receivedAt ?? link.linkedAt).getTime();
          if (at <= (lastMails.get(link.key)?.at ?? -1)) continue;
          const answer = mailAnswerSchema.safeParse(link.answer);
          lastMails.set(link.key, { at, kind: answer.success ? answer.data.kind : null });
        }

        const allApplications = new Map(
          db
            .select()
            .from(jobApplied)
            .all()
            .map((r) => {
              const mailDerived = forAgent && r.reason !== null && mailReasonsByKey.get(r.key)?.has(r.reason);
              return [
                r.key,
                {
                  appliedAt: r.appliedAt.getTime(),
                  status: r.status,
                  closedAt: r.closedAt ? r.closedAt.getTime() : null,
                  reason: mailDerived ? null : r.reason,
                  notes: r.notes,
                  interviews: (interviewsByKey.get(r.key) ?? []).toSorted((a, b) => a.scheduledAt - b.scheduledAt),
                  lastMail: lastMails.get(r.key) ?? null,
                },
              ];
            }),
        );

        const companyApplications = sameCompanyApplications(
          allJobs,
          [...allApplications].map(([key, application]) => ({ key, ...application })),
          clock.now(),
        );
        const mappedJobs: JobRow[] = allJobs.map((j) => ({
          ...j,
          hasCv: cvDirs.has(noteDirectory(j.company, j.title)),
          postedAt: j.postedAt ? j.postedAt.getTime() : null,
          firstSeen: j.firstSeen.getTime(),
          importedAt: j.importedAt ? j.importedAt.getTime() : null,
          archivedAt: allArchives.get(j.key) ?? null,
          deletedAt: allDeleteds.get(j.key) ?? null,
          application: allApplications.get(j.key) ?? null,
          companyApplications: companyApplications.get(j.key) ?? [],
          opinion: opinionsByKey.get(j.key) ?? null,
        }));
        const allRules = db
          .select()
          .from(blacklistRules)
          .all()
          .map((r) => ({
            id: r.id,
            enabled: r.enabled,
            field: r.field,
            matchType: r.matchType,
            value: r.value,
            note: r.note,
            createdAt: r.createdAt.getTime(),
          }));
        return { jobs: mappedJobs, rules: allRules };
      }

      const postingTextLimit = 20_000;

      /** What an agent reads of one posting: the row, the text cut, the full opinion, linked mail by subject and date. */
      const postingDateFormat = new Intl.DateTimeFormat('it-IT', { dateStyle: 'long' });
      async function posting(identifier: string, forAgent = false) {
        const { jobs: rows, rules } = list(forAgent, await cvDirectories(skillsDir));
        const row = rows.find((candidate) => candidate.key === identifier || postingId(candidate.key) === identifier);
        if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: 'Offerta non trovata' });
        const key = row.key;
        const { description, descriptionHtml, ...fields } = row;
        const text =
          description ?? (descriptionHtml ? parseHTML(descriptionHtml).document.body.textContent : null) ?? '';
        const current = opinionFor(key);
        const parsed = current.saved ? storedOpinionSchema.safeParse(current.saved.verdict) : undefined;
        // Plan 73 approved exception: linked mail subject and date remain visible to agents (never mail body or sender),
        // whereas mail-derived rejection `reason` and interview `label` are stripped when `forAgent` is true.
        const mail = db
          .select({ subject: mailChecked.subject, receivedAt: mailChecked.receivedAt, linkedAt: jobMailLink.linkedAt })
          .from(jobMailLink)
          .leftJoin(
            mailChecked,
            and(eq(mailChecked.account, jobMailLink.account), eq(mailChecked.messageId, jobMailLink.messageId)),
          )
          .where(eq(jobMailLink.key, key))
          .all()
          .map((link) => ({ subject: link.subject, date: postingDateFormat.format(link.receivedAt ?? link.linkedAt) }));
        // Only agents read this tool: status and dates go out as the owner reads them, never as enum or epoch.
        const application = fields.application && {
          ...fields.application,
          status: applicationStatusLabels[effectiveApplicationStatus(fields.application, clock.now())],
        };
        return {
          ...fields,
          application,
          segment: tabOf(row, undefined, rules),
          description: text.slice(0, postingTextLimit),
          descriptionCut: text.length > postingTextLimit,
          opinion:
            current.saved && parsed?.success
              ? { ...withPossibility(parsed.data), outdated: current.saved.inputHash !== current.hash }
              : null,
          mail,
        };
      }

      function shortlistPage(input: { segment: 'review' | 'applied'; limit: number; offset: number }) {
        const { jobs: rows, rules } = list();
        const tab = input.segment === 'applied' ? 'applications' : 'review';
        // sortJobs is stable: seed exact opinion/score/date ties with a unique key order for page boundaries.
        const sorted = sortJobs(
          rows
            .filter((row) => tabOf(row, undefined, rules) === tab)
            .toSorted((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
          'opinion',
        );
        const items = sorted.slice(input.offset, input.offset + input.limit).map((row) => ({
          key: row.key,
          title: row.title,
          company: row.company,
          place: row.location,
          score: row.total,
          verdict: row.opinion?.verdict ?? null,
          possibility: row.opinion?.possibility ?? null,
        }));
        const end = input.offset + items.length;
        return { items, total: sorted.length, nextOffset: end < sorted.length ? end : null };
      }

      function toPostingRow(row: JobRow): PostingRow {
        const { descriptionHtml, ...rest } = row;
        const body = descriptionHtml ?? row.description;
        return { ...rest, salary: extractSalary(body), experience: extractExperience(body) };
      }

      /** Rows in key order first: sortJobs is stable, so exact ties keep one order across page boundaries. */
      function selectState(state: z.output<typeof postingStateSchema>, forAgent: boolean, cvDirs: ReadonlySet<string>) {
        const { jobs: rows, rules } = list(forAgent, cvDirs);
        const keyed = rows.toSorted((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
        return { rules, selection: selectPostings(keyed, rules, state, clock.now()), rows: keyed };
      }

      function postingPage(input: z.output<typeof postingPageInput>, forAgent: boolean, cvDirs: ReadonlySet<string>) {
        const { offset, limit, ...state } = input;
        const { selection } = selectState(state, forAgent, cvDirs);
        const items = selection.sorted.slice(offset, offset + limit).map(toPostingRow);
        const end = offset + items.length;
        return {
          rows: items,
          total: selection.sorted.length,
          nextOffset: end < selection.sorted.length ? end : null,
          filterCounts: selection.filterCounts,
          groupTotals: selection.groups
            ? Object.fromEntries(selection.groups.map((group) => [group.id, group.jobs.length]))
            : null,
        };
      }

      function postingCounts(forAgent: boolean, cvDirs: ReadonlySet<string>) {
        const state = postingStateSchema.parse({ segment: 'review' });
        const { rules, selection, rows } = selectState(state, forAgent, cvDirs);
        return {
          segments: selection.segmentCounts,
          pareriMissing: selection.pareriMissing,
          total: rows.length,
          rules,
        };
      }

      /** Per-rule match counts and the distinct values the rule form suggests, over every row. */
      function rulesInfo() {
        const { jobs: rows, rules } = list();
        const distinct = (pick: (row: JobRow) => string) =>
          [...new Set(rows.map(pick).filter(Boolean))].toSorted((a, b) => a.localeCompare(b));
        return {
          matches: Object.fromEntries(
            rules.map((rule) => [rule.id, rows.filter((row) => matchRule(rule, ruleView(row))).length]),
          ),
          suggestions: {
            company: distinct((row) => row.company),
            site: distinct((row) => row.site),
            location: distinct((row) => row.location),
          },
        };
      }

      function previewRule(input: z.output<typeof previewRuleInput>) {
        const rule = { id: 0, enabled: true, ...input };
        const matched = list().jobs.filter((job) => matchRule(rule, ruleView(job)));
        return {
          count: matched.length,
          rows: matched.slice(0, PREVIEW_ROWS).map(({ key, title, company }) => ({ key, title, company })),
        };
      }

      function start(kind: CollectionKind, options?: CollectionOptions) {
        const validProfile = ready();
        if (active) throw new TRPCError({ code: 'CONFLICT', message: 'collection-running' });
        if (kind === 'raccolta') clearFailedRetry();
        const isRetry = options?.onlyKeys !== undefined;
        const entry: { controller: AbortController; progress: Progress | null; done: Promise<void> } = {
          controller: new AbortController(),
          progress: null,
          done: Promise.resolve(),
        };
        const job = trackJob(kind === 'prova' ? 'lavoro.prova' : 'lavoro.raccogli', {
          onCancel: () => entry.controller.abort(),
        });
        if (isRetry) job.log('Ripresa delle ricerche non riuscite');
        let status: 'completed' | 'failed' | 'cancelled' = 'failed';
        active = entry;
        dryRun = null;
        dryRunRequirements = null;
        const deps = { db, profile: validProfile, sources: registry, clock, fetch, log, desktopNotify };
        let lastProgressLog = -Infinity;
        let lastProgressPhase = '';
        const failures = new Set<string>();
        let notesForwarded = 0;
        entry.done = runCollection(
          deps,
          kind,
          entry.controller.signal,
          (progress) => {
            const phase =
              progress.activeSearches > 0
                ? 'active'
                : progress.searchesDone === progress.searchesTotal
                  ? 'done'
                  : 'queued';
            if (clock.now() - lastProgressLog >= 1000 || (phase !== 'queued' && phase !== lastProgressPhase)) {
              job.log(
                `${progress.searchesDone}/${progress.searchesTotal} ricerche; ${progress.activeSearches} attive, ${progress.queuedSearches} in coda, ${progress.waitingSites} siti in attesa; trovati ${progress.newCount} nuovi, ${progress.excludedCount} esclusi`,
              );
              lastProgressLog = clock.now();
              lastProgressPhase = phase;
            }
            for (const failure of progress.failures ?? []) {
              if (!failures.has(failure)) job.log(failure, 'stderr');
              failures.add(failure);
            }
            // Notes are appended once per finished search, so forward only the new tail.
            const notes = progress.notes ?? [];
            for (let i = notesForwarded; i < notes.length; i++) job.log(notes[i]);
            notesForwarded = notes.length;
            entry.progress = progress;
            void live.notify();
          },
          options,
        )
          .then((outcome) => {
            status =
              outcome.status === 'done' || outcome.status === 'partial'
                ? 'completed'
                : outcome.status === 'cancelled'
                  ? 'cancelled'
                  : 'failed';
            if (outcome.status === 'partial') job.log('Raccolta parziale: alcune fonti non sono riuscite', 'stderr');
            if (!outcome.diagnosticsComplete) job.log('Evidenza diagnostica incompleta', 'stderr');
            const progress = entry.progress;
            if (progress)
              job.log(`Raccolta conclusa: trovati ${progress.newCount} nuovi, ${progress.excludedCount} esclusi`);
            if (kind === 'prova') {
              dryRun = outcome.dryRun;
              dryRunRequirements = outcome.requirements;
            }
            if (kind === 'raccolta' && validProfile.parere.auto && ['done', 'partial'].includes(outcome.status))
              startPareri();
            if (
              kind === 'raccolta' &&
              !isRetry &&
              !closing &&
              outcome.status !== 'cancelled' &&
              outcome.failedKeys.length > 0
            ) {
              const retryKeys = new Set(outcome.failedKeys);
              clearFailedRetry();
              failedRetryTimer = setTimeout(() => {
                failedRetryTimer = undefined;
                if (closing || active) return;
                try {
                  start('raccolta', { onlyKeys: retryKeys });
                } catch {
                  log.error('Lavoro failed-search retry could not start');
                }
              }, failedRetryDelayMs);
              failedRetryTimer.unref();
            }
          })
          // No payload: an error from a source or a driver can carry a URL or a row.
          .catch(() => {
            job.log('Raccolta interrotta da un errore', 'stderr');
            log.error('Lavoro collection crashed');
          })
          .finally(() => {
            job.finish(entry.controller.signal.aborted ? 'cancelled' : status);
            active = undefined;
            void live.notify();
          });
        void live.notify();
      }

      const mailConfig = parsedProfile.success ? parsedProfile.data.mailCheck : null;

      /** One mail check at a time; the work reads only mail no earlier run read, so calling it often is cheap. */
      /** Only owner-started runs become core Jobs: automatic ones would flood the 100-row Job history. */
      function startMailCheck({ retryId, manual = false }: { retryId?: number; manual?: boolean } = {}) {
        if (closing || !mail || !mailConfig || mailConfig.accounts.length === 0 || mailWork) return false;
        const entry = { controller: new AbortController(), done: Promise.resolve() };
        mailWork = entry;
        const job = manual
          ? trackJob('lavoro.mailCheck.run', {
              onCancel: () => {
                clearTimeout(mailEventTimer);
                mailEventTimer = undefined;
                entry.controller.abort();
              },
            })
          : undefined;
        let failed = false;
        mailState = { running: true, done: 0, remaining: 0, reason: null, date: clock.now(), unread: null };
        entry.done = runMailCheck(
          { db, mail, llm: activeLlm(), log, now: clock.now, config: mailConfig, retryId },
          entry.controller.signal,
          (progress) => {
            if (mailState) Object.assign(mailState, progress);
            job?.log(`${progress.done} analizzate, ${progress.remaining} in attesa`);
            void live.notify();
          },
        )
          .then((outcome) => {
            if (mailState) {
              mailState.reason = outcome.reason;
              mailState.unread = outcome.unread;
            }
            failed = Boolean(outcome.reason);
            job?.log(
              `${outcome.valid} valide, ${outcome.invalid} non valide, ${outcome.unread ?? '?'} non lette`,
              failed ? 'stderr' : 'stdout',
            );
          })
          // No payload: an error here can carry a subject or an address.
          .catch(() => {
            failed = !entry.controller.signal.aborted;
            if (failed) log.error('Mail check failed');
          })
          .finally(() => {
            job?.finish(entry.controller.signal.aborted ? 'cancelled' : failed ? 'failed' : 'completed');
            if (mailState) mailState.running = false;
            if (entry.controller.signal.aborted) mailPendingRecheck = false;
            mailWork = undefined;
            if (mailPendingRecheck && !closing && !entry.controller.signal.aborted) {
              mailPendingRecheck = false;
              scheduleMailCheck();
            }
            void live.notify();
          });
        void live.notify();
        return true;
      }
      function scheduleMailCheck() {
        clearTimeout(mailEventTimer);
        mailEventTimer = setTimeout(() => {
          mailEventTimer = undefined;
          if (mailWork) mailPendingRecheck = true;
          else startMailCheck();
        }, mailEventDebounceMs);
        mailEventTimer.unref();
      }
      if (parsedProfile.success) {
        seedSchedule('lavoro.raccogli', { kind: 'daily', time: '03:00' });
        seedSchedule('lavoro.recap', { kind: 'every', minutes: 60 });
        seedSchedule('lavoro.interviewPack', { kind: 'daily', time: '18:00' });
      }
      const unsubscribeCapability = onCapability?.('local-llm', () => {
        if (!closing && !pareriWork && parsedProfile.success && parsedProfile.data.parere.auto && activeLlm()) {
          startPareri({ skipIfEmpty: true });
        }
      });
      if (mail && mailConfig?.auto && mailConfig.accounts.length > 0) {
        unsubscribeMail = mail.onNewMail((event) => {
          if (!closing && mailConfig.accounts.includes(event.account)) scheduleMailCheck();
        });
        seedSchedule('lavoro.mailCheck.run', { kind: 'every', minutes: 30 });
      }

      // `xdg-open` waits for the file manager when it has to start one, past `run`'s timeout: a transient user unit
      // (as `runOpenCandidatura` does) answers when the launch starts.
      const openDetached = (target: string) =>
        run('systemd-run', ['--user', '--collect', '--quiet', 'xdg-open', target]);

      async function runOpenCvFolder(company: string, title: string) {
        let dir: string | null = null;
        try {
          const root = await realpath(join(await candidaturaFolder(skillsDir), 'candidature'));
          dir = await cvDirectory(root, noteDirectory(company, title));
        } catch {
          dir = null;
        }
        if (!dir) throw new TRPCError({ code: 'NOT_FOUND', message: 'Cartella CV non trovata' });
        try {
          const { code } = await openDetached(dir);
          if (code !== 0) throw new Error('Open failed');
        } catch {
          throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Impossibile aprire la cartella CV' });
        }
      }

      async function runOpenPreparation(company: string, title: string) {
        const note = await noteFile(skillsDir, 'colloquio', noteDirectory(company, title));
        if (!note) throw new TRPCError({ code: 'NOT_FOUND' });
        const { code } = await openDetached(note.path);
        if (code !== 0) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR' });
      }

      async function runOpenCandidatura(client: 'claude' | 'codex', key: string, useMcpConfigFile: boolean) {
        const folder = await candidaturaFolder(skillsDir);
        const terminal = parsedProfile.success ? parsedProfile.data.candidatura.terminal : defaultTerminal;
        const mcpConfigFile =
          useMcpConfigFile && parsedProfile.success ? parsedProfile.data.candidatura.mcpConfigFile : undefined;
        const prompt = await candidaturaPrompt(client, key, skillsDir);
        const port = Number(process.env.HUB_PORT ?? 4180);
        const hubMcpUrl = `http://127.0.0.1:${Number.isFinite(port) && port > 0 ? port : 4180}/mcp`;
        // systemd-run starts the terminal as a transient user unit and returns at once: `run` waits for its child
        // and kills it after the timeout, which a terminal that stays open would hit. The user manager has the
        // Wayland environment (checked with `systemctl --user show-environment`), like Hub's own unit.
        const { code } = await run('systemd-run', [
          '--user',
          '--collect',
          '--quiet',
          `--working-directory=${folder}`,
          ...terminal.map((part) => part.replaceAll('{folder}', folder)),
          ...candidaturaClientArgs(client, prompt, hubMcpUrl, mcpConfigFile),
        ]);
        if (code !== 0) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Terminale non avviato' });
      }

      return {
        search: createLavoroSearchSource(db),
        router: router({
          collectionDiagnostics: createDiagnosticsRouter(db, clock.now),
          preparation: agentOrLoopbackProcedure.input(z.object({ key: z.string() })).query(async ({ input }) => {
            const job = db.select().from(jobs).where(eq(jobs.key, input.key)).get();
            if (!job) return null;
            const note = await noteFile(skillsDir, 'colloquio', noteDirectory(job.company, job.title));
            return note && { file: note.file, date: note.date, blocks: note.blocks };
          }),
          candidaturaPrompt: loopbackProcedure.input(z.object({ key: z.string() })).query(async ({ ctx, input }) => {
            if (!db.select({ key: jobs.key }).from(jobs).where(eq(jobs.key, input.key)).get())
              throw new TRPCError({ code: 'NOT_FOUND', message: 'Offerta non trovata' });
            return candidaturaPrompt(ctx.config.mcp.client, input.key, skillsDir);
          }),
          gaps: agentOrLoopbackProcedure.query(async () => {
            const note = await noteFile(skillsDir, 'lacune');
            return note && { file: note.file, date: note.date, blocks: note.blocks };
          }),
          openCvFolder: loopbackProcedure
            .meta({
              label: 'Apri cartella CV',
              desktopLauncher: true,
              description: 'Open the posting CV folder in the PC file manager.',
            })
            .input(z.object({ key: z.string().min(1) }))
            .mutation(async ({ input }) => {
              const job = db
                .select({ company: jobs.company, title: jobs.title })
                .from(jobs)
                .where(eq(jobs.key, input.key))
                .get();
              if (!job) throw new TRPCError({ code: 'NOT_FOUND', message: 'Cartella CV non trovata' });
              if (invokeAction) {
                await invokeAction('lavoro.desktop.openCvFolder', { company: job.company, title: job.title });
                return;
              }
              await runOpenCvFolder(job.company, job.title);
            }),
          openPreparation: loopbackProcedure
            .meta({
              label: 'Apri preparazione',
              desktopLauncher: true,
              description: 'Open the latest interview preparation file on the PC',
            })
            .input(z.object({ key: z.string() }))
            .mutation(async ({ input }) => {
              const job = db
                .select({ company: jobs.company, title: jobs.title })
                .from(jobs)
                .where(eq(jobs.key, input.key))
                .get();
              if (!job) throw new TRPCError({ code: 'NOT_FOUND' });
              if (invokeAction) {
                await invokeAction('lavoro.desktop.openPreparation', { company: job.company, title: job.title });
                return;
              }
              await runOpenPreparation(job.company, job.title);
            }),
          opinion: loopbackProcedure.input(z.object({ key: z.string() })).query(({ input }) => {
            const { saved, hash } = opinionFor(input.key);
            return saved ? showOpinion(saved, hash) : null;
          }),
          openCandidatura: loopbackProcedure
            .meta({
              label: 'Prepara candidatura',
              desktopLauncher: true,
              description:
                'Open a terminal on the PC with the selected agent following the candidatura skill on a posting.',
            })
            .input(z.object({ key: z.string() }))
            .mutation(async ({ ctx, input }) => {
              const job = db
                .select({ key: jobs.key, company: jobs.company, title: jobs.title })
                .from(jobs)
                .where(eq(jobs.key, input.key))
                .get();
              if (!job) throw new TRPCError({ code: 'NOT_FOUND', message: 'Offerta non trovata' });
              if (invokeAction) {
                await invokeAction('lavoro.desktop.openCandidatura', {
                  key: job.key,
                  company: job.company,
                  title: job.title,
                });
                return;
              }
              await runOpenCandidatura(ctx.config.mcp.client, job.key, false);
            }),
          desktop: router({
            // Keep label/description/pageOnly unset: registry/MCP omit unlabelled procedures while checkRemotePolicy blocks pageOnly.
            openCvFolder: loopbackProcedure
              .meta({ runsOn: 'capability:desktop' })
              .input(z.object({ company: z.string(), title: z.string() }))
              .mutation(({ input }) => runOpenCvFolder(input.company, input.title)),
            openPreparation: loopbackProcedure
              .meta({ runsOn: 'capability:desktop' })
              .input(z.object({ company: z.string(), title: z.string() }))
              .mutation(({ input }) => runOpenPreparation(input.company, input.title)),
            openCandidatura: loopbackProcedure
              .meta({ runsOn: 'capability:desktop' })
              .input(z.object({ key: z.string().min(1), company: z.string(), title: z.string() }))
              // node-link.ts maps forwarded owner calls to synthetic deviceId 0; local and LAN-paired calls never have it.
              .mutation(({ ctx, input }) =>
                runOpenCandidatura(
                  ctx.config.mcp.client,
                  input.key,
                  ctx.client.kind === 'device' && ctx.client.deviceId === 0,
                ),
              ),
          }),
          requestOpinion: loopbackProcedure
            .meta({ label: 'Richiedi parere', description: 'Request an opinion on a job posting.' })
            .input(z.object({ key: z.string(), redo: z.boolean().default(false) }))
            .mutation(async ({ input }) => {
              const current = opinionFor(input.key);
              if (current.saved && !input.redo) return showOpinion(current.saved, current.hash);
              if (!activeLlm())
                throw new TRPCError({
                  code: 'PRECONDITION_FAILED',
                  message: 'IA non impostata',
                });
              if (missingProfile(current.profile))
                throw new TRPCError({
                  code: 'PRECONDITION_FAILED',
                  message: 'Inserisci il profilo nelle impostazioni',
                });
              if (closing || manualOpinions.has(input.key))
                throw new TRPCError({ code: 'CONFLICT', message: 'Parere già in corso' });
              const entry = { controller: new AbortController(), done: Promise.resolve() };
              manualOpinions.set(input.key, entry);
              const tracked = trackJob('lavoro.requestOpinion', { onCancel: () => entry.controller.abort() });
              let status: 'completed' | 'failed' = 'failed';
              try {
                const runOnce = () =>
                  judge(input.key, current.profile.dailyCap, entry.controller.signal, { reserve: PARERE_RESERVE });
                const work = runOnce().catch(async (error: unknown) => {
                  if (entry.controller.signal.aborted) throw error;
                  if (classifyLlmFailure(error).retry === 'immediate') return runOnce();
                  throw error;
                });
                entry.done = work.then(
                  () => undefined,
                  () => undefined,
                );
                const result = await work;
                status = 'completed';
                return result;
              } catch (error) {
                if (entry.controller.signal.aborted)
                  throw new TRPCError({ code: 'CLIENT_CLOSED_REQUEST', message: 'Parere annullato' });
                log.warn({ reason: opinionFailure(error) }, 'Parere failed');
                if (error instanceof LlmUnavailableError)
                  throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'IA non impostata' });
                const plan = classifyLlmFailure(error);
                let message = 'Servizio non disponibile';
                if (plan.reason === 'quota IA esaurita') message = 'Quota IA esaurita';
                else if (plan.reason === 'limite giornaliero') message = 'Limite giornaliero raggiunto';
                else if (plan.reason === 'IA non raggiungibile') message = 'IA non raggiungibile';
                throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message });
              } finally {
                tracked.finish(entry.controller.signal.aborted ? 'cancelled' : status);
                manualOpinions.delete(input.key);
              }
            }),
          pareriMancanti: loopbackProcedure
            .meta({ label: 'Pareri mancanti', description: 'Request missing job opinions in the background.' })
            .mutation(() => ({ started: startPareri() })),
          state: agentOrLoopbackProcedure.query(readState),
          onState: agentOrLoopbackProcedure.subscription(({ signal }) => live.subscribe(signal)),
          list: agentOrLoopbackProcedure.query(async ({ ctx }) =>
            list(ctx.client.kind === 'agent', await cvDirectories(skillsDir)),
          ),
          // The Ricerca page reads these instead of `list`: one page of rows, the counts, and the HTML only on demand.
          page: agentOrLoopbackProcedure
            .input(postingPageInput)
            .query(async ({ ctx, input }) =>
              postingPage(input, ctx.client.kind === 'agent', await cvDirectories(skillsDir)),
            ),
          counts: agentOrLoopbackProcedure.query(async ({ ctx }) =>
            postingCounts(ctx.client.kind === 'agent', await cvDirectories(skillsDir)),
          ),
          pageKeys: agentOrLoopbackProcedure.input(postingStateSchema).query(async ({ ctx, input }) => {
            const { selection } = selectState(input, ctx.client.kind === 'agent', await cvDirectories(skillsDir));
            return { keys: selection.sorted.map((row) => row.key) };
          }),
          detail: agentOrLoopbackProcedure.input(postingKeyInput).query(async ({ ctx, input }) => {
            const { jobs: rows } = list(ctx.client.kind === 'agent', await cvDirectories(skillsDir));
            const row = rows.find((candidate) => candidate.key === input.key);
            if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: 'Offerta non trovata' });
            return { description: row.description, descriptionHtml: row.descriptionHtml, job: toPostingRow(row) };
          }),
          previewRule: agentOrLoopbackProcedure.input(previewRuleInput).query(({ input }) => previewRule(input)),
          applications: agentOrLoopbackProcedure.query(async ({ ctx }) => ({
            jobs: list(ctx.client.kind === 'agent', await cvDirectories(skillsDir))
              .jobs.filter((row) => row.application !== null)
              .map(toPostingRow),
          })),
          statsRows: agentOrLoopbackProcedure.query(() => ({
            rows: list().jobs.map((row) => ({
              key: row.key,
              site: row.site,
              application: row.application,
              opinion: row.opinion ? { possibility: row.opinion.possibility } : null,
            })),
          })),
          rulesInfo: agentOrLoopbackProcedure.query(() => rulesInfo()),
          summary: agentOrLoopbackProcedure.query(() => {
            const { jobs: rows, rules } = list();
            const last = db
              .select({ finishedAt: collections.finishedAt })
              .from(collections)
              .where(eq(collections.kind, 'raccolta'))
              .orderBy(desc(collections.id))
              .limit(1)
              .get();
            return summarizeLavoro(rows, rules, clock.now(), last?.finishedAt.getTime() ?? null);
          }),
          nearMisses: agentOrLoopbackProcedure.query((): NearMissesState => {
            const profile = ready();
            const stored = db.select().from(nearMisses).orderBy(desc(nearMisses.lastSeen), nearMisses.key).all();
            return {
              rows: stored.map((row) => ({
                key: row.key,
                url: row.url,
                title: row.title,
                company: row.company,
                site: row.site,
                score: row.score,
                missing: pointsMissing(row),
                reasons: row.reasons,
                lastSeen: row.lastSeen.getTime(),
              })),
              words: suggestWords(stored, profile),
            };
          }),
          addNearMiss: agentOrLoopbackProcedure
            .meta({
              label: 'Aggiungi alla lista',
              description:
                'Move a near-miss posting into the list of postings to review, with its stored score and text. No fetch.',
            })
            .input(z.object({ key: z.string().min(1) }))
            .mutation(({ input }) => {
              const profile = ready();
              return db.transaction((tx) => {
                const miss = tx.select().from(nearMisses).where(eq(nearMisses.key, input.key)).get();
                if (!miss) throw new TRPCError({ code: 'NOT_FOUND', message: 'Annuncio non trovato' });
                const taken = tx.select({ key: jobs.key }).from(jobs).where(eq(jobs.url, miss.url)).get();
                const description = miss.description ?? undefined;
                const posting = {
                  title: miss.title,
                  company: miss.company,
                  location: miss.location,
                  site: miss.site,
                  description,
                };
                const scorer = createScorer(profile);
                const workMode = scorer.score(posting).workMode;
                if (!taken && !tx.select({ key: jobs.key }).from(jobs).where(eq(jobs.key, miss.key)).get())
                  tx.insert(jobs)
                    .values({
                      key: miss.key,
                      comparisonKey: comparisonKey(miss.company, miss.title, miss.location),
                      title: miss.title,
                      company: miss.company,
                      location: miss.location,
                      site: miss.site,
                      url: miss.url,
                      applyUrl: null,
                      score: miss.score,
                      total: miss.total,
                      reasons: ['aggiunta a mano', ...miss.reasons],
                      categories: scorer.categories(posting),
                      description: miss.description,
                      descriptionHtml: null,
                      workMode,
                      isRemote: workMode === 'remote',
                      detailsMissing: false,
                      postedAt: null,
                      firstSeen: new Date(clock.now()),
                      // The same mark as an import: the owner put it in the list, the collection did not.
                      importedAt: new Date(clock.now()),
                      blacklistRule: null,
                    })
                    .run();
                tx.delete(nearMisses).where(eq(nearMisses.key, miss.key)).run();
                return { success: true, key: miss.key };
              });
            }),
          dismissNearMiss: agentOrLoopbackProcedure
            .input(z.object({ key: z.string().min(1) }))
            .mutation(({ ctx, input }) => {
              forbidAgent(ctx);
              return db.transaction((tx) => {
                const miss = tx
                  .select({ key: nearMisses.key, url: nearMisses.url })
                  .from(nearMisses)
                  .where(eq(nearMisses.key, input.key))
                  .get();
                if (!miss) throw new TRPCError({ code: 'NOT_FOUND', message: 'Annuncio non trovato' });
                tx.delete(nearMisses).where(eq(nearMisses.key, miss.key)).run();
                recordPurged(tx, { ...miss, codes: null }, clock.now());
                return { success: true, key: miss.key };
              });
            }),
          dismissAllNearMisses: agentOrLoopbackProcedure.mutation(({ ctx }) => {
            forbidAgent(ctx);
            return db.transaction((tx) => {
              const misses = tx.select({ key: nearMisses.key, url: nearMisses.url }).from(nearMisses).all();
              for (const miss of misses) recordPurged(tx, { ...miss, codes: null }, clock.now());
              tx.delete(nearMisses).run();
              return { success: true, count: misses.length };
            });
          }),
          shortlist: agentOrLoopbackProcedure
            .meta({
              label: 'Elenco breve',
              description:
                'Up to 20 postings of one segment (review or applied), best Possibilità first, then Interesse: key, title, company, place, score (Interesse), verdict, possibility.',
            })
            .input(
              z.object({ segment: z.enum(['review', 'applied']), limit: z.number().int().min(1).max(20).default(20) }),
            )
            .query(({ input }) => shortlistPage({ ...input, offset: 0 }).items),
          shortlistPage: agentOrLoopbackProcedure
            .meta({
              label: 'Elenco paginato',
              description:
                'Page of review or applied postings in shortlist order (Possibilità, Interesse, newest first, key for ties). Returns items, total and nextOffset (null at end). Follow nextOffset to read all pages; offsets refer to the current dataset, which may change between calls.',
            })
            .input(
              z.object({
                segment: z.enum(['review', 'applied']),
                limit: z.number().int().min(1).max(20).default(20),
                offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
              }),
            )
            .query(({ input }) => shortlistPage(input)),
          // Plan 210: what ran overnight. Core Jobs only hold owner-started runs, so this reads the module's own rows.
          activity: agentOrLoopbackProcedure
            .meta({
              label: 'Attività recente',
              description:
                'What Lavoro did since a time (default: yesterday 20:00 local): the collections finished (kind, status, new postings, failed searches, at most 10, newest first) and the Pareri written, grouped by model with the count of each Possibilità. Use this to answer whether the search ran overnight or whether Pareri were written.',
              assistantRead: true,
            })
            .input(z.object({ since: z.number().int().positive().optional() }).default({}))
            .query(({ input }) => {
              ready();
              const evening = new Date(clock.now());
              evening.setDate(evening.getDate() - 1);
              evening.setHours(20, 0, 0, 0);
              const since = input.since ?? evening.getTime();
              const ran = db
                .select()
                .from(collections)
                .where(gte(collections.finishedAt, new Date(since)))
                .orderBy(desc(collections.finishedAt))
                .limit(10)
                .all()
                .map((row) => ({
                  kind: row.kind,
                  status: row.status,
                  finishedAt: row.finishedAt.getTime(),
                  newCount: row.newCount,
                  failedSearches: row.failedSearches,
                }));
              const byModel = new Map<string, { model: string; count: number; verdicts: Record<string, number> }>();
              for (const row of db
                .select()
                .from(opinions)
                .where(gte(opinions.createdAt, new Date(since)))
                .all()) {
                const group = byModel.get(row.model) ?? { model: row.model, count: 0, verdicts: {} };
                group.count += 1;
                // An unreadable verdict still counts as written, just not under a Possibilità.
                const parsed = storedOpinionSchema.safeParse(row.verdict);
                if (parsed.success) {
                  const possibility = possibilityOf(parsed.data);
                  group.verdicts[possibility] = (group.verdicts[possibility] ?? 0) + 1;
                }
                byModel.set(row.model, group);
              }
              return { since, collections: ran, opinions: [...byModel.values()] };
            }),
          // The palette's records (step 64), at the level of `list`: never open to a paired phone. Postings without an
          // application, and the applications, are two groups. Step 195: `meta` also offers them to the assistant (and
          // MCP agents, with the agent redaction `list` applies); rows are compact, no descriptions, 3 by default.
          searchRecords: router({
            postings: agentOrLoopbackProcedure
              .meta({
                label: 'Cerca annunci',
                description:
                  'Find job postings (not yet applied to) by words of the title or company. Returns total and up to limit rows (default 3, max 10) with key, title, company, location, tab, score and possibility. Use this to answer questions about postings or companies.',
                assistantRead: true,
              })
              .input(searchInput)
              .query(({ ctx, input }) => {
                const { jobs: rows, rules } = list(ctx.client.kind === 'agent');
                return searchPostings(rows, rules, input.query, input.limit);
              }),
            applications: agentOrLoopbackProcedure
              .meta({
                label: 'Cerca candidature',
                description:
                  'Find job applications, optionally by words of the title or company (omit query for all), optionally filtered by status (pending = waiting for a reply, interviewing, offer, rejected, withdrawn, expired = no reply for weeks) and ordered newest or oldest first. Returns total and up to limit rows (default 3, max 10) with key, title, company, applied date and status (already formatted in Italian: In attesa, Colloqui, Offerta, Rifiutata, Ritirata, Scaduta; use it verbatim in answers). Use this to answer whether an application exists, how many there are, which are waiting for a reply, or what state they are in.',
                assistantRead: true,
              })
              .input(applicationSearchInput)
              .query(({ ctx, input }) => {
                return searchApplications(
                  list(ctx.client.kind === 'agent').jobs,
                  input.query ?? '',
                  clock.now(),
                  input.limit,
                  { ...(input.status ? { status: input.status } : {}), ...(input.order ? { order: input.order } : {}) },
                );
              }),
            // One posting for a post-it's link (step 71): the fields a caption needs and its tab, not the whole list.
            get: agentOrLoopbackProcedure.input(z.object({ key: z.string().min(1) })).query(({ ctx, input }) => {
              const { jobs: rows, rules } = list(ctx.client.kind === 'agent');
              const job = rows.find((row) => row.key === input.key);
              if (!job) return null;
              return {
                title: job.title,
                company: job.company,
                location: job.location,
                tab: tabOf(job, undefined, rules),
              };
            }),
          }),
          posting: agentOrLoopbackProcedure
            .meta({
              label: 'Leggi annuncio',
              description:
                'One posting in full by key or opaque id: its fields, the description as text (cut at 20000 characters), the opinion, the application and the subjects and dates of linked mail.',
            })
            .input(z.object({ key: z.string().min(1) }))
            .query(({ ctx, input }) => posting(input.key, ctx.client.kind === 'agent')),
          setFlag: agentOrLoopbackProcedure
            .meta({
              label: 'Imposta stato offerta',
              assistant: false,
              description: 'Set or clear a status flag (archived, deleted, applied) for job postings.',
            })
            .input(
              z.object({
                keys: z.array(z.string().min(1)).min(1).max(500),
                flag: z.enum(['archived', 'deleted', 'applied']),
                value: z.boolean(),
                // Only removing an application asks for it (see below); `meta.danger` cannot depend on the input.
                confirmed: z.literal(true).optional(),
              }),
            )
            .mutation(({ input, ctx }) => {
              if (input.flag === 'applied' && !input.value) {
                // Removing an application is `deleteApplication`'s hold; an agent goes through that one's queue.
                if (ctx.client.kind === 'agent')
                  throw new TRPCError({ code: 'FORBIDDEN', message: 'An agent cannot confirm this action' });
                if (!input.confirmed)
                  throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Hold to confirm this action' });
              }
              ready();
              const uniqueKeys = Array.from(new Set(input.keys));
              const now = clock.now();

              return db.transaction((tx) => {
                const knownRows = tx.select({ key: jobs.key }).from(jobs).where(inArray(jobs.key, uniqueKeys)).all();
                const validKeys = knownRows.map((r) => r.key);
                if (validKeys.length === 0) return { changed: 0 };

                let changed = 0;
                if (input.flag === 'archived') {
                  const existing = new Set(
                    tx
                      .select({ key: jobArchive.key })
                      .from(jobArchive)
                      .where(inArray(jobArchive.key, validKeys))
                      .all()
                      .map((r) => r.key),
                  );
                  if (input.value) {
                    const toInsert = validKeys.filter((k) => !existing.has(k));
                    for (const k of toInsert) {
                      tx.insert(jobArchive)
                        .values({ key: k, at: new Date(now) })
                        .run();
                    }
                    changed = toInsert.length;
                  } else {
                    const toDelete = validKeys.filter((k) => existing.has(k));
                    if (toDelete.length > 0) {
                      tx.delete(jobArchive).where(inArray(jobArchive.key, toDelete)).run();
                    }
                    changed = toDelete.length;
                  }
                } else if (input.flag === 'deleted') {
                  const existing = new Set(
                    tx
                      .select({ key: jobDeleted.key })
                      .from(jobDeleted)
                      .where(inArray(jobDeleted.key, validKeys))
                      .all()
                      .map((r) => r.key),
                  );
                  if (input.value) {
                    const toInsert = validKeys.filter((k) => !existing.has(k));
                    for (const k of toInsert) {
                      tx.insert(jobDeleted)
                        .values({ key: k, at: new Date(now) })
                        .run();
                    }
                    changed = toInsert.length;
                  } else {
                    const toDelete = validKeys.filter((k) => existing.has(k));
                    if (toDelete.length > 0) {
                      tx.delete(jobDeleted).where(inArray(jobDeleted.key, toDelete)).run();
                    }
                    changed = toDelete.length;
                  }
                } else if (input.flag === 'applied') {
                  const existing = new Set(
                    tx
                      .select({ key: jobApplied.key })
                      .from(jobApplied)
                      .where(inArray(jobApplied.key, validKeys))
                      .all()
                      .map((r) => r.key),
                  );
                  if (input.value) {
                    const toInsert = validKeys.filter((k) => !existing.has(k));
                    for (const k of toInsert) {
                      tx.insert(jobApplied)
                        .values({ key: k, appliedAt: new Date(now), status: 'pending' })
                        .run();
                      const job = tx.select().from(jobs).where(eq(jobs.key, k)).get();
                      for (const address of postingAddresses(job?.description ?? null))
                        tx.insert(applicationAddress)
                          .values({ key: k, address, origin: 'sent', addedAt: new Date(now) })
                          .onConflictDoNothing()
                          .run();
                    }
                    changed = toInsert.length;
                  } else {
                    const toDelete = validKeys.filter((k) => existing.has(k));
                    if (toDelete.length > 0) {
                      unlinkInterviews(toDelete);
                      tx.delete(applicationAddress).where(inArray(applicationAddress.key, toDelete)).run();
                      tx.delete(jobInterview).where(inArray(jobInterview.key, toDelete)).run();
                      tx.delete(jobMailLink).where(inArray(jobMailLink.key, toDelete)).run();
                      tx.delete(jobApplied).where(inArray(jobApplied.key, toDelete)).run();
                    }
                    changed = toDelete.length;
                  }
                }
                return { changed };
              });
            }),
          purge: agentOrLoopbackProcedure
            .meta({
              label: 'Elimina definitivamente',
              assistant: false,
              description: 'Permanently remove deleted job postings and record them as purged.',
              danger: true,
            })
            .input(
              z.object({
                keys: z.array(z.string().min(1)).min(1).max(500),
                confirmed: z.literal(true),
              }),
            )
            .mutation(({ input }) => {
              ready();
              const uniqueKeys = Array.from(new Set(input.keys));
              const now = clock.now();

              return db.transaction((tx) => {
                const existingJobs = new Map(
                  tx
                    .select({ key: jobs.key, url: jobs.url })
                    .from(jobs)
                    .where(inArray(jobs.key, uniqueKeys))
                    .all()
                    .map((r) => [r.key, r.url]),
                );
                const inTrash = new Set(
                  tx
                    .select({ key: jobDeleted.key })
                    .from(jobDeleted)
                    .where(inArray(jobDeleted.key, uniqueKeys))
                    .all()
                    .map((r) => r.key),
                );
                const withApplication = new Set(
                  tx
                    .select({ key: jobApplied.key })
                    .from(jobApplied)
                    .where(inArray(jobApplied.key, uniqueKeys))
                    .all()
                    .map((r) => r.key),
                );

                for (const key of uniqueKeys) {
                  if (!existingJobs.has(key) || !inTrash.has(key) || withApplication.has(key)) {
                    throw new TRPCError({
                      code: 'PRECONDITION_FAILED',
                      message: 'Only postings in trash without an application can be purged',
                    });
                  }
                }

                const savedCodes = new Map(
                  tx
                    .select()
                    .from(opinions)
                    .where(inArray(opinions.key, uniqueKeys))
                    .all()
                    .map((row) => [row.key, codesToKeep(row.verdict)]),
                );
                tx.delete(jobDeleted).where(inArray(jobDeleted.key, uniqueKeys)).run();
                tx.delete(jobArchive).where(inArray(jobArchive.key, uniqueKeys)).run();
                tx.delete(jobs).where(inArray(jobs.key, uniqueKeys)).run();

                for (const key of uniqueKeys)
                  recordPurged(
                    tx,
                    { key, url: existingJobs.get(key) ?? null, codes: savedCodes.get(key) ?? null },
                    now,
                  );

                return { removed: uniqueKeys };
              });
            }),
          prova: agentOrLoopbackProcedure
            .meta({
              label: 'Prova raccolta',
              assistant: false,
              description:
                'Dry run of the job collection: the same searches, filters and scoring, but nothing is saved or sent. The postings it would list appear in the Lavoro state.',
            })
            .mutation(() => {
              start('prova');
              return { started: true };
            }),
          raccogli: agentOrLoopbackProcedure
            .meta({
              label: 'Raccogli offerte',
              description:
                'Start collecting job postings in the background. Returns at once; progress is in the Lavoro state and one desktop notification summarises the new postings.',
              schedulable: true,
            })
            .mutation(() => {
              start('raccolta');
              return { started: true };
            }),
          recap: ownerProcedure
            .meta({
              label: 'Recap posta',
              description:
                'Post new job mail proposals, unanswered mail questions and, once a day, the best new postings to the Lavoro inbox thread outside quiet hours.',
              schedulable: true,
            })
            .mutation(() => {
              const current = ready();
              const now = recapNow();
              const result = runRecap({ db, inbox, briefHours, now, todoDays: current.mailCheck.todoDays });
              if (result.skipped === 'quiet' || !current.parere.scout) return result;
              const { jobs: rows, rules } = list();
              const scoutEntry = buildScoutInboxEntry(rows, rules, now, briefHours);
              return scoutEntry && inbox.write(scoutEntry) ? { skipped: null, written: result.written + 1 } : result;
            }),
          interviewPack: ownerProcedure
            .meta({
              label: 'Pacchetto colloquio',
              description: "Post tomorrow's interview packs to the Lavoro inbox thread.",
              schedulable: true,
            })
            .mutation(() => {
              ready();
              return runInterviewPacks({ db, inbox, now: clock.now() });
            }),
          prepareInterviewPack: ownerProcedure
            .input(z.object({ interviewId: z.number().int().positive(), dedupeKey: z.string().min(1).optional() }))
            .mutation(async ({ input }) => {
              ready();
              const interview = db
                .select()
                .from(jobInterview)
                .where(and(eq(jobInterview.id, input.interviewId), isNull(jobInterview.removedAt)))
                .get();
              if (!interview) throw new TRPCError({ code: 'NOT_FOUND', message: 'Interview not found' });
              const job = db
                .select({ key: jobs.key, company: jobs.company, title: jobs.title })
                .from(jobs)
                .where(eq(jobs.key, interview.key))
                .get();
              if (!job) throw new TRPCError({ code: 'NOT_FOUND', message: 'Job posting not found' });

              const prompt = buildPrepareInterviewPrompt({
                company: job.company,
                title: job.title,
                scheduledAt: interview.scheduledAt,
                label: interview.label,
              });
              const packKey = input.dedupeKey ?? interviewPackDedupeKey(interview.id, localDay(interview.scheduledAt));

              try {
                if (!invokeAction) throw new Error('invokeAction unavailable');
                await invokeAction('assistant.ask', { text: prompt, specialist: 'lavoro' });
                return { ok: true };
              } catch (error) {
                const nowDate = new Date(clock.now());
                inbox.write({
                  title: copy.interviewPack.unavailable_title,
                  summary: copy.interviewPack.unavailable_body(job.company, job.title),
                  link: applicationHref(job.key),
                  createdAt: nowDate,
                });
                inbox.resolveByDedupeKey(packKey, formatInboxOutcome(copy.interviewPack.unavailable_outcome, nowDate));
                // The message above is for the owner; the call itself did not do what it was asked.
                throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'No model answered', cause: error });
              }
            }),
          annulla: agentOrLoopbackProcedure
            .meta({
              label: 'Annulla raccolta',
              description:
                'Cancel the running job collection. Postings already saved are kept and the summary is still sent.',
            })
            .mutation(() => {
              ready();
              active?.controller.abort();
              return { cancelled: active !== undefined };
            }),
          // Plan 210: agents may only append to the notes, never set them (`setApplication` keeps the owner-only guard).
          appendNote: agentOrLoopbackProcedure
            .meta({
              label: 'Aggiungi nota',
              description:
                'Append one dated line to the notes of an application, keeping what is there. Use this to record what happened (an interview, a next step).',
            })
            .input(z.object({ key: z.string().min(1), text: z.string().trim().min(1).max(2000) }))
            .mutation(({ input }) => {
              ready();
              return db.transaction((tx) => {
                const existing = tx.select().from(jobApplied).where(eq(jobApplied.key, input.key)).get();
                if (!existing) throw new TRPCError({ code: 'NOT_FOUND', message: 'Application not found' });
                const day = new Date(clock.now());
                const line = `${String(day.getDate()).padStart(2, '0')}/${String(day.getMonth() + 1).padStart(2, '0')} ${input.text}`;
                const notes = existing.notes ? `${existing.notes}\n\n${line}` : line;
                tx.update(jobApplied).set({ notes }).where(eq(jobApplied.key, input.key)).run();
                return { success: true, key: input.key };
              });
            }),
          setApplication: agentOrLoopbackProcedure
            .meta({
              label: 'Aggiorna candidatura',
              description: 'Update application status, closing date, reason or notes for a job posting.',
            })
            .input(
              z.object({
                key: z.string().min(1),
                status: z.enum(applicationStatuses).optional(),
                closedAt: z.number().int().positive().nullable().optional(),
                reason: z.string().nullable().optional(),
                notes: z.string().nullable().optional(),
                appliedAt: z.number().int().positive().optional(),
              }),
            )
            .mutation(({ ctx, input }) => {
              if (input.notes !== undefined || input.appliedAt !== undefined) forbidAgent(ctx);
              ready();
              return db.transaction((tx) => {
                const job = tx.select().from(jobs).where(eq(jobs.key, input.key)).get();
                if (!job) {
                  throw new TRPCError({ code: 'NOT_FOUND', message: 'Job posting not found' });
                }
                const existing = tx.select().from(jobApplied).where(eq(jobApplied.key, input.key)).get();
                const now = clock.now();
                if (!existing) {
                  tx.insert(jobApplied)
                    .values({
                      key: input.key,
                      appliedAt: new Date(input.appliedAt ?? now),
                      status: input.status ?? 'pending',
                      closedAt: input.closedAt ? new Date(input.closedAt) : null,
                      reason: input.reason ?? null,
                      notes: input.notes ?? null,
                    })
                    .run();
                  for (const address of postingAddresses(job.description))
                    tx.insert(applicationAddress)
                      .values({ key: input.key, address, origin: 'sent', addedAt: new Date(now) })
                      .onConflictDoNothing()
                      .run();
                } else {
                  const updates: {
                    status?: ApplicationStatus;
                    appliedAt?: Date;
                    closedAt?: Date | null;
                    reason?: string | null;
                    notes?: string | null;
                  } = {};
                  if (input.status !== undefined) updates.status = input.status;
                  if (input.appliedAt !== undefined) updates.appliedAt = new Date(input.appliedAt);
                  if (input.closedAt !== undefined) {
                    updates.closedAt = input.closedAt ? new Date(input.closedAt) : null;
                  }
                  if (input.reason !== undefined) updates.reason = input.reason;
                  if (input.notes !== undefined) updates.notes = input.notes;

                  if (Object.keys(updates).length > 0) {
                    tx.update(jobApplied).set(updates).where(eq(jobApplied.key, input.key)).run();
                  }
                }
                return { success: true, key: input.key };
              });
            }),
          deleteApplication: agentOrLoopbackProcedure
            .meta({
              label: 'Rimuovi candidatura',
              description: 'Remove an application and all its notes and interviews.',
              danger: true,
            })
            .input(
              z.object({
                key: z.string().min(1),
                confirmed: z.literal(true),
              }),
            )
            .mutation(({ input }) => {
              ready();
              unlinkInterviews([input.key]);
              return db.transaction((tx) => {
                tx.delete(applicationAddress).where(eq(applicationAddress.key, input.key)).run();
                tx.delete(jobInterview).where(eq(jobInterview.key, input.key)).run();
                tx.delete(jobMailLink).where(eq(jobMailLink.key, input.key)).run();
                const res = tx.delete(jobApplied).where(eq(jobApplied.key, input.key)).run();
                return { removed: res.changes > 0, key: input.key };
              });
            }),
          // What the Calendario page shows from Lavoro in a range of days (inclusive, YYYY-MM-DD): open "Da fare" mails
          // with a deadline. Interviews are real calendar events (`interview-events.ts`), not listed here.
          calendar: loopbackProcedure
            .input(
              z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }),
            )
            .query(({ input }) => {
              ready();
              return {
                // No date cutoff: `todoDeadlines` keeps deadlines of any age inside the range.
                deadlines: todoDeadlines(
                  db.select().from(mailChecked).where(openMailCheckedWhere(null)).all(),
                  input.from,
                  input.to,
                ),
              };
            }),
          addresses: router({
            list: loopbackProcedure.input(z.object({ key: z.string().min(1) })).query(({ input }) => {
              ready();
              return db.select().from(applicationAddress).where(eq(applicationAddress.key, input.key)).all();
            }),
            add: loopbackProcedure
              .input(
                z.object({
                  key: z.string().min(1),
                  address: z.email().max(320),
                  origin: z.enum(['manual', 'sent']).default('manual'),
                }),
              )
              .mutation(({ input }) => {
                ready();
                if (!db.select().from(jobApplied).where(eq(jobApplied.key, input.key)).get())
                  throw new TRPCError({ code: 'NOT_FOUND', message: 'Application not found' });
                db.insert(applicationAddress)
                  .values({
                    key: input.key,
                    address: input.address.toLowerCase(),
                    origin: input.origin,
                    addedAt: new Date(clock.now()),
                  })
                  .onConflictDoNothing()
                  .run();
                return { success: true };
              }),
            remove: loopbackProcedure
              .input(z.object({ key: z.string().min(1), address: z.email().max(320) }))
              .mutation(({ input }) => {
                ready();
                db.delete(applicationAddress)
                  .where(
                    and(
                      eq(applicationAddress.key, input.key),
                      eq(applicationAddress.address, input.address.toLowerCase()),
                    ),
                  )
                  .run();
                return { success: true };
              }),
            suggestions: loopbackProcedure.input(z.object({ key: z.string().min(1) })).query(async ({ input }) => {
              ready();
              const job = db.select().from(jobs).where(eq(jobs.key, input.key)).get();
              const application = db.select().from(jobApplied).where(eq(jobApplied.key, input.key)).get();
              if (!job || !application) return [];
              const existing = new Set(
                db
                  .select()
                  .from(applicationAddress)
                  .where(eq(applicationAddress.key, input.key))
                  .all()
                  .map((row) => row.address),
              );
              const suggestions = new Set<string>();
              if (!mail) return [];
              for (const account of mailConfig?.accounts ?? []) {
                const listing = await mail.listThreadEntries(account, windowStart(60, application.appliedAt));
                for (const entry of listing.entries.filter((row) => row.mailbox === 'sent' && row.counterpart)) {
                  const textBody = await mail.readMessageText(account, 'sent', entry.id);
                  const text = `${entry.subject} ${textBody ?? ''}`;
                  if (
                    (companyEvidence(job.company, text) || companyEvidence(job.title, text)) &&
                    entry.counterpart &&
                    !existing.has(entry.counterpart)
                  )
                    suggestions.add(entry.counterpart);
                }
              }
              return [...suggestions];
            }),
          }),
          // The IA mail check (step 51, migrated onto `llm` in step 229). Loopback only: proposals carry subjects.
          mailCheck: router({
            info: loopbackProcedure.query(() => ({
              enabled: Boolean(mail) && (mailConfig?.accounts.length ?? 0) > 0,
              llmAvailable: Boolean(activeLlm()),
            })),
            run: loopbackProcedure
              .meta({
                label: 'Controlla posta',
                description:
                  'Run the background job-postings mail analyzer to propose links, status changes and interviews (not for answering general questions about mail).',
                schedulable: true,
              })
              .mutation(({ ctx }) => {
                ready();
                return { started: startMailCheck({ manual: !ctx.scheduled }) };
              }),
            diagnostics: loopbackProcedure.query(() => {
              ready();
              return mailDiagnostics(db, mailConfig?.accounts ?? [], mailState?.unread ?? null);
            }),
            retry: loopbackProcedure
              .meta({
                label: 'Riprova analisi mail',
                assistant: false,
                description: 'Retry one invalid mail analysis.',
              })
              .input(z.object({ id: z.number().int().positive() }))
              .mutation(({ input }) => {
                ready();
                const row = db
                  .select()
                  .from(mailChecked)
                  .where(and(eq(mailChecked.id, input.id), eq(mailChecked.outcome, 'invalid')))
                  .get();
                return {
                  started:
                    Boolean(row && mailConfig?.accounts.includes(row.account)) &&
                    startMailCheck({ retryId: input.id, manual: true }),
                };
              }),
            // "Da fare" in Oggi: the mail of the last week that asks the owner for something.
            todos: loopbackProcedure
              .meta({
                label: 'Mail da rispondere',
                description:
                  'Read job-related emails from the last week that require a reply or action from the owner. Use this with mail.state to answer if any email needs a reply; never run lavoro.mailCheck.run just to read.',
                pageOnly: true,
                assistantRead: true,
              })
              .query(() => {
                ready();
                const days = mailConfig?.todoDays ?? 7;
                return selectTodos(
                  db
                    .select()
                    .from(mailChecked)
                    .where(openMailCheckedWhere(clock.now() - days * 86_400_000))
                    .all(),
                  clock.now(),
                  days,
                );
              }),
            dismissTodo: ownerProcedure.input(z.object({ id: z.number().int().positive() })).mutation(({ input }) => {
              ready();
              const res = db
                .update(mailChecked)
                .set({ dismissedAt: new Date(clock.now()) })
                .where(and(eq(mailChecked.id, input.id), isNull(mailChecked.dismissedAt)))
                .run();
              if (res.changes === 0) throw new TRPCError({ code: 'NOT_FOUND', message: 'To-do not found' });
              inbox.resolveByDedupeKey(askMailDedupeKey(input.id), askDismissedOutcome(new Date(clock.now())), {
                action: 'lavoro.mailCheck.reopenAsk',
                input: { id: input.id },
              });
              return { success: true };
            }),
            markAnswered: ownerProcedure.input(z.object({ id: z.number().int().positive() })).mutation(({ input }) => {
              ready();
              const res = db
                .update(mailChecked)
                .set({ answeredAt: new Date(clock.now()) })
                .where(and(eq(mailChecked.id, input.id), isNull(mailChecked.answeredAt)))
                .run();
              if (res.changes === 0) throw new TRPCError({ code: 'NOT_FOUND', message: 'To-do not found' });
              inbox.resolveByDedupeKey(askMailDedupeKey(input.id), askAnsweredOutcome(new Date(clock.now())), {
                action: 'lavoro.mailCheck.reopenAsk',
                input: { id: input.id },
              });
              return { success: true };
            }),
            reopenAsk: ownerProcedure.input(z.object({ id: z.number().int().positive() })).mutation(({ input }) => {
              ready();
              const existing = db
                .select({ id: mailChecked.id })
                .from(mailChecked)
                .where(eq(mailChecked.id, input.id))
                .get();
              if (!existing) throw new TRPCError({ code: 'NOT_FOUND', message: 'To-do not found' });
              db.update(mailChecked)
                .set({ answeredAt: null, dismissedAt: null })
                .where(eq(mailChecked.id, input.id))
                .run();
              inbox.reopenByDedupeKey(askMailDedupeKey(input.id));
              return { success: true };
            }),
            proposals: loopbackProcedure.query(() => {
              ready();
              return db
                .select({
                  id: mailProposals.id,
                  kind: mailProposals.kind,
                  key: mailProposals.key,
                  subject: mailProposals.subject,
                  why: mailProposals.why,
                  status: mailProposals.status,
                  scheduledAt: mailProposals.scheduledAt,
                  label: mailProposals.label,
                  sender: mailChecked.sender,
                  title: jobs.title,
                  company: jobs.company,
                })
                .from(mailProposals)
                .innerJoin(jobs, eq(jobs.key, mailProposals.key))
                .leftJoin(
                  mailChecked,
                  and(
                    eq(mailChecked.account, mailProposals.account),
                    eq(mailChecked.messageId, mailProposals.messageId),
                  ),
                )
                .where(and(isNull(mailProposals.resolution), ne(mailProposals.kind, 'link')))
                .orderBy(desc(mailProposals.id))
                .limit(50)
                .all()
                .map(({ scheduledAt, sender, ...row }) => ({
                  ...row,
                  sender: sender ?? '',
                  scheduledAt: scheduledAt?.getTime() ?? null,
                }));
            }),
            accept: ownerProcedure.input(z.object({ id: z.number().int().positive() })).mutation(async ({ input }) => {
              ready();
              const selected = db
                .select()
                .from(mailProposals)
                .where(and(eq(mailProposals.id, input.id), isNull(mailProposals.resolution)))
                .get();
              const alreadyLinked = selected
                ? Boolean(
                    db
                      .select({ key: jobMailLink.key })
                      .from(jobMailLink)
                      .where(
                        and(
                          eq(jobMailLink.key, selected.key),
                          eq(jobMailLink.account, selected.account),
                          eq(jobMailLink.messageId, selected.messageId),
                        ),
                      )
                      .get(),
                  )
                : true;
              let entries: MailThreadEntry[] = [];
              if (mail && selected && !alreadyLinked && mailConfig?.accounts.includes(selected.account)) {
                try {
                  entries = (
                    await mail.listThreadEntries(
                      selected.account,
                      windowStart(mailConfig.windowDays, new Date(clock.now())),
                    )
                  ).entries;
                } catch {
                  /* The confirmation remains valid when mail is unavailable. */
                }
              }
              const accepted = db.transaction((tx) => {
                const proposal = tx
                  .select()
                  .from(mailProposals)
                  .where(and(eq(mailProposals.id, input.id), isNull(mailProposals.resolution)))
                  .get();
                if (!proposal) throw new TRPCError({ code: 'NOT_FOUND', message: 'Proposal not found' });
                const app = tx.select().from(jobApplied).where(eq(jobApplied.key, proposal.key)).get();
                if (!app) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Posting has no application' });
                let undoData: ProposalUndoData | null = null;

                // Decision 1 (step 215): any accepted proposal links its mail thread as a by-product.
                const existingLink = tx
                  .select({ key: jobMailLink.key })
                  .from(jobMailLink)
                  .where(
                    and(
                      eq(jobMailLink.key, proposal.key),
                      eq(jobMailLink.account, proposal.account),
                      eq(jobMailLink.messageId, proposal.messageId),
                    ),
                  )
                  .get();
                if (!existingLink || proposal.kind === 'link') {
                  const { account, messageId, key } = proposal;
                  saveThreadAddresses(tx, key, mail?.threadOf(entries, messageId) ?? null, clock.now());
                  const read = tx
                    .select()
                    .from(mailChecked)
                    .where(and(eq(mailChecked.account, account), eq(mailChecked.messageId, messageId)))
                    .get();
                  const sender = read?.sender.trim().toLowerCase();
                  if (sender && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sender)) {
                    tx.insert(applicationAddress)
                      .values({ key, address: sender, origin: 'thread', addedAt: new Date(clock.now()) })
                      .onConflictDoNothing()
                      .run();
                  }
                  tx.insert(jobMailLink)
                    .values({ key, account, messageId, linkedAt: new Date(clock.now()) })
                    .onConflictDoNothing()
                    .run();
                  if (proposal.kind === 'link') {
                    const answer = mailAnswerSchema.safeParse(read?.answer);
                    if (answer.success)
                      proposeFollowUps(tx, {
                        key,
                        account,
                        messageId,
                        subject: proposal.subject,
                        answer: answer.data,
                        now: clock.now(),
                      });
                  }
                }

                if (proposal.kind === 'status' && proposal.status) {
                  undoData = {
                    kind: 'status',
                    prevStatus: app.status,
                    prevClosedAt: app.closedAt ? app.closedAt.getTime() : null,
                    prevReason: app.reason ?? null,
                  };
                  const closing = ['rejected', 'withdrawn', 'expired'].includes(proposal.status);
                  // The mail's own reason fills an empty one; a reason the owner wrote stays.
                  const reason =
                    proposal.status === 'rejected' && !app.reason?.trim() ? proposal.why.slice(0, 300) : app.reason;
                  tx.update(jobApplied)
                    .set({ status: proposal.status, closedAt: closing ? new Date(clock.now()) : null, reason })
                    .where(eq(jobApplied.key, proposal.key))
                    .run();
                } else if (proposal.kind === 'interview' && proposal.scheduledAt && proposal.label) {
                  const { id } = scheduleInterview(tx, {
                    key: proposal.key,
                    scheduledAt: proposal.scheduledAt.getTime(),
                    label: proposal.label,
                  });
                  undoData = { kind: 'interview', interviewId: id, prevStatus: app.status };
                  syncInterview(id);
                }
                tx.update(mailProposals)
                  .set({ resolution: 'accepted', undoData })
                  .where(eq(mailProposals.id, input.id))
                  .run();
                return proposal;
              });
              if (accepted.kind !== 'link') {
                inbox.resolveByDedupeKey(
                  proposalDedupeKey(input.id),
                  proposalAcceptedOutcome(accepted, new Date(clock.now())),
                  { action: 'lavoro.mailCheck.undoProposal', input: { id: input.id } },
                );
              }
              return { success: true };
            }),
            dismiss: ownerProcedure.input(z.object({ id: z.number().int().positive() })).mutation(({ input }) => {
              ready();
              const existing = db
                .select()
                .from(mailProposals)
                .where(and(eq(mailProposals.id, input.id), isNull(mailProposals.resolution)))
                .get();
              if (!existing) throw new TRPCError({ code: 'NOT_FOUND', message: 'Proposal not found' });
              const res = db
                .update(mailProposals)
                .set({ resolution: 'dismissed', undoData: null })
                .where(and(eq(mailProposals.id, input.id), isNull(mailProposals.resolution)))
                .run();
              if (res.changes === 0) throw new TRPCError({ code: 'NOT_FOUND', message: 'Proposal not found' });
              if (existing.kind !== 'link') {
                inbox.resolveByDedupeKey(
                  proposalDedupeKey(input.id),
                  proposalDismissedOutcome(existing, new Date(clock.now())),
                  { action: 'lavoro.mailCheck.undoProposal', input: { id: input.id } },
                );
              }
              return { success: true };
            }),
            undoProposal: ownerProcedure.input(z.object({ id: z.number().int().positive() })).mutation(({ input }) => {
              ready();
              db.transaction((tx) => {
                const proposal = tx
                  .select()
                  .from(mailProposals)
                  .where(and(eq(mailProposals.id, input.id), isNotNull(mailProposals.resolution)))
                  .get();
                if (!proposal) throw new TRPCError({ code: 'NOT_FOUND', message: 'Proposal not found' });
                if (proposal.resolution === 'accepted' && proposal.undoData) {
                  if (proposal.undoData.kind === 'status') {
                    tx.update(jobApplied)
                      .set({
                        status: proposal.undoData.prevStatus,
                        closedAt:
                          proposal.undoData.prevClosedAt !== null ? new Date(proposal.undoData.prevClosedAt) : null,
                        reason: proposal.undoData.prevReason,
                      })
                      .where(eq(jobApplied.key, proposal.key))
                      .run();
                  } else if (proposal.undoData.kind === 'interview') {
                    tx.update(jobInterview)
                      .set({ removedAt: new Date(clock.now()) })
                      .where(and(eq(jobInterview.id, proposal.undoData.interviewId), isNull(jobInterview.removedAt)))
                      .run();
                    calendar?.removeLinked(interviewRef(proposal.undoData.interviewId));
                    if (proposal.undoData.prevStatus === 'pending') {
                      const remaining = tx
                        .select({ id: jobInterview.id })
                        .from(jobInterview)
                        .where(and(eq(jobInterview.key, proposal.key), isNull(jobInterview.removedAt)))
                        .all();
                      if (remaining.length === 0) {
                        tx.update(jobApplied).set({ status: 'pending' }).where(eq(jobApplied.key, proposal.key)).run();
                      }
                    }
                  }
                }
                tx.update(mailProposals)
                  .set({ resolution: null, undoData: null })
                  .where(eq(mailProposals.id, input.id))
                  .run();
              });
              inbox.reopenByDedupeKey(proposalDedupeKey(input.id));
              return { success: true };
            }),
          }),
          links: router({
            resolve: loopbackProcedure
              .input(
                z.object({
                  key: z.string().min(1),
                  account: z.string().min(1).max(60),
                  messageId: z.string().min(1).max(320),
                  resolvedMessageId: z.string().min(1).max(320),
                }),
              )
              .mutation(({ input }) => {
                ready();
                const where = and(
                  eq(jobMailLink.key, input.key),
                  eq(jobMailLink.account, input.account),
                  eq(jobMailLink.messageId, input.messageId),
                );
                const row = db.select().from(jobMailLink).where(where).get();
                if (!row || input.messageId === input.resolvedMessageId) return;
                db.transaction((tx) => {
                  tx.insert(jobMailLink)
                    .values({ ...row, messageId: input.resolvedMessageId })
                    .onConflictDoNothing()
                    .run();
                  tx.delete(jobMailLink).where(where).run();
                });
              }),
            list: agentOrLoopbackProcedure.input(z.object({ key: z.string().min(1) })).query(({ input }) => {
              ready();
              return db.select().from(jobMailLink).where(eq(jobMailLink.key, input.key)).all();
            }),
            // Every linked mail, closed applications too: the stats read their threads for a received message.
            all: agentOrLoopbackProcedure.query(() => {
              ready();
              return db
                .select({ key: jobMailLink.key, account: jobMailLink.account, messageId: jobMailLink.messageId })
                .from(jobMailLink)
                .all();
            }),
            // Days from applying to the first invitation or rejection, computed here so no mail row reaches the page.
            firstResponse: agentOrLoopbackProcedure.query(() => {
              ready();
              const rows = db
                .select({
                  key: jobMailLink.key,
                  answer: mailChecked.answer,
                  receivedAt: mailChecked.receivedAt,
                  checkedAt: mailChecked.checkedAt,
                })
                .from(jobMailLink)
                .innerJoin(
                  mailChecked,
                  and(eq(mailChecked.account, jobMailLink.account), eq(mailChecked.messageId, jobMailLink.messageId)),
                )
                .where(eq(mailChecked.outcome, 'read'))
                .all();
              const answers = rows.flatMap((row) => {
                const parsed = mailAnswerSchema.safeParse(row.answer);
                const answered = parsed.success && (parsed.data.kind === 'invito' || parsed.data.kind === 'rifiuto');
                return answered ? [{ key: row.key, at: (row.receivedAt ?? row.checkedAt).getTime() }] : [];
              });
              const applications = db
                .select({ key: jobApplied.key, appliedAt: jobApplied.appliedAt })
                .from(jobApplied)
                .all()
                .map((app) => ({ key: app.key, appliedAt: app.appliedAt.getTime() }));
              return firstResponse(applications, answers);
            }),
            byApplications: agentOrLoopbackProcedure.query(() => {
              const profile = ready();
              const interviews = db
                .select({ key: jobInterview.key, scheduledAt: jobInterview.scheduledAt })
                .from(jobInterview)
                .where(isNull(jobInterview.removedAt))
                .all();
              const interviewsByApp = new Map<string, typeof interviews>();
              for (const interview of interviews) {
                const byKey = interviewsByApp.get(interview.key) ?? [];
                byKey.push(interview);
                interviewsByApp.set(interview.key, byKey);
              }
              const active = db
                .select()
                .from(jobApplied)
                .all()
                .filter(
                  (app) =>
                    app.closedAt === null &&
                    isActive(
                      effectiveApplicationStatus(
                        {
                          ...app,
                          appliedAt: app.appliedAt.getTime(),
                          interviews: interviewsByApp.get(app.key) ?? [],
                        },
                        clock.now(),
                      ),
                    ),
                )
                .map((app) => app.key);
              const links = active.length
                ? db.select().from(jobMailLink).where(inArray(jobMailLink.key, active)).all()
                : [];
              return { links, waitingDays: profile.waitingDays };
            }),
            add: agentOrLoopbackProcedure
              .meta({ label: 'Collega mail', assistant: false, description: 'Link a message to an application.' })
              .input(
                z.object({
                  key: z.string().min(1),
                  account: z.string().min(1).max(60),
                  messageId: z.string().min(1).max(320),
                }),
              )
              .mutation(async ({ input }) => {
                ready();
                if (!db.select().from(jobApplied).where(eq(jobApplied.key, input.key)).get()) {
                  throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Posting has no application' });
                }
                db.insert(jobMailLink)
                  .values({ ...input, linkedAt: new Date(clock.now()) })
                  .onConflictDoNothing()
                  .run();
                if (
                  mail &&
                  (mailConfig?.accounts.includes(input.account) ||
                    mail.accounts().some((account) => account.account === input.account))
                ) {
                  try {
                    const listing = await mail.listThreadEntries(input.account, windowStart(60, new Date(clock.now())));
                    saveThreadAddresses(db, input.key, mail.threadOf(listing.entries, input.messageId), clock.now());
                  } catch {
                    /* The link stays valid when mail is unavailable. */
                  }
                }
                return { success: true };
              }),
            remove: agentOrLoopbackProcedure
              .meta({
                label: 'Scollega mail',
                assistant: false,
                description: 'Remove a message link from an application.',
                danger: true,
              })
              .input(
                z.object({
                  key: z.string().min(1),
                  account: z.string().min(1).max(60),
                  messageId: z.string().min(1).max(320),
                  confirmed: z.literal(true),
                }),
              )
              .mutation(({ input }) => {
                ready();
                db.delete(jobMailLink)
                  .where(
                    and(
                      eq(jobMailLink.key, input.key),
                      eq(jobMailLink.account, input.account),
                      eq(jobMailLink.messageId, input.messageId),
                    ),
                  )
                  .run();
                return { success: true };
              }),
          }),
          addInterview: agentOrLoopbackProcedure
            .meta({
              propose: true,
              label: 'Aggiungi colloquio',
              description: 'Schedule an interview for an application.',
            })
            .input(
              z.object({
                key: z.string().min(1),
                scheduledAt: z.number().int().positive(),
                label: z.string().min(1).max(200),
              }),
            )
            .mutation(({ input }) => {
              ready();
              const created = db.transaction((tx) => scheduleInterview(tx, input));
              syncInterview(created.id);
              return created;
            }),
          updateInterview: agentOrLoopbackProcedure
            .meta({
              propose: true,
              label: 'Aggiorna colloquio',
              description: 'Update the date or label of a scheduled interview.',
            })
            .input(
              z.object({
                id: z.number().int().positive(),
                scheduledAt: z.number().int().positive().optional(),
                label: z.string().min(1).max(200).optional(),
              }),
            )
            .mutation(({ input }) => {
              ready();
              const result = db.transaction((tx) => {
                const existing = tx
                  .select()
                  .from(jobInterview)
                  .where(and(eq(jobInterview.id, input.id), isNull(jobInterview.removedAt)))
                  .get();
                if (!existing) {
                  throw new TRPCError({ code: 'NOT_FOUND', message: 'Interview not found' });
                }
                const updates: { scheduledAt?: Date; label?: string } = {};
                if (input.scheduledAt !== undefined) updates.scheduledAt = new Date(input.scheduledAt);
                if (input.label !== undefined) updates.label = input.label.trim();

                if (Object.keys(updates).length > 0) {
                  tx.update(jobInterview).set(updates).where(eq(jobInterview.id, input.id)).run();
                }
                return { success: true, id: input.id };
              });
              syncInterview(input.id);
              return result;
            }),
          deleteInterview: agentOrLoopbackProcedure
            .meta({
              label: 'Elimina colloquio',
              description: 'Delete a scheduled interview.',
              danger: true,
            })
            .input(
              z.object({
                id: z.number().int().positive(),
                confirmed: z.literal(true),
              }),
            )
            .mutation(({ input }) => {
              ready();
              // A soft delete, so the event restored in Calendario can bring the interview back.
              const res = db
                .update(jobInterview)
                .set({ removedAt: new Date(clock.now()) })
                .where(and(eq(jobInterview.id, input.id), isNull(jobInterview.removedAt)))
                .run();
              if (res.changes === 0) {
                throw new TRPCError({ code: 'NOT_FOUND', message: 'Interview not found' });
              }
              calendar?.removeLinked(interviewRef(input.id));
              return { success: true, id: input.id };
            }),
          importApplications: agentOrLoopbackProcedure
            .meta({
              label: 'Importa candidature',
              assistant: false,
              description: 'Import previously saved applications from a JSON file array.',
            })
            .input(
              z.object({
                fileId: z.string().min(1),
                dryRun: z.boolean().default(false),
              }),
            )
            .mutation(async ({ input, ctx }) => {
              forbidAgent(ctx);
              ready();
              const buffer = await ctx.files.read(input.fileId);
              let rawData: unknown;
              try {
                rawData = JSON.parse(Buffer.from(buffer).toString('utf-8'));
              } catch {
                throw new TRPCError({ code: 'BAD_REQUEST', message: 'File is not valid JSON' });
              }
              if (!Array.isArray(rawData)) {
                throw new TRPCError({ code: 'BAD_REQUEST', message: 'Uploaded file must be a JSON array' });
              }

              const errors: Array<{ index: number; issue: string }> = [];
              type ValidImportRow = z.infer<typeof importedRowSchema>;
              const validRows: Array<{ index: number; row: ValidImportRow }> = [];

              for (let i = 0; i < rawData.length; i++) {
                const parsed = importedRowSchema.safeParse(rawData[i]);
                if (!parsed.success) {
                  const issue = parsed.error.issues
                    .map((iss) => `${iss.path.join('.') || 'row'}: ${iss.message}`)
                    .join('; ');
                  errors.push({ index: i, issue });
                } else {
                  validRows.push({ index: i, row: parsed.data });
                }
              }

              let created = 0;
              let skipped = 0;

              db.transaction((tx) => {
                const now = clock.now();
                const seenKeysInBatch = new Set<string>();

                for (const { row } of validRows) {
                  const postKey = postingKey(row.company, row.role);
                  const cmpKey = comparisonKey(row.company, row.role);

                  const rowUrl = row.url ? postingUrl(row.url) : null;
                  let matchedJob: { key: string; url: string } | null = null;
                  if (rowUrl) {
                    const byUrl = tx
                      .select({ key: jobs.key, url: jobs.url })
                      .from(jobs)
                      .where(eq(jobs.url, rowUrl))
                      .get();
                    if (byUrl) matchedJob = byUrl;
                  }
                  if (!matchedJob) {
                    const byCmp = tx
                      .select({ key: jobs.key, url: jobs.url })
                      .from(jobs)
                      .where(eq(jobs.comparisonKey, cmpKey))
                      .get();
                    if (byCmp) matchedJob = byCmp;
                  }
                  if (!matchedJob) {
                    const byKey = tx
                      .select({ key: jobs.key, url: jobs.url })
                      .from(jobs)
                      .where(eq(jobs.key, postKey))
                      .get();
                    if (byKey) matchedJob = byKey;
                  }

                  const targetKey = matchedJob?.key ?? postKey;

                  const existingApp = tx
                    .select({ key: jobApplied.key })
                    .from(jobApplied)
                    .where(eq(jobApplied.key, targetKey))
                    .get();

                  if (existingApp || seenKeysInBatch.has(targetKey)) {
                    skipped++;
                    continue;
                  }
                  seenKeysInBatch.add(targetKey);

                  if (!input.dryRun) {
                    if (!matchedJob) {
                      const finalUrl = rowUrl ?? `urn:import:${postKey}`;
                      const appliedDate = new Date(`${row.date}T00:00:00`);
                      tx.insert(jobs)
                        .values({
                          key: postKey,
                          comparisonKey: cmpKey,
                          title: row.role,
                          company: row.company,
                          location: row.remote ? 'Remoto' : '',
                          site: row.channel,
                          url: finalUrl,
                          applyUrl: null,
                          score: 0,
                          total: 0,
                          reasons: ['importata'],
                          categories: [],
                          description: null,
                          descriptionHtml: null,
                          workMode: row.remote ? 'remote' : null,
                          isRemote: row.remote === true,
                          detailsMissing: true,
                          postedAt: appliedDate,
                          firstSeen: appliedDate,
                          importedAt: new Date(now),
                          blacklistRule: null,
                        })
                        .run();
                    }

                    const statusMap: Record<ValidImportRow['status'], ApplicationStatus> = {
                      no_response: 'pending',
                      expired: 'expired',
                      rejected: 'rejected',
                      colloquio: 'interviewing',
                    };

                    let notes = row.notes ?? null;
                    if (row.date_estimated) {
                      notes = notes ? `${notes} (data stimata)` : 'data stimata';
                    }

                    const appliedAt = new Date(`${row.date}T00:00:00`);
                    const closedAt = row.closed ? new Date(`${row.closed}T00:00:00`) : null;

                    tx.insert(jobApplied)
                      .values({
                        key: targetKey,
                        appliedAt,
                        status: statusMap[row.status],
                        closedAt,
                        reason: null,
                        notes,
                      })
                      .run();

                    if (row.interviews && row.interviews.length > 0) {
                      for (const interview of row.interviews) {
                        // Local time, so the Calendario shows the day the file says; no time means local midnight.
                        const scheduledAt = interviewTimestamp(interview.date, interview.time ?? '00:00');
                        if (scheduledAt === null) continue;
                        tx.insert(jobInterview)
                          .values({
                            key: targetKey,
                            scheduledAt: new Date(scheduledAt),
                            label: interview.type,
                          })
                          .run();
                      }
                    }
                  }
                  created++;
                }
              });

              if (calendar && created > 0 && !input.dryRun) backfillInterviewEvents(db, calendar, clock.now());
              return { created, skipped, errors };
            }),
          rules: router({
            create: agentOrLoopbackProcedure
              .meta({
                label: 'Crea regola blacklist',
                assistant: false,
                description: 'Create a new blacklist rule to filter job postings.',
              })
              .input(
                z.object({
                  field: z.enum(blacklistFields),
                  matchType: z.enum(blacklistMatchTypes),
                  value: z.string().min(1),
                  note: z.string().default(''),
                  enabled: z.boolean().default(true),
                }),
              )
              .mutation(({ ctx, input }) => {
                forbidAgent(ctx);
                ready();
                const now = clock.now();
                const inserted = db
                  .insert(blacklistRules)
                  .values({
                    field: input.field,
                    matchType: input.matchType,
                    value: input.value.trim(),
                    note: input.note.trim(),
                    enabled: input.enabled,
                    createdAt: new Date(now),
                  })
                  .returning()
                  .get();
                if (!inserted) {
                  throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Failed to insert rule' });
                }
                return {
                  id: inserted.id,
                  enabled: inserted.enabled,
                  field: inserted.field,
                  matchType: inserted.matchType,
                  value: inserted.value,
                  note: inserted.note,
                  createdAt: inserted.createdAt.getTime(),
                } satisfies RuleRow;
              }),
            update: agentOrLoopbackProcedure
              .meta({
                label: 'Aggiorna regola blacklist',
                assistant: false,
                description: 'Update an existing blacklist rule.',
              })
              .input(
                z.object({
                  id: z.number().int().positive(),
                  field: z.enum(blacklistFields).optional(),
                  matchType: z.enum(blacklistMatchTypes).optional(),
                  value: z.string().min(1).optional(),
                  note: z.string().optional(),
                  enabled: z.boolean().optional(),
                }),
              )
              .mutation(({ ctx, input }) => {
                forbidAgent(ctx);
                ready();
                return db.transaction((tx) => {
                  const existing = tx.select().from(blacklistRules).where(eq(blacklistRules.id, input.id)).get();
                  if (!existing) {
                    throw new TRPCError({ code: 'NOT_FOUND', message: 'Rule not found' });
                  }
                  const updates: {
                    field?: (typeof blacklistFields)[number];
                    matchType?: (typeof blacklistMatchTypes)[number];
                    value?: string;
                    note?: string;
                    enabled?: boolean;
                  } = {};
                  if (input.field !== undefined) updates.field = input.field;
                  if (input.matchType !== undefined) updates.matchType = input.matchType;
                  if (input.value !== undefined) updates.value = input.value.trim();
                  if (input.note !== undefined) updates.note = input.note.trim();
                  if (input.enabled !== undefined) updates.enabled = input.enabled;

                  let row = existing;
                  if (Object.keys(updates).length > 0) {
                    const res = tx
                      .update(blacklistRules)
                      .set(updates)
                      .where(eq(blacklistRules.id, input.id))
                      .returning()
                      .get();
                    if (res) row = res;
                  }
                  return {
                    id: row.id,
                    enabled: row.enabled,
                    field: row.field,
                    matchType: row.matchType,
                    value: row.value,
                    note: row.note,
                    createdAt: row.createdAt.getTime(),
                  } satisfies RuleRow;
                });
              }),
            delete: agentOrLoopbackProcedure
              .meta({
                label: 'Elimina regola blacklist',
                assistant: false,
                description: 'Delete an existing blacklist rule.',
                danger: true,
              })
              .input(
                z.object({
                  id: z.number().int().positive(),
                  confirmed: z.literal(true),
                }),
              )
              .mutation(({ input }) => {
                ready();
                return db.transaction((tx) => {
                  const existing = tx.select().from(blacklistRules).where(eq(blacklistRules.id, input.id)).get();
                  if (!existing) {
                    throw new TRPCError({ code: 'NOT_FOUND', message: 'Rule not found' });
                  }
                  tx.delete(blacklistRules).where(eq(blacklistRules.id, input.id)).run();
                  return {
                    id: existing.id,
                    enabled: existing.enabled,
                    field: existing.field,
                    matchType: existing.matchType,
                    value: existing.value,
                    note: existing.note,
                    createdAt: existing.createdAt.getTime(),
                  } satisfies RuleRow;
                });
              }),
            setEnabled: agentOrLoopbackProcedure
              .meta({
                label: 'Attiva o disattiva regola blacklist',
                assistant: false,
                description: 'Enable or disable an existing blacklist rule.',
              })
              .input(
                z.object({
                  id: z.number().int().positive(),
                  enabled: z.boolean(),
                }),
              )
              .mutation(({ ctx, input }) => {
                forbidAgent(ctx);
                ready();
                return db.transaction((tx) => {
                  const existing = tx.select().from(blacklistRules).where(eq(blacklistRules.id, input.id)).get();
                  if (!existing) {
                    throw new TRPCError({ code: 'NOT_FOUND', message: 'Rule not found' });
                  }
                  const updated = tx
                    .update(blacklistRules)
                    .set({ enabled: input.enabled })
                    .where(eq(blacklistRules.id, input.id))
                    .returning()
                    .get();
                  if (!updated) {
                    throw new TRPCError({ code: 'NOT_FOUND', message: 'Rule not found' });
                  }
                  return {
                    id: updated.id,
                    enabled: updated.enabled,
                    field: updated.field,
                    matchType: updated.matchType,
                    value: updated.value,
                    note: updated.note,
                    createdAt: updated.createdAt.getTime(),
                  } satisfies RuleRow;
                });
              }),
            include: agentOrLoopbackProcedure
              .meta({
                label: 'Includi di nuovo offerta',
                assistant: false,
                description:
                  'Remove a single-posting blacklist rule and clear the blacklist rule from the job posting.',
              })
              .input(
                z.object({
                  key: z.string().min(1),
                }),
              )
              .mutation(({ ctx, input }) => {
                forbidAgent(ctx);
                ready();
                return db.transaction((tx) => {
                  tx.delete(blacklistRules)
                    .where(and(eq(blacklistRules.field, 'key'), eq(blacklistRules.value, input.key)))
                    .run();
                  tx.update(jobs).set({ blacklistRule: null }).where(eq(jobs.key, input.key)).run();
                  return { success: true, key: input.key };
                });
              }),
          }),
          importRead: loopbackProcedure
            .meta({
              label: 'Leggi offerta da link',
              description: 'Fetch and parse a job posting from an external URL without saving it.',
              pageOnly: true,
            })
            .input(
              z.object({
                url: z.string().min(1),
              }),
            )
            .mutation(async ({ input }) => {
              const validProfile = ready();
              const workModeResolver = createWorkModeResolver(validProfile.patterns.workMode);
              return fetchAndParsePosting(input.url, cleaner, {
                fetch: effectiveFetch,
                lookup,
                workModeResolver,
              });
            }),
          refetchDescription: agentOrLoopbackProcedure
            .input(z.object({ key: z.string().min(1) }))
            .mutation(async ({ ctx, input }) => {
              forbidAgent(ctx);
              const validProfile = ready();
              const row = db.select().from(jobs).where(eq(jobs.key, input.key)).get();
              if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: 'Annuncio non trovato' });
              const url = assertHttpUrl(row.url, 'url');

              let description = '';
              let descriptionHtml: string | null = null;
              const describe = registry.get(row.site)?.describe;
              if (!describe)
                throw new TRPCError({
                  code: 'BAD_REQUEST',
                  message: 'La sorgente non supporta il recupero della descrizione',
                });
              {
                const previous = descriptionTurn;
                const { promise, resolve: release } = Promise.withResolvers<void>();
                descriptionTurn = promise;
                await previous;
                const controller = new AbortController();
                const sourceContext = {
                  signal: controller.signal,
                  fetch: async (input: string | URL | Request, init?: RequestInit) => {
                    const request = new Request(input, init);
                    const target = await assertPublicTarget(new URL(request.url), lookup);
                    if (request.method !== 'GET') throw new Error('Description requests must use GET');
                    if (effectiveFetch !== globalThis.fetch)
                      return effectiveFetch(request.url, { ...init, redirect: 'manual' });
                    const response = await pinnedRequest(new URL(request.url), target, {
                      headers: Object.fromEntries(request.headers),
                      signal: AbortSignal.any([request.signal, AbortSignal.timeout(20000)]),
                      maxBytes: MAX_SCRAPER_BYTES,
                    });
                    return new Response(response.text, { status: response.status, headers: response.headers });
                  },
                  now: clock.now,
                  sleep: (ms: number) => clock.sleep(ms, controller.signal),
                  log,
                  isKnown: () => false,
                  limits: validProfile.search,
                  sources: validProfile.sources,
                  stable: validProfile.stable,
                };
                try {
                  if (row.site === 'linkedin' && descriptionNext > clock.now())
                    await clock.sleep(descriptionNext - clock.now(), controller.signal);
                  const result = await describe(
                    { url, title: row.title, company: row.company, location: row.location, site: row.site },
                    sourceContext,
                  );
                  if (typeof result === 'string') {
                    description = result.trim();
                  } else {
                    description = result.text.trim();
                    descriptionHtml = result.html.trim() || null;
                  }
                } catch {
                  throw new TRPCError({
                    code: 'BAD_GATEWAY',
                    message: "Non è stato possibile leggere il testo dall'annuncio",
                  });
                } finally {
                  if (row.site === 'linkedin')
                    descriptionNext = clock.now() + validProfile.search.linkedin.minIntervalSeconds * 1000;
                  release();
                }
              }

              if (!description) {
                throw new TRPCError({
                  code: 'BAD_GATEWAY',
                  message: "Non è stato possibile leggere il testo dall'annuncio",
                });
              }

              const scorer = createScorer(validProfile);
              db.transaction(() => {
                applyDescriptionUpdate(db, scorer, row, description, descriptionHtml);
              });

              return { updated: true, key: row.key };
            }),
          importSave: agentOrLoopbackProcedure
            .meta({
              label: 'Salva offerta importata',
              assistant: false,
              description: 'Save a manually imported job posting.',
            })
            .input(
              z.object({
                job: z.object({
                  title: z.string().min(1),
                  company: z.string().min(1),
                  url: z.string().min(1),
                  location: z.string().default(''),
                  site: z.string().default('import'),
                  applyUrl: z.string().nullable().optional(),
                  description: z.string().nullable().optional(),
                  descriptionHtml: z.string().nullable().optional(),
                  workMode: z.enum(['remote', 'hybrid', 'onsite']).nullable().optional(),
                  isRemote: z.boolean().default(false),
                  postedAt: z.number().int().positive().nullable().optional(),
                }),
              }),
            )
            .mutation(({ input }) => {
              ready();
              const rawUrl = assertHttpUrl(input.job.url, 'url');
              const url = assertHttpUrl(postingUrl(rawUrl), 'url');
              const trimmedApply = input.job.applyUrl?.trim() ?? '';
              const applyUrl = trimmedApply ? assertHttpUrl(trimmedApply, 'applyUrl') : null;
              return db.transaction((tx) => {
                const postKey = postingKey(input.job.company, input.job.title);
                const cmpKey = comparisonKey(input.job.company, input.job.title, input.job.location);

                const byKey = tx.select({ key: jobs.key }).from(jobs).where(eq(jobs.key, postKey)).get();
                const byUrl = tx.select({ key: jobs.key }).from(jobs).where(eq(jobs.url, url)).get();
                if (byKey || byUrl) {
                  const existingKey = byKey?.key ?? byUrl?.key ?? postKey;
                  // The client reads the key from the message.
                  throw new TRPCError({ code: 'CONFLICT', message: existingKey, cause: { existingKey } });
                }

                const raw = input.job.descriptionHtml ?? input.job.description ?? '';
                const cleaned = cleanHtml(cleaner, raw);
                const description = cleaned.text || input.job.description || null;
                const descriptionHtml = cleaned.html || null;
                const now = clock.now();

                tx.insert(jobs)
                  .values({
                    key: postKey,
                    comparisonKey: cmpKey,
                    title: input.job.title.trim(),
                    company: input.job.company.trim(),
                    location: input.job.location.trim(),
                    site: input.job.site.trim() || 'import',
                    url,
                    applyUrl,
                    score: 0,
                    total: 0,
                    reasons: ['importata a mano'],
                    categories: [],
                    description,
                    descriptionHtml,
                    workMode: input.job.workMode ?? null,
                    isRemote: input.job.isRemote || input.job.workMode === 'remote',
                    detailsMissing: false,
                    postedAt: input.job.postedAt ? new Date(input.job.postedAt) : null,
                    firstSeen: new Date(now),
                    importedAt: new Date(now),
                    blacklistRule: null,
                  })
                  .run();

                return { success: true, key: postKey };
              });
            }),
          edit: agentOrLoopbackProcedure
            .meta({
              label: 'Modifica offerta',
              assistant: false,
              description: 'Update the fields of an existing job posting.',
            })
            .input(
              z.object({
                key: z.string().min(1),
                job: z.object({
                  key: z.string().optional(),
                  title: z.string().min(1).optional(),
                  company: z.string().min(1).optional(),
                  location: z.string().optional(),
                  site: z.string().optional(),
                  url: z.string().min(1).optional(),
                  applyUrl: z.string().nullable().optional(),
                  score: z.number().optional(),
                  total: z.number().optional(),
                  reasons: z.array(z.string()).optional(),
                  categories: z.array(z.string()).optional(),
                  description: z.string().nullable().optional(),
                  descriptionHtml: z.string().nullable().optional(),
                  workMode: z.enum(['remote', 'hybrid', 'onsite']).nullable().optional(),
                  isRemote: z.boolean().optional(),
                  detailsMissing: z.boolean().optional(),
                  postedAt: z.number().int().positive().nullable().optional(),
                }),
              }),
            )
            .mutation(({ ctx, input }) => {
              forbidAgent(ctx);
              ready();
              return db.transaction((tx) => {
                const existing = tx.select().from(jobs).where(eq(jobs.key, input.key)).get();
                if (!existing) {
                  throw new TRPCError({ code: 'NOT_FOUND', message: 'Job posting not found' });
                }

                const updates: Partial<typeof jobs.$inferInsert> = {};
                if (input.job.title !== undefined) updates.title = input.job.title.trim();
                if (input.job.company !== undefined) updates.company = input.job.company.trim();
                if (
                  input.job.title !== undefined ||
                  input.job.company !== undefined ||
                  input.job.location !== undefined
                ) {
                  updates.comparisonKey = comparisonKey(
                    input.job.company !== undefined ? input.job.company.trim() : existing.company,
                    input.job.title !== undefined ? input.job.title.trim() : existing.title,
                    input.job.location !== undefined ? input.job.location.trim() : existing.location,
                  );
                }
                if (input.job.location !== undefined) updates.location = input.job.location.trim();
                if (input.job.site !== undefined) updates.site = input.job.site.trim();
                if (input.job.url !== undefined) updates.url = assertHttpUrl(input.job.url, 'url');
                if (input.job.applyUrl !== undefined) {
                  const trimmed = input.job.applyUrl ? input.job.applyUrl.trim() : '';
                  updates.applyUrl = trimmed ? assertHttpUrl(trimmed, 'applyUrl') : null;
                }
                if (input.job.score !== undefined) {
                  updates.score = input.job.score;
                  if (input.job.total === undefined) updates.total = input.job.score;
                }
                if (input.job.total !== undefined) {
                  updates.total = input.job.total;
                  if (input.job.score === undefined) updates.score = input.job.total;
                }
                if (input.job.reasons !== undefined) updates.reasons = input.job.reasons;
                if (input.job.categories !== undefined) updates.categories = input.job.categories;

                if (input.job.descriptionHtml !== undefined || input.job.description !== undefined) {
                  const raw = input.job.descriptionHtml ?? input.job.description ?? '';
                  const cleaned = cleanHtml(cleaner, raw);
                  updates.description = cleaned.text || null;
                  updates.descriptionHtml = cleaned.html || null;
                }

                if (input.job.workMode !== undefined) updates.workMode = input.job.workMode;
                if (input.job.isRemote !== undefined) updates.isRemote = input.job.isRemote;
                if (input.job.detailsMissing !== undefined) updates.detailsMissing = input.job.detailsMissing;
                if (input.job.postedAt !== undefined) {
                  updates.postedAt = input.job.postedAt ? new Date(input.job.postedAt) : null;
                }

                // The key NEVER changes - input.job.key is ignored.
                if (Object.keys(updates).length > 0) {
                  tx.update(jobs).set(updates).where(eq(jobs.key, input.key)).run();
                }

                return { success: true, key: input.key };
              });
            }),
        }),
        // A collection still running when the server stops is cancelled and awaited, so it never writes to a closed database.
        close: async () => {
          closing = true;
          unsubscribeCapability?.();
          clearTimeout(calendarTimer);
          unsubscribeCalendar?.();
          unsubscribeMail?.();
          clearTimeout(mailEventTimer);
          clearFailedRetry();
          mailPendingRecheck = false;
          active?.controller.abort();
          pareriWork?.controller.abort();
          mailWork?.controller.abort();
          for (const entry of manualOpinions.values()) entry.controller.abort();
          await active?.done;
          await pareriWork?.done;
          await mailWork?.done;
          await Promise.all([...manualOpinions.values()].map((entry) => entry.done));
        },
      };
    },
  });
}

export default createLavoroModule({
  sources: [
    createIndeedSource(),
    createReteInformaticaSource(),
    createLinkedinSource(),
    createInpaSource(),
    createIrenSource(),
    createSuccessFactorsSource(),
    createRssSource(),
    createAltamiraSource(),
    createSmatSource(),
    createRandstadSource(),
    createAdeccoSource(),
    createGigroupSource(),
    createUmanaSource(),
    createOracleSource(),
    createAvatureSource(),
    createManpowerSource(),
    createWorkdaySource(),
    createSynergieSource(),
    createAtsSource(),
    createIprogrammatoriSource(),
  ],
});
