import {
  CloudLimiterError,
  LlmHttpError,
  LlmUnavailableError,
  isPeerOffline,
  z,
  type LlmCapability,
  type LlmResolvedLane,
} from '../../apps/server/src/core/module.ts';
import { LlmGateError } from '../../apps/server/src/core/llm-gate.ts';
import { extractSalary } from './salary.ts';

export const reasonCodes = [
  'location',
  'work_mode',
  'salary',
  'domain',
  'seniority',
  'degree',
  'sales',
  'contract',
  'language',
  'other',
] as const;

export const possibilities = ['alta', 'media', 'bassa', 'fuori'] as const;
export type Possibility = (typeof possibilities)[number];
// Verdicts stored before prompt version 7; read only, through possibilityOf.
const legacyVerdicts = ['candidati', 'chiedi prima', 'scarta'] as const;
const constraintCodes: readonly string[] = ['location', 'work_mode', 'salary', 'sales', 'contract'];

export const opinionSchema = z.strictObject({
  codes: z
    .array(z.enum(reasonCodes))
    .max(3)
    .refine((codes) => new Set(codes).size === codes.length)
    .default([]),
  verdict: z.enum(possibilities),
  why: z.string().min(1),
  // Prompt v11 moved satisfied facts out of contro and Strata then wrote 5-6 fit lines (2026-12-07): keep the first ones.
  fit: z.preprocess((value) => (Array.isArray(value) ? value.slice(0, 4) : value), z.array(z.string().min(1))),
  contro: z.preprocess((value) => (Array.isArray(value) ? value.slice(0, 5) : value), z.array(z.string().min(1))),
  next: z.string().min(1),
  // Without a response format Strata once sent one string instead of a list (2026-12-07): keep it as a list of one.
  unverified: z.preprocess(
    (value) => (typeof value === 'string' ? [value] : value === null ? [] : value),
    z.array(z.string().min(1)),
  ),
});
export type Opinion = z.output<typeof opinionSchema>;
/** What the database may hold: a new answer or one from before version 7. */
export const storedOpinionSchema = opinionSchema.extend({ verdict: z.enum([...possibilities, ...legacyVerdicts]) });
export type StoredOpinion = z.output<typeof storedOpinionSchema>;

/** The one reader of a verdict: an old answer maps to a Possibilità, a new one passes through. No stored row is rewritten. */
export function possibilityOf(opinion: Pick<StoredOpinion, 'verdict' | 'codes'>): Possibility {
  switch (opinion.verdict) {
    case 'candidati':
      return 'alta';
    case 'chiedi prima':
      return 'media';
    case 'scarta':
      return opinion.codes.some((code) => constraintCodes.includes(code)) ? 'fuori' : 'bassa';
    default:
      return opinion.verdict;
  }
}
export const promptVersion = 13;
export const PARERE_LOCAL_TIMEOUT_MS = 240_000;
export const PARERE_CLOUD_TIMEOUT_MS = 120_000;
export const PARERE_LIMIT_RETRY_MS = 60_000;
export const PARERE_RESERVE = 5;
/** How many Pareri of a batch may be in flight on the cloud; the real limit is the profile's calls per minute. */
export const PARERI_TOGETHER = 30;

export type OpinionPosting = {
  title: string;
  company: string;
  location: string;
  workMode: string | null;
  description: string | null;
  reasons: string[];
  bando?: string;
};

export function opinionInput(profile: string, posting: OpinionPosting) {
  return {
    version: promptVersion,
    profile,
    posting: { ...posting, salary: extractSalary(posting.description) },
  };
}

const text = (description: string) => ({ type: 'string', minLength: 1, description });
const list = (description: string, maxItems?: number) => ({
  type: 'array',
  items: { type: 'string', minLength: 1 },
  description,
  ...(maxItems ? { maxItems } : {}),
});
const schema = {
  type: 'object',
  properties: {
    codes: { type: 'array', items: { type: 'string', enum: reasonCodes }, maxItems: 3 },
    verdict: { type: 'string', enum: possibilities },
    why: text('Una frase sul perché della Possibilità o del vincolo violato.'),
    fit: list('Punti a favore, al massimo 4.', 4),
    contro: list('Punti contro, al massimo 5.', 5),
    next: text(
      "Una sola azione concreta che il proprietario fa da solo in meno di due minuti, sempre presente anche se il verdetto è fuori. Mai scrivere all'azienda.",
    ),
    unverified: list('Cosa non hai potuto verificare.'),
  },
  required: ['codes', 'verdict', 'why', 'fit', 'contro', 'next', 'unverified'],
};

