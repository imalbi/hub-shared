import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { eq, inArray } from '../../apps/server/src/core/module-db.ts';
import { localDay } from '../../apps/server/src/core/day.ts';
import type { Run } from '../../apps/server/src/core/exec.ts';
import type { ModuleSearchSource, SearchRow } from '../../apps/server/src/core/module.ts';
import type { Db } from '../../apps/server/src/db/index.ts';
import { createPageReader, listMaterials, resolveMaterial } from './library.ts';
import { planShape } from './plan.ts';
import { days, plans, progress, resources } from './schema.ts';

const dayShape = planShape.shape.days.element;
// Raise it when `rows` gives something different from the same data: the index on disk outlives a new release and is
// read again only when the version changes.
const ROWS_FORMAT = 3;

const headerShape = planShape.omit({ days: true });

async function listResolvedMaterials(materialDirs: string[]) {
  const items = await listMaterials(materialDirs);
  const resolved: Array<{ folder: number; path: string; realPath: string; signature: string }> = [];
  for (const item of items) {
    try {
      const target = await resolveMaterial(materialDirs, item.path, item.folder);
      resolved.push({ folder: item.folder, path: item.path, realPath: target.path, signature: target.signature });
    } catch {
      // Unreadable or removed material leaves the remaining PDFs searchable.
    }
  }
  return resolved;
}

function normalizeDay(value: string | undefined): string | null {
  const at = new Date(value ?? '');
  // `doneAt` is a UTC instant: the day is the one on the owner's clock.
  return Number.isNaN(at.getTime()) ? null : localDay(at);
}

export function createStudySearchSource({
  db,
  materialDirs,
  run,
  reader = createPageReader(run),
}: {
  db: Db;
  materialDirs: string[];
  run: Run;
  reader?: ReturnType<typeof createPageReader>;
}): ModuleSearchSource {
  async function version(): Promise<string> {
    const hash = createHash('sha256').update(`format:${ROWS_FORMAT}|`);
    const activePlans = db
      .select({ id: plans.id, version: plans.version, header: plans.header })
      .from(plans)
      .where(eq(plans.active, true))
      .orderBy(plans.id)
      .all();
    hash.update(`plans:${JSON.stringify(activePlans)}`);

    const ids = activePlans.map((plan) => plan.id);
    if (ids.length > 0) {
      const planDays = db
        .select({ planId: days.planId, id: days.id, data: days.data })
        .from(days)
        .where(inArray(days.planId, ids))
        .orderBy(days.planId, days.position)
        .all();
      hash.update(`|days:${JSON.stringify(planDays)}`);

      const notesAndDone = db
        .select({ planId: progress.planId, kind: progress.kind, id: progress.id, value: progress.value })
        .from(progress)
        .where(inArray(progress.planId, ids))
        .orderBy(progress.planId, progress.kind, progress.id)
        .all()
        .filter((row) => row.kind === 'note' || row.kind === 'doneAt');
      hash.update(`|progress:${JSON.stringify(notesAndDone)}`);
    }

    const resourceRows = db
      .select({
        id: resources.id,
        planId: resources.planId,
        subjectId: resources.subjectId,
        title: resources.title,
        kind: resources.kind,
        body: resources.body,
        url: resources.url,
        path: resources.path,
        revision: resources.revision,
      })
      .from(resources)
      .orderBy(resources.position)
      .all();
    hash.update(`|resources:${JSON.stringify(resourceRows)}`);

    const materials = await listResolvedMaterials(materialDirs);
    for (const item of materials) {
      hash.update(`|pdf:${item.folder}:${item.path}:${item.signature}`);
    }
    return hash.digest('hex');
  }

  async function rows(): Promise<SearchRow[]> {
    const out: SearchRow[] = [];
    const activePlans = db
      .select({ id: plans.id, header: plans.header })
      .from(plans)
      .where(eq(plans.active, true))
      .orderBy(plans.id)
      .all();
    const subjectNames = new Map<string, string>();
    for (const plan of activePlans) {
      const header = headerShape.parse(JSON.parse(plan.header));
      for (const subject of header.subjects) subjectNames.set(`${plan.id}:${subject.id}`, subject.name);
    }

    const ids = activePlans.map((plan) => plan.id);
    if (ids.length > 0) {
      const progressRows = db.select().from(progress).where(inArray(progress.planId, ids)).all();
      const notesByDay = new Map<string, string>();
      const doneByDay = new Map<string, string>();
      for (const row of progressRows) {
        const key = `${row.planId}/${row.id}`;
        if (row.kind === 'note') notesByDay.set(key, row.value);
        if (row.kind === 'doneAt' && row.value) doneByDay.set(key, row.value);
      }

      const dayRows = db
        .select({ planId: days.planId, id: days.id, data: days.data })
        .from(days)
        .where(inArray(days.planId, ids))
        .orderBy(days.planId, days.position)
        .all();
      for (const row of dayRows) {
        const parsed = dayShape.safeParse(JSON.parse(row.data));
        if (!parsed.success) continue;
        const day = parsed.data;
        const key = `${row.planId}/${day.id}`;
        const subjectName = subjectNames.get(`${row.planId}:${day.subject}`);
        const note = notesByDay.get(key);
        const stepLines = day.blocks.flatMap((block) => [block.title, ...block.steps.map((step) => step.text)]);
        const text = [subjectName, day.title, ...stepLines, day.check, note]
          .filter((part): part is string => typeof part === 'string' && part.length > 0)
          .join(' ');
        out.push({
          id: `day:${key}`,
          title: subjectName ? `${subjectName} - ${day.title}` : day.title,
          text,
          day: normalizeDay(doneByDay.get(key)),
          href: '/desk/studio?tab=piano',
        });
      }
    }

    for (const resource of db.select().from(resources).orderBy(resources.position).all()) {
      const text = [resource.title, resource.body, resource.url, resource.path]
        .filter((part) => part.length > 0)
        .join(' ');
      out.push({
        id: `res:${resource.id}`,
        title: resource.title,
        text,
        href: '/desk/studio?tab=libreria',
      });
    }

    const materials = await listResolvedMaterials(materialDirs);
    const livePaths = new Set<string>();
    const seen = new Set<string>();
    for (const item of materials) {
      livePaths.add(item.realPath);
      const extracted = await reader.read({ path: item.realPath, signature: item.signature });
      const pages = extracted.ok ? extracted.pages : [];
      const name = basename(item.path);
      for (const [index, pageText] of pages.entries()) {
        if (!pageText) continue;
        const pageNumber = index + 1;
        // The same PDF kept in two folders is one result per page, from the folder listed first.
        const copy = `${name}\0${pageText}`;
        if (seen.has(copy)) continue;
        seen.add(copy);
        const link = new URLSearchParams({
          tab: 'libreria',
          pdf: `${item.folder}:${item.path}`,
          page: String(pageNumber),
        });
        out.push({
          id: `pdf:${item.folder}:${item.path}#p${pageNumber}`,
          title: `${name} (p. ${pageNumber})`,
          text: pageText,
          href: `/desk/studio?${link}`,
        });
      }
    }
    reader.keep(livePaths);

    return out;
  }

  return { version, rows };
}
