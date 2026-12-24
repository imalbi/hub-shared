import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { checkAnchoring, stripLatexLines } from './anchor.ts';

const sourceTex = readFileSync(new URL('./fixtures/material/CV_Elena_Ferri_IT.tex', import.meta.url), 'utf8');
const profiloMd = readFileSync(new URL('./fixtures/material/profilo.md', import.meta.url), 'utf8');
const postingIt = readFileSync(new URL('./fixtures/posting-it.txt', import.meta.url), 'utf8');
const material = [sourceTex, profiloMd];

void test('A2: exact source draft raises no issues', () => {
  const result = checkAnchoring({
    draftTex: sourceTex,
    materialTexts: material,
    postingText: postingIt,
    targetCompany: 'Nuova Onda S.r.l.',
    targetRole: 'Sviluppatore Backend Junior',
  });
  assert.deepEqual(result.issues, []);
  assert.equal(result.ok, true);
});

void test('A2: plain reordering, rewording and equivalent date/number formats raise no issues', () => {
  const reordered = sourceTex
    .replace('Ago 2025 - Ago 2026', '08/2025 - agosto 2026')
    .replace('Feb 2024 - Lug 2025', '02/2024 - luglio 2025')
    .replace('1.200 utenti attivi', '1200 utenti')
    .replace('30\\%', '30,0\\%')
    .replace('2 progetti interni', 'due progetti interni')
    .replace(
      'Sviluppo di API REST in TypeScript per una piattaforma interna con 1200 utenti attivi.',
      'Realizzazione e cura di API REST in TypeScript per piattaforma interna (1200 utenti).',
    )
    .replace('Solstice Software S.r.l.', 'Solstice Software Srl')
    .replace(
      'Sviluppatrice Web',
      'Sviluppatore Backend Junior', // target role allowed from posting
    );

  const result = checkAnchoring({
    draftTex: reordered,
    materialTexts: material,
    postingText: postingIt,
    targetCompany: 'Nuova Onda S.r.l.',
    targetRole: 'Sviluppatore Backend Junior',
  });
  assert.deepEqual(result.issues, []);
});

void test('A2: catches invented date, year, number, employer and school with exact line number', () => {
  const lines = sourceTex.split('\n');
  const expIdx = lines.findIndex((l) => l.includes('Ago 2025 - Ago 2026'));
  const pctIdx = lines.findIndex((l) => l.includes('30\\%'));
  const empIdx = lines.findIndex((l) => l.includes('Officina Dati S.p.A.'));
  const schoolIdx = lines.findIndex((l) => l.includes('Istituto Tecnico Galilei'));
  assert.ok(expIdx >= 0 && pctIdx >= 0 && empIdx >= 0 && schoolIdx >= 0);

  lines[expIdx] = lines[expIdx].replace('Ago 2025', 'Set 2025');
  lines[pctIdx] = lines[pctIdx].replace('30\\%', '45\\%');
  lines[empIdx] = lines[empIdx].replace('Officina Dati S.p.A.', 'GlobalCorp S.p.A.');
  lines[schoolIdx] = lines[schoolIdx].replace('Istituto Tecnico Galilei', 'Politecnico di Milano');

  const result = checkAnchoring({
    draftTex: lines.join('\n'),
    materialTexts: material,
  });

  assert.equal(result.ok, false);
  assert.ok(
    result.issues.some((i) => i.kind === 'date' && i.line === expIdx + 1),
    `missing date issue at line ${expIdx + 1}: ${JSON.stringify(result.issues)}`,
  );
  assert.ok(
    result.issues.some((i) => i.kind === 'number' && i.line === pctIdx + 1 && i.value.includes('45')),
    `missing number issue at line ${pctIdx + 1}: ${JSON.stringify(result.issues)}`,
  );
  assert.ok(
    result.issues.some((i) => i.kind === 'entity' && i.line === empIdx + 1 && i.value.includes('GlobalCorp')),
    `missing employer issue at line ${empIdx + 1}: ${JSON.stringify(result.issues)}`,
  );
  assert.ok(
    result.issues.some((i) => i.kind === 'entity' && i.line === schoolIdx + 1 && i.value.includes('Politecnico')),
    `missing school issue at line ${schoolIdx + 1}: ${JSON.stringify(result.issues)}`,
  );
});

void test('A2: catches invented year and cross-mixed school name', () => {
  const mixed = sourceTex.replace('2019 - 2024', '2018 - 2024').replace(
    'Istituto Tecnico Galilei',
    'Universit\\`a di Galilei', // mixed tokens from material, not a real entity in material
  );
  const result = checkAnchoring({ draftTex: mixed, materialTexts: material });
  assert.ok(result.issues.some((i) => i.kind === 'date' && i.value.includes('2018')));
  assert.ok(result.issues.some((i) => i.kind === 'entity' && i.value.toLowerCase().includes('galilei')));
});

void test('A2: reports posting-only words and numbers, allows target role and company in header', () => {
  const drafted = sourceTex
    .replace('Sviluppatrice Web\\\\', 'Sviluppatore Backend Junior\\\\')
    .replace('TypeScript, JavaScript, SQL', 'TypeScript, JavaScript, SQL, Kubernetes, Docker, RIF-402');

  const result = checkAnchoring({
    draftTex: drafted,
    materialTexts: material,
    postingText: postingIt,
    targetCompany: 'Nuova Onda S.r.l.',
    targetRole: 'Sviluppatore Backend Junior',
  });

  assert.deepEqual(
    result.issues.map((i) => [i.kind, i.value]),
    [['number', '402']],
  );
  // Words taken from the posting are shown to the owner, they do not block.
  assert.deepEqual(
    result.review.map((i) => i.value),
    ['Kubernetes', 'Docker', 'RIF'],
  );
});

void test('A2: stripLatexLines removes comments, formatting and preamble while preserving line numbers', () => {
  const tex = [
    '\\documentclass{article}',
    '\\begin{document}',
    '% comment 2099 GlobalCorp',
    '\\textbf{Solstice} 50\\% \\href{https://evil.example/2099}{test}',
    '\\end{document}',
  ].join('\n');
  const lines = stripLatexLines(tex);
  assert.deepEqual(lines, [{ line: 4, text: 'Solstice 50% test' }]);
});

void test('A2: target company claimed as an employer is still flagged as entity', () => {
  const claimed = sourceTex.replace('Officina Dati S.p.A.', 'Nuova Onda S.r.l.');
  const result = checkAnchoring({
    draftTex: claimed,
    materialTexts: material,
    postingText: postingIt,
    targetCompany: 'Nuova Onda S.r.l.',
    targetRole: 'Sviluppatore Backend Junior',
  });
  assert.ok(result.issues.some((i) => i.kind === 'entity' && i.value.includes('Nuova Onda')));
});
