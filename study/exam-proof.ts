// Run by hand (plan 279, step P): questions from a folder of PDFs, three answers each, the judgments side by side.
// The output quotes the material: keep it out of any repository.
//   node modules.installed/study/exam-proof.ts <pdf folder> <questions> [output.md]
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { configFilePath, loadConfig } from '../../apps/server/src/core/config.ts';
import { run } from '../../apps/server/src/core/exec.ts';
import { llmGate } from '../../apps/server/src/core/llm-gate.ts';
import { z, type LlmCapability } from '../../apps/server/src/core/module.ts';
import { pdfText } from '../../apps/server/src/core/pdf-text.ts';
import { createIaService } from '../../apps/server/src/modules/ia/service.ts';
import { askQuestion, judgeAnswer, type ExamQuestion } from './exam-model.ts';
import { orderGroups, pageGroups, type ExamFile } from './exam.ts';
import { listMaterials } from './library.ts';

const answersSchema = z.object({ good: z.string(), half: z.string(), wrong: z.string() });
const kinds = [
  ['good', 'Risposta buona', 'centrata'],
  ['half', 'Risposta a metà', 'incompleta'],
  ['wrong', 'Risposta sbagliata', 'sbagliata'],
] as const;

async function sampleAnswers(llm: LlmCapability, question: ExamQuestion, pages: string) {
  const { text } = await llm.chat(
    {
      messages: [
        {
          role: 'user',
          content: `Scrivi tre risposte da studente, in italiano parlato e con parole diverse dal testo, a questa domanda d'esame. "good": completa e giusta. "half": giusta ma ne manca una parte importante. "wrong": sicura di sé ma con un errore di concetto. Rispondi solo con JSON {"good","half","wrong"}.\n\nDomanda: ${question.question}\nPunti: ${question.points.join('; ')}\nPagine:\n${pages}`,
        },
      ],
      format: z.toJSONSchema(answersSchema),
    },
    { feature: 'study.exam.proof', lane: 'cloud-first', cloudTimeoutMs: 60_000 },
  );
  return answersSchema.parse(JSON.parse(text.replace(/^\s*```(?:json)?\s*|\s*```\s*$/gu, '')));
}

export async function prove(llm: LlmCapability, files: ExamFile[], count: number) {
  const groups = orderGroups(pageGroups(files));
  if (!groups.length) throw new Error('No page with enough text');
  const out = ['# Prova di Interrogami', ''];
  let asked = 0;
  for (let index = 0; asked < count && index < count * 3; index++) {
    const group = groups[index % groups.length];
    const source = `${group.file}, pagine ${group.pages.map((page) => page.page).join(' e ')}`;
    const question = await askQuestion(llm, group.pages);
    if (!question.ok) {
      out.push(`> Domanda scartata (${source}): ${question.reason}`, '');
      continue;
    }
    asked++;
    const { value } = question;
    out.push(`## ${asked}. ${value.question}`, '', `Da: ${source}`, '');
    out.push(...value.points.map((point) => `- ${point}`), '', `Citazione (p. ${value.page}): ${value.quote}`, '');
    let answers;
    try {
      answers = await sampleAnswers(llm, value, group.pages.map((page) => page.text).join('\n\n'));
    } catch {
      out.push('Risposte di prova non generate.', '');
      continue;
    }
    for (const [key, title, expected] of kinds) {
      const answer = answers[key];
      const judged = await judgeAnswer(llm, { ...value, pages: group.pages, answer });
      out.push(`### ${title} (attesa: ${expected})`, '', answer, '');
      if (!judged.ok) {
        out.push(`**Valutazione non disponibile** (${judged.reason})`, '');
        continue;
      }
      const j = judged.value;
      out.push(`**Esito: ${j.outcome}**`, '', `- Giusto: ${j.right}`, `- Mancava: ${j.missing}`);
      out.push(`- Non chiarito: ${j.unsettled}`, `- Citazione (p. ${j.page}): ${j.quote}`);
      out.push(`- Approfondimento: ${j.followUp ?? ''}`, '');
    }
  }
  return out.join('\n');
}

async function main() {
  const [folder, amount, output] = process.argv.slice(2);
  const count = Number(amount);
  if (!folder || !Number.isInteger(count) || count < 1)
    throw new Error('Usage: exam-proof.ts <pdf folder> <questions> [output.md]');
  const config = loadConfig(configFilePath());
  const ia = createIaService({
    config: config.assistant,
    fetch,
    gate: llmGate,
    log: { warn: (details, message) => console.warn(message, details) },
  });
  const root = resolve(folder);
  const files: ExamFile[] = [];
  for (const entry of await listMaterials([root])) {
    const text = await pdfText(join(root, entry.path), run);
    if (text.ok) files.push({ folder: 0, path: entry.path, file: basename(entry.path), pages: text.pages });
    else console.warn(`Skipped ${entry.path}: ${text.reason}`);
  }
  const target = resolve(output ?? join(tmpdir(), `exam-proof-${randomUUID().slice(0, 8)}.md`));
  // `wx`: an earlier proof, or any other file, is never overwritten.
  await writeFile(target, await prove(ia.capability, files, count), { flag: 'wx', mode: 0o600 });
  process.stdout.write(`${target}\n`);
}

if (import.meta.main)
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Proof failed');
    process.exitCode = 1;
  });
