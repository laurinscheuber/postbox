import { CornerDownLeft, Filter, Folder, Keyboard, Search, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ModalDialog } from './ModalDialog';

export interface CommandPaletteItem {
  id: string;
  group: 'Actions' | 'Quick Filters' | 'Folders';
  label: string;
  hint?: string;
  shortcut?: string;
  keywords?: string;
  onSelect: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  items: CommandPaletteItem[];
  initialShowShortcuts?: boolean;
}

const SHORTCUT_REFERENCE: Array<{ keys: string; desc: string }> = [
  { keys: '⌘K / Ctrl+K', desc: 'Command palette' },
  { keys: '/', desc: 'Focus search' },
  { keys: 'j / k / ↑ / ↓', desc: 'Next / previous message' },
  { keys: 's', desc: 'Star / unstar message' },
  { keys: 'x', desc: 'Select / deselect message' },
  { keys: 't', desc: 'Toggle conversation threads' },
  { keys: 'a', desc: 'Toggle attachment browser' },
  { keys: 'e', desc: 'Export current message (.eml)' },
  { keys: '1 / 2 / 3 / 4', desc: 'HTML / Text / Security / Source tab' },
  { keys: 'g then i', desc: 'Jump to Inbox' },
  { keys: '?', desc: 'Show keyboard shortcuts' },
];

export function CommandPalette({
  open,
  onClose,
  items,
  initialShowShortcuts = false,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [showShortcuts, setShowShortcuts] = useState(initialShowShortcuts);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      setShowShortcuts(initialShowShortcuts);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
    }
  }, [open, initialShowShortcuts]);

  const filtered = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length === 0) return items.slice(0, 40);
    return items
      .filter((item) => {
        const hay = `${item.group} ${item.label} ${item.hint ?? ''} ${item.keywords ?? ''}`.toLowerCase();
        return terms.every((t) => hay.includes(t));
      })
      .slice(0, 40);
  }, [items, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const grouped = useMemo(() => {
    const order: Array<CommandPaletteItem['group']> = ['Actions', 'Quick Filters', 'Folders'];
    const map = new Map<CommandPaletteItem['group'], Array<{ item: CommandPaletteItem; flatIdx: number }>>();
    for (const g of order) map.set(g, []);
    filtered.forEach((item, flatIdx) => {
      map.get(item.group)?.push({ item, flatIdx });
    });
    return order
      .map((group) => ({ group, entries: map.get(group) ?? [] }))
      .filter((section) => section.entries.length > 0);
  }, [filtered]);

  const executeItem = (item: CommandPaletteItem | undefined) => {
    if (!item) return;
    onClose();
    item.onSelect();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filtered.length > 0) {
        setActiveIndex((prev) => (prev + 1) % filtered.length);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filtered.length > 0) {
        setActiveIndex((prev) => (prev - 1 + filtered.length) % filtered.length);
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      executeItem(filtered[activeIndex]);
    }
  };

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      titleId="command-palette-title"
      title="Command Palette"
      subtitle="Jump to folders, apply search operators, or run actions"
      footer={
        <>
          <div className="flex items-center gap-3 text-[11px]" style={{ color: 'var(--pb-text-muted)' }}>
            <span className="inline-flex items-center gap-1">
              <CornerDownLeft className="h-3 w-3" aria-hidden="true" />
              Select
            </span>
            <span>↑↓ Navigate</span>
            <span>Esc Close</span>
          </div>
          <button
            type="button"
            onClick={() => setShowShortcuts((v) => !v)}
            className="pb-hover inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium"
            style={{
              borderColor: 'var(--pb-border)',
              color: 'var(--pb-text-secondary)',
            }}
          >
            <Keyboard className="h-3 w-3" aria-hidden="true" />
            <span>{showShortcuts ? 'Hide shortcuts' : 'Shortcuts (?)'}</span>
          </button>
        </>
      }
    >
      <div onKeyDown={handleKeyDown} className="space-y-3">
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2"
            style={{ color: 'var(--pb-text-muted)' }}
            aria-hidden="true"
          />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Type a command, folder name, or filter…"
            aria-label="Search commands and folders"
            className="w-full rounded-md border py-2 pl-8 pr-3 text-xs outline-none"
            style={{
              borderColor: 'var(--pb-border-strong)',
              backgroundColor: 'var(--pb-bg-app)',
              color: 'var(--pb-text-primary)',
            }}
          />
        </div>

        {showShortcuts && (
          <div
            className="rounded-md border p-3"
            style={{
              borderColor: 'var(--pb-border)',
              backgroundColor: 'var(--pb-bg-app)',
            }}
          >
            <div
              className="mb-2 text-[11px] font-semibold uppercase tracking-wide"
              style={{ color: 'var(--pb-text-muted)' }}
            >
              Keyboard Shortcuts
            </div>
            <div className="grid gap-1.5 sm:grid-cols-2">
              {SHORTCUT_REFERENCE.map((sc) => (
                <div key={sc.keys} className="flex items-center justify-between gap-2 text-xs">
                  <span style={{ color: 'var(--pb-text-secondary)' }}>{sc.desc}</span>
                  <kbd
                    className="font-mono-code shrink-0 rounded border px-1.5 py-0.5 text-[10px]"
                    style={{
                      borderColor: 'var(--pb-border-strong)',
                      backgroundColor: 'var(--pb-bg-surface)',
                    }}
                  >
                    {sc.keys}
                  </kbd>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="max-h-72 space-y-3 overflow-y-auto pr-0.5" role="listbox" aria-label="Commands">
          {grouped.length === 0 ? (
            <p className="py-8 text-center text-xs" style={{ color: 'var(--pb-text-muted)' }}>
              No matching commands or folders.
            </p>
          ) : (
            grouped.map((section) => {
              const GroupIcon =
                section.group === 'Folders'
                  ? Folder
                  : section.group === 'Quick Filters'
                    ? Filter
                    : Sparkles;
              return (
                <div key={section.group}>
                  <div
                    className="mb-1 flex items-center gap-1.5 px-2 text-[10px] font-semibold uppercase tracking-wider"
                    style={{ color: 'var(--pb-text-muted)' }}
                  >
                    <GroupIcon className="h-3 w-3" aria-hidden="true" />
                    <span>{section.group}</span>
                  </div>
                  <div className="space-y-0.5">
                    {section.entries.map(({ item, flatIdx }) => {
                      const active = flatIdx === activeIndex;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="option"
                          aria-selected={active}
                          onMouseEnter={() => setActiveIndex(flatIdx)}
                          onClick={() => executeItem(item)}
                          className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors"
                          style={{
                            backgroundColor: active ? 'var(--pb-bg-selected)' : 'transparent',
                            color: 'var(--pb-text-primary)',
                          }}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-medium">{item.label}</div>
                            {item.hint && (
                              <div
                                className="truncate text-[11px]"
                                style={{ color: 'var(--pb-text-muted)' }}
                              >
                                {item.hint}
                              </div>
                            )}
                          </div>
                          {item.shortcut && (
                            <kbd
                              className="font-mono-code shrink-0 rounded border px-1.5 py-0.5 text-[10px]"
                              style={{
                                borderColor: 'var(--pb-border)',
                                color: 'var(--pb-text-muted)',
                              }}
                            >
                              {item.shortcut}
                            </kbd>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </ModalDialog>
  );
}
