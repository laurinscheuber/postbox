import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ArrowDownWideNarrow,
  ArrowLeft,
  ArrowUpNarrowWide,
  Calendar,
  CheckSquare,
  Download,
  FileSearch,
  FileSpreadsheet,
  Folder,
  FolderArchive,
  Loader2,
  MessagesSquare,
  Paperclip,
  Printer,
  Search,
  SlidersHorizontal,
  Star,
  User,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { MessageSortOrder, MessageSummary, SearchFilter } from '../types/mail';
import { formatShortDate } from '../utils/formatters';
import { splitHighlightSegments } from '../utils/highlightText';
import type { ConversationThread } from '../utils/threadMessages';

export interface ListScanProgress {
  mode: 'folder' | 'search';
  scannedFolders: number;
  totalFolders: number;
  scannedMessages: number;
  totalMessages: number;
}

interface MessageListProps {
  folderName: string;
  messages: MessageSummary[];
  threads: ConversationThread[];
  threadMode: boolean;
  highlightTerms: string[];
  selectedMessageId: string | null;
  starredIds: ReadonlySet<string>;
  checkedIds: ReadonlySet<string>;
  filter: SearchFilter;
  sortOrder: MessageSortOrder;
  sortAnnouncement: string;
  isLoading: boolean;
  scanProgress: ListScanProgress | null;
  isExportingZip: boolean;
  isExportingBatch: boolean;
  searchFocusSeq?: number;
  onSelectMessage: (messageId: string) => void;
  onToggleStar: (messageId: string) => void;
  onToggleCheck: (messageId: string, shiftKey: boolean) => void;
  onSelectAllChecked: (ids: string[]) => void;
  onClearChecked: () => void;
  onToggleThreadMode: () => void;
  onOpenAttachmentsBrowser: () => void;
  onFilterChange: (next: Partial<SearchFilter>) => void;
  onToggleSortOrder: () => void;
  onCancelScan: () => void;
  onExportFolderZip: () => void;
  onExportSelectedZip: () => void;
  onExportAudit: (format: 'csv' | 'json') => void;
  onPrintSelected: () => void;
  onBackToFolders?: () => void;
  className?: string;
}

const QUICK_OPERATOR_CHIPS = [
  { label: 'from:', value: 'from:' },
  { label: 'to:', value: 'to:' },
  { label: 'subject:', value: 'subject:' },
  { label: 'ext:pdf', value: 'ext:pdf ' },
  { label: 'has:attachment', value: 'has:attachment ' },
  { label: 'is:unread', value: 'is:unread ' },
  { label: 'is:starred', value: 'is:starred ' },
  { label: 'type:calendar', value: 'type:calendar ' },
  { label: 'type:contact', value: 'type:contact ' },
  { label: 'type:task', value: 'type:task ' },
];

function HighlightedText({ text, terms }: { text: string; terms: readonly string[] }) {
  if (!terms.length || !text) return <>{text}</>;
  const segments = splitHighlightSegments(text, terms);
  if (segments.length === 1 && !segments[0].highlighted) return <>{text}</>;
  return (
    <>
      {segments.map((seg, i) =>
        seg.highlighted ? (
          <mark key={i} className="pb-search-mark">
            {seg.text}
          </mark>
        ) : (
          <span key={i}>{seg.text}</span>
        ),
      )}
    </>
  );
}

interface DisplayRow {
  key: string;
  primaryMessage: MessageSummary;
  thread?: ConversationThread;
}