// Ollama constrains the shape with the schema but never shows the model its descriptions: without this text a local
// model filled fit and contro with reason codes (prompt version 6, kept in 7).
const answerFields = `Campi della risposta JSON:
- codes: fino a tre codici tra quelli elencati sopra; sono l'unico posto dove vanno i codici.
- verdict: alta, media, bassa oppure fuori.
- why: una frase sul perché del verdetto.
- fit: fino a 4 frasi brevi in italiano, ciascuna un fatto dell'annuncio che corrisponde al profilo (per esempio "Full remote dall'Italia, compatibile con il vincolo di sede"). Mai un codice.
- contro: fino a 5 frasi brevi in italiano, ciascuna un fatto dell'annuncio che va contro il profilo, con il dato concreto (anni richiesti, sede, cifra). Solo fatti che vanno contro: un requisito soddisfatto o non richiesto va in fit o da nessuna parte. Un dato che manca non è un contro: va in unverified. Un requisito solo preferenziale va scritto come preferenziale. La laurea va in contro solo se l'annuncio la chiede come obbligatoria: se l'annuncio non la nomina, non parlarne. Mai un codice.
- next: una sola azione concreta che il proprietario fa da solo in meno di due minuti. Con bassa o fuori è archiviare l'annuncio; con alta o media è aprire il bando o preparare la candidatura. Mai scrivere o telefonare all'azienda per chiedere requisiti o idoneità.
- unverified: i dati che servono e l'annuncio non dice.
Scrivi solo in italiano, senza parole inglesi tranne i nomi di tecnologie e di ruoli: mai verbi o parole comuni inglesi dentro una frase italiana (per esempio worked, listed, additionally). Non citare i nomi dei campi JSON dell'offerta (per esempio workMode o salary).`;

export type FetchOpinionResult = {
  opinion: Opinion;
  model: string;
  lane: LlmResolvedLane;
};

export function stripCodeFence(text: string): string {
  return text.replace(/^\s*```(?:json)?\s*/u, '').replace(/\s*```\s*$/u, '');
}

