import { useState, type ReactNode } from 'react';
import { useMutation } from '@tanstack/react-query';
import { RegistryButton } from '../../apps/web/src/components/registry-button.tsx';
import { getToken } from '../../apps/web/src/lib/auth.ts';
import { m } from './copy.ts';
import { useStudyTRPC } from './use-study.ts';

/** A material as one pressable line: same look for a file, a note and a web page. */
export const MATERIAL_ROW =
  'flex min-h-touch w-full min-w-0 cursor-pointer items-center gap-md rounded-md text-left transition-colors hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none aria-busy:opacity-60';

async function openMaterialFile(
  openFile: () => Promise<{ fileId: string; name: string }>,
  tab: Window | null,
  page: number | undefined,
  onError: (message: string) => void,
) {
  try {
    const file = await openFile();
    const token = getToken();
    const response = await fetch(`/files/${file.fileId}${tab ? '?inline=1' : ''}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!response.ok) throw new Error(m.study_material_unavailable());
    const url = URL.createObjectURL(await response.blob());
    if (tab) tab.location.href = `${url}${page ? `#page=${page}` : ''}`;
    else {
      const link = document.createElement('a');
      link.href = url;
      link.download = file.name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
  } catch {
    tab?.close();
    onError(m.study_material_unavailable());
    throw new Error(m.study_material_unavailable());
  }
}

export function MaterialAction({
  path,
  folder,
  page,
  download = false,
  label,
  name,
  icon,
  iconOnly,
  row,
}: {
  path: string;
  folder?: number;
  page?: number;
  download?: boolean;
  /** Visible text; defaults to Apri or Scarica. */
  label?: string;
  /** Accessible name when it says more than the label. */
  name?: string;
  icon?: ReactNode;
  /** Shows only the icon; the accessible name stays the label or `name`. */
  iconOnly?: boolean;
  /** Content of a full-width row that opens the material wherever it is pressed, in place of the button. */
  row?: ReactNode;
}) {
  const [error, setError] = useState<string | null>(null);
  const trpc = useStudyTRPC();
  const open = useMutation(trpc.openMaterial.mutationOptions({ meta: { inlineError: true } }));
  async function act() {
    setError(null);
    const tab = download ? null : window.open('', '_blank');
    if (!download && !tab) {
      setError(m.study_material_popup_blocked());
      throw new Error(m.study_material_popup_blocked());
    }
    await openMaterialFile(() => open.mutateAsync({ path, folder }), tab, page, setError);
  }
  if (row)
    return (
      <div className="flex min-w-0 flex-col gap-xs">
        <button
          type="button"
          className={MATERIAL_ROW}
          aria-label={name}
          aria-busy={open.isPending || undefined}
          onClick={() => {
            // The alert below already says what went wrong.
            if (!open.isPending) void act().catch(() => undefined);
          }}
        >
          {row}
        </button>
        {error && <p role="alert">{error}</p>}
      </div>
    );
  return (
    <>
      <RegistryButton
        secondary
        label={label ?? (download ? m.study_download() : m.study_open_material())}
        name={name}
        icon={icon}
        iconOnly={iconOnly}
        action={act}
      />
      {error && <p role="alert">{error}</p>}
    </>
  );
}