export function MessageList({
  folderName,
  messages,
  threads,
  threadMode,
  highlightTerms,
  selectedMessageId,
  starredIds,
  checkedIds,
  filter,
  sortOrder,
  sortAnnouncement,
  isLoading,
  scanProgress,
  isExportingZip,
  isExportingBatch,
  searchFocusSeq = 0,
  onSelectMessage,
  onToggleStar,
  onToggleCheck,
  onSelectAllChecked,
  onClearChecked,
  onToggleThreadMode,
  onOpenAttachmentsBrowser,
  onFilterChange,
  onToggleSortOrder,
  onCancelScan,
  onExportFolderZip,
  onExportSelectedZip,
  onExportAudit,
  onPrintSelected,
  onBackToFolders,
  className = '',
}: MessageListProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [showFilters, setShowFilters] = useState(false);

  const isGlobalScope = filter.scope === 'archive';
  const rowHeight = isGlobalScope ? 104 : 84;

  const displayRows = useMemo<DisplayRow[]>(() => {
    if (threadMode) {
      return threads.map((t) => ({
        key: t.id,
        primaryMessage: t.latestMessage,
        thread: t,
      }));
    }
    return messages.map((m) => ({
      key: m.id,
      primaryMessage: m,
    }));
  }, [threadMode, threads, messages]);

  const virtualizer = useVirtualizer({
    count: displayRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 12,
  });

  useEffect(() => {
    virtualizer.measure();
  }, [rowHeight, virtualizer]);

  useEffect(() => {
    if (searchFocusSeq > 0) {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    }
  }, [searchFocusSeq]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return;
      const target = e.target as HTMLElement | null;
      const isTextInput =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable;

      if (e.key === 'Escape') {
        if (
          filter.query ||
          filter.dateFrom ||
          filter.dateTo ||
          filter.hasAttachmentsOnly ||
          filter.starredOnly ||
          filter.searchBodies ||
          filter.scope === 'archive'
        ) {
          onFilterChange({
            query: '',
            dateFrom: '',
            dateTo: '',
            hasAttachmentsOnly: false,
            starredOnly: false,
            searchBodies: false,
            scope: 'folder',
          });
          searchInputRef.current?.blur();
        }
        return;
      }

      if (isTextInput || e.metaKey || e.ctrlKey || e.altKey) return;
      if (displayRows.length === 0) return;

      if (e.key === 'ArrowDown' || e.key === 'j' || e.key === 'ArrowUp' || e.key === 'k') {
        e.preventDefault();
        const currentIdx = displayRows.findIndex((row) =>
          row.thread
            ? row.thread.messages.some((m) => m.id === selectedMessageId)
            : row.primaryMessage.id === selectedMessageId,
        );
        let nextIdx = 0;
        if (e.key === 'ArrowDown' || e.key === 'j') {
          nextIdx = currentIdx === -1 ? 0 : Math.min(displayRows.length - 1, currentIdx + 1);
        } else {
          nextIdx = currentIdx <= 0 ? 0 : currentIdx - 1;
        }
        const nextRow = displayRows[nextIdx];
        if (nextRow) {
          onSelectMessage(nextRow.primaryMessage.id);
          virtualizer.scrollToIndex(nextIdx, { align: 'auto' });
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [displayRows, selectedMessageId, filter, onSelectMessage, onFilterChange, virtualizer]);

  const insertOperator = (snippet: string) => {
    const trimmed = filter.query.trimEnd();
    const nextQuery = trimmed ? `${trimmed} ${snippet}` : snippet;
    onFilterChange({ query: nextQuery });
    requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
  };

  const hasActiveFilter =
    Boolean(filter.query) ||
    Boolean(filter.dateFrom) ||
    Boolean(filter.dateTo) ||
    filter.hasAttachmentsOnly ||
    Boolean(filter.starredOnly) ||
    filter.scope === 'archive';

  const progressPercent =
    scanProgress && scanProgress.totalMessages > 0
      ? Math.min(100, Math.round((scanProgress.scannedMessages / scanProgress.totalMessages) * 100))
      : null;

  const allDisplayedIds = useMemo(
    () => displayRows.map((r) => r.primaryMessage.id),
    [displayRows],
  );
  const allChecked =
    allDisplayedIds.length > 0 && allDisplayedIds.every((id) => checkedIds.has(id));

  return (
    <section
      className={`no-print workspace-pane flex h-full w-full shrink-0 flex-col border-r md:w-84 lg:w-96 ${className}`}
      style={{
        backgroundColor: 'var(--pb-bg-surface)',
        borderColor: 'var(--pb-border)',
      }}
      aria-label="Message list"
    >
      <div className="space-y-2 border-b p-3" style={{ borderColor: 'var(--pb-border)' }}>
        <p role="status" className="visually-hidden">
          {sortAnnouncement}
        </p>

        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            {onBackToFolders && (
              <button
                type="button"
                onClick={onBackToFolders}
                className="pb-control pb-hover inline-flex shrink-0 items-center justify-center rounded-md px-1.5 lg:hidden"
                style={{ color: 'var(--pb-text-secondary)' }}
                aria-label="Show folders"
                title="Folders"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold tracking-tight">
                {isGlobalScope ? 'All Folders' : folderName}
              </h2>
              <p className="text-[11px] tabular-nums" style={{ color: 'var(--pb-text-muted)' }}>
                {threadMode
                  ? `${displayRows.length.toLocaleString()} ${displayRows.length === 1 ? 'thread' : 'threads'} (${messages.length.toLocaleString()} msgs)`
                  : `${messages.length.toLocaleString()} ${messages.length === 1 ? 'message' : 'messages'}`}
                {hasActiveFilter ? ' · filtered' : ''}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={onToggleThreadMode}
              aria-pressed={threadMode}
              className="pb-control pb-hover inline-flex shrink-0 items-center justify-center rounded-md border px-1.5 py-1 text-[11px] font-medium transition-colors"
              style={{
                borderColor: threadMode ? 'var(--pb-accent)' : 'var(--pb-border)',
                backgroundColor: threadMode ? 'var(--pb-bg-selected)' : 'transparent',
                color: threadMode ? 'var(--pb-accent-ink)' : 'var(--pb-text-secondary)',
              }}
              title="Group messages into conversation threads (t)"
              aria-label="Toggle conversation threads"
            >
              <MessagesSquare className="h-3.5 w-3.5" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={onOpenAttachmentsBrowser}
              className="pb-control pb-hover inline-flex shrink-0 items-center justify-center rounded-md border px-1.5 py-1 text-[11px] font-medium transition-colors"
              style={{
                borderColor: 'var(--pb-border)',
                color: 'var(--pb-text-secondary)',
              }}
              title="Open Attachment Browser (a)"
              aria-label="Open Attachment Browser"
            >
              <FolderArchive className="h-3.5 w-3.5" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={() => {
                onToggleSortOrder();
                scrollRef.current?.scrollTo({ top: 0 });
              }}
              aria-pressed={sortOrder === 'asc'}
              className="pb-control pb-hover inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors"
              style={{
                borderColor: sortOrder === 'asc' ? 'var(--pb-accent)' : 'var(--pb-border)',
                backgroundColor: sortOrder === 'asc' ? 'var(--pb-bg-selected)' : 'transparent',
                color: sortOrder === 'asc' ? 'var(--pb-accent-ink)' : 'var(--pb-text-secondary)',
              }}
              title="Toggle chronological sort order (undated items always appear at the bottom)"
            >
              {sortOrder === 'desc' ? (
                <>
                  <ArrowDownWideNarrow className="h-3 w-3" aria-hidden="true" />
                  <span className="hidden sm:inline">Newest</span>
                </>
              ) : (
                <>
                  <ArrowUpNarrowWide className="h-3 w-3" aria-hidden="true" />
                  <span className="hidden sm:inline">Oldest</span>
                </>
              )}
            </button>

            <button
              type="button"
              disabled={messages.length === 0 || isExportingZip}
              onClick={onExportFolderZip}
              className="pb-control pb-hover inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-45"
              style={{
                borderColor: 'var(--pb-border)',
                color: 'var(--pb-text-secondary)',
              }}
              title="Export all messages in the selected folder as .eml files inside a ZIP archive"
            >
              {isExportingZip ? (
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="h-3 w-3" aria-hidden="true" />
              )}
              <span>ZIP</span>
            </button>
          </div>
        </div>

        {/* Search input & filter toggles */}
        <div className="flex items-center gap-1.5">
          <div
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md border px-2.5 py-1.5"
            style={{
              borderColor: 'var(--pb-border)',
              backgroundColor: 'var(--pb-bg-muted)',
            }}
          >
            <Search
              className="h-3.5 w-3.5 shrink-0"
              style={{ color: 'var(--pb-text-muted)' }}
              aria-hidden="true"
            />
            <input
              ref={searchInputRef}
              type="text"
              value={filter.query}
              onChange={(e) => onFilterChange({ query: e.target.value })}
              placeholder={
                filter.searchBodies
                  ? 'Search bodies & operators (from:, ext:pdf)…'
                  : 'Search or try from:, ext:pdf, is:starred…'
              }
              aria-label="Search messages"
              className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-zinc-500"
            />
            {filter.query && (
              <button
                type="button"
                onClick={() => onFilterChange({ query: '' })}
                aria-label="Clear search query"
                className="rounded p-0.5 hover:opacity-75"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => onFilterChange({ starredOnly: !filter.starredOnly })}
            aria-pressed={Boolean(filter.starredOnly)}
            aria-label="Filter starred messages"
            title={`Starred (${starredIds.size})`}
            className="pb-control pb-hover inline-flex items-center justify-center rounded-md border px-2 transition-colors"
            style={{
              borderColor: filter.starredOnly ? 'var(--pb-accent)' : 'var(--pb-border)',
              backgroundColor: filter.starredOnly ? 'var(--pb-bg-selected)' : 'transparent',
              color: filter.starredOnly ? '#d97706' : 'var(--pb-text-secondary)',
            }}
          >
            <Star
              className="h-3.5 w-3.5"
              fill={filter.starredOnly ? 'currentColor' : 'none'}
              aria-hidden="true"
            />
          </button>

          <button
            type="button"
            onClick={() => onFilterChange({ hasAttachmentsOnly: !filter.hasAttachmentsOnly })}
            aria-pressed={filter.hasAttachmentsOnly}
            aria-label="Filter messages with attachments"
            title="Has attachments"
            className="pb-control pb-hover inline-flex items-center justify-center rounded-md border px-2 transition-colors"
            style={{
              borderColor: filter.hasAttachmentsOnly ? 'var(--pb-accent)' : 'var(--pb-border)',
              backgroundColor: filter.hasAttachmentsOnly ? 'var(--pb-bg-selected)' : 'transparent',
              color: filter.hasAttachmentsOnly ? 'var(--pb-accent-ink)' : 'var(--pb-text-secondary)',
            }}
          >
            <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => setShowFilters((v) => !v)}
            aria-expanded={showFilters}
            aria-label="Toggle date range and search operators"
            title="Date range & search operators"
            className="pb-control pb-hover inline-flex items-center justify-center rounded-md border px-2 transition-colors"
            style={{
              borderColor:
                showFilters || filter.dateFrom || filter.dateTo
                  ? 'var(--pb-accent)'
                  : 'var(--pb-border)',
              backgroundColor:
                showFilters || filter.dateFrom || filter.dateTo
                  ? 'var(--pb-bg-selected)'
                  : 'transparent',
              color:
                showFilters || filter.dateFrom || filter.dateTo
                  ? 'var(--pb-accent-ink)'
                  : 'var(--pb-text-secondary)',
            }}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        {/* Scope & body search row */}
        <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
          <div
            className="inline-flex rounded-md border p-0.5"
            style={{
              borderColor: 'var(--pb-border)',
              backgroundColor: 'var(--pb-bg-muted)',
            }}
            role="group"
            aria-label="Search scope"
          >
            <button
              type="button"
              onClick={() => onFilterChange({ scope: 'folder' })}
              aria-pressed={filter.scope === 'folder'}
              className="rounded px-2 py-0.5 font-medium transition-colors"
              style={{
                backgroundColor:
                  filter.scope === 'folder' ? 'var(--pb-bg-surface)' : 'transparent',
                color:
                  filter.scope === 'folder'
                    ? 'var(--pb-text-primary)'
                    : 'var(--pb-text-muted)',
              }}
            >
              Folder
            </button>
            <button
              type="button"
              onClick={() => onFilterChange({ scope: 'archive' })}
              aria-pressed={filter.scope === 'archive'}
              className="rounded px-2 py-0.5 font-medium transition-colors"
              style={{
                backgroundColor:
                  filter.scope === 'archive' ? 'var(--pb-bg-surface)' : 'transparent',
                color:
                  filter.scope === 'archive'
                    ? 'var(--pb-text-primary)'
                    : 'var(--pb-text-muted)',
              }}
            >
              All folders
            </button>
          </div>

          <button
            type="button"
            onClick={() => onFilterChange({ searchBodies: !filter.searchBodies })}
            aria-pressed={filter.searchBodies}
            className="pb-hover inline-flex items-center gap-1 rounded-md border px-2 py-1 font-medium transition-colors"
            style={{
              borderColor: filter.searchBodies ? 'var(--pb-accent)' : 'var(--pb-border)',
              backgroundColor: filter.searchBodies ? 'var(--pb-bg-selected)' : 'transparent',
              color: filter.searchBodies ? 'var(--pb-accent-ink)' : 'var(--pb-text-secondary)',
            }}
            title="Stream message bodies inside the Web Worker without retaining them in RAM"
          >
            <FileSearch className="h-3 w-3" aria-hidden="true" />
            <span>Search bodies</span>
          </button>
        </div>

        {showFilters && (
          <div
            className="space-y-2 rounded-md border p-2 text-[11px]"
            style={{
              borderColor: 'var(--pb-border)',
              backgroundColor: 'var(--pb-bg-muted)',
            }}
          >
            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1">
                <span className="flex items-center gap-1" style={{ color: 'var(--pb-text-muted)' }}>
                  <Calendar className="h-3 w-3" aria-hidden="true" /> From
                </span>
                <input
                  type="date"
                  value={filter.dateFrom}
                  onChange={(e) => onFilterChange({ dateFrom: e.target.value })}
                  className="rounded border px-1.5 py-1 text-xs outline-none"
                  style={{
                    borderColor: 'var(--pb-border)',
                    backgroundColor: 'var(--pb-bg-surface)',
                  }}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="flex items-center gap-1" style={{ color: 'var(--pb-text-muted)' }}>
                  <Calendar className="h-3 w-3" aria-hidden="true" /> To
                </span>
                <input
                  type="date"
                  value={filter.dateTo}
                  onChange={(e) => onFilterChange({ dateTo: e.target.value })}
                  className="rounded border px-1.5 py-1 text-xs outline-none"
                  style={{
                    borderColor: 'var(--pb-border)',
                    backgroundColor: 'var(--pb-bg-surface)',
                  }}
                />
              </label>
            </div>

            <div>
              <div className="mb-1 text-[10px] font-medium" style={{ color: 'var(--pb-text-muted)' }}>
                Insert operator (supports &quot;quoted phrase&quot; and -negation)
              </div>
              <div className="flex flex-wrap gap-1">
                {QUICK_OPERATOR_CHIPS.map((chip) => (
                  <button
                    key={chip.label}
                    type="button"
                    onClick={() => insertOperator(chip.value)}
                    className="font-mono-code pb-hover rounded border px-1.5 py-0.5 text-[10px]"
                    style={{
                      borderColor: 'var(--pb-border)',
                      backgroundColor: 'var(--pb-bg-surface)',
                      color: 'var(--pb-text-secondary)',
                    }}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Batch selection & Audit/eDiscovery bar */}
        {checkedIds.size > 0 && (
          <div
            className="flex flex-wrap items-center justify-between gap-1.5 rounded-md border px-2 py-1.5 text-[11px]"
            style={{
              borderColor: 'var(--pb-border-strong)',
              backgroundColor: 'var(--pb-bg-selected)',
            }}
          >
            <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium">
              <input
                type="checkbox"
                checked={allChecked}
                onChange={() =>
                  allChecked ? onClearChecked() : onSelectAllChecked(allDisplayedIds)
                }
                aria-label="Toggle select all visible messages"
                className="h-3.5 w-3.5 rounded"
              />
              <span className="tabular-nums">{checkedIds.size} selected</span>
            </label>

            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                disabled={isExportingBatch}
                onClick={onExportSelectedZip}
                className="pb-hover inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-medium disabled:opacity-50"
                style={{
                  borderColor: 'var(--pb-border)',
                  backgroundColor: 'var(--pb-bg-surface)',
                }}
                title="Export selected messages as .eml files + SHA-256 audit manifest (.zip)"
              >
                {isExportingBatch ? (
                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                ) : (
                  <Download className="h-3 w-3" aria-hidden="true" />
                )}
                <span>ZIP</span>
              </button>
              <button
                type="button"
                disabled={isExportingBatch}
                onClick={() => onExportAudit('csv')}
                className="pb-hover inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-medium disabled:opacity-50"
                style={{
                  borderColor: 'var(--pb-border)',
                  backgroundColor: 'var(--pb-bg-surface)',
                }}
                title="Export audit metadata & SHA-256 hashes as UTF-8 CSV"
              >
                <FileSpreadsheet className="h-3 w-3" aria-hidden="true" />
                <span>CSV</span>
              </button>
              <button
                type="button"
                disabled={isExportingBatch}
                onClick={() => onExportAudit('json')}
                className="pb-hover inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-medium disabled:opacity-50"
                style={{
                  borderColor: 'var(--pb-border)',
                  backgroundColor: 'var(--pb-bg-surface)',
                }}
                title="Export audit metadata & SHA-256 hashes as JSON"
              >
                <span>JSON</span>
              </button>
              <button
                type="button"
                disabled={isExportingBatch}
                onClick={onPrintSelected}
                className="pb-hover inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-medium disabled:opacity-50"
                style={{
                  borderColor: 'var(--pb-border)',
                  backgroundColor: 'var(--pb-bg-surface)',
                }}
                title="Print or Save selected messages as PDF"
              >
                <Printer className="h-3 w-3" aria-hidden="true" />
                <span>PDF</span>
              </button>
              <button
                type="button"
                onClick={onClearChecked}
                className="rounded px-1 py-0.5 hover:underline"
                style={{ color: 'var(--pb-text-muted)' }}
                aria-label="Clear selection"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        {scanProgress && (
          <div
            className="space-y-1.5 rounded-md border p-2 text-[11px]"
            style={{
              borderColor: 'var(--pb-border)',
              backgroundColor: 'var(--pb-bg-muted)',
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <Loader2
                  className="h-3 w-3 shrink-0 animate-spin"
                  style={{ color: 'var(--pb-accent)' }}
                  aria-hidden="true"
                />
                <span className="truncate font-medium tabular-nums">
                  {scanProgress.mode === 'folder'
                    ? `Loading ${scanProgress.scannedMessages.toLocaleString()}${
                        scanProgress.totalMessages > 0
                          ? ` / ${scanProgress.totalMessages.toLocaleString()}`
                          : ''
                      }`
                    : scanProgress.totalFolders > 1
                      ? `${scanProgress.scannedFolders} / ${scanProgress.totalFolders} folders · ${scanProgress.scannedMessages.toLocaleString()} msgs`
                      : `Scanning ${scanProgress.scannedMessages.toLocaleString()}${
                          scanProgress.totalMessages > 0
                            ? ` / ${scanProgress.totalMessages.toLocaleString()}`
                            : ''
                        }`}
                </span>
              </div>
              <button
                type="button"
                onClick={onCancelScan}
                className="shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium hover:opacity-80"
                style={{
                  borderColor: 'var(--pb-border-strong)',
                  backgroundColor: 'var(--pb-bg-surface)',
                }}
              >
                Cancel
              </button>
            </div>
            {progressPercent !== null && (
              <div
                className="h-1 w-full overflow-hidden rounded-full"
                style={{ backgroundColor: 'var(--pb-border)' }}
              >
                <div
                  className="h-full transition-all duration-150"
                  style={{
                    width: `${progressPercent}%`,
                    backgroundColor: 'var(--pb-accent)',
                  }}
                />
              </div>
            )}
          </div>
        )}
      </div>

      <div
        ref={scrollRef}
        className="pb-safe-bottom relative flex-1 overflow-y-auto"
        role="listbox"
        aria-label="Messages"
      >
        {isLoading && displayRows.length === 0 ? (
          <div
            className="flex h-40 items-center justify-center gap-2 text-xs"
            style={{ color: 'var(--pb-text-muted)' }}
          >
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            <span>Loading headers…</span>
          </div>
        ) : displayRows.length === 0 ? (
          <div
            className="px-6 py-12 text-center text-xs"
            style={{ color: 'var(--pb-text-muted)' }}
          >
            {hasActiveFilter
              ? 'No messages match the current filter.'
              : 'This folder contains no messages.'}
          </div>
        ) : (
          <div
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              width: '100%',
              position: 'relative',
            }}
          >
            {virtualizer.getVirtualItems().map((row) => {
              const item = displayRows[row.index];
              const msg = item.primaryMessage;
              const thread = item.thread;
              const isSelected = thread
                ? thread.messages.some((m) => m.id === selectedMessageId)
                : msg.id === selectedMessageId;
              const isChecked = checkedIds.has(msg.id);
              const isStarred = thread
                ? thread.messages.some((m) => starredIds.has(m.id))
                : starredIds.has(msg.id);
              const isUnread = thread ? thread.unreadCount > 0 : !msg.isRead;
              const hasAtt = thread ? thread.hasAttachments : msg.hasAttachments;
              const senderLabel = thread
                ? thread.participants.slice(0, 3).join(', ')
                : msg.senderName || msg.senderAddress || 'Unknown Sender';

              return (
                <div
                  key={item.key}
                  role="option"
                  aria-selected={isSelected}
                  style={{
                    height: `${rowHeight}px`,
                    transform: `translateY(${row.start}px)`,
                    borderBottomColor: 'var(--pb-border)',
                    borderLeftColor: isSelected ? 'var(--pb-accent)' : 'transparent',
                    backgroundColor: isSelected ? 'var(--pb-bg-selected)' : 'transparent',
                  }}
                  className={`group absolute top-0 left-0 flex w-full items-stretch border-b border-l-2 transition-colors ${
                    isSelected ? '' : 'pb-hover'
                  }`}
                >
                  {/* Selection checkbox + Star column */}
                  <div className="flex shrink-0 flex-col items-center justify-center gap-1.5 pl-2 pr-1">
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={() => {}}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleCheck(msg.id, e.shiftKey);
                      }}
                      aria-label={`Select ${msg.subject || 'message'}`}
                      className={`h-3.5 w-3.5 cursor-pointer rounded transition-opacity ${
                        isChecked || checkedIds.size > 0
                          ? 'opacity-100'
                          : 'opacity-35 group-hover:opacity-100 focus:opacity-100'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleStar(msg.id);
                      }}
                      aria-pressed={isStarred}
                      aria-label={isStarred ? 'Remove star' : 'Star message'}
                      className={`rounded p-0.5 transition-opacity ${
                        isStarred
                          ? 'opacity-100'
                          : 'opacity-25 group-hover:opacity-90 focus:opacity-100'
                      }`}
                      style={{ color: isStarred ? '#d97706' : 'var(--pb-text-muted)' }}
                    >
                      <Star
                        className="h-3 w-3"
                        fill={isStarred ? 'currentColor' : 'none'}
                        aria-hidden="true"
                      />
                    </button>
                  </div>

                  {/* Clickable message summary body */}
                  <button
                    type="button"
                    onClick={() => onSelectMessage(msg.id)}
                    className="flex min-w-0 flex-1 flex-col justify-center gap-0.5 py-2 pl-1 pr-3 text-left"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        {isUnread && (
                          <span
                            className="h-1.5 w-1.5 shrink-0 rounded-full"
                            style={{ backgroundColor: 'var(--pb-accent)' }}
                            title="Unread"
                          />
                        )}
                        {msg.itemKind === 'calendar' && (
                          <Calendar
                            className="h-3 w-3 shrink-0"
                            style={{ color: 'var(--pb-text-muted)' }}
                            aria-hidden="true"
                          />
                        )}
                        {msg.itemKind === 'contact' && (
                          <User
                            className="h-3 w-3 shrink-0"
                            style={{ color: 'var(--pb-text-muted)' }}
                            aria-hidden="true"
                          />
                        )}
                        {msg.itemKind === 'task' && (
                          <CheckSquare
                            className="h-3 w-3 shrink-0"
                            style={{ color: 'var(--pb-text-muted)' }}
                            aria-hidden="true"
                          />
                        )}
                        <span
                          className={`truncate text-[0.8125rem] ${
                            isUnread || isSelected ? 'font-semibold' : 'font-medium'
                          }`}
                          style={{ color: 'var(--pb-text-primary)' }}
                        >
                          <HighlightedText text={senderLabel} terms={highlightTerms} />
                        </span>
                        {thread && thread.messages.length > 1 && (
                          <span
                            className="font-mono-code shrink-0 rounded border px-1 text-[10px] tabular-nums"
                            style={{
                              borderColor: 'var(--pb-border)',
                              backgroundColor: 'var(--pb-bg-muted)',
                              color: 'var(--pb-text-secondary)',
                            }}
                          >
                            {thread.messages.length}
                          </span>
                        )}
                      </div>

                      <div
                        className="flex shrink-0 items-center gap-1.5 text-[11px]"
                        style={{ color: 'var(--pb-text-muted)' }}
                      >
                        {hasAtt && <Paperclip className="h-3 w-3" aria-hidden="true" />}
                        <span className="tabular-nums">{formatShortDate(msg.date)}</span>
                      </div>
                    </div>

                    <div
                      className={`truncate text-xs ${isUnread ? 'font-semibold' : 'font-normal'}`}
                      style={{ color: 'var(--pb-text-primary)' }}
                    >
                      <HighlightedText
                        text={msg.subject || '(No Subject)'}
                        terms={highlightTerms}
                      />
                    </div>

                    <div
                      className="truncate text-[11px]"
                      style={{ color: 'var(--pb-text-muted)' }}
                    >
                      <HighlightedText
                        text={msg.snippet || (msg.toSummary ? `To: ${msg.toSummary}` : '\u00A0')}
                        terms={highlightTerms}
                      />
                    </div>

                    {isGlobalScope && (
                      <div className="mt-0.5 flex items-center">
                        <span
                          className="inline-flex max-w-full items-center gap-1 truncate rounded px-1.5 py-0.25 text-[10px] font-medium"
                          style={{
                            backgroundColor: 'var(--pb-bg-muted)',
                            color: 'var(--pb-text-muted)',
                          }}
                          title={msg.folderPath}
                        >
                          <Folder className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                          <span className="truncate">{msg.folderPath}</span>
                        </span>
                      </div>
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