export async function fetchOpinion(
  llm: LlmCapability,
  input: ReturnType<typeof opinionInput>,
  options: { signal: AbortSignal; reserve?: number; lane?: 'cloud' | 'cloud-first'; now?: Date },
): Promise<FetchOpinionResult> {
  const now = options.now ?? new Date();
  // Models reason from their training cutoff: without today's date a job that ended last summer reads as future.
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const prompt = `Oggi è il ${today}: le date del profilo e dell'offerta fino a oggi sono passate. Valuta l'offerta in italiano.

Prima confronta i vincoli inderogabili del profilo con fatti espliciti dell'offerta. Usa "fuori" solo quando un fatto dichiarato viola un vincolo, spiegando quale. Se un dato manca o è ambiguo, scrivilo in unverified: non è una violazione e non abbassa mai la Possibilità. Le preferenze non sono vincoli e non abbassano la probabilità di richiamo: se la presenza è accettata non metterla nei contro. Una sede tra più sedi possibili non significa presenza obbligatoria in tutte; se la sede effettiva non è chiara, è da verificare. Non presumere che il remoto sia obbligatorio se il profilo accetta anche sedi raggiungibili: quando il profilo dice full remote oppure una sede raggiungibile, basta una delle due, quindi un lavoro tutto in presenza in una delle sedi accettate rispetta il vincolo. Se l'offerta limita esplicitamente la sede o la residenza a un'area esclusa dal profilo (un altro continente, un altro paese), è "fuori". Non giudicare distanze tra comuni e non mettere il pendolarismo nei contro se la sede è accettata: se un comune non è nel profilo, va in unverified. Le ragioni con "(sede)" o "(modalità)" e un numero positivo dicono che sede e modalità sono già compatibili con il profilo: non vanno nei contro né in codes.

Poi valuta la Possibilità come stima qualitativa, non certezza di ricevere una risposta. "alta": requisiti centrali soddisfatti e nessuna lacuna significativa; "media": corrispondenza significativa con lacune o dubbi; "bassa": divario sostanziale nei requisiti centrali. Valuta insieme esperienza, competenze, autonomia e requisiti: pochi anni rispetto a quelli richiesti sono uno svantaggio, ma non portano automaticamente a "bassa". Se l'esperienza in un dominio specialistico è centrale e manca, considerala un divario reale. Non confondere un settore citato nella presentazione dell'azienda con il dominio richiesto dal ruolo. Le competenze trasversali non compensano un dominio specialistico mancante. Sii prudente: "alta" solo se nessun vincolo è violato, i requisiti centrali sono già nel profilo e gli anni richiesti non superano di molto quelli del profilo; nel dubbio scegli "media", mai "alta".
Applica esattamente uno di questi due casi mutuamente esclusivi:
- Caso A (concorsi pubblici, apprendistato, tirocini/stage, ruoli operativi, tecnici, elettrotecnici, IT/sistemistici o amministrativi entry-level che chiedono solo il diploma o non richiedono esperienza professionale specifica obbligatoria nel ruolo): NON applicare il controllo sull'esperienza lavorativa pregressa nel dominio. Se il diploma del profilo (titolo di studio dichiarato nel profilo e richiesto dall'offerta), i vincoli formali (sede, patente B, disponibilità a turni, età per apprendistato) e le competenze di base soddisfano quanto richiesto, assegna "alta" (oppure "media" se manca un requisito preferenziale rilevante o c'è un dubbio reale).
- Caso B (ruoli ingegneristici o specialistici in uno stack o dominio tecnico specifico, anche se aperti a neolaureati): applica in ordine queste regole pratiche: 1) se il linguaggio, la piattaforma o il dominio tecnico al centro del ruolo (quello del titolo o del primo requisito: per esempio C++, C#/.NET, Java, embedded, RTOS, automotive, SAP, PLC) non è nell'esperienza professionale del profilo, è "bassa", anche se il profilo ha competenze affini o universitarie (in particolare se manca anche la laurea richiesta); 2) se lo stack centrale del ruolo coincide con quello usato nel lavoro del profilo e l'offerta chiede al massimo due anni o è junior, è "alta", anche se manca qualche requisito secondario; 3) se l'offerta chiede più del doppio degli anni di esperienza professionale del profilo, è "bassa"; 4) altrimenti "media".
Un requisito che l'offerta elenca tra quelli richiesti non è preferenziale.
Laurea, regola che prevale sui due casi: se l'offerta la chiede come obbligatoria, il profilo non l'ha ancora e l'offerta non accetta in alternativa un diploma o un'esperienza che il profilo ha, la Possibilità è al massimo "bassa", anche se tutto il resto corrisponde. La laurea mancante da sola non è mai "fuori": è un requisito dell'offerta, non un vincolo del profilo.

Distingui obbligatorio, indicativo, alternativa equivalente e preferenziale: non trasformare un'alternativa o un plus in obbligo. Se è richiesto Java o Python e il profilo conosce Python, non scrivere che manca Java. Se non è richiesta una certificazione linguistica, non indicarne l'assenza come problema. Se gli anni sono indicativi o è accettata competenza equivalente, riportalo insieme al numero di anni. Confronta ogni competenza con l'intero profilo: non dire che manca se è dichiarata, ma distingui conoscenza da esperienza professionale. Non attribuire competenze, certificazioni o esperienze non dichiarate. Riporta le cifre e le condizioni senza inventarle. Individua etichette contraddette dal testo, come remoto non realmente remoto o junior con cinque anni di esperienza. Non inventare fatti sull'azienda.

Indica in codes fino a tre ragioni principali contro l'offerta, senza duplicati e in ordine di importanza, oppure un array vuoto: location sede, work_mode modalità, salary retribuzione, domain dominio, seniority esperienza, degree laurea, sales commerciale, contract contratto, language lingua, other altro. Usa degree solo se l'annuncio chiede una laurea obbligatoria. Indica un solo prossimo passo che il proprietario fa da solo in meno di due minuti, senza mai suggerire di contattare l'azienda.\n${answerFields}\nProfilo: ${input.profile}\nOfferta: ${JSON.stringify(input.posting)}\nIl campo bando, se presente, contiene il testo ufficiale del bando e può essere troncato. Le ragioni sono punteggi automatici del modulo e possono essere sbagliate.`;
  const result = await llm.chat(
    {
      messages: [{ role: 'user', content: prompt }],
      format: schema,
      // 16k tokens fit the longest bando (20k characters) plus profile.
      numCtx: 16384,
      temperature: 0.2,
    },
    {
      feature: 'lavoro.parere',
      lane: options.lane ?? 'cloud-first',
      ...(options.reserve !== undefined ? { reserve: options.reserve } : {}),
      reasoningEffort: 'high',
      localTimeoutMs: PARERE_LOCAL_TIMEOUT_MS,
      cloudTimeoutMs: PARERE_CLOUD_TIMEOUT_MS,
      signal: options.signal,
    },
  );
  const text = stripCodeFence(result.text);
  if (!text.trim()) throw new SyntaxError('empty response');
  // The answer may quote the profile on purpose (a constraint it breaks): it is loopback only, read by the owner.
  const opinion = dropSettledCodes(opinionSchema.parse(JSON.parse(text)), input.posting.reasons);
  return { opinion, model: result.model, lane: result.lane };
}

