import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCapabilityRegistry, defineModule, z } from '../../../../../apps/server/src/core/module.ts';
import base from '../../../server.ts';
import { examModel, examPdfText } from './exam-fake.ts';
// Inside this server's own folder: a server being prepared must not touch the one that is answering.
const studyDir = join(process.env.HUB_E2E_STORAGE ?? process.env.HUB_E2E_TMP ?? tmpdir(), 'study');
mkdirSync(join(studyDir, 'in-arrivo'), { recursive: true });
const studyMaterials = join(studyDir, 'materiali');
mkdirSync(studyMaterials, { recursive: true });
writeFileSync(
  join(studyMaterials, 'dispensa.pdf'),
  '%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>\nendobj\n4 0 obj\n<< /Length 0 >>\nstream\n\nendstream\nendobj\nxref\n0 5\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n0000000202 00000 n \ntrailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n251\n%%EOF\n',
);

export default defineModule({
  name: base.name,
  zones: base.zones,
  optional: base.optional,
  migrations: base.migrations,
  config: z.unknown(),
  settingsSchema: base.config,
  create(deps) {
    // The oral exam's model and the text of its two invented PDFs; every other call goes to the fake server's own.
    const own = createCapabilityRegistry();
    own.register('llm', examModel());
    return base.create({
      ...deps,
      capabilities: {
        ...deps.capabilities,
        get: (name) => own.get(name) ?? deps.capabilities.get(name),
      },
      run: (bin, args, options) => examPdfText(bin, args) ?? deps.run(bin, args, options),
      config: deps.config ?? { plansDir: studyDir, materialDirs: [studyMaterials] },
    });
  },
});
