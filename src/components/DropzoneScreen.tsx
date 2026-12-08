import { AlertCircle, Loader2, Upload } from 'lucide-react';
import { useState, type DragEvent } from 'react';
import { PostboxLogo } from './PostboxLogo';

interface DropzoneScreenProps {
  onFilesSelected: (files: File[]) => void;
  onLoadSample: () => void;
  isLoading: boolean;
  progressText: string | null;
  errorMessages: string[];
}

export function DropzoneScreen({
  onFilesSelected,
  onLoadSample,
  isLoading,
  progressText,
  errorMessages,
}: DropzoneScreenProps) {
  const [isDragging, setIsDragging] = useState(false);

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length > 0) {
      onFilesSelected(files);
    }
  };

  return (
    <main className="pb-safe-bottom flex flex-1 flex-col items-center justify-center overflow-y-auto px-4 py-8 sm:px-6">
      <div className="w-full max-w-lg space-y-6">
        <div className="space-y-2">
          <PostboxLogo className="h-8 w-8" />
          <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">
            Open a mail archive
          </h1>
          <p className="text-sm" style={{ color: 'var(--pb-text-secondary)' }}>
            Inspect, search, and export emails locally in your browser. Nothing leaves your device.
          </p>
        </div>

        <div
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!isDragging) setIsDragging(true);
          }}
          onDragLeave={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setIsDragging(false);
          }}
          onDrop={handleDrop}
          className="rounded-lg border border-dashed p-6 transition-colors sm:p-8"
          style={{
            backgroundColor: isDragging ? 'var(--pb-bg-selected)' : 'var(--pb-bg-surface)',
            borderColor: isDragging ? 'var(--pb-accent)' : 'var(--pb-border-strong)',
          }}
        >
          <div className="flex flex-col items-start gap-4">
            <div className="flex items-center gap-2.5">
              {isLoading ? (
                <Loader2
                  className="h-4 w-4 shrink-0 animate-spin"
                  style={{ color: 'var(--pb-accent)' }}
                  aria-hidden="true"
                />
              ) : (
                <Upload
                  className="h-4 w-4 shrink-0"
                  style={{ color: 'var(--pb-text-muted)' }}
                  aria-hidden="true"
                />
              )}
              <span className="text-sm font-medium">
                {isLoading
                  ? progressText || 'Opening archive locally…'
                  : 'Drop files here, or select from your device'}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label
                className="pb-control inline-flex cursor-pointer items-center gap-2 rounded-md px-3.5 py-1.5 text-xs font-medium transition-opacity hover:opacity-90"
                style={{
                  backgroundColor: 'var(--pb-text-primary)',
                  color: 'var(--pb-bg-surface)',
                }}
              >
                <span>Choose files</span>
                <input
                  type="file"
                  multiple
                  disabled={isLoading}
                  accept=".pst,.ost,.msg,.eml,.mbox"
                  className="sr-only"
                  onChange={(e) => {
                    const files = e.target.files ? Array.from(e.target.files) : [];
                    if (files.length > 0) onFilesSelected(files);
                    e.target.value = '';
                  }}
                />
              </label>

              <button
                type="button"
                disabled={isLoading}
                onClick={onLoadSample}
                className="pb-control pb-hover inline-flex items-center rounded-md border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50"
                style={{
                  borderColor: 'var(--pb-border-strong)',
                  color: 'var(--pb-text-secondary)',
                }}
              >
                Load sample archive
              </button>
            </div>

            <p className="font-mono-code text-[11px]" style={{ color: 'var(--pb-text-muted)' }}>
              PST · OST · MSG · EML · MBOX — multi-file selection supported
            </p>
          </div>
        </div>

        {errorMessages.length > 0 && (
          <div
            className="flex items-start gap-2.5 rounded-lg border p-3 text-xs"
            style={{
              borderColor: 'color-mix(in oklab, var(--pb-danger) 40%, transparent)',
              backgroundColor: 'color-mix(in oklab, var(--pb-danger) 8%, transparent)',
              color: 'var(--pb-danger)',
            }}
            role="alert"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div className="space-y-1">
              {errorMessages.map((err, idx) => (
                <div key={idx}>{err}</div>
              ))}
            </div>
          </div>
        )}

        <div
          className="space-y-1.5 border-t pt-4 text-xs"
          style={{
            borderColor: 'var(--pb-border)',
            color: 'var(--pb-text-muted)',
          }}
        >
          <p>
            Processed in a local Web Worker via paged 64 KB disk slices (40 GB+ archives supported).
            Memory is cleared when you close the tab.
          </p>
          <p>
            Enforces <code>connect-src &apos;none&apos;</code>, DOMPurify sanitization, and strips
            remote tracking images by default.
          </p>
        </div>
      </div>
    </main>
  );
}
