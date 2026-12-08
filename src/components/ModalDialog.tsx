import { X } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';

interface ModalDialogProps {
  open: boolean;
  onClose: () => void;
  titleId: string;
  title: string;
  subtitle?: string;
  size?: 'default' | 'wide';
  children: ReactNode;
  footer?: ReactNode;
}

/**
 * Accessible modal dialog backed by the native HTML `<dialog>` element (`showModal()`),
 * with `closedby="any"` light-dismiss and a pointer-bounds fallback for Safari.
 */
export function ModalDialog({
  open,
  onClose,
  titleId,
  title,
  subtitle,
  size = 'default',
  children,
  footer,
}: ModalDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      dialog.returnValue = '';
      onClose();
    };
    dialog.addEventListener('close', handleClose);

    // Fallback for browsers without native `<dialog closedby="any">` (e.g. Safari)
    let cleanupBackdrop: (() => void) | undefined;
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const rect = dialog.getBoundingClientRect();
        return (
          e.clientX < rect.left ||
          e.clientX > rect.right ||
          e.clientY < rect.top ||
          e.clientY > rect.bottom
        );
      };
      const onPointerDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
      };
      const onPointerUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e) && dialog.open) {
          dialog.close();
        }
        pressedOutside = false;
      };
      dialog.addEventListener('pointerdown', onPointerDown);
      dialog.addEventListener('pointerup', onPointerUp);
      cleanupBackdrop = () => {
        dialog.removeEventListener('pointerdown', onPointerDown);
        dialog.removeEventListener('pointerup', onPointerUp);
      };
    }

    return () => {
      dialog.removeEventListener('close', handleClose);
      cleanupBackdrop?.();
    };
  }, [onClose]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className={`pb-dialog no-print ${size === 'wide' ? 'pb-dialog-wide' : ''}`}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 id={titleId} className="text-sm font-semibold tracking-tight">
              {title}
            </h1>
            {subtitle && (
              <p className="mt-0.5 text-xs" style={{ color: 'var(--pb-text-secondary)' }}>
                {subtitle}
              </p>
            )}
          </div>
          <form method="dialog">
            <button
              type="submit"
              className="pb-control pb-hover inline-flex items-center justify-center rounded-md p-1.5 transition-colors"
              style={{ color: 'var(--pb-text-muted)' }}
              aria-label={`Close ${title}`}
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </form>
        </div>

        <div className="mt-4">{children}</div>

        {footer && (
          <div
            className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t pt-3 text-xs"
            style={{ borderColor: 'var(--pb-border)' }}
          >
            {footer}
          </div>
        )}
      </div>
    </dialog>
  );
}
