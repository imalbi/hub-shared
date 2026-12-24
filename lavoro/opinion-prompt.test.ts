import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CloudLimiterError,
  LlmHttpError,
  LlmUnavailableError,
  peerOffline,
  receivedError,
  type LlmCapability,
  type LlmChatInput,
  type LlmChatResult,
  type LlmOptions,
} from '../../apps/server/src/core/module.ts';
import { LlmGateError } from '../../apps/server/src/core/llm-gate.ts';
import {
  classifyLlmFailure,
  dropSettledCodes,
  fetchOpinion,
  opinionFailure,
  opinionInput,
  opinionSchema,
  PARERE_CLOUD_TIMEOUT_MS,
  PARERE_LOCAL_TIMEOUT_MS,
  PARERE_RESERVE,
  possibilityOf,
  promptVersion,
  stripCodeFence,
  type Opinion,
} from './opinion-prompt.ts';

const input = opinionInput('Profilo inventato senza contatti', {
  title: 'Sviluppatore',
  company: 'Esempio',
  location: 'Italia',
  workMode: 'remote',
  description: 'Retribuzione 30.000 euro',
  reasons: ['remote +2'],
});
const valid = {
  codes: ['domain', 'location'],
  verdict: 'alta',
  why: 'Compatibile',
  fit: ['Ruolo'],
  contro: [],
  next: 'Scrivi al referente',
  unverified: ['Azienda'],
};
const signal = new AbortController().signal;

type RecordedCall = { input: LlmChatInput; options: LlmOptions };

function fakeLlm(
  respond: (call: RecordedCall) => LlmChatResult | Promise<LlmChatResult>,
  lanes = { local: true, cloud: true },
): { llm: LlmCapability; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const llm: LlmCapability = {
    lanes: () => lanes,
    async chat(chatInput, options) {
      const call = { input: chatInput, options };
      calls.push(call);
      return await respond(call);
    },
    async chatStream() {
      throw new Error('chatStream not used');
    },
  };
  return { llm, calls };
}

const okResult = (text: string, model = 'qwen-cloud-test', lane: 'cloud' | 'local' = 'cloud'): LlmChatResult => ({
  text,
  calls: [],
  lane,
  model,
});

void test('official bando text is included in the current version and labelled in the prompt', async () => {
  const withBando = opinionInput(input.profile, { ...input.posting, bando: 'Diploma inventato' });
  assert.equal(withBando.version, 13);
  assert.equal(withBando.posting.bando, 'Diploma inventato');
  assert.notDeepEqual(withBando, input);
  const { llm, calls } = fakeLlm(() => okResult(JSON.stringify(valid)));
  await fetchOpinion(llm, withBando, { signal });
  const prompt = calls[0]?.input.messages[0]?.content ?? '';
  assert.ok(prompt.includes('Diploma inventato'));
  assert.ok(prompt.includes('testo ufficiale del bando'));
});

void test('fetchOpinion calls llm.chat with cloud-first, high reasoning, per-lane timeouts, schema and returns model', async () => {
  const { llm, calls } = fakeLlm(() => okResult(JSON.stringify(valid), 'qwen/qwen3-next', 'cloud'));
  const result = await fetchOpinion(llm, input, { signal, reserve: PARERE_RESERVE });
  assert.deepEqual(result, { opinion: valid, model: 'qwen/qwen3-next', lane: 'cloud' });
  const call = calls[0];
  assert.ok(call);
  assert.equal(call.options.feature, 'lavoro.parere');
  assert.equal(call.options.lane, 'cloud-first');
  assert.equal(call.options.reserve, PARERE_RESERVE);
  assert.equal(call.options.reasoningEffort, 'high');
  assert.equal(call.options.localTimeoutMs, PARERE_LOCAL_TIMEOUT_MS);
  assert.equal(call.options.cloudTimeoutMs, PARERE_CLOUD_TIMEOUT_MS);
  assert.equal(call.options.signal, signal);
  assert.equal(call.input.numCtx, 16384);
  assert.equal(call.input.temperature, 0.2);

  const prompt = call.input.messages[0]?.content ?? '';
  assert.ok(prompt.includes(input.profile));
  assert.ok(prompt.includes('Retribuzione 30.000 euro'));
  assert.ok(prompt.includes('punteggi automatici'));
  assert.ok(prompt.includes('alternativa equivalente e preferenziale'));
  assert.ok(prompt.includes('non dire che manca se è dichiarata'));
  assert.ok(prompt.includes('Una sede tra più sedi possibili'));
  assert.ok(prompt.includes("se l'annuncio non la nomina, non parlarne"));
  assert.ok(prompt.includes("Usa degree solo se l'annuncio chiede una laurea obbligatoria"));

  const format = call.input.format;
  assert.ok(format && typeof format === 'object');
  const properties = Reflect.get(format, 'properties');
  const required = Reflect.get(format, 'required');
  assert.ok(Array.isArray(required) && required.includes('codes'));
  assert.deepEqual(Reflect.get(Reflect.get(properties, 'verdict'), 'enum'), ['alta', 'media', 'bassa', 'fuori']);
  const codesSchema = Reflect.get(properties, 'codes');
  assert.deepEqual(Reflect.get(Reflect.get(codesSchema, 'items'), 'enum'), [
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
  ]);
  assert.equal(Reflect.get(codesSchema, 'maxItems'), 3);
});

