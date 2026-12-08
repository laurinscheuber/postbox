import {
  ChevronLeft,
  ChevronRight,
  Download,
  File,
  FolderPlus,
  Loader2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AttachmentItem, MessageDetail } from '../types/mail';
import { decodeSmartTextBytes } from '../utils/encoding';
import {
  formatBytes,
  formatEmailAddress,
  formatFullDate,
  toBlobPart,
  triggerBlobDownload,
} from '../utils/formatters';
import { sanitizeEmailHtml } from '../utils/sanitizeEmailHtml';
import { ModalDialog } from './ModalDialog';

export type AttachmentPreviewKind = 'pdf' | 'image' | 'csv' | 'text' | 'embedded' | 'binary';

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'svg', 'avif']);
const TEXT_EXTS = new Set([
  'txt',
  'md',
  'markdown',
  'json',
  'xml',
  'log',
  'yml',
  'yaml',
  'ini',
  'conf',
  'cfg',
  'ics',
  'vcf',
  'js',
  'mjs',
  'ts',
  'tsx',
  'jsx',
  'py',
  'sh',
  'bash',
  'css',
  'scss',
  'html',
  'htm',
  'sql',
  'java',
  'go',
  'rs',
  'c',
  'cpp',
  'h',
]);

export function classifyAttachmentPreview(filename: string, mimeType: string): AttachmentPreviewKind {
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  const mime = (mimeType || '').toLowerCase();

  if (mime === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (mime.startsWith('image/') || IMAGE_EXTS.has(ext)) return 'image';
  if (mime === 'message/rfc822' || ext === 'eml' || ext === 'msg') return 'embedded';
  if (
    mime.includes('csv') ||
    mime.includes('tab-separated') ||
    ext === 'csv' ||
    ext === 'tsv'
  ) {
    return 'csv';
  }
  if (
    mime.startsWith('text/') ||
    mime.includes('json') ||
    mime.includes('xml') ||
    mime.includes('calendar') ||
    mime.includes('vcard') ||
    TEXT_EXTS.has(ext)
  ) {
    return 'text';
  }
  return 'binary';
}

export function isAttachmentPreviewable(filename: string, mimeType: string): boolean {
  return classifyAttachmentPreview(filename, mimeType) !== 'binary';
}

interface ParsedCsvTable {
  headers: string[];
  rows: string[][];
  truncated: boolean;
  delimiter: string;
}

function parseDelimitedText(text: string, isTsv: boolean, maxRows = 500): ParsedCsvTable {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  let delimiter = ',';
  if (isTsv) {
    delimiter = '\t';
  } else {
    const semiCount = (firstLine.match(/;/g) ?? []).length;
    const commaCount = (firstLine.match(/,/g) ?? []).length;
    if (semiCount > commaCount) delimiter = ';';
  }

  const allRows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  let truncated = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell);
      cell = '';
      if (row.some((c) => c.length > 0)) {
        allRows.push(row);
        if (allRows.length > maxRows) {
          truncated = true;
          break;
        }
      }
      row = [];
    } else {
      cell += ch;
    }
  }

  if (!truncated && (cell.length > 0 || row.length > 0)) {
    row.push(cell);
    if (row.some((c) => c.length > 0)) allRows.push(row);
  }

  if (allRows.length === 0) {
    return { headers: [], rows: [], truncated: false, delimiter };
  }

  const headers = allRows[0];
  const rows = allRows.slice(1);
  return { headers, rows, truncated, delimiter };
}

interface PdfCanvasPreviewProps {
  bytes: Uint8Array;
}

