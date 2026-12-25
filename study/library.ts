import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import type { Run } from '../../apps/server/src/core/exec.ts';
import type { Files } from '../../apps/server/src/core/files.ts';
import { TRPCError } from '../../apps/server/src/core/module.ts';
import { pdfText, type PdfTextResult } from '../../apps/server/src/core/pdf-text.ts';

function within(root: string, path: string) {
  const rel = relative(root, path);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

export async function listMaterials(dirs: string[]) {
  const results: { folder: number; folderName: string; path: string }[] = [];
  for (const [folder, dir] of dirs.entries()) {
    try {
      const root = await realpath(dir);
      async function visit(path: string) {
        for (const entry of await readdir(join(root, path), { withFileTypes: true })) {
          const name = join(path, entry.name);
          if (entry.isDirectory()) await visit(name);
          else if (entry.isFile() && entry.name.toLowerCase().endsWith('.pdf'))
            results.push({ folder, folderName: basename(root), path: name });
        }
      }
      await visit('');
    } catch {
      // An unavailable material folder leaves the other folders usable.
    }
  }
  return results.toSorted((a, b) => a.folder - b.folder || a.path.localeCompare(b.path));
}

export async function resolveMaterial(dirs: string[], path: string, folder?: number) {
  if (isAbsolute(path) || path.split(/[\\/]/).some((part) => part === '..') || !path.toLowerCase().endsWith('.pdf'))
    throw new TRPCError({ code: 'BAD_REQUEST' });
  for (const [index, dir] of dirs.entries()) {
    if (folder !== undefined && folder !== index) continue;
    try {
      const root = await realpath(dir);
      const file = await realpath(join(root, path));
      if (!within(root, file)) continue;
      const info = await stat(file);
      if (!info.isFile()) continue;
      if (info.size > MAX_MATERIAL_BYTES) throw new TRPCError({ code: 'PAYLOAD_TOO_LARGE' });
      return { path: file, signature: `${info.size}:${info.mtimeMs}:${info.ctimeMs}` };
    } catch (error) {
      if (error instanceof TRPCError) throw error;
      // Try the next configured folder.
    }
  }
  throw new TRPCError({ code: 'NOT_FOUND' });
}

const MAX_MATERIAL_BYTES = 100 * 1024 * 1024;

/** Page texts by file, shared by the search index and the page reader; a changed file is read again. */
export function createPageReader(run: Run) {
  const cache = new Map<string, { signature: string; result: PdfTextResult }>();
  return {
    async read(file: { path: string; signature: string }) {
      const cached = cache.get(file.path);
      if (cached?.signature === file.signature) return cached.result;
      const result = await pdfText(file.path, run);
      if (result.ok || result.reason !== 'missing-tool') cache.set(file.path, { signature: file.signature, result });
      return result;
    },
    forget: (path: string) => void cache.delete(path),
    keep(paths: ReadonlySet<string>) {
      for (const path of cache.keys()) if (!paths.has(path)) cache.delete(path);
    },
  };
}

/** One page of a listed PDF. The input only picks among the listed files, it is never joined into a path. */
export async function readMaterialPage(
  dirs: string[],
  reader: ReturnType<typeof createPageReader>,
  input: { folder: number; path: string; page: number },
) {
  const item = (await listMaterials(dirs)).find((it) => it.folder === input.folder && it.path === input.path);
  if (!item) throw new TRPCError({ code: 'NOT_FOUND' });
  const file = await resolveMaterial(dirs, item.path, item.folder);
  const result = await reader.read(file);
  const found = { name: basename(item.path), page: input.page };
  // Only images: pdftotext gives no page count, so the asked page is the last one known.
  if (!result.ok && result.reason === 'no-text') return { ...found, pages: input.page, text: '' };
  if (!result.ok) {
    reader.forget(file.path);
    throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Cannot read the PDF text' });
  }
  const text = result.pages[input.page - 1];
  if (text === undefined) throw new TRPCError({ code: 'NOT_FOUND' });
  return { ...found, pages: result.pages.length, text };
}

export function createMaterialOpener(dirs: string[]) {
  type Entry = { signature: string; file: Promise<Awaited<ReturnType<Files['put']>>> };
  const cache = new Map<string, Entry>();
  async function open(files: Files, path: string, folder?: number): Promise<Awaited<ReturnType<Files['put']>>> {
    const source = await resolveMaterial(dirs, path, folder);
    const previous = cache.get(source.path);
    if (previous?.signature === source.signature) {
      const file = await previous.file;
      try {
        await files.get(file.fileId);
        return file;
      } catch {
        if (cache.get(source.path) === previous) cache.delete(source.path);
        return open(files, path, folder);
      }
    }
    async function copy() {
      const bytes = await readFile(source.path);
      if (bytes.byteLength > MAX_MATERIAL_BYTES) throw new TRPCError({ code: 'PAYLOAD_TOO_LARGE' });
      return files.put(bytes, { name: basename(source.path), mime: 'application/pdf' });
    }
    const entry = { signature: source.signature, file: copy() };
    cache.set(source.path, entry);
    if (cache.size > 50) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    try {
      return await entry.file;
    } catch (error) {
      if (cache.get(source.path) === entry) cache.delete(source.path);
      throw error;
    }
  }
  return open;
}
