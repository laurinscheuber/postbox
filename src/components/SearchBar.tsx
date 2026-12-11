import {
  Calendar,
  Clock,
  FileSearch,
  Folder,
  Globe,
  HardDrive,
  Loader2,
  Paperclip,
  Search,
  SlidersHorizontal,
  Sparkles,
  Star,
  User,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { FolderNode, ItemKind, SearchFilter } from '../types/mail';
import { formatBytes } from '../utils/formatters';
import {
  extractQueryOperatorTokens,
  foldDiacritics,
  removeTokenFromQuery,
} from '../utils/searchQuery';

export interface SenderSuggestion {
  name: string;
  address: string;
  count: number;
}

interface SearchBarProps {
  filter: SearchFilter;
  isSearchActive: boolean;
  isSearching: boolean;
  requiresBodySearch: boolean;
  folderName: string;
  folders: FolderNode[];
  senderSuggestions: SenderSuggestion[];
  recentQueries: string[];
  starredCount: number;
  searchFocusSeq?: number;
  onFilterChange: (next: Partial<SearchFilter>) => void;
  onCommitQuery: (query: string) => void;
  onResetSearch: () => void;
}

interface AutocompleteOption {
  id: string;
  kind: 'recent' | 'sender' | 'folder' | 'operator';
  label: string;
  hint?: string;
  apply: (currentQuery: string) => string;
}

const OPERATOR_TEMPLATES: Array<{ label: string; insert: string; hint: string }> = [
  { label: 'from:', insert: 'from:', hint: 'Filter by sender name or email' },
  { label: 'to:', insert: 'to:', hint: 'Filter by recipient' },
  { label: 'subject:', insert: 'subject:', hint: 'Match text in subject line' },
  { label: 'body:', insert: 'body:', hint: 'Search inside email body text' },
  { label: 'ext:pdf', insert: 'ext:pdf ', hint: 'Messages with PDF attachments (supports ext:pdf|docx)' },
  { label: 'has:attachment', insert: 'has:attachment ', hint: 'Only messages with attachments' },
  { label: 'larger:5mb', insert: 'larger:5mb ', hint: 'Messages larger than 5 MB' },
  { label: 'newer_than:30d', insert: 'newer_than:30d ', hint: 'Last 30 days (supports d, w, m, y)' },
  { label: 'is:unread', insert: 'is:unread ', hint: 'Only unread messages' },
  { label: 'is:starred', insert: 'is:starred ', hint: 'Only starred messages' },
  { label: 'type:calendar', insert: 'type:calendar ', hint: 'Calendar items (mail|calendar|contact|task)' },
  { label: 'OR', insert: 'OR ', hint: 'Match either condition (e.g. invoice OR rechnung)' },
];

const COMMON_EXTENSIONS = ['pdf', 'xlsx', 'docx', 'csv', 'zip', 'png', 'jpg', 'eml', 'msg', 'pdf|docx'];
const SIZE_SUGGESTIONS = ['100kb', '500kb', '1mb', '5mb', '10mb', '25mb'];
const AGE_SUGGESTIONS = ['7d', '30d', '90d', '6m', '1y', '2y'];

function flattenFolders(nodes: FolderNode[]): FolderNode[] {
  const out: FolderNode[] = [];
  const walk = (list: FolderNode[]) => {
    for (const n of list) {
      out.push(n);
      if (n.children.length > 0) walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

function replaceLastToken(query: string, replacement: string): string {
  const trimmedEnd = query.replace(/\s+$/, '');
  const lastSpace = trimmedEnd.lastIndexOf(' ');
  if (lastSpace === -1) return replacement;
  return `${trimmedEnd.slice(0, lastSpace + 1)}${replacement}`;
}

function formatDateInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function SearchBar({
  filter,
  isSearchActive,
  isSearching,
  requiresBodySearch,
  folderName,
  folders,
  senderSuggestions,
  recentQueries,
  starredCount,
  searchFocusSeq = 0,
  onFilterChange,
  onCommitQuery,
  onResetSearch,
}: SearchBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [activeOptionIdx, setActiveOptionIdx] = useState(-1);

  const flatFolders = useMemo(() => flattenFolders(folders), [folders]);

  useEffect(() => {
    if (searchFocusSeq > 0) {
      inputRef.current?.focus();
      inputRef.current?.select();
      setDropdownOpen(true);
    }
  }, [searchFocusSeq]);

  // Close autocomplete dropdown on outside click
  useEffect(() => {
    if (!dropdownOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [dropdownOpen]);

  const suggestions = useMemo<AutocompleteOption[]>(() => {
    const raw = filter.query;
    const endsWithSpace = /\s$/.test(raw);
    const trimmed = raw.trim();

    if (!trimmed) {
      const opts: AutocompleteOption[] = [];
      for (const recent of recentQueries.slice(0, 5)) {
        opts.push({
          id: `recent:${recent}`,
          kind: 'recent',
          label: recent,
          hint: 'Recent search',
          apply: () => recent,
        });
      }
      for (const op of OPERATOR_TEMPLATES.slice(0, 6)) {
        opts.push({
          id: `op:${op.label}`,
          kind: 'operator',
          label: op.label,
          hint: op.hint,
          apply: () => op.insert,
        });
      }
      return opts;
    }

    const activeToken = endsWithSpace ? '' : trimmed.split(/\s+/).pop() ?? '';
    const tokenLower = activeToken.toLowerCase();
    const opts: AutocompleteOption[] = [];

    // Context-aware operator value completions
    const colonIdx = tokenLower.indexOf(':');
    if (colonIdx > 0) {
      const negPrefix = tokenLower.startsWith('-') ? '-' : '';
      const key = tokenLower.slice(negPrefix.length, colonIdx);
      const valFrag = foldDiacritics(activeToken.slice(colonIdx + 1).replace(/^"/, ''));

      if (key === 'from' || key === 'to' || key === 'cc') {
        for (const s of senderSuggestions) {
          const hay = foldDiacritics(`${s.name} ${s.address}`);
          if (!valFrag || hay.includes(valFrag)) {
            const targetVal = s.address || (/\s/.test(s.name) ? `"${s.name}"` : s.name);
            opts.push({
              id: `sender:${key}:${s.address || s.name}`,
              kind: 'sender',
              label: `${negPrefix}${key}:${targetVal}`,
              hint: s.name && s.address ? `${s.name} (${s.count})` : `${s.count} msgs`,
              apply: (q) => `${replaceLastToken(q, `${negPrefix}${key}:${targetVal}`)} `,
            });
            if (opts.length >= 7) break;
          }
        }
        return opts;
      }

      if (key === 'folder' || key === 'in') {
        for (const f of flatFolders) {
          const hay = foldDiacritics(`${f.name} ${f.path}`);
          if (!valFrag || hay.includes(valFrag)) {
            const valQuoted = /\s/.test(f.name) ? `"${f.name}"` : f.name;
            opts.push({
              id: `folder:${f.id}`,
              kind: 'folder',
              label: `${negPrefix}${key}:${valQuoted}`,
              hint: `${f.path} · ${f.totalCount.toLocaleString()}`,
              apply: (q) => `${replaceLastToken(q, `${negPrefix}${key}:${valQuoted}`)} `,
            });
            if (opts.length >= 7) break;
          }
        }
        return opts;
      }

      if (key === 'ext') {
        for (const ext of COMMON_EXTENSIONS) {
          if (!valFrag || ext.includes(valFrag)) {
            opts.push({
              id: `ext:${ext}`,
              kind: 'operator',
              label: `${negPrefix}ext:${ext}`,
              hint: 'Attachment file extension',
              apply: (q) => `${replaceLastToken(q, `${negPrefix}ext:${ext}`)} `,
            });
          }
        }
        return opts.slice(0, 7);
      }

      if (key === 'type') {
        for (const k of ['mail', 'calendar', 'contact', 'task']) {
          if (!valFrag || k.includes(valFrag)) {
            opts.push({
              id: `type:${k}`,
              kind: 'operator',
              label: `type:${k}`,
              hint: `Filter ${k} items`,
              apply: (q) => `${replaceLastToken(q, `type:${k}`)} `,
            });
          }
        }
        return opts;
      }

      if (key === 'is') {
        for (const v of ['unread', 'read', 'starred']) {
          if (!valFrag || v.includes(valFrag)) {
            opts.push({
              id: `is:${v}`,
              kind: 'operator',
              label: `${negPrefix}is:${v}`,
              hint: `Filter ${v} items`,
              apply: (q) => `${replaceLastToken(q, `${negPrefix}is:${v}`)} `,
            });
          }
        }
        return opts;
      }

      if (key === 'larger' || key === 'smaller' || key === 'size') {
        for (const sz of SIZE_SUGGESTIONS) {
          if (!valFrag || sz.includes(valFrag)) {
            opts.push({
              id: `sz:${key}:${sz}`,
              kind: 'operator',
              label: `${key}:${sz}`,
              hint: key === 'smaller' ? 'Maximum message size' : 'Minimum message size',
              apply: (q) => `${replaceLastToken(q, `${key}:${sz}`)} `,
            });
          }
        }
        return opts;
      }

      if (key === 'newer_than' || key === 'older_than') {
        for (const age of AGE_SUGGESTIONS) {
          if (!valFrag || age.includes(valFrag)) {
            opts.push({
              id: `age:${key}:${age}`,
              kind: 'operator',
              label: `${key}:${age}`,
              hint: key === 'newer_than' ? 'Within last period' : 'Older than period',
              apply: (q) => `${replaceLastToken(q, `${key}:${age}`)} `,
            });
          }
        }
        return opts;
      }
    }

    // Free-text token: suggest matching senders, folders, or operator prefixes
    if (activeToken.length >= 2) {
      const frag = foldDiacritics(activeToken);
      for (const s of senderSuggestions) {
        if (foldDiacritics(`${s.name} ${s.address}`).includes(frag)) {
          const targetVal = s.address || (/\s/.test(s.name) ? `"${s.name}"` : s.name);
          opts.push({
            id: `free-sender:${s.address || s.name}`,
            kind: 'sender',
            label: `from:${targetVal}`,
            hint: `From ${s.name || s.address}`,
            apply: (q) => `${replaceLastToken(q, `from:${targetVal}`)} `,
          });
          if (opts.length >= 3) break;
        }
      }

      for (const op of OPERATOR_TEMPLATES) {
        if (op.label.toLowerCase().startsWith(tokenLower)) {
          opts.push({
            id: `prefix-op:${op.label}`,
            kind: 'operator',
            label: op.label,
            hint: op.hint,
            apply: (q) => replaceLastToken(q, op.insert),
          });
        }
      }
    } else if (endsWithSpace) {
      for (const op of OPERATOR_TEMPLATES.slice(0, 6)) {
        opts.push({
          id: `append-op:${op.label}`,
          kind: 'operator',
          label: op.label,
          hint: op.hint,
          apply: (q) => `${q}${op.insert}`,
        });
      }
    }

    return opts.slice(0, 8);
  }, [filter.query, recentQueries, senderSuggestions, flatFolders]);

  useEffect(() => {
    setActiveOptionIdx(-1);
  }, [filter.query, dropdownOpen]);

  const operatorTokens = useMemo(
    () => extractQueryOperatorTokens(filter.query),
    [filter.query],
  );

  const activeAdvancedCount =
    (filter.dateFrom ? 1 : 0) +
    (filter.dateTo ? 1 : 0) +
    (filter.minSizeBytes ? 1 : 0) +
    (filter.itemKind ? 1 : 0);

  const hasActiveChips =
    operatorTokens.length > 0 ||
    filter.hasAttachmentsOnly ||
    Boolean(filter.starredOnly) ||
    filter.searchBodies ||
    Boolean(filter.dateFrom) ||
    Boolean(filter.dateTo) ||
    Boolean(filter.minSizeBytes) ||
    Boolean(filter.itemKind);

  const applySuggestion = (opt: AutocompleteOption) => {
    const nextQuery = opt.apply(filter.query);
    onFilterChange({ query: nextQuery });
    if (opt.kind === 'recent') {
      setDropdownOpen(false);
    }
    requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
  };

  const applyDatePreset = (preset: 'any' | '7d' | '30d' | '90d' | 'thisYear' | 'lastYear') => {
    const now = new Date();
    if (preset === 'any') {
      onFilterChange({ dateFrom: '', dateTo: '' });
      return;
    }
    if (preset === 'thisYear') {
      onFilterChange({
        dateFrom: `${now.getFullYear()}-01-01`,
        dateTo: '',
      });
      return;
    }
    if (preset === 'lastYear') {
      const y = now.getFullYear() - 1;
      onFilterChange({
        dateFrom: `${y}-01-01`,
        dateTo: `${y}-12-31`,
      });
      return;
    }
    const days = preset === '7d' ? 7 : preset === '30d' ? 30 : 90;
    const start = new Date(now.getTime() - days * 86_400_000);
    onFilterChange({
      dateFrom: formatDateInput(start),
      dateTo: '',
    });
  };

  const insertSnippet = (snippet: string) => {
    const trimmed = filter.query.trimEnd();
    const next = trimmed ? `${trimmed} ${snippet}` : snippet;
    onFilterChange({ query: next });
    requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
  };

  const effectiveBodiesOn = filter.searchBodies || requiresBodySearch;
  const effectiveScope = isSearchActive ? filter.scope : 'archive';

  return (
    <search
      aria-label="Search archive"
      className="no-print shrink-0 border-b px-3 py-2"
      style={{
        backgroundColor: 'var(--pb-bg-surface)',
        borderColor: 'var(--pb-border)',
      }}
    >
      <div ref={containerRef} className="relative space-y-2">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setDropdownOpen(false);
            onCommitQuery(filter.query);
          }}
          className="flex flex-wrap items-center gap-1.5"
        >
          <label htmlFor="pb-global-search" className="visually-hidden">
            Search emails and archive items
          </label>

          {/* Main search input */}
          <div
            className="flex min-w-[14rem] flex-1 items-center gap-2 rounded-md border px-2.5 py-1 transition-colors focus-within:border-[var(--pb-accent)]"
            style={{
              borderColor: isSearchActive ? 'var(--pb-border-strong)' : 'var(--pb-border)',
              backgroundColor: 'var(--pb-bg-muted)',
            }}
          >
            {isSearching ? (
              <Loader2
                className="h-3.5 w-3.5 shrink-0 animate-spin"
                style={{ color: 'var(--pb-accent)' }}
                aria-hidden="true"
              />
            ) : (
              <Search
                className="h-3.5 w-3.5 shrink-0"
                style={{ color: 'var(--pb-text-muted)' }}
                aria-hidden="true"
              />
            )}

            <input
              ref={inputRef}
              id="pb-global-search"
              type="text"
              role="combobox"
              aria-expanded={dropdownOpen && suggestions.length > 0}
              aria-autocomplete="list"
              aria-controls="pb-search-suggestions"
              value={filter.query}
              onFocus={() => setDropdownOpen(true)}
              onChange={(e) => {
                onFilterChange({ query: e.target.value });
                setDropdownOpen(true);
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown' && dropdownOpen && suggestions.length > 0) {
                  e.preventDefault();
                  setActiveOptionIdx((prev) => (prev + 1) % suggestions.length);
                  return;
                }
                if (e.key === 'ArrowUp' && dropdownOpen && suggestions.length > 0) {
                  e.preventDefault();
                  setActiveOptionIdx((prev) =>
                    prev <= 0 ? suggestions.length - 1 : prev - 1,
                  );
                  return;
                }
                if (e.key === 'Enter') {
                  // IME-safe Enter guard (native isComposing + Safari keyCode 229 fallback)
                  if (e.nativeEvent.isComposing || e.keyCode === 229) {
                    return;
                  }
                  if (dropdownOpen && activeOptionIdx >= 0 && suggestions[activeOptionIdx]) {
                    e.preventDefault();
                    applySuggestion(suggestions[activeOptionIdx]);
                    return;
                  }
                  // Let form submit commit & close dropdown cleanly
                  setDropdownOpen(false);
                }
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  if (dropdownOpen) {
                    setDropdownOpen(false);
                  } else {
                    inputRef.current?.blur();
                  }
                }
              }}
              placeholder={
                effectiveScope === 'archive'
                  ? 'Search all folders — try from:, ext:pdf, larger:5mb, OR, -exclude…'
                  : `Search in ${folderName} — try from:, ext:pdf, body:, OR…`
              }
              className="min-w-0 flex-1 bg-transparent py-0.5 text-xs outline-none placeholder:text-zinc-500"
            />

            {filter.query ? (
              <button
                type="button"
                onClick={() => {
                  onFilterChange({ query: '' });
                  inputRef.current?.focus();
                }}
                aria-label="Clear search text"
                className="rounded p-0.5 hover:opacity-75"
                style={{ color: 'var(--pb-text-muted)' }}
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            ) : (
              <kbd
                className="font-mono-code hidden rounded border px-1 text-[10px] sm:inline"
                style={{
                  borderColor: 'var(--pb-border)',
                  color: 'var(--pb-text-muted)',
                }}
              >
                /
              </kbd>
            )}
          </div>

          {/* Explicit submit button for accessibility (visually subtle) */}
          <button type="submit" className="visually-hidden">
            Search
          </button>

          {/* Scope switcher: All folders (default when searching) vs Current folder */}
          <div
            className="inline-flex shrink-0 rounded-md border p-0.5 text-[11px]"
            style={{
              borderColor: 'var(--pb-border)',
              backgroundColor: 'var(--pb-bg-muted)',
            }}
            role="group"
            aria-label="Search scope"
          >
            <button
              type="button"
              onClick={() => onFilterChange({ scope: 'archive' })}
              aria-pressed={effectiveScope === 'archive'}
              className="inline-flex items-center gap-1 rounded px-2 py-1 font-medium transition-colors"
              style={{
                backgroundColor:
                  effectiveScope === 'archive' ? 'var(--pb-bg-surface)' : 'transparent',
                color:
                  effectiveScope === 'archive'
                    ? 'var(--pb-text-primary)'
                    : 'var(--pb-text-muted)',
              }}
              title="Search across every folder in all loaded archives"
            >
              <Globe className="h-3 w-3" aria-hidden="true" />
              <span>All folders</span>
            </button>
            <button
              type="button"
              onClick={() => onFilterChange({ scope: 'folder' })}
              aria-pressed={effectiveScope === 'folder'}
              className="inline-flex max-w-[9rem] items-center gap-1 rounded px-2 py-1 font-medium transition-colors"
              style={{
                backgroundColor:
                  effectiveScope === 'folder' ? 'var(--pb-bg-surface)' : 'transparent',
                color:
                  effectiveScope === 'folder'
                    ? 'var(--pb-text-primary)'
                    : 'var(--pb-text-muted)',
              }}
              title={`Restrict search to "${folderName}"`}
            >
              <Folder className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span className="truncate">{folderName}</span>
            </button>
          </div>

          {/* Search inside bodies toggle */}
          <button
            type="button"
            onClick={() => onFilterChange({ searchBodies: !filter.searchBodies })}
            aria-pressed={effectiveBodiesOn}
            className="pb-control pb-hover inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors"
            style={{
              borderColor: effectiveBodiesOn ? 'var(--pb-accent)' : 'var(--pb-border)',
              backgroundColor: effectiveBodiesOn ? 'var(--pb-bg-selected)' : 'transparent',
              color: effectiveBodiesOn ? 'var(--pb-accent-ink)' : 'var(--pb-text-secondary)',
            }}
            title="Also search inside email bodies (streams in parallel without storing bodies in RAM)"
          >
            <FileSearch className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden md:inline">Bodies</span>
          </button>

          {/* Has attachments quick toggle */}
          <button
            type="button"
            onClick={() => onFilterChange({ hasAttachmentsOnly: !filter.hasAttachmentsOnly })}
            aria-pressed={filter.hasAttachmentsOnly}
            aria-label="Filter messages with attachments"
            title="Has attachments"
            className="pb-control pb-hover inline-flex shrink-0 items-center justify-center rounded-md border px-2 transition-colors"
            style={{
              borderColor: filter.hasAttachmentsOnly ? 'var(--pb-accent)' : 'var(--pb-border)',
              backgroundColor: filter.hasAttachmentsOnly ? 'var(--pb-bg-selected)' : 'transparent',
              color: filter.hasAttachmentsOnly ? 'var(--pb-accent-ink)' : 'var(--pb-text-secondary)',
            }}
          >
            <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          {/* Starred quick toggle */}
          <button
            type="button"
            onClick={() => onFilterChange({ starredOnly: !filter.starredOnly })}
            aria-pressed={Boolean(filter.starredOnly)}
            aria-label="Filter starred messages"
            title={`Starred (${starredCount})`}
            className="pb-control pb-hover inline-flex shrink-0 items-center justify-center rounded-md border px-2 transition-colors"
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

          {/* Advanced filters toggle */}
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            aria-expanded={showAdvanced}
            aria-label="Toggle advanced search filters"
            title="Date, size, item type & search syntax"
            className="pb-control pb-hover inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors"
            style={{
              borderColor:
                showAdvanced || activeAdvancedCount > 0 ? 'var(--pb-accent)' : 'var(--pb-border)',
              backgroundColor:
                showAdvanced || activeAdvancedCount > 0 ? 'var(--pb-bg-selected)' : 'transparent',
              color:
                showAdvanced || activeAdvancedCount > 0
                  ? 'var(--pb-accent-ink)'
                  : 'var(--pb-text-secondary)',
            }}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden lg:inline">Filters</span>
            {activeAdvancedCount > 0 && (
              <span
                className="font-mono-code rounded-full px-1 text-[10px]"
                style={{
                  backgroundColor: 'var(--pb-accent)',
                  color: '#ffffff',
                }}
              >
                {activeAdvancedCount}
              </span>
            )}
          </button>
        </form>

        {/* Live Autocomplete & Recent Searches Dropdown */}
        {dropdownOpen && suggestions.length > 0 && (
          <div
            id="pb-search-suggestions"
            role="listbox"
            aria-label="Search suggestions"
            className="absolute top-full left-0 z-30 mt-1 max-h-72 w-full max-w-2xl overflow-y-auto rounded-lg border p-1 shadow-lg"
            style={{
              borderColor: 'var(--pb-border-strong)',
              backgroundColor: 'var(--pb-bg-surface)',
            }}
          >
            {suggestions.map((opt, idx) => {
              const active = idx === activeOptionIdx;
              const Icon =
                opt.kind === 'recent'
                  ? Clock
                  : opt.kind === 'sender'
                    ? User
                    : opt.kind === 'folder'
                      ? Folder
                      : Sparkles;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applySuggestion(opt);
                  }}
                  onMouseEnter={() => setActiveOptionIdx(idx)}
                  className="flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--pb-bg-selected)' : 'transparent',
                    color: 'var(--pb-text-primary)',
                  }}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <Icon
                      className="h-3.5 w-3.5 shrink-0"
                      style={{ color: 'var(--pb-text-muted)' }}
                      aria-hidden="true"
                    />
                    <span
                      className={`truncate ${opt.kind === 'operator' ? 'font-mono-code font-medium' : 'font-medium'}`}
                    >
                      {opt.label}
                    </span>
                  </div>
                  {opt.hint && (
                    <span
                      className="truncate text-[11px]"
                      style={{ color: 'var(--pb-text-muted)' }}
                    >
                      {opt.hint}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        {/* Active Filter Chips Row */}
        {hasActiveChips && (
          <div className="flex flex-wrap items-center gap-1 text-[11px]">
            {operatorTokens.map((tok, i) => (
              <span
                key={`${tok.rawToken}-${i}`}
                className="font-mono-code inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px]"
                style={{
                  borderColor: 'var(--pb-border-strong)',
                  backgroundColor: 'var(--pb-bg-muted)',
                  color: 'var(--pb-text-primary)',
                }}
              >
                <span>{tok.label}</span>
                <button
                  type="button"
                  onClick={() =>
                    onFilterChange({ query: removeTokenFromQuery(filter.query, tok.rawToken) })
                  }
                  aria-label={`Remove ${tok.label}`}
                  className="rounded hover:opacity-70"
                >
                  <X className="h-2.5 w-2.5" aria-hidden="true" />
                </button>
              </span>
            ))}

            {filter.searchBodies && (
              <span
                className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium"
                style={{
                  borderColor: 'var(--pb-accent)',
                  backgroundColor: 'var(--pb-bg-selected)',
                  color: 'var(--pb-accent-ink)',
                }}
              >
                <span>Bodies</span>
                <button
                  type="button"
                  onClick={() => onFilterChange({ searchBodies: false })}
                  aria-label="Disable body search"
                >
                  <X className="h-2.5 w-2.5" aria-hidden="true" />
                </button>
              </span>
            )}

            {filter.hasAttachmentsOnly && (
              <span
                className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium"
                style={{
                  borderColor: 'var(--pb-border-strong)',
                  backgroundColor: 'var(--pb-bg-muted)',
                }}
              >
                <span>Has attachments</span>
                <button
                  type="button"
                  onClick={() => onFilterChange({ hasAttachmentsOnly: false })}
                  aria-label="Remove attachments filter"
                >
                  <X className="h-2.5 w-2.5" aria-hidden="true" />
                </button>
              </span>
            )}

            {filter.starredOnly && (
              <span
                className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium"
                style={{
                  borderColor: 'var(--pb-border-strong)',
                  backgroundColor: 'var(--pb-bg-muted)',
                }}
              >
                <span>Starred</span>
                <button
                  type="button"
                  onClick={() => onFilterChange({ starredOnly: false })}
                  aria-label="Remove starred filter"
                >
                  <X className="h-2.5 w-2.5" aria-hidden="true" />
                </button>
              </span>
            )}

            {(filter.dateFrom || filter.dateTo) && (
              <span
                className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium"
                style={{
                  borderColor: 'var(--pb-border-strong)',
                  backgroundColor: 'var(--pb-bg-muted)',
                }}
              >
                <span>
                  Date: {filter.dateFrom || '…'} → {filter.dateTo || '…'}
                </span>
                <button
                  type="button"
                  onClick={() => onFilterChange({ dateFrom: '', dateTo: '' })}
                  aria-label="Remove date filter"
                >
                  <X className="h-2.5 w-2.5" aria-hidden="true" />
                </button>
              </span>
            )}

            {filter.minSizeBytes ? (
              <span
                className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium"
                style={{
                  borderColor: 'var(--pb-border-strong)',
                  backgroundColor: 'var(--pb-bg-muted)',
                }}
              >
                <span>Size ≥ {formatBytes(filter.minSizeBytes)}</span>
                <button
                  type="button"
                  onClick={() => onFilterChange({ minSizeBytes: 0 })}
                  aria-label="Remove size filter"
                >
                  <X className="h-2.5 w-2.5" aria-hidden="true" />
                </button>
              </span>
            ) : null}

            {filter.itemKind && (
              <span
                className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium"
                style={{
                  borderColor: 'var(--pb-border-strong)',
                  backgroundColor: 'var(--pb-bg-muted)',
                }}
              >
                <span>Type: {filter.itemKind}</span>
                <button
                  type="button"
                  onClick={() => onFilterChange({ itemKind: '' })}
                  aria-label="Remove item type filter"
                >
                  <X className="h-2.5 w-2.5" aria-hidden="true" />
                </button>
              </span>
            )}

            <button
              type="button"
              onClick={onResetSearch}
              className="ml-1 text-[11px] font-medium hover:underline"
              style={{ color: 'var(--pb-text-muted)' }}
            >
              Reset all
            </button>
          </div>
        )}

        {/* Collapsible Advanced Filters Drawer */}
        {showAdvanced && (
          <div
            className="space-y-3 rounded-md border p-3 text-xs"
            style={{
              borderColor: 'var(--pb-border)',
              backgroundColor: 'var(--pb-bg-app)',
            }}
          >
            <div className="grid gap-3 md:grid-cols-3">
              {/* Date presets & range */}
              <div className="space-y-1.5">
                <div
                  className="flex items-center gap-1 text-[11px] font-medium"
                  style={{ color: 'var(--pb-text-secondary)' }}
                >
                  <Calendar className="h-3 w-3" aria-hidden="true" />
                  <span>Date range</span>
                </div>
                <div className="flex flex-wrap gap-1">
                  {(
                    [
                      ['any', 'Any'],
                      ['7d', '7d'],
                      ['30d', '30d'],
                      ['90d', '90d'],
                      ['thisYear', 'This year'],
                      ['lastYear', 'Last year'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => applyDatePreset(id)}
                      className="pb-hover rounded border px-1.5 py-0.5 text-[10px] font-medium"
                      style={{
                        borderColor: 'var(--pb-border)',
                        backgroundColor: 'var(--pb-bg-surface)',
                        color: 'var(--pb-text-secondary)',
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="date"
                    aria-label="Date from"
                    value={filter.dateFrom}
                    onChange={(e) => onFilterChange({ dateFrom: e.target.value })}
                    className="rounded border px-1.5 py-1 text-[11px] outline-none"
                    style={{
                      borderColor: 'var(--pb-border)',
                      backgroundColor: 'var(--pb-bg-surface)',
                    }}
                  />
                  <input
                    type="date"
                    aria-label="Date to"
                    value={filter.dateTo}
                    onChange={(e) => onFilterChange({ dateTo: e.target.value })}
                    className="rounded border px-1.5 py-1 text-[11px] outline-none"
                    style={{
                      borderColor: 'var(--pb-border)',
                      backgroundColor: 'var(--pb-bg-surface)',
                    }}
                  />
                </div>
              </div>

              {/* Minimum size */}
              <div className="space-y-1.5">
                <div
                  className="flex items-center gap-1 text-[11px] font-medium"
                  style={{ color: 'var(--pb-text-secondary)' }}
                >
                  <HardDrive className="h-3 w-3" aria-hidden="true" />
                  <span>Minimum size</span>
                </div>
                <div className="flex flex-wrap gap-1">
                  {(
                    [
                      [0, 'Any'],
                      [100 * 1024, '100 KB'],
                      [1024 * 1024, '1 MB'],
                      [5 * 1024 * 1024, '5 MB'],
                      [10 * 1024 * 1024, '10 MB'],
                    ] as const
                  ).map(([bytes, label]) => {
                    const active = (filter.minSizeBytes ?? 0) === bytes;
                    return (
                      <button
                        key={bytes}
                        type="button"
                        onClick={() => onFilterChange({ minSizeBytes: bytes })}
                        className="rounded border px-2 py-1 text-[11px] font-medium transition-colors"
                        style={
                          active
                            ? {
                                borderColor: 'var(--pb-accent)',
                                backgroundColor: 'var(--pb-bg-selected)',
                                color: 'var(--pb-accent-ink)',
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
              </div>

              {/* Item type */}
              <div className="space-y-1.5">
                <div
                  className="text-[11px] font-medium"
                  style={{ color: 'var(--pb-text-secondary)' }}
                >
                  Item type
                </div>
                <div className="flex flex-wrap gap-1">
                  {(
                    [
                      ['', 'All'],
                      ['mail', 'Mail'],
                      ['calendar', 'Calendar'],
                      ['contact', 'Contacts'],
                      ['task', 'Tasks'],
                    ] as Array<[ItemKind | '', string]>
                  ).map(([kind, label]) => {
                    const active = (filter.itemKind ?? '') === kind;
                    return (
                      <button
                        key={kind || 'all'}
                        type="button"
                        onClick={() => onFilterChange({ itemKind: kind })}
                        className="rounded border px-2 py-1 text-[11px] font-medium transition-colors"
                        style={
                          active
                            ? {
                                borderColor: 'var(--pb-accent)',
                                backgroundColor: 'var(--pb-bg-selected)',
                                color: 'var(--pb-accent-ink)',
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
              </div>
            </div>

            {/* Operator cheat-sheet */}
            <div className="border-t pt-2" style={{ borderColor: 'var(--pb-border)' }}>
              <div className="mb-1.5 text-[10px] font-medium" style={{ color: 'var(--pb-text-muted)' }}>
                Click to insert operator (umlaut/accent tolerant · supports &quot;exact phrase&quot;, OR, -negation, ext:pdf|docx)
              </div>
              <div className="flex flex-wrap gap-1">
                {OPERATOR_TEMPLATES.map((op) => (
                  <button
                    key={op.label}
                    type="button"
                    onClick={() => insertSnippet(op.insert)}
                    title={op.hint}
                    className="font-mono-code pb-hover rounded border px-1.5 py-0.5 text-[10px]"
                    style={{
                      borderColor: 'var(--pb-border)',
                      backgroundColor: 'var(--pb-bg-surface)',
                      color: 'var(--pb-text-secondary)',
                    }}
                  >
                    {op.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </search>
  );
}