void test('fenced JSON is unwrapped before parsing', async () => {
  assert.equal(stripCodeFence('```json\n{"a":1}\n```'), '{"a":1}');
  const { llm } = fakeLlm(() => okResult('```json\n' + JSON.stringify(valid) + '\n```', 'local-model', 'local'));
  const result = await fetchOpinion(llm, input, { signal });
  assert.deepEqual(result.opinion, valid);
  assert.equal(result.model, 'local-model');
  assert.equal(result.lane, 'local');
});

void test('malformed JSON, an unknown verdict and invalid codes are rejected', async () => {
  for (const text of [
    '{',
    JSON.stringify({ ...valid, verdict: 'forse' }),
    JSON.stringify({ ...valid, verdict: 'candidati' }),
    JSON.stringify({ ...valid, codes: ['unknown'] }),
    JSON.stringify({ ...valid, codes: ['domain', 'domain'] }),
    JSON.stringify({ ...valid, codes: ['domain', 'location', 'salary', 'other'] }),
  ]) {
    const { llm } = fakeLlm(() => okResult(text));
    await assert.rejects(fetchOpinion(llm, input, { signal }));
  }
});

void test('an answer that names a profile constraint is accepted', async () => {
  const quoting = { ...valid, why: 'Sede: Roma' };
  const { llm } = fakeLlm(() => okResult(JSON.stringify(quoting)));
  assert.deepEqual((await fetchOpinion(llm, { ...input, profile: 'Roma' }, { signal })).opinion, quoting);
});

void test('an omitted codes field defaults to an empty array', async () => {
  const { codes: _codes, ...old } = valid;
  const { llm } = fakeLlm(() => okResult(JSON.stringify(old)));
  assert.deepEqual((await fetchOpinion(llm, input, { signal })).opinion, { ...old, codes: [] });
});

void test("the prompt states today's date so past dates are not read as future", async () => {
  const { llm, calls } = fakeLlm(() => okResult(JSON.stringify(valid)));
  await fetchOpinion(llm, input, { signal, now: new Date(2026, 10, 12, 20) });
  assert.match(calls[0]?.input.messages[0]?.content ?? '', /Oggi è il 2026-11-12/);
});

void test('the prompt text describes each answer field directly in the prompt', async () => {
  const { llm, calls } = fakeLlm(() => okResult(JSON.stringify(valid)));
  await fetchOpinion(llm, input, { signal });
  const prompt = calls[0]?.input.messages[0]?.content ?? '';
  for (const field of ['codes', 'verdict', 'why', 'fit', 'contro', 'next', 'unverified'])
    assert.match(prompt, new RegExp(`^- ${field}: `, 'm'));
  assert.match(prompt, /Mai un codice/);
});