function PdfCanvasPreview({ bytes }: PdfCanvasPreviewProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [numPages, setNumPages] = useState(0);
  const [pageNum, setPageNum] = useState(1);
  const [scale, setScale] = useState(1.1);
  const [loading, setLoading] = useState(true);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const docRef = useRef<{
    numPages: number;
    getPage: (n: number) => Promise<{
      getViewport: (opts: { scale: number }) => { width: number; height: number };
      render: (ctx: {
        canvasContext: CanvasRenderingContext2D;
        canvas: HTMLCanvasElement;
        viewport: { width: number; height: number };
        transform?: number[];
      }) => { promise: Promise<void>; cancel: () => void };
    }>;
  } | null>(null);
  const loadingTaskRef = useRef<{ destroy: () => Promise<void> } | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setPdfError(null);
    setNumPages(0);
    setPageNum(1);

    (async () => {
      try {
        const [pdfjs, workerMod] = await Promise.all([
          import('pdfjs-dist'),
          import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
        ]);
        pdfjs.GlobalWorkerOptions.workerSrc = workerMod.default;
        const loadingTask = pdfjs.getDocument({ data: bytes.slice() });
        loadingTaskRef.current = loadingTask;
        const pdfDoc = await loadingTask.promise;
        if (!active) {
          await loadingTask.destroy().catch(() => undefined);
          return;
        }
        docRef.current = pdfDoc as unknown as typeof docRef.current;
        setNumPages(pdfDoc.numPages);
        setLoading(false);
      } catch (err) {
        if (!active) return;
        setPdfError(err instanceof Error ? err.message : 'Unable to render PDF.');
        setLoading(false);
      }
    })();

    return () => {
      active = false;
      docRef.current = null;
      const task = loadingTaskRef.current;
      loadingTaskRef.current = null;
      if (task) {
        void task.destroy().catch(() => undefined);
      }
    };
  }, [bytes]);

  useEffect(() => {
    const doc = docRef.current;
    const canvas = canvasRef.current;
    if (!doc || !canvas || numPages === 0) return;

    let cancelled = false;
    let renderTask: { promise: Promise<void>; cancel: () => void } | null = null;

    (async () => {
      try {
        const page = await doc.getPage(pageNum);
        if (cancelled) return;
        const viewport = page.getViewport({ scale });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const context = canvas.getContext('2d');
        if (!context) return;

        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        renderTask = page.render({
          canvasContext: context,
          canvas,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });
        await renderTask.promise;
      } catch (err) {
        if (!cancelled && err instanceof Error && !err.message.includes('Rendering cancelled')) {
          setPdfError(err.message);
        }
      }
    })();

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [numPages, pageNum, scale]);

  if (loading) {
    return (
      <div
        className="flex h-64 items-center justify-center gap-2 text-xs"
        style={{ color: 'var(--pb-text-muted)' }}
      >
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        <span>Rendering PDF locally…</span>
      </div>
    );
  }

  if (pdfError) {
    return (
      <div
        className="rounded-md border p-4 text-xs"
        style={{
          borderColor: 'var(--pb-warn-border)',
          backgroundColor: 'var(--pb-warn-bg)',
          color: 'var(--pb-warn-text)',
        }}
      >
        PDF preview unavailable: {pdfError}. Use the Download button below to save the file.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-xs"
        style={{
          borderColor: 'var(--pb-border)',
          backgroundColor: 'var(--pb-bg-app)',
        }}
      >
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={pageNum <= 1}
            onClick={() => setPageNum((p) => Math.max(1, p - 1))}
            className="pb-control pb-hover inline-flex items-center justify-center rounded px-1.5 disabled:opacity-40"
            aria-label="Previous PDF page"
          >
            <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <span className="font-mono-code px-1 text-[11px] tabular-nums">
            Page {pageNum} / {numPages}
          </span>
          <button
            type="button"
            disabled={pageNum >= numPages}
            onClick={() => setPageNum((p) => Math.min(numPages, p + 1))}
            className="pb-control pb-hover inline-flex items-center justify-center rounded px-1.5 disabled:opacity-40"
            aria-label="Next PDF page"
          >
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={scale <= 0.6}
            onClick={() => setScale((s) => Math.max(0.6, Math.round((s - 0.2) * 10) / 10))}
            className="pb-control pb-hover inline-flex items-center justify-center rounded px-1.5 disabled:opacity-40"
            aria-label="Zoom out"
          >
            <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <span className="font-mono-code w-11 text-center text-[11px] tabular-nums">
            {Math.round(scale * 100)}%
          </span>
          <button
            type="button"
            disabled={scale >= 2.5}
            onClick={() => setScale((s) => Math.min(2.5, Math.round((s + 0.2) * 10) / 10))}
            className="pb-control pb-hover inline-flex items-center justify-center rounded px-1.5 disabled:opacity-40"
            aria-label="Zoom in"
          >
            <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div
        className="flex max-h-[62dvh] justify-center overflow-auto rounded-md border p-4"
        style={{
          borderColor: 'var(--pb-border)',
          backgroundColor: 'var(--pb-bg-muted)',
        }}
      >
        <canvas ref={canvasRef} className="rounded shadow-sm" />
      </div>
    </div>
  );
}

interface AttachmentPreviewDialogProps {
  attachment: AttachmentItem | null;
  open: boolean;
  isLoading?: boolean;
  error?: string | null;
  theme: 'light' | 'dark';
  onClose: () => void;
  onParseEmbedded?: (filename: string, bytes: Uint8Array) => Promise<MessageDetail>;
  onImportEmbeddedFile?: (filename: string, bytes: Uint8Array) => void;
}

export function AttachmentPreviewDialog({
  attachment,
  open,
  isLoading = false,
  error = null,
  theme,
  onClose,
  onParseEmbedded,
  onImportEmbeddedFile,
}: AttachmentPreviewDialogProps) {
  const kind = useMemo<AttachmentPreviewKind>(() => {
    if (!attachment) return 'binary';
    return classifyAttachmentPreview(attachment.filename, attachment.mimeType);
  }, [attachment]);

  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [embeddedDetail, setEmbeddedDetail] = useState<MessageDetail | null>(null);
  const [embeddedLoading, setEmbeddedLoading] = useState(false);
  const [embeddedError, setEmbeddedError] = useState<string | null>(null);

  // Image Blob URL lifecycle (also safely handles image/svg+xml via <img>)
  useEffect(() => {
    if (!open || !attachment || kind !== 'image') {
      setImageUrl(null);
      return;
    }
    const blob = new Blob([toBlobPart(attachment.data)], {
      type: attachment.mimeType || 'image/png',
    });
    const url = URL.createObjectURL(blob);
    setImageUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [open, attachment, kind]);

  // Embedded .eml / .msg parsing
  useEffect(() => {
    if (!open || !attachment || kind !== 'embedded' || !onParseEmbedded) {
      setEmbeddedDetail(null);
      setEmbeddedError(null);
      setEmbeddedLoading(false);
      return;
    }
    let active = true;
    setEmbeddedLoading(true);
    setEmbeddedError(null);
    setEmbeddedDetail(null);

    onParseEmbedded(attachment.filename, attachment.data)
      .then((detail) => {
        if (!active) return;
        setEmbeddedDetail(detail);
      })
      .catch((err) => {
        if (!active) return;
        setEmbeddedError(err instanceof Error ? err.message : 'Unable to parse attached message.');
      })
      .finally(() => {
        if (active) setEmbeddedLoading(false);
      });

    return () => {
      active = false;
    };
  }, [open, attachment, kind, onParseEmbedded]);

  const embeddedSanitized = useMemo(() => {
    if (!embeddedDetail) return null;
    const htmlInput =
      embeddedDetail.htmlBody ||
      `<pre style="white-space:pre-wrap;font-family:inherit;margin:0;">${(
        embeddedDetail.textBody || '(Empty message body)'
      )
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')}</pre>`;
    return sanitizeEmailHtml(htmlInput, {
      attachments: embeddedDetail.attachments,
      blockExternalImages: true,
      theme,
    });
  }, [embeddedDetail, theme]);

  useEffect(() => {
    if (!embeddedSanitized || embeddedSanitized.objectUrls.length === 0) return;
    return () => {
      for (const u of embeddedSanitized.objectUrls) {
        URL.revokeObjectURL(u);
      }
    };
  }, [embeddedSanitized]);

  const csvData = useMemo(() => {
    if (!open || !attachment || kind !== 'csv') return null;
    const slice = attachment.data.subarray(0, 1024 * 1024);
    const text = decodeSmartTextBytes(slice);
    const isTsv =
      attachment.filename.toLowerCase().endsWith('.tsv') ||
      attachment.mimeType.toLowerCase().includes('tab-separated');
    return parseDelimitedText(text, isTsv, 500);
  }, [open, attachment, kind]);

  const textPreview = useMemo(() => {
    if (!open || !attachment || kind !== 'text') return null;
    const MAX_PREVIEW_BYTES = 512 * 1024;
    const truncated = attachment.data.byteLength > MAX_PREVIEW_BYTES;
    const raw = decodeSmartTextBytes(attachment.data.subarray(0, MAX_PREVIEW_BYTES));
    const isJson =
      attachment.filename.toLowerCase().endsWith('.json') ||
      attachment.mimeType.toLowerCase().includes('json');
    if (isJson && !truncated) {
      try {
        return { text: JSON.stringify(JSON.parse(raw), null, 2), truncated };
      } catch {
        // Fall through to raw text
      }
    }
    return { text: raw, truncated };
  }, [open, attachment, kind]);

  const subtitle = attachment
    ? `${attachment.mimeType || 'application/octet-stream'} · ${formatBytes(attachment.size)}`
    : undefined;

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      titleId="attachment-preview-title"
      title={attachment?.filename || 'Attachment Preview'}
      subtitle={subtitle}
      size="wide"
      footer={
        attachment ? (
          <>
            <span className="font-mono-code text-[11px]" style={{ color: 'var(--pb-text-muted)' }}>
              100% local preview · zero uploads
            </span>
            <div className="flex items-center gap-2">
              {kind === 'embedded' && onImportEmbeddedFile && (
                <button
                  type="button"
                  onClick={() => {
                    onImportEmbeddedFile(attachment.filename, attachment.data);
                    onClose();
                  }}
                  className="pb-control pb-hover inline-flex items-center gap-1.5 rounded-md border px-3 py-1 text-xs font-medium"
                  style={{
                    borderColor: 'var(--pb-border)',
                    color: 'var(--pb-text-secondary)',
                  }}
                >
                  <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Import to workspace</span>
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  triggerBlobDownload(attachment.data, attachment.mimeType, attachment.filename)
                }
                className="pb-control pb-hover inline-flex items-center gap-1.5 rounded-md border px-3 py-1 text-xs font-medium"
                style={{
                  borderColor: 'var(--pb-border-strong)',
                  color: 'var(--pb-text-primary)',
                }}
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Download</span>
              </button>
            </div>
          </>
        ) : undefined
      }
    >
      {isLoading && (
        <div
          className="flex h-48 items-center justify-center gap-2 text-xs"
          style={{ color: 'var(--pb-text-muted)' }}
        >
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          <span>Loading attachment from archive…</span>
        </div>
      )}

      {!isLoading && error && (
        <div
          className="rounded-md border p-4 text-xs"
          style={{
            borderColor: 'var(--pb-warn-border)',
            backgroundColor: 'var(--pb-warn-bg)',
            color: 'var(--pb-warn-text)',
          }}
        >
          {error}
        </div>
      )}

      {!isLoading && !error && attachment && kind === 'pdf' && (
        <PdfCanvasPreview bytes={attachment.data} />
      )}

      {!isLoading && !error && attachment && kind === 'image' && imageUrl && (
        <div
          className="flex max-h-[68dvh] items-center justify-center overflow-auto rounded-md border p-4"
          style={{
            borderColor: 'var(--pb-border)',
            backgroundColor: 'var(--pb-bg-app)',
          }}
        >
          <img
            src={imageUrl}
            alt={attachment.filename}
            className="max-h-[62dvh] max-w-full rounded object-contain"
          />
        </div>
      )}

      {!isLoading && !error && attachment && kind === 'csv' && csvData && (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--pb-text-muted)' }}>
            <span>
              {csvData.rows.length.toLocaleString()} rows × {csvData.headers.length} columns
              {csvData.truncated ? ' (showing first 500 rows)' : ''}
            </span>
            <span className="font-mono-code">
              delimiter: {csvData.delimiter === '\t' ? 'TAB' : `"${csvData.delimiter}"`}
            </span>
          </div>
          <div
            className="max-h-[60dvh] overflow-auto rounded-md border"
            style={{ borderColor: 'var(--pb-border)' }}
            tabIndex={0}
            role="region"
            aria-label={`Table preview for ${attachment.filename}`}
          >
            <table className="w-full border-collapse text-left text-xs">
              <thead
                className="sticky top-0 border-b text-[11px]"
                style={{
                  backgroundColor: 'var(--pb-bg-app)',
                  borderColor: 'var(--pb-border)',
                  color: 'var(--pb-text-secondary)',
                }}
              >
                <tr>
                  {csvData.headers.map((h, i) => (
                    <th key={i} className="whitespace-nowrap px-3 py-2 font-medium">
                      {h || `Col ${i + 1}`}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--pb-border)' }}>
                {csvData.rows.map((row, rIdx) => (
                  <tr key={rIdx}>
                    {csvData.headers.map((_, cIdx) => (
                      <td key={cIdx} className="max-w-xs truncate px-3 py-1.5">
                        {row[cIdx] ?? ''}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {!isLoading && !error && attachment && kind === 'text' && textPreview && (
        <div className="space-y-2">
          {textPreview.truncated && (
            <p className="text-[11px]" style={{ color: 'var(--pb-text-muted)' }}>
              Showing first 512 KB of {formatBytes(attachment.size)}. Download to inspect the full file.
            </p>
          )}
          <pre className="code-surface-dark font-mono-code max-h-[62dvh] overflow-auto rounded-md p-4 text-xs leading-relaxed">
            {textPreview.text}
          </pre>
        </div>
      )}

      {!isLoading && !error && attachment && kind === 'embedded' && (
        <div className="space-y-3">
          {embeddedLoading && (
            <div
              className="flex h-40 items-center justify-center gap-2 text-xs"
              style={{ color: 'var(--pb-text-muted)' }}
            >
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>Parsing attached email…</span>
            </div>
          )}
          {embeddedError && (
            <div
              className="rounded-md border p-3 text-xs"
              style={{
                borderColor: 'var(--pb-warn-border)',
                backgroundColor: 'var(--pb-warn-bg)',
                color: 'var(--pb-warn-text)',
              }}
            >
              {embeddedError}
            </div>
          )}
          {embeddedDetail && embeddedSanitized && (
            <div
              className="overflow-hidden rounded-md border"
              style={{ borderColor: 'var(--pb-border)' }}
            >
              <div
                className="border-b px-4 py-3 text-xs"
                style={{
                  borderColor: 'var(--pb-border)',
                  backgroundColor: 'var(--pb-bg-app)',
                }}
              >
                <div className="font-semibold">{embeddedDetail.subject}</div>
                <div className="mt-1 space-y-0.5" style={{ color: 'var(--pb-text-secondary)' }}>
                  <div>From: {formatEmailAddress(embeddedDetail.from)}</div>
                  {embeddedDetail.to.length > 0 && (
                    <div>To: {embeddedDetail.to.map(formatEmailAddress).join(', ')}</div>
                  )}
                  <div>Date: {formatFullDate(embeddedDetail.date)}</div>
                  {embeddedDetail.attachments.length > 0 && (
                    <div>
                      Nested attachments: {embeddedDetail.attachments.map((a) => a.filename).join(', ')}
                    </div>
                  )}
                </div>
              </div>
              <iframe
                title={`Embedded message ${embeddedDetail.subject}`}
                sandbox="allow-same-origin"
                srcDoc={embeddedSanitized.srcDoc}
                className="block h-[50dvh] w-full border-0"
              />
            </div>
          )}
        </div>
      )}

      {!isLoading && !error && attachment && kind === 'binary' && (
        <div
          className="flex flex-col items-center justify-center rounded-md border px-6 py-12 text-center"
          style={{
            borderColor: 'var(--pb-border)',
            backgroundColor: 'var(--pb-bg-app)',
          }}
        >
          <File className="h-8 w-8" style={{ color: 'var(--pb-text-muted)' }} aria-hidden="true" />
          <p className="mt-3 text-sm font-medium">{attachment.filename}</p>
          <p className="mt-1 text-xs" style={{ color: 'var(--pb-text-muted)' }}>
            Inline preview is not available for this binary format ({attachment.mimeType}). Use Download
            below to save a local copy.
          </p>
        </div>
      )}
    </ModalDialog>
  );
}
