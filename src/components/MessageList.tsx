import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ArrowDownWideNarrow,
  ArrowLeft,
  ArrowUpNarrowWide,
  Calendar,
  Download,
  FileSearch,
  Folder,
  Loader2,
  Paperclip,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { MessageSortOrder, MessageSummary, SearchFilter } from '../types/mail';
import { formatShortDate } from '../utils/formatters';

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
  selectedMessageId: string | null;
  filter: SearchFilter;
  sortOrder: MessageSortOrder;
  sortAnnouncement: string;
  isLoading: boolean;
  scanProgress: ListScanProgress | null;
  isExportingZip: boolean;
  onSelectMessage: (messageId: string) => void;
  onFilterChange: (next: Partial<SearchFilter>) => void;
  onToggleSortOrder: () => void;
  onCancelScan: () => void;
  onExportFolderZip: () => void;
  onBackToFolders?: () => void;
  className?: string;
}

export function MessageList({
  folderName,
  messages,
  selectedMessageId,
  filter,
  sortOrder,
  sortAnnouncement,
  isLoading,
  scanProgress,
  isExportingZip,
  onSelectMessage,
  onFilterChange,
  onToggleSortOrder,
  onCancelScan,
  onExportFolderZip,
  onBackToFolders,
  className = '',
}: MessageListProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [showFilters, setShowFilters] = useState(false);

  const isGlobalScope = filter.scope === 'archive';
  const rowHeight = isGlobalScope ? 104 : 84;

  const virtualizer = useVirtualizer({
    count: messages.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 12,
  });

  useEffect(() => {
    virtualizer.measure();
  }, [rowHeight, virtualizer]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTextInput =
        target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable;

      if (e.key === 'Escape') {
        if (
          filter.query ||
          filter.dateFrom ||
          filter.dateTo ||
          filter.hasAttachmentsOnly ||
          filter.searchBodies ||
          filter.scope === 'archive'
        ) {
          onFilterChange({
            query: '',
            dateFrom: '',
            dateTo: '',
            hasAttachmentsOnly: false,
            searchBodies: false,
            scope: 'folder',
          });
          searchInputRef.current?.blur();
        }
        return;
      }

      if (isTextInput) return;
      if (messages.length === 0) return;

      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const currentIdx = messages.findIndex((m) => m.id === selectedMessageId);
        let nextIdx = 0;
        if (e.key === 'ArrowDown') {
          nextIdx = currentIdx === -1 ? 0 : Math.min(messages.length - 1, currentIdx + 1);
        } else {
          nextIdx = currentIdx <= 0 ? 0 : currentIdx - 1;
        }
        const nextMsg = messages[nextIdx];
        if (nextMsg) {
          onSelectMessage(nextMsg.id);
          virtualizer.scrollToIndex(nextIdx, { align: 'auto' });
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [messages, selectedMessageId, filter, onSelectMessage, onFilterChange, virtualizer]);

  const hasActiveFilter =
    Boolean(filter.query) ||
    Boolean(filter.dateFrom) ||
    Boolean(filter.dateTo) ||
    filter.hasAttachmentsOnly ||
    filter.scope === 'archive';

  const progressPercent =
    scanProgress && scanProgress.totalMessages > 0
      ? Math.min(100, Math.round((scanProgress.scannedMessages / scanProgress.totalMessages) * 100))
      : null;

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
                {messages.length.toLocaleString()} {messages.length === 1 ? 'message' : 'messages'}
                {hasActiveFilter ? ' · filtered' : ''}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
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
                  <span>Newest first</span>
                </>
              ) : (
                <>
                  <ArrowUpNarrowWide className="h-3 w-3" aria-hidden="true" />
                  <span>Oldest first</span>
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
                  ? 'Search headers and bodies…'
                  : 'Search sender, subject, date…'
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
            aria-label="Toggle date range filters"
            title="Date range"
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
            className="grid grid-cols-2 gap-2 rounded-md border p-2 text-[11px]"
            style={{
              borderColor: 'var(--pb-border)',
              backgroundColor: 'var(--pb-bg-muted)',
            }}
          >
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
        {isLoading && messages.length === 0 ? (
          <div
            className="flex h-40 items-center justify-center gap-2 text-xs"
            style={{ color: 'var(--pb-text-muted)' }}
          >
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            <span>Loading headers…</span>
          </div>
        ) : messages.length === 0 ? (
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
              const msg = messages[row.index];
              const isSelected = msg.id === selectedMessageId;
              return (
                <button
                  key={msg.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => onSelectMessage(msg.id)}
                  className={`absolute top-0 left-0 flex w-full flex-col justify-center gap-0.5 border-b border-l-2 px-3.5 py-2 text-left transition-colors ${
                    isSelected ? '' : 'pb-hover'
                  }`}
                  style={{
                    height: `${rowHeight}px`,
                    transform: `translateY(${row.start}px)`,
                    borderBottomColor: 'var(--pb-border)',
                    borderLeftColor: isSelected ? 'var(--pb-accent)' : 'transparent',
                    backgroundColor: isSelected ? 'var(--pb-bg-selected)' : 'transparent',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      {!msg.isRead && (
                        <span
                          className="h-1.5 w-1.5 shrink-0 rounded-full"
                          style={{ backgroundColor: 'var(--pb-accent)' }}
                          title="Unread"
                        />
                      )}
                      <span
                        className={`truncate text-[0.8125rem] ${
                          !msg.isRead || isSelected ? 'font-semibold' : 'font-medium'
                        }`}
                        style={{ color: 'var(--pb-text-primary)' }}
                      >
                        {msg.senderName || msg.senderAddress || 'Unknown Sender'}
                      </span>
                    </div>

                    <div
                      className="flex shrink-0 items-center gap-1.5 text-[11px]"
                      style={{ color: 'var(--pb-text-muted)' }}
                    >
                      {msg.hasAttachments && <Paperclip className="h-3 w-3" aria-hidden="true" />}
                      <span className="tabular-nums">{formatShortDate(msg.date)}</span>
                    </div>
                  </div>

                  <div
                    className={`truncate text-xs ${!msg.isRead ? 'font-semibold' : 'font-normal'}`}
                    style={{ color: 'var(--pb-text-primary)' }}
                  >
                    {msg.subject || '(No Subject)'}
                  </div>

                  <div
                    className="truncate text-[11px]"
                    style={{ color: 'var(--pb-text-muted)' }}
                  >
                    {msg.snippet || (msg.toSummary ? `To: ${msg.toSummary}` : '\u00A0')}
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
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
