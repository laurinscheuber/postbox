import {
  Archive,
  ArrowLeft,
  Download,
  ExternalLink,
  Eye,
  File,
  FileCode,
  FileImage,
  FileSpreadsheet,
  FileText,
  Folder,
  Globe,
  Loader2,
  Mail,
  Paperclip,
  RefreshCw,
  Search,
  Square,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { IndexedAttachmentItem, SearchScope } from '../types/mail';
import { formatBytes, formatShortDate } from '../utils/formatters';
import { isAttachmentPreviewable } from './AttachmentPreviewDialog';

type AttachmentTypeFilter = 'all' | 'pdf' | 'image' | 'doc' | 'sheet' | 'archive' | 'email' | 'other';
type AttachmentSortBy = 'size' | 'date' | 'name';

interface AttachmentBrowserProps {
  attachments: IndexedAttachmentItem[];
  isScanning: boolean;
  scanProgress: {
    scannedFolders: number;
    totalFolders: number;
    scannedMessages: number;
    totalMessages: number;
  } | null;
  scope: SearchScope;
  folderName: string;
  onScopeChange: (scope: SearchScope) => void;
  onCancelScan: () => void;
  onRescan: () => void;
  onPreviewAttachment: (item: IndexedAttachmentItem) => void;
  onDownloadAttachment: (item: IndexedAttachmentItem) => void;
  onOpenSourceMessage: (item: IndexedAttachmentItem) => void;
  onDownloadSelectedZip: (items: IndexedAttachmentItem[]) => Promise<void>;
  onBackToMessages: () => void;
  className?: string;
}

const ROW_HEIGHT = 64;
const OVERSCAN = 10;

function getCategory(item: IndexedAttachmentItem): AttachmentTypeFilter {
  const ext = item.filename.split('.').pop()?.toLowerCase() ?? '';
  const mime = item.mimeType.toLowerCase();
  if (mime === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (mime.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'].includes(ext)) {
    return 'image';
  }
  if (['xls', 'xlsx', 'csv', 'tsv', 'ods'].includes(ext) || mime.includes('spreadsheet') || mime.includes('csv')) {
    return 'sheet';
  }
  if (['doc', 'docx', 'rtf', 'odt', 'ppt', 'pptx', 'txt', 'md'].includes(ext) || mime.startsWith('text/')) {
    return 'doc';
  }
  if (['zip', 'rar', '7z', 'tar', 'gz', 'tgz'].includes(ext) || mime.includes('zip')) {
    return 'archive';
  }
  if (['eml', 'msg'].includes(ext) || mime === 'message/rfc822') return 'email';
  return 'other';
}

function getIconForItem(item: IndexedAttachmentItem) {
  const cat = getCategory(item);
  switch (cat) {
    case 'image':
      return FileImage;
    case 'sheet':
      return FileSpreadsheet;
    case 'archive':
      return Archive;
    case 'email':
      return Mail;
    case 'pdf':
    case 'doc':
      return FileText;
    default: {
      const ext = item.filename.split('.').pop()?.toLowerCase() ?? '';
      if (['json', 'xml', 'html', 'js', 'ts', 'py'].includes(ext)) return FileCode;
      return File;
    }
  }
}

export function AttachmentBrowser({
  attachments,
  isScanning,
  scanProgress,
  scope,
  folderName,
  onScopeChange,
  onCancelScan,
  onRescan,
  onPreviewAttachment,
  onDownloadAttachment,
  onOpenSourceMessage,
  onDownloadSelectedZip,
  onBackToMessages,
  className = '',
}: AttachmentBrowserProps) {
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<AttachmentTypeFilter>('all');
  const [hideInline, setHideInline] = useState(true);
  const [sortBy, setSortBy] = useState<AttachmentSortBy>('size');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [isZipping, setIsZipping] = useState(false);

  const listRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(560);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    setViewportHeight(el.clientHeight || 560);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const h = entries[0]?.contentRect.height;
      if (h && h > 0) setViewportHeight(h);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const out = attachments.filter((item) => {
      if (hideInline && item.isInline) return false;
      if (typeFilter !== 'all' && getCategory(item) !== typeFilter) return false;
      if (q) {
        const hay = `${item.filename} ${item.senderName} ${item.senderAddress} ${item.messageSubject} ${item.folderPath}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (sortBy === 'size') {
      return out.toSorted((a, b) => b.size - a.size || b.timestamp - a.timestamp);
    }
    if (sortBy === 'name') {
      return out.toSorted((a, b) => a.filename.localeCompare(b.filename));
    }
    return out.toSorted((a, b) => b.timestamp - a.timestamp);
  }, [attachments, query, typeFilter, hideInline, sortBy]);

  const totalSize = useMemo(
    () => filtered.reduce((acc, item) => acc + item.size, 0),
    [filtered],
  );

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectedItems = useMemo(
    () => filtered.filter((item) => selectedIds.has(item.id)),
    [filtered, selectedIds],
  );

  const handleBulkDownload = async () => {
    if (selectedItems.length === 0) return;
    setIsZipping(true);
    try {
      await onDownloadSelectedZip(selectedItems);
    } finally {
      setIsZipping(false);
    }
  };

  const totalHeight = filtered.length * ROW_HEIGHT;
  const startIndex = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const visibleCount = Math.ceil(viewportHeight / ROW_HEIGHT) + OVERSCAN * 2;
  const endIndex = Math.min(filtered.length, startIndex + visibleCount);
  const visibleItems = filtered.slice(startIndex, endIndex);

  return (
    <section
      className={`workspace-pane flex min-w-0 flex-1 flex-col ${className}`}
      style={{ backgroundColor: 'var(--pb-bg-surface)' }}
      aria-label="Attachment browser"
    >
      {/* Header & Controls */}
      <div
        className="space-y-2.5 border-b px-4 py-3"
        style={{
          borderColor: 'var(--pb-border)',
          backgroundColor: 'var(--pb-bg-app)',
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onBackToMessages}
              className="pb-control pb-hover inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium"
              style={{
                borderColor: 'var(--pb-border)',
                backgroundColor: 'var(--pb-bg-surface)',
                color: 'var(--pb-text-secondary)',
              }}
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Messages</span>
            </button>
            <div className="flex items-center gap-1.5">
              <Paperclip className="h-3.5 w-3.5" style={{ color: 'var(--pb-text-muted)' }} aria-hidden="true" />
              <h2 className="text-sm font-semibold tracking-tight">Attachments</h2>
            </div>
            <span
              className="font-mono-code text-[11px] tabular-nums"
              style={{ color: 'var(--pb-text-muted)' }}
            >
              {filtered.length.toLocaleString()} files · {formatBytes(totalSize)}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <div
              className="inline-flex rounded-md border p-0.5 text-[11px]"
              style={{
                borderColor: 'var(--pb-border)',
                backgroundColor: 'var(--pb-bg-surface)',
              }}
              role="group"
              aria-label="Attachment scan scope"
            >
              <button
                type="button"
                onClick={() => onScopeChange('folder')}
                className="inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium transition-colors"
                style={
                  scope === 'folder'
                    ? { backgroundColor: 'var(--pb-bg-muted)', color: 'var(--pb-text-primary)' }
                    : { color: 'var(--pb-text-muted)' }
                }
              >
                <Folder className="h-3 w-3" aria-hidden="true" />
                <span className="max-w-[9rem] truncate">{folderName || 'Folder'}</span>
              </button>
              <button
                type="button"
                onClick={() => onScopeChange('archive')}
                className="inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium transition-colors"
                style={
                  scope === 'archive'
                    ? { backgroundColor: 'var(--pb-bg-muted)', color: 'var(--pb-text-primary)' }
                    : { color: 'var(--pb-text-muted)' }
                }
              >
                <Globe className="h-3 w-3" aria-hidden="true" />
                <span>All folders</span>
              </button>
            </div>

            {isScanning ? (
              <button
                type="button"
                onClick={onCancelScan}
                className="pb-control inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium"
                style={{
                  borderColor: 'var(--pb-danger)',
                  color: 'var(--pb-danger)',
                }}
              >
                <Square className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
                <span>Stop scan</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={onRescan}
                className="pb-control pb-hover inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium"
                style={{
                  borderColor: 'var(--pb-border)',
                  backgroundColor: 'var(--pb-bg-surface)',
                  color: 'var(--pb-text-secondary)',
                }}
              >
                <RefreshCw className="h-3 w-3" aria-hidden="true" />
                <span>Rescan</span>
              </button>
            )}
          </div>
        </div>

        {/* Filter row */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[12rem] flex-1">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2"
              style={{ color: 'var(--pb-text-muted)' }}
              aria-hidden="true"
            />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter filename, sender, subject…"
              aria-label="Filter attachments"
              className="w-full rounded-md border py-1.5 pl-8 pr-7 text-xs outline-none"
              style={{
                borderColor: 'var(--pb-border)',
                backgroundColor: 'var(--pb-bg-surface)',
                color: 'var(--pb-text-primary)',
              }}
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2"
                style={{ color: 'var(--pb-text-muted)' }}
                aria-label="Clear filter"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as AttachmentSortBy)}
            aria-label="Sort attachments"
            className="rounded-md border px-2 py-1.5 text-xs outline-none"
            style={{
              borderColor: 'var(--pb-border)',
              backgroundColor: 'var(--pb-bg-surface)',
              color: 'var(--pb-text-secondary)',
            }}
          >
            <option value="size">Largest first</option>
            <option value="date">Newest first</option>
            <option value="name">Name (A–Z)</option>
          </select>

          <label
            className="inline-flex cursor-pointer items-center gap-1.5 text-xs select-none"
            style={{ color: 'var(--pb-text-secondary)' }}
          >
            <input
              type="checkbox"
              checked={hideInline}
              onChange={(e) => setHideInline(e.target.checked)}
              className="rounded"
            />
            <span>Hide inline</span>
          </label>
        </div>

        {/* Type chips */}
        <div className="flex flex-wrap items-center gap-1">
          {(
            [
              ['all', 'All'],
              ['pdf', 'PDF'],
              ['image', 'Images'],
              ['doc', 'Docs'],
              ['sheet', 'Sheets'],
              ['archive', 'Archives'],
              ['email', 'EML/MSG'],
              ['other', 'Other'],
            ] as const
          ).map(([id, label]) => {
            const active = typeFilter === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setTypeFilter(id)}
                className="rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors"
                style={
                  active
                    ? {
                        borderColor: 'var(--pb-border-strong)',
                        backgroundColor: 'var(--pb-bg-selected)',
                        color: 'var(--pb-text-primary)',
                      }
                    : {
                        borderColor: 'var(--pb-border)',
                        backgroundColor: 'var(--pb-bg-surface)',
                        color: 'var(--pb-text-secondary)',
                      }
                }
              >
                {label}
              </button>
            );
          })}
        </div>

        {/* Progress / Batch selection bar */}
        {(isScanning || selectedItems.length > 0) && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px]">
            {isScanning && scanProgress ? (
              <div className="flex items-center gap-2" style={{ color: 'var(--pb-text-muted)' }}>
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                <span className="tabular-nums">
                  Scanning {scanProgress.scannedFolders}/{scanProgress.totalFolders} folders ·{' '}
                  {scanProgress.scannedMessages.toLocaleString()} messages
                </span>
              </div>
            ) : (
              <div />
            )}

            {selectedItems.length > 0 && (
              <div className="flex items-center gap-2">
                <span className="font-medium tabular-nums">
                  {selectedItems.length} selected
                </span>
                <button
                  type="button"
                  disabled={isZipping}
                  onClick={handleBulkDownload}
                  className="pb-hover inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-medium disabled:opacity-50"
                  style={{
                    borderColor: 'var(--pb-border-strong)',
                    backgroundColor: 'var(--pb-bg-surface)',
                    color: 'var(--pb-text-primary)',
                  }}
                >
                  {isZipping ? (
                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                  ) : (
                    <Archive className="h-3 w-3" aria-hidden="true" />
                  )}
                  <span>Download .zip</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  className="text-[11px] hover:underline"
                  style={{ color: 'var(--pb-text-muted)' }}
                >
                  Clear
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Virtualized attachment rows */}
      <div
        ref={listRef}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        className="flex-1 overflow-y-auto"
      >
        {filtered.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center p-8 text-center">
            <Paperclip
              className="h-6 w-6"
              style={{ color: 'var(--pb-text-muted)' }}
              aria-hidden="true"
            />
            <p className="mt-2 text-xs font-medium">
              {isScanning ? 'Scanning messages for attachments…' : 'No matching attachments'}
            </p>
            <p className="mt-1 max-w-xs text-[11px]" style={{ color: 'var(--pb-text-muted)' }}>
              {hideInline
                ? 'Try clearing filters or unchecking "Hide inline" to include embedded images.'
                : 'Switch to "All folders" to scan the entire archive.'}
            </p>
          </div>
        ) : (
          <div style={{ height: `${totalHeight}px`, position: 'relative' }}>
            {visibleItems.map((item, idx) => {
              const absoluteIdx = startIndex + idx;
              const Icon = getIconForItem(item);
              const checked = selectedIds.has(item.id);
              const previewable = isAttachmentPreviewable(item.filename, item.mimeType);

              return (
                <div
                  key={item.id}
                  style={{
                    position: 'absolute',
                    top: `${absoluteIdx * ROW_HEIGHT}px`,
                    left: 0,
                    right: 0,
                    height: `${ROW_HEIGHT}px`,
                    borderColor: 'var(--pb-border)',
                    backgroundColor: checked ? 'var(--pb-bg-selected)' : 'transparent',
                  }}
                  className="pb-hover flex items-center gap-3 border-b px-4 transition-colors"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleSelect(item.id)}
                    aria-label={`Select ${item.filename}`}
                    className="h-3.5 w-3.5 shrink-0 cursor-pointer rounded"
                  />

                  <Icon
                    className="h-4 w-4 shrink-0"
                    style={{ color: 'var(--pb-text-muted)' }}
                    aria-hidden="true"
                  />

                  <button
                    type="button"
                    onClick={() =>
                      previewable ? onPreviewAttachment(item) : onDownloadAttachment(item)
                    }
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="flex items-center gap-2">
                      <span className="truncate text-xs font-medium">{item.filename}</span>
                      {item.isInline && (
                        <span
                          className="rounded border px-1 text-[10px]"
                          style={{
                            borderColor: 'var(--pb-border)',
                            color: 'var(--pb-text-muted)',
                          }}
                        >
                          inline
                        </span>
                      )}
                    </div>
                    <div
                      className="mt-0.5 flex items-center gap-1.5 truncate text-[11px]"
                      style={{ color: 'var(--pb-text-muted)' }}
                    >
                      <span className="truncate">{item.senderName}</span>
                      <span aria-hidden="true">·</span>
                      <span className="truncate">{item.messageSubject}</span>
                      {scope === 'archive' && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono-code shrink-0 text-[10px]">
                            {item.folderPath}
                          </span>
                        </>
                      )}
                    </div>
                  </button>

                  <div className="hidden shrink-0 text-right sm:block">
                    <div className="font-mono-code text-[11px] tabular-nums">
                      {formatBytes(item.size)}
                    </div>
                    <div
                      className="text-[10px] tabular-nums"
                      style={{ color: 'var(--pb-text-muted)' }}
                    >
                      {formatShortDate(item.date)}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {previewable && (
                      <button
                        type="button"
                        onClick={() => onPreviewAttachment(item)}
                        className="pb-control pb-hover inline-flex items-center justify-center rounded-md border px-2 py-1 text-[11px]"
                        style={{
                          borderColor: 'var(--pb-border)',
                          color: 'var(--pb-text-secondary)',
                        }}
                        title={`Preview ${item.filename}`}
                        aria-label={`Preview ${item.filename}`}
                      >
                        <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onOpenSourceMessage(item)}
                      className="pb-control pb-hover inline-flex items-center justify-center rounded-md border px-2 py-1 text-[11px]"
                      style={{
                        borderColor: 'var(--pb-border)',
                        color: 'var(--pb-text-secondary)',
                      }}
                      title="Open source message"
                      aria-label={`Open message containing ${item.filename}`}
                    >
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onDownloadAttachment(item)}
                      className="pb-control pb-hover inline-flex items-center justify-center rounded-md border px-2 py-1 text-[11px]"
                      style={{
                        borderColor: 'var(--pb-border)',
                        color: 'var(--pb-text-secondary)',
                      }}
                      title={`Download ${item.filename}`}
                      aria-label={`Download ${item.filename}`}
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