void test('P1 a new answer parses with each of the four values and the current prompt version', async () => {
  assert.equal(promptVersion, 13);
  for (const verdict of ['alta', 'media', 'bassa', 'fuori']) {
    const answer = { ...valid, verdict };
    const { llm } = fakeLlm(() => okResult(JSON.stringify(answer)));
    assert.deepEqual((await fetchOpinion(llm, input, { signal })).opinion, answer);
  }
});

void test('P2 possibilityOf reads an old verdict through its codes and passes a new one through', () => {
  assert.equal(possibilityOf({ verdict: 'candidati', codes: [] }), 'alta');
  assert.equal(possibilityOf({ verdict: 'chiedi prima', codes: ['domain'] }), 'media');
  assert.equal(possibilityOf({ verdict: 'scarta', codes: ['salary'] }), 'fuori');
  assert.equal(possibilityOf({ verdict: 'scarta', codes: ['domain'] }), 'bassa');
  assert.equal(possibilityOf({ verdict: 'scarta', codes: [] }), 'bassa');
  for (const verdict of ['alta', 'media', 'bassa', 'fuori'] as const)
    assert.equal(possibilityOf({ verdict, codes: ['salary'] }), verdict);
});

void test('P3 the prompt holds the four values, Caso A/B and the missing-fact rule, and none of the old words', async () => {
  const { llm, calls } = fakeLlm(() => okResult(JSON.stringify(valid)));
  await fetchOpinion(llm, input, { signal });
  const prompt = (calls[0]?.input.messages[0]?.content ?? '').toLowerCase();
  for (const word of ['alta', 'media', 'bassa', 'fuori']) assert.ok(prompt.includes(`"${word}"`), word);
  assert.ok(prompt.includes('caso a ('));
  assert.ok(prompt.includes('caso b ('));
  assert.ok(prompt.includes('non abbassa mai la possibilità'));
  assert.ok(prompt.includes("senza mai suggerire di contattare l'azienda"));
  // v13 (owner, 2026-12-24): a required degree still in progress caps at bassa, and either accepted way of working is enough.
  assert.ok(prompt.includes('la possibilità è al massimo "bassa"'));
  assert.ok(prompt.includes('la laurea mancante da sola non è mai "fuori"'));
  assert.ok(prompt.includes('basta una delle due'));
  for (const old of ['candidati', 'chiedi prima', 'scarta']) assert.ok(!prompt.includes(old), old);
});

void test('the shared prompt takes qualifications only from the supplied profile', async () => {
  const { llm, calls } = fakeLlm(() => okResult(JSON.stringify(valid)));
  await fetchOpinion(llm, { ...input, profile: 'Diploma di esempio' }, { signal });
  const prompt = calls[0]?.input.messages[0]?.content ?? '';
  assert.ok(prompt.includes('Diploma di esempio'));
  assert.ok(!prompt.includes('Diploma di esempio'));
  assert.ok(!prompt.includes('90/100'));
});

void test('a place or mode the score already found compatible leaves the codes, unless the verdict is fuori', () => {
  const answer: Opinion = { ...valid, verdict: 'media', codes: ['location', 'work_mode', 'domain'] };
  assert.deepEqual(dropSettledCodes(answer, ['torino:+3 (sede)', 'hybrid:+1 (modalità)']).codes, ['domain']);
  assert.deepEqual(dropSettledCodes(answer, ['trasferte:-1 (descr.)']).codes, answer.codes);
  assert.deepEqual(dropSettledCodes({ ...answer, verdict: 'fuori' }, ['torino:+3 (sede)']).codes, answer.codes);
});

void test('Caso B covers engineering roles open to graduates without professional domain experience', async () => {
  const { llm, calls } = fakeLlm(() => okResult(JSON.stringify(valid)));
  await fetchOpinion(llm, input, { signal });
  const text = calls[0]?.input.messages[0]?.content ?? '';
  assert.ok(text.includes('anche se aperti a neolaureati'));
  assert.ok(text.includes('competenze affini o universitarie'));
  assert.ok(text.includes('RTOS'));
});

void test('a single unverified string is kept as a list of one', () => {
  assert.deepEqual(opinionSchema.parse({ ...valid, unverified: 'Sede' }).unverified, ['Sede']);
  assert.deepEqual(opinionSchema.parse({ ...valid, unverified: null }).unverified, []);
  assert.throws(() => opinionSchema.parse({ ...valid, unverified: 3 }));
});