// A local model kept listing the office as a reason against even when the score had already found it compatible
// (prompt version 8 trial, 2026-11-17): a positive score for the place or the mode settles it.
export function dropSettledCodes(opinion: Opinion, reasons: string[]): Opinion {
  if (opinion.verdict === 'fuori') return opinion;
  const settled = (label: string) => reasons.some((reason) => new RegExp(`:\\+\\d+ \\(${label}\\)$`, 'u').test(reason));
  const drop = new Set([...(settled('sede') ? ['location'] : []), ...(settled('modalità') ? ['work_mode'] : [])]);
  return { ...opinion, codes: opinion.codes.filter((code) => !drop.has(code)) };
}

export type LlmFailurePlan =
  | { retry: 'after-delay'; reason: string }
  | { retry: 'immediate'; reason: string }
  | { retry: 'stop'; reason: string }
  | { retry: 'skip'; reason: string };

/** Failure policy for Pareri and mail check: limit/pause waits 60 s once, transient retries once at once, missing stops. */
export function classifyLlmFailure(error: unknown): LlmFailurePlan {
  if (error instanceof LlmUnavailableError) return { retry: 'stop', reason: 'IA non impostata' };
  if (error instanceof CloudLimiterError) {
    if (error.kind === 'limit' || error.kind === 'paused' || (error.kind === 'http' && error.status === 429)) {
      return { retry: 'after-delay', reason: 'quota IA esaurita' };
    }
    if (
      error.kind === 'network' ||
      error.kind === 'timeout' ||
      (error.kind === 'http' && (error.status === undefined || error.status >= 500))
    ) {
      return { retry: 'immediate', reason: 'IA non raggiungibile' };
    }
    if (error.kind === 'http' && (error.status === 401 || error.status === 403)) {
      return { retry: 'stop', reason: 'IA non raggiungibile' };
    }
    return { retry: 'skip', reason: opinionFailure(error) };
  }
  if (error instanceof LlmHttpError) {
    if (error.status === 429) return { retry: 'after-delay', reason: 'quota IA esaurita' };
    if (error.status === undefined || error.status >= 500)
      return { retry: 'immediate', reason: 'IA non raggiungibile' };
    if (error.status === 401 || error.status === 403) return { retry: 'stop', reason: 'IA non raggiungibile' };
    return { retry: 'skip', reason: opinionFailure(error) };
  }
  if (error instanceof LlmGateError) {
    if (error.reason === 'cap') return { retry: 'stop', reason: 'limite giornaliero' };
    return { retry: 'immediate', reason: 'IA non raggiungibile' };
  }
  if (isPeerOffline(error) || error instanceof TypeError) {
    return { retry: 'immediate', reason: 'IA non raggiungibile' };
  }
  if (error instanceof z.ZodError || error instanceof SyntaxError) {
    return { retry: 'skip', reason: opinionFailure(error) };
  }
  return { retry: 'skip', reason: opinionFailure(error) };
}

/** The cloud cannot answer. "Too many calls" is not that: the batch waits for its turn instead of asking the local model. */
export function isCloudDown(error: unknown) {
  return error instanceof CloudLimiterError && error.kind !== 'limit' && error.status !== 429;
}

/** One log-safe line for a failed Parere: codes and field paths, never the key, the profile or the posting. */
export function opinionFailure(error: unknown) {
  if (error instanceof LlmUnavailableError) return 'llm unavailable';
  if (isPeerOffline(error)) return 'peer offline';
  if (error instanceof CloudLimiterError)
    return error.status !== undefined ? `cloud ${error.kind} ${error.status}` : `cloud ${error.kind}`;
  if (error instanceof LlmHttpError) return error.status !== undefined ? `http ${error.status}` : 'http network';
  // LlmGateError keeps the default name 'Error': without this a gate timeout logs as a bare "Error".
  if (error instanceof LlmGateError) return `gate ${error.reason}`;
  if (error instanceof z.ZodError)
    return `invalid answer at ${error.issues.map((i) => `${i.path.join('.') || '(root)'} (${i.code})`).join(', ')}`;
  if (error instanceof SyntaxError) return 'answer is not JSON';
  return error instanceof Error ? error.name : 'unknown';
}
