import type { ReactNode } from 'react';
import { ActionButton } from '../../apps/web/src/components/ui/action-button.tsx';
import { Dialog } from '../../apps/web/src/components/ui/dialog.tsx';
import { useNarrow } from '../../apps/web/src/lib/use-narrow.ts';
import { m } from './copy.ts';

/** RegistryButton as the form's submit button: Enter in a field presses it. */
export function SubmitButton({
  label,
  action,
  disabled,
}: {
  label: string;
  action: () => Promise<unknown>;
  disabled: boolean;
}) {
  return (
    <ActionButton
      type="submit"
      action={action}
      aria-label={label}
      label={label}
      disabled={disabled}
      labels={{ idle: label, pending: m.action_pending(), success: m.action_done(), error: m.tile_error() }}
      className="min-h-touch"
    />
  );
}

/** A short form: in the page on the desk, in the bottom drawer on the phone. */
export function PhoneDrawer({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}) {
  if (!useNarrow()) return open ? children : null;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={title}
      closeLabel={m.study_backlog_close()}
    >
      {children}
    </Dialog>
  );
}