void test('extra fit and contro lines are cut to the first four and five', () => {
  const lines = ['a', 'b', 'c', 'd', 'e', 'f'];
  const parsed = opinionSchema.parse({ ...valid, fit: lines, contro: lines });
  assert.deepEqual(parsed.fit, ['a', 'b', 'c', 'd']);
  assert.deepEqual(parsed.contro, ['a', 'b', 'c', 'd', 'e']);
});

void test('failure classification and log lines follow decision 2 and never leak sensitive values', async () => {
  assert.deepEqual(classifyLlmFailure(new LlmUnavailableError('cloud-first')), {
    retry: 'stop',
    reason: 'IA non impostata',
  });
  assert.deepEqual(classifyLlmFailure(new CloudLimiterError('limit')), {
    retry: 'after-delay',
    reason: 'quota IA esaurita',
  });
  assert.deepEqual(classifyLlmFailure(new CloudLimiterError('paused')), {
    retry: 'after-delay',
    reason: 'quota IA esaurita',
  });
  assert.deepEqual(classifyLlmFailure(new CloudLimiterError('http', { status: 429 })), {
    retry: 'after-delay',
    reason: 'quota IA esaurita',
  });
  assert.deepEqual(classifyLlmFailure(new CloudLimiterError('network')), {
    retry: 'immediate',
    reason: 'IA non raggiungibile',
  });
  assert.deepEqual(classifyLlmFailure(new CloudLimiterError('timeout')), {
    retry: 'immediate',
    reason: 'IA non raggiungibile',
  });
  assert.deepEqual(classifyLlmFailure(new CloudLimiterError('http', { status: 503 })), {
    retry: 'immediate',
    reason: 'IA non raggiungibile',
  });
  assert.deepEqual(classifyLlmFailure(new CloudLimiterError('http', { status: 401 })), {
    retry: 'stop',
    reason: 'IA non raggiungibile',
  });
  assert.deepEqual(classifyLlmFailure(new LlmHttpError(502)), {
    retry: 'immediate',
    reason: 'IA non raggiungibile',
  });
  assert.deepEqual(classifyLlmFailure(new LlmHttpError(400)), {
    retry: 'skip',
    reason: 'http 400',
  });
  // An older node sends only code and text: the hub rebuilds the error with its reason.
  for (const offline of [peerOffline(), receivedError('PRECONDITION_FAILED', 'Peer node offline')]) {
    assert.deepEqual(classifyLlmFailure(offline), { retry: 'immediate', reason: 'IA non raggiungibile' });
    assert.equal(opinionFailure(offline), 'peer offline');
  }
  assert.deepEqual(classifyLlmFailure(new LlmGateError('timeout')), {
    retry: 'immediate',
    reason: 'IA non raggiungibile',
  });
  assert.deepEqual(classifyLlmFailure(new LlmGateError('cap')), {
    retry: 'stop',
    reason: 'limite giornaliero',
  });
  assert.deepEqual(classifyLlmFailure(new SyntaxError('bad json')), {
    retry: 'skip',
    reason: 'answer is not JSON',
  });

  assert.equal(opinionFailure(new LlmUnavailableError('cloud-first')), 'llm unavailable');
  assert.equal(opinionFailure(new CloudLimiterError('limit')), 'cloud limit');
  assert.equal(
    opinionFailure(new CloudLimiterError('http', { status: 503, detail: `secret ${input.profile}` })),
    'cloud http 503',
  );
  assert.equal(opinionFailure(new LlmHttpError(404)), 'http 404');
  assert.equal(opinionFailure(new LlmGateError('timeout')), 'gate timeout');
  assert.equal(opinionFailure(new LlmGateError('cap')), 'gate cap');

  const { llm } = fakeLlm(() => okResult(JSON.stringify({ ...valid, verdict: input.profile })));
  const err = await fetchOpinion(llm, input, { signal }).catch((e: unknown) => e);
  const parse = opinionFailure(err);
  assert.equal(parse, 'invalid answer at verdict (invalid_value)');
  assert.ok(!parse.includes(input.profile));
});
