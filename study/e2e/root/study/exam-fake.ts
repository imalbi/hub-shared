// A model and a pdftotext for the oral exam's spec: invented botany, and the answer's words choose the judgment.
import { basename } from 'node:path';
import type { LlmCapability } from '../../../../../apps/server/src/core/module.ts';

export const QUOTE = 'Attraverso gli stomi la foglia assorbe anidride carbonica e cede vapore acqueo.';
const page = (question: string) =>
  `Domanda: ${question}\n${QUOTE}\n${'La lamina raccoglie la luce e il picciolo la sostiene. '.repeat(30)}`;
// For the search's page dialog: a page with lines, one of images only, and a last one.
const FILES: Record<string, string[]> = {
  'Felci.pdf': ['Le felci non fanno fiori.\nSi riproducono con le spore.', '', 'I sori stanno sotto la fronda.'],
  'Foglia.pdf': [
    'Perché nelle foglie gli stomi si trovano soprattutto sulla pagina inferiore?',
    'Come fa la foglia a non perdere troppa acqua?',
    'A che cosa servono le nervature?',
  ].map(page),
  'Tessuti.pdf': [
    'Come sale la linfa grezza fino alle foglie?',
    'Che differenza c’è tra xilema e floema?',
    'A cosa serve il cambio?',
  ].map(page),
};

export function examPdfText(bin: string, args: readonly string[]) {
  const pages = bin === 'pdftotext' ? FILES[basename(args.at(-2) ?? '')] : undefined;
  return pages && Promise.resolve({ stdout: `${pages.join('\f')}\f`, stderr: '', code: 0 });
}

/**
 * "tutto" is centred, "a metà" incomplete with a follow-up, "silenzio" finds the model silent the first time, anything
 * else is wrong.
 */
export function examModel(): LlmCapability {
  const silenced = new Set<string>();
  return {
    lanes: () => ({ local: true, cloud: false }),
    chat(input, options) {
      const user = input.messages.at(-1)?.content ?? '';
      const number = Number(/^Pagina (\d+):/u.exec(user)?.[1]);
      const reply = (value: object) =>
        Promise.resolve({
          text: JSON.stringify({ ...value, quote: QUOTE, page: number }),
          calls: [],
          lane: 'local' as const,
          model: 'fake',
        });
      if (options.feature === 'study.exam.question')
        return reply({ question: /Domanda: (.*)/u.exec(user)?.[1] ?? '', points: ['acqua', 'gas'] });
      const answer = /<risposta-[0-9a-f]{8}>\n([\s\S]*?)\n<\/risposta-/u.exec(user)?.[1] ?? '';
      if (answer.includes('silenzio') && !silenced.has(answer)) {
        silenced.add(answer);
        return Promise.reject(new Error('silent'));
      }
      const right = answer.includes('tutto');
      const half = answer.includes('a metà');
      return reply({
        outcome: right ? 'centrata' : half ? 'incompleta' : 'sbagliata',
        right: right || half ? 'Meno sole diretto, quindi meno acqua persa.' : '',
        missing: right ? '' : 'Lo scambio dei gas: gli stomi restano aperti per far entrare CO₂.',
        unsettled: '',
        followUp: half ? 'E di notte, cosa fanno gli stomi?' : null,
      });
    },
    chatStream: () => Promise.reject(new Error('unused')),
  };
}
