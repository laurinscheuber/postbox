import JSZip from 'jszip';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AttachmentPreviewDialog } from './components/AttachmentPreviewDialog';
import { CommandPalette, type CommandPaletteItem } from './components/CommandPalette';
import { DropzoneScreen } from './components/DropzoneScreen';
import { MailWorkspace } from './components/MailWorkspace';
import type { ListScanProgress } from './components/MessageList';
import type { ReadingViewTab } from './components/ReadingPane';
import type { SenderSuggestion } from './components/SearchBar';
import { TopBar } from './components/TopBar';
import type {
  AttachmentItem,
  FolderNode,
  IndexedAttachmentItem,
  LoadedArchiveInfo,
  MessageDetail,
  MessageSortOrder,
  MessageSummary,
  SearchFilter,
  SearchScope,
  WorkerProgressEvent,
} from './types/mail';
import { sanitizeExportFilename } from './utils/emlSerializer';
import {
  formatEmailAddress,
  formatFullDate,
  toBlobPart,
  triggerBlobDownload,
} from './utils/formatters';
import { usePwaInstall } from './utils/pwa';
import { createSampleMboxFile } from './utils/sampleArchive';
import { parseSearchQuery } from './utils/searchQuery';
import { sortMessages } from './utils/sortMessages';
import {
  applyColorSchemePreference,
  getStoredColorScheme,
  getSystemDarkMatch,
  resolveEffectiveTheme,
  type ColorSchemePreference,
} from './utils/theme';
import { groupMessagesIntoThreads } from './utils/threadMessages';
import { MailWorkerClient, type StreamHandle } from './worker/workerClient';

function findFolderName(nodes: FolderNode[], id: string | null): string {
  if (!id) return 'Messages';
  for (const node of nodes) {
    if (node.id === id) return node.name;
    const child = findFolderName(node.children, id);
    if (child !== 'Messages') return child;
  }
  return 'Messages';
}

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

/**
 * Default search scope is All Folders (`archive`), so typing any query searches across
 * the entire archive immediately while allowing 1-click narrowing to the current folder.
 */
const DEFAULT_FILTER: SearchFilter = {
  folderId: '',
  scope: 'archive',
  searchBodies: false,
  query: '',
  dateFrom: '',
  dateTo: '',
  hasAttachmentsOnly: false,
  starredOnly: false,
  minSizeBytes: 0,
  itemKind: '',
};

function hasActiveSearchCriteria(f: SearchFilter): boolean {
  return Boolean(
    f.query.trim() ||
      f.dateFrom ||
      f.dateTo ||
      f.hasAttachmentsOnly ||
      f.starredOnly ||
      (f.minSizeBytes && f.minSizeBytes > 0) ||
      f.itemKind,
  );
}

const MAX_TRACKED_SENDERS = 300;
const MAX_RECENT_QUERIES = 6;

export default function App() {
  const workerRef = useRef<MailWorkerClient | null>(null);
  const activeObjectUrlsRef = useRef<Set<string>>(new Set());
  const activeStreamRef = useRef<StreamHandle | null>(null);
  const attachmentStreamRef = useRef<StreamHandle | null>(null);
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const selectedMessageIdRef = useRef<string | null>(null);
  const lastCheckedIdRef = useRef<string | null>(null);
  const lastKeyGRef = useRef<number>(0);
  const userPinnedSortRef = useRef<boolean>(false);
  const senderMapRef = useRef<Map<string, SenderSuggestion>>(new Map());
  const handleFilesSelectedRef = useRef<(files: File[]) => Promise<void>>(async () => {});

  if (!workerRef.current) {
    workerRef.current = new MailWorkerClient();
  }

  const [colorScheme, setColorScheme] = useState<ColorSchemePreference>(() =>
    getStoredColorScheme(),
  );
  const [systemDark, setSystemDark] = useState<boolean>(() => getSystemDarkMatch());
  const effectiveTheme = resolveEffectiveTheme(colorScheme, systemDark);
  const { isStandalone, canPromptNatively, platform, promptNativeInstall } = usePwaInstall();

  const [archives, setArchives] = useState<LoadedArchiveInfo[]>([]);
  const [folders, setFolders] = useState<FolderNode[]>([]);
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageSummary[]>([]);
  const [selectedMessageId, setSelectedMessageId] = useState<string | null>(null);
  const [activeDetail, setActiveDetail] = useState<MessageDetail | null>(null);

  const [filter, setFilter] = useState<SearchFilter>(DEFAULT_FILTER);
  const [sortOrder, setSortOrder] = useState<MessageSortOrder>('desc');
  const sortOrderRef = useRef<MessageSortOrder>('desc');
  sortOrderRef.current = sortOrder;
  const [sortAnnouncement, setSortAnnouncement] = useState('');
  const userSelectedDuringStreamRef = useRef(false);

  // Power features state (in-memory only — cleared on tab close/unload)
  const [threadMode, setThreadMode] = useState(false);
  const [starredIds, setStarredIds] = useState<Set<string>>(() => new Set());
  const starredIdsRef = useRef<Set<string>>(starredIds);
  starredIdsRef.current = starredIds;
  const [checkedIds, setCheckedIds] = useState<Set<string>>(() => new Set());
  const [senderSuggestions, setSenderSuggestions] = useState<SenderSuggestion[]>([]);
  const [recentQueries, setRecentQueries] = useState<string[]>([]);

  const [workspaceMode, setWorkspaceMode] = useState<'messages' | 'attachments'>('messages');
  const [attachmentScope, setAttachmentScope] = useState<SearchScope>('folder');
  const [indexedAttachments, setIndexedAttachments] = useState<IndexedAttachmentItem[]>([]);
  const [isScanningAttachments, setIsScanningAttachments] = useState(false);
  const [attachmentScanProgress, setAttachmentScanProgress] = useState<{
    scannedFolders: number;
    totalFolders: number;
    scannedMessages: number;
    totalMessages: number;
  } | null>(null);

  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewAttachment, setPreviewAttachment] = useState<AttachmentItem | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [commandPaletteShortcuts, setCommandPaletteShortcuts] = useState(false);
  const [requestedTab, setRequestedTab] = useState<{ tab: ReadingViewTab; seq: number } | null>(
    null,
  );
  const [searchFocusSeq, setSearchFocusSeq] = useState(0);

  const [isLoadingFiles, setIsLoadingFiles] = useState(false);
  const [isFolderLoading, setIsFolderLoading] = useState(false);
  const [scanProgress, setScanProgress] = useState<ListScanProgress | null>(null);
  const [isMessageLoading, setIsMessageLoading] = useState(false);
  const [isExportingZip, setIsExportingZip] = useState(false);
  const [isExportingBatch, setIsExportingBatch] = useState(false);
  const [batchPrintDetails, setBatchPrintDetails] = useState<MessageDetail[] | null>(null);
  const [progressText, setProgressText] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);

  selectedMessageIdRef.current = selectedMessageId;

  const isSearchActive = useMemo(() => hasActiveSearchCriteria(filter), [filter]);
  const parsedQuery = useMemo(() => parseSearchQuery(filter.query), [filter.query]);

  const threads = useMemo(
    () => (threadMode ? groupMessagesIntoThreads(messages, sortOrder) : []),
    [threadMode, messages, sortOrder],
  );

  const activeThreadMessages = useMemo(() => {
    if (!threadMode || !selectedMessageId) return undefined;
    const match = threads.find((t) => t.messages.some((m) => m.id === selectedMessageId));
    return match && match.messages.length > 1 ? match.messages : undefined;
  }, [threadMode, threads, selectedMessageId]);

  const recordSendersFromBatch = useCallback((batch: readonly MessageSummary[]) => {
    const map = senderMapRef.current;
    let mutated = false;
    for (const msg of batch) {
      const addr = (msg.senderAddress || '').trim().toLowerCase();
      const name = (msg.senderName || '').trim();
      const key = addr || name.toLowerCase();
      if (!key || key === 'unknown sender') continue;
      const existing = map.get(key);
      if (existing) {
        existing.count += 1;
        if (!existing.name && name) existing.name = name;
        mutated = true;
      } else if (map.size < MAX_TRACKED_SENDERS) {
        map.set(key, { name, address: addr, count: 1 });
        mutated = true;
      }
    }
    if (mutated) {
      setSenderSuggestions(
        Array.from(map.values())
          .toSorted((a, b) => b.count - a.count)
          .slice(0, 60),
      );
    }
  }, []);

  const rememberRecentQuery = useCallback((rawQuery: string) => {
    const clean = rawQuery.trim();
    if (clean.length < 2) return;
    setRecentQueries((prev) => {
      const deduped = prev.filter((q) => q.toLowerCase() !== clean.toLowerCase());
      return [clean, ...deduped].slice(0, MAX_RECENT_QUERIES);
    });
  }, []);

  const revokeAllActiveObjectUrls = useCallback(() => {
    for (const url of activeObjectUrlsRef.current) {
      URL.revokeObjectURL(url);
    }
    activeObjectUrlsRef.current.clear();
  }, []);

  const cancelActiveStream = useCallback(() => {
    if (searchDebounceRef.current) {
      clearTimeout(searchDebounceRef.current);
      searchDebounceRef.current = null;
    }
    if (activeStreamRef.current) {
      activeStreamRef.current.cancel();
      activeStreamRef.current = null;
    }
    setScanProgress(null);
    setIsFolderLoading(false);
  }, []);

  const cancelAttachmentScan = useCallback(() => {
    if (attachmentStreamRef.current) {
      attachmentStreamRef.current.cancel();
      attachmentStreamRef.current = null;
    }
    setIsScanningAttachments(false);
    setAttachmentScanProgress(null);
  }, []);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onSystemChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', onSystemChange);

    const onStorage = (e: StorageEvent) => {
      if (e.key === 'color-scheme') {
        setColorScheme(getStoredColorScheme());
      }
    };
    window.addEventListener('storage', onStorage);

    const onUnload = () => {
      revokeAllActiveObjectUrls();
      workerRef.current?.dispose();
    };
    window.addEventListener('beforeunload', onUnload);

    return () => {
      mq.removeEventListener('change', onSystemChange);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, [revokeAllActiveObjectUrls]);

  // Desktop PWA File Handling API: open .pst/.ost/.msg/.eml/.mbox passed via OS "Open With"
  useEffect(() => {
    if (!window.launchQueue) return;
    window.launchQueue.setConsumer((launchParams) => {
      const handles = launchParams.files;
      if (!handles || handles.length === 0) return;
      void Promise.all(handles.map((h) => h.getFile())).then((files) => {
        if (files.length > 0) {
          void handleFilesSelectedRef.current(files);
        }
      });
    });
  }, []);

  const handleColorSchemeChange = useCallback((pref: ColorSchemePreference) => {
    setColorScheme(pref);
    applyColorSchemePreference(pref);
  }, []);

  const registerObjectUrls = useCallback((urls: string[]) => {
    for (const url of urls) {
      activeObjectUrlsRef.current.add(url);
    }
  }, []);

  const revokeObjectUrls = useCallback((urls: string[]) => {
    for (const url of urls) {
      URL.revokeObjectURL(url);
      activeObjectUrlsRef.current.delete(url);
    }
  }, []);

  const handleProgress = useCallback((ev: WorkerProgressEvent) => {
    if (ev.total > 0) {
      const pct = Math.min(100, Math.round((ev.current / ev.total) * 100));
      setProgressText(`${ev.label} (${pct}%)`);
    } else {
      setProgressText(ev.label);
    }
  }, []);

  const handleSelectMessage = useCallback(
    async (messageId: string) => {
      const client = workerRef.current;
      if (!client) return;

      revokeAllActiveObjectUrls();

      setSelectedMessageId(messageId);
      setIsMessageLoading(true);
      try {
        const detail = await client.getMessageDetail(messageId);
        if (selectedMessageIdRef.current === messageId) {
          setActiveDetail(detail);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setWarnings((prev) => [...prev, msg]);
      } finally {
        if (selectedMessageIdRef.current === messageId) {
          setIsMessageLoading(false);
        }
      }
    },
    [revokeAllActiveObjectUrls],
  );

  const handleUserSelectMessage = useCallback(
    (messageId: string) => {
      userSelectedDuringStreamRef.current = true;
      void handleSelectMessage(messageId);
    },
    [handleSelectMessage],
  );

  const handleLoadThreadMessage = useCallback(async (messageId: string) => {
    const client = workerRef.current;
    if (!client) return null;
    try {
      return await client.getMessageDetail(messageId);
    } catch {
      return null;
    }
  }, []);

  const startAttachmentScan = useCallback(
    (scope: SearchScope, folderId: string) => {
      const client = workerRef.current;
      if (!client) return;

      cancelAttachmentScan();
      setIndexedAttachments([]);
      setIsScanningAttachments(true);
      setAttachmentScanProgress({
        scannedFolders: 0,
        totalFolders: scope === 'folder' ? 1 : 0,
        scannedMessages: 0,
        totalMessages: 0,
      });

      const accumulated: IndexedAttachmentItem[] = [];
      const handle = client.streamScanAttachments(scope, folderId, (update) => {
        if (attachmentStreamRef.current?.requestId !== handle.requestId) return;

        if (update.batch.length > 0) {
          accumulated.push(...update.batch);
          setIndexedAttachments([...accumulated]);
        }

        if (update.done) {
          setIsScanningAttachments(false);
          setAttachmentScanProgress(null);
          attachmentStreamRef.current = null;
        } else {
          setAttachmentScanProgress({
            scannedFolders: update.scannedFolders,
            totalFolders: update.totalFolders,
            scannedMessages: update.scannedMessages,
            totalMessages: update.totalMessages,
          });
        }
      });

      attachmentStreamRef.current = handle;
      handle.promise.catch((err) => {
        if (attachmentStreamRef.current?.requestId === handle.requestId) {
          const msg = err instanceof Error ? err.message : String(err);
          setWarnings((prev) => [...prev, msg]);
          setIsScanningAttachments(false);
          setAttachmentScanProgress(null);
        }
      });
    },
    [cancelAttachmentScan],
  );

  const streamFolder = useCallback(
    (folderId: string) => {
      const client = workerRef.current;
      if (!client) return;

      cancelActiveStream();
      revokeAllActiveObjectUrls();
      userSelectedDuringStreamRef.current = false;
      userPinnedSortRef.current = false;
      if (sortOrderRef.current === 'relevance') {
        sortOrderRef.current = 'desc';
        setSortOrder('desc');
      }
      setSortAnnouncement('');
      setCheckedIds(new Set());
      lastCheckedIdRef.current = null;

      setSelectedFolderId(folderId);
      setFilter({ ...DEFAULT_FILTER, folderId });
      setMessages([]);
      setActiveDetail(null);
      setSelectedMessageId(null);
      setIsFolderLoading(true);
      setScanProgress({
        mode: 'folder',
        scannedFolders: 0,
        totalFolders: 1,
        scannedMessages: 0,
        totalMessages: 0,
      });

      if (workspaceMode === 'attachments' && attachmentScope === 'folder') {
        startAttachmentScan('folder', folderId);
      }

      let firstBatchHandled = false;
      let accumulated: MessageSummary[] = [];
      let batchesSinceSort = 0;

      const handle = client.streamFolderMessages(folderId, (update) => {
        if (activeStreamRef.current?.requestId !== handle.requestId) return;

        if (update.batch.length > 0) {
          recordSendersFromBatch(update.batch);
          accumulated.push(...update.batch);
          batchesSinceSort += 1;

          const effectiveOrder = sortOrderRef.current === 'relevance' ? 'desc' : sortOrderRef.current;
          if (accumulated.length <= 15000 || batchesSinceSort >= 4 || update.done) {
            accumulated = sortMessages(accumulated, effectiveOrder);
            batchesSinceSort = 0;
            setMessages(accumulated);
          } else {
            setMessages([...accumulated]);
          }

          if (!firstBatchHandled && accumulated.length > 0) {
            firstBatchHandled = true;
            void handleSelectMessage(accumulated[0].id);
          }
        }

        if (update.done) {
          if (batchesSinceSort > 0) {
            const effectiveOrder =
              sortOrderRef.current === 'relevance' ? 'desc' : sortOrderRef.current;
            accumulated = sortMessages(accumulated, effectiveOrder);
            batchesSinceSort = 0;
            setMessages(accumulated);
          }
          if (
            !userSelectedDuringStreamRef.current &&
            accumulated.length > 0 &&
            accumulated[0].id !== selectedMessageIdRef.current
          ) {
            void handleSelectMessage(accumulated[0].id);
          }
          setIsFolderLoading(false);
          setScanProgress(null);
          activeStreamRef.current = null;
        } else {
          setScanProgress({
            mode: 'folder',
            scannedFolders: 0,
            totalFolders: 1,
            scannedMessages: update.loadedCount,
            totalMessages: update.totalCount,
          });
        }
      });

      activeStreamRef.current = handle;
      handle.promise.catch((err) => {
        if (activeStreamRef.current?.requestId === handle.requestId) {
          const msg = err instanceof Error ? err.message : String(err);
          setWarnings((prev) => [...prev, msg]);
          setIsFolderLoading(false);
          setScanProgress(null);
        }
      });
    },
    [
      attachmentScope,
      cancelActiveStream,
      handleSelectMessage,
      recordSendersFromBatch,
      revokeAllActiveObjectUrls,
      startAttachmentScan,
      workspaceMode,
    ],
  );

  const handleFilesSelected = async (files: File[]) => {
    const client = workerRef.current;
    if (!client || files.length === 0) return;
    setIsLoadingFiles(true);
    setWarnings([]);

    try {
      const res = await client.loadFiles(files, handleProgress);
      setArchives(res.archives);
      setFolders(res.folders);
      if (res.warnings.length > 0) {
        setWarnings(res.warnings);
      }
      const targetFolder = selectedFolderId || res.defaultFolderId;
      if (targetFolder) {
        streamFolder(targetFolder);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setWarnings([msg]);
    } finally {
      setIsLoadingFiles(false);
      setProgressText(null);
    }
  };

  handleFilesSelectedRef.current = handleFilesSelected;

  const handleLoadSample = () => {
    const sampleFile = createSampleMboxFile();
    void handleFilesSelected([sampleFile]);
  };

  const runSearchStream = useCallback(
    (nextFilter: SearchFilter) => {
      const client = workerRef.current;
      if (!client) return;

      if (!hasActiveSearchCriteria(nextFilter)) {
        userPinnedSortRef.current = false;
        if (sortOrderRef.current === 'relevance') {
          sortOrderRef.current = 'desc';
          setSortOrder('desc');
        }
        if (nextFilter.folderId) {
          streamFolder(nextFilter.folderId);
        }
        return;
      }

      const parsed = parseSearchQuery(nextFilter.query);
      if (parsed.hasTextTerms && !userPinnedSortRef.current && sortOrderRef.current !== 'relevance') {
        sortOrderRef.current = 'relevance';
        setSortOrder('relevance');
      } else if (!parsed.hasTextTerms && sortOrderRef.current === 'relevance') {
        sortOrderRef.current = 'desc';
        setSortOrder('desc');
      }

      cancelActiveStream();
      setMessages([]);
      setSortAnnouncement('');
      setIsFolderLoading(true);
      setScanProgress({
        mode: 'search',
        scannedFolders: 0,
        totalFolders: 0,
        scannedMessages: 0,
        totalMessages: 0,
      });

      const needsStars = Boolean(nextFilter.starredOnly) || parsed.isStarred !== undefined;
      const workerFilter: SearchFilter = needsStars
        ? { ...nextFilter, starredIds: Array.from(starredIdsRef.current) }
        : nextFilter;

      let accumulated: MessageSummary[] = [];
      let batchesSinceSort = 0;

      const handle = client.streamSearchMessages(workerFilter, (update) => {
        if (activeStreamRef.current?.requestId !== handle.requestId) return;

        if (update.batch.length > 0) {
          recordSendersFromBatch(update.batch);
          accumulated.push(...update.batch);
          batchesSinceSort += 1;

          if (accumulated.length <= 15000 || batchesSinceSort >= 4 || update.done) {
            accumulated = sortMessages(accumulated, sortOrderRef.current);
            batchesSinceSort = 0;
            setMessages(accumulated);
          } else {
            setMessages([...accumulated]);
          }
        }

        if (update.done) {
          if (batchesSinceSort > 0) {
            accumulated = sortMessages(accumulated, sortOrderRef.current);
            batchesSinceSort = 0;
            setMessages(accumulated);
          }
          if (accumulated.length > 0 && nextFilter.query.trim()) {
            rememberRecentQuery(nextFilter.query);
          }
          setIsFolderLoading(false);
          setScanProgress(null);
          activeStreamRef.current = null;
        } else {
          setScanProgress({
            mode: 'search',
            scannedFolders: update.scannedFolders,
            totalFolders: update.totalFolders,
            scannedMessages: update.scannedMessages,
            totalMessages: update.totalMessages,
          });
        }
      });

      activeStreamRef.current = handle;
      handle.promise.catch((err) => {
        if (activeStreamRef.current?.requestId === handle.requestId) {
          const msg = err instanceof Error ? err.message : String(err);
          setWarnings((prev) => [...prev, msg]);
          setIsFolderLoading(false);
          setScanProgress(null);
        }
      });
    },
    [cancelActiveStream, recordSendersFromBatch, rememberRecentQuery, streamFolder],
  );

  const handleFilterChange = useCallback(
    (partial: Partial<SearchFilter>) => {
      if (!selectedFolderId && partial.scope !== 'archive') return;

      const next: SearchFilter = {
        ...filter,
        ...partial,
        folderId: selectedFolderId || filter.folderId,
      };
      setFilter(next);

      if (searchDebounceRef.current) {
        clearTimeout(searchDebounceRef.current);
      }

      // Changing scope while not actively searching only updates the default ready scope
      if (!hasActiveSearchCriteria(next) && !hasActiveSearchCriteria(filter)) {
        return;
      }

      const delay = next.searchBodies ? 320 : 160;
      searchDebounceRef.current = setTimeout(() => {
        runSearchStream(next);
      }, delay);
    },
    [filter, runSearchStream, selectedFolderId],
  );

  const handleCommitQuery = useCallback(
    (rawQuery: string) => {
      const next: SearchFilter = {
        ...filter,
        query: rawQuery,
        folderId: selectedFolderId || filter.folderId,
      };
      setFilter(next);
      if (rawQuery.trim()) rememberRecentQuery(rawQuery);
      if (searchDebounceRef.current) {
        clearTimeout(searchDebounceRef.current);
        searchDebounceRef.current = null;
      }
      runSearchStream(next);
    },
    [filter, rememberRecentQuery, runSearchStream, selectedFolderId],
  );

  const handleResetSearch = useCallback(() => {
    const next: SearchFilter = {
      ...DEFAULT_FILTER,
      folderId: selectedFolderId || filter.folderId,
    };
    setFilter(next);
    userPinnedSortRef.current = false;
    if (sortOrderRef.current === 'relevance') {
      sortOrderRef.current = 'desc';
      setSortOrder('desc');
    }
    if (searchDebounceRef.current) {
      clearTimeout(searchDebounceRef.current);
      searchDebounceRef.current = null;
    }
    if (next.folderId) {
      streamFolder(next.folderId);
    }
  }, [filter.folderId, selectedFolderId, streamFolder]);

  const handleSortOrderChange = useCallback((nextOrder: MessageSortOrder) => {
    userPinnedSortRef.current = true;
    sortOrderRef.current = nextOrder;
    setSortOrder(nextOrder);
    setMessages((prev) => {
      const sorted = sortMessages(prev, nextOrder);
      const label =
        nextOrder === 'relevance'
          ? 'best relevance'
          : nextOrder === 'desc'
            ? 'newest first'
            : 'oldest first';
      setSortAnnouncement(`Sorted by ${label}, ${sorted.length.toLocaleString()} messages`);
      return sorted;
    });
  }, []);

  const handleToggleStar = useCallback((messageId: string) => {
    setStarredIds((prev) => {
      const next = new Set(prev);
      if (next.has(messageId)) next.delete(messageId);
      else next.add(messageId);
      return next;
    });
  }, []);

  const displayedRowIds = useMemo(
    () => (threadMode ? threads.map((t) => t.latestMessage.id) : messages.map((m) => m.id)),
    [threadMode, threads, messages],
  );

  const handleToggleCheck = useCallback(
    (messageId: string, shiftKey: boolean) => {
      setCheckedIds((prev) => {
        const next = new Set(prev);
        if (shiftKey && lastCheckedIdRef.current) {
          const idxA = displayedRowIds.indexOf(lastCheckedIdRef.current);
          const idxB = displayedRowIds.indexOf(messageId);
          if (idxA !== -1 && idxB !== -1) {
            const [lo, hi] = idxA <= idxB ? [idxA, idxB] : [idxB, idxA];
            for (let i = lo; i <= hi; i += 1) {
              next.add(displayedRowIds[i]);
            }
            lastCheckedIdRef.current = messageId;
            return next;
          }
        }
        if (next.has(messageId)) next.delete(messageId);
        else next.add(messageId);
        lastCheckedIdRef.current = messageId;
        return next;
      });
    },
    [displayedRowIds],
  );

  const handleSelectAllChecked = useCallback((ids: string[]) => {
    setCheckedIds(new Set(ids));
  }, []);

  const handleClearChecked = useCallback(() => {
    setCheckedIds(new Set());
    lastCheckedIdRef.current = null;
  }, []);

  const handleWorkspaceModeChange = useCallback(
    (mode: 'messages' | 'attachments') => {
      setWorkspaceMode(mode);
      if (mode === 'attachments') {
        startAttachmentScan(attachmentScope, selectedFolderId || '');
      } else {
        cancelAttachmentScan();
      }
    },
    [attachmentScope, cancelAttachmentScan, selectedFolderId, startAttachmentScan],
  );

  const handleAttachmentScopeChange = useCallback(
    (scope: SearchScope) => {
      setAttachmentScope(scope);
      if (workspaceMode === 'attachments') {
        startAttachmentScan(scope, selectedFolderId || '');
      }
    },
    [selectedFolderId, startAttachmentScan, workspaceMode],
  );

  const handlePreviewAttachmentItem = useCallback((att: AttachmentItem) => {
    setPreviewError(null);
    setPreviewLoading(false);
    setPreviewAttachment(att);
    setPreviewOpen(true);
  }, []);

  const handlePreviewIndexedAttachment = useCallback(async (item: IndexedAttachmentItem) => {
    const client = workerRef.current;
    if (!client) return;
    setPreviewOpen(true);
    setPreviewAttachment(null);
    setPreviewError(null);
    setPreviewLoading(true);
    try {
      const att = await client.getAttachmentData(item.messageId, item.attachmentIndex);
      setPreviewAttachment(att);
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : 'Unable to load attachment.');
    } finally {
      setPreviewLoading(false);
    }
  }, []);

  const handleDownloadIndexedAttachment = useCallback(async (item: IndexedAttachmentItem) => {
    const client = workerRef.current;
    if (!client) return;
    try {
      const att = await client.getAttachmentData(item.messageId, item.attachmentIndex);
      triggerBlobDownload(att.data, att.mimeType, att.filename);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setWarnings((prev) => [...prev, msg]);
    }
  }, []);

  const handleOpenAttachmentSourceMessage = useCallback(
    (item: IndexedAttachmentItem) => {
      cancelAttachmentScan();
      setWorkspaceMode('messages');
      userSelectedDuringStreamRef.current = true;
      void handleSelectMessage(item.messageId);
    },
    [cancelAttachmentScan, handleSelectMessage],
  );

  const handleDownloadSelectedAttachmentsZip = useCallback(
    async (items: IndexedAttachmentItem[]) => {
      const client = workerRef.current;
      if (!client || items.length === 0) return;
      const zip = new JSZip();
      const usedNames = new Map<string, number>();

      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        setProgressText(`Bundling attachments (${i + 1}/${items.length})…`);
        try {
          const att = await client.getAttachmentData(item.messageId, item.attachmentIndex);
          const count = usedNames.get(att.filename) ?? 0;
          usedNames.set(att.filename, count + 1);
          const name = count === 0 ? att.filename : `${count + 1}-${att.filename}`;
          zip.file(name, att.data);
        } catch {
          // Skip unreadable attachment
        }
      }

      try {
        const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
        triggerBlobDownload(
          bytes,
          'application/zip',
          sanitizeExportFilename(`postbox-attachments-${Date.now()}`, '.zip'),
        );
      } finally {
        setProgressText(null);
      }
    },
    [],
  );

  const handleParseEmbeddedFile = useCallback(async (filename: string, bytes: Uint8Array) => {
    const client = workerRef.current;
    if (!client) throw new Error('Worker unavailable');
    return await client.parseEmbeddedFile(filename, bytes);
  }, []);

  const handleImportEmbeddedFile = useCallback((filename: string, bytes: Uint8Array) => {
    const file = new File([toBlobPart(bytes)], filename, { type: 'application/octet-stream' });
    void handleFilesSelectedRef.current([file]);
  }, []);

  const handleExportEml = useCallback(async (messageId: string) => {
    const client = workerRef.current;
    if (!client) return;
    try {
      const { filename, bytes } = await client.exportEml(messageId);
      triggerBlobDownload(bytes, 'message/rfc822', filename);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setWarnings((prev) => [...prev, msg]);
    }
  }, []);

  const handleExportFolderZip = useCallback(async () => {
    const client = workerRef.current;
    if (!client || !selectedFolderId) return;
    setIsExportingZip(true);
    try {
      const { filename, bytes } = await client.exportFolderZip(selectedFolderId, handleProgress);
      triggerBlobDownload(bytes, 'application/zip', filename);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setWarnings((prev) => [...prev, msg]);
    } finally {
      setIsExportingZip(false);
      setProgressText(null);
    }
  }, [handleProgress, selectedFolderId]);

  const handleExportSelectedZip = useCallback(async () => {
    const client = workerRef.current;
    const ids = Array.from(checkedIds);
    if (!client || ids.length === 0) return;
    setIsExportingBatch(true);
    try {
      const { filename, bytes } = await client.exportSelectedZip(ids, true, handleProgress);
      triggerBlobDownload(bytes, 'application/zip', filename);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setWarnings((prev) => [...prev, msg]);
    } finally {
      setIsExportingBatch(false);
      setProgressText(null);
    }
  }, [checkedIds, handleProgress]);

  const handleExportAudit = useCallback(
    async (format: 'csv' | 'json') => {
      const client = workerRef.current;
      const ids = Array.from(checkedIds);
      if (!client || ids.length === 0) return;
      setIsExportingBatch(true);
      try {
        const { filename, mimeType, bytes } = await client.exportAuditReport(
          ids,
          format,
          handleProgress,
        );
        triggerBlobDownload(bytes, mimeType, filename);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setWarnings((prev) => [...prev, msg]);
      } finally {
        setIsExportingBatch(false);
        setProgressText(null);
      }
    },
    [checkedIds, handleProgress],
  );

  const handlePrintSelected = useCallback(async () => {
    const client = workerRef.current;
    const ids = Array.from(checkedIds);
    if (!client || ids.length === 0) return;
    setIsExportingBatch(true);
    const details: MessageDetail[] = [];
    try {
      for (let i = 0; i < ids.length; i += 1) {
        setProgressText(`Preparing messages for PDF (${i + 1}/${ids.length})…`);
        try {
          const detail = await client.getMessageDetail(ids[i]);
          details.push(detail);
        } catch {
          // Skip unavailable item
        }
      }
      if (details.length > 0) {
        setBatchPrintDetails(details);
        const onAfterPrint = () => {
          setBatchPrintDetails(null);
          window.removeEventListener('afterprint', onAfterPrint);
        };
        window.addEventListener('afterprint', onAfterPrint);
        requestAnimationFrame(() => {
          setTimeout(() => {
            window.print();
          }, 80);
        });
      }
    } finally {
      setIsExportingBatch(false);
      setProgressText(null);
    }
  }, [checkedIds]);

  const handleClearSession = useCallback(async () => {
    cancelActiveStream();
    cancelAttachmentScan();
    revokeAllActiveObjectUrls();

    await workerRef.current?.resetSession();
    senderMapRef.current.clear();
    userPinnedSortRef.current = false;
    setArchives([]);
    setFolders([]);
    setSelectedFolderId(null);
    setMessages([]);
    setSelectedMessageId(null);
    setActiveDetail(null);
    setFilter(DEFAULT_FILTER);
    setSortOrder('desc');
    setStarredIds(new Set());
    setCheckedIds(new Set());
    setSenderSuggestions([]);
    setRecentQueries([]);
    lastCheckedIdRef.current = null;
    setThreadMode(false);
    setWorkspaceMode('messages');
    setIndexedAttachments([]);
    setPreviewOpen(false);
    setPreviewAttachment(null);
    setCommandPaletteOpen(false);
    setBatchPrintDetails(null);
    setSortAnnouncement('');
    setWarnings([]);
    setProgressText(null);
  }, [cancelActiveStream, cancelAttachmentScan, revokeAllActiveObjectUrls]);

  const handleTriggerInstall = useCallback(() => {
    void promptNativeInstall();
  }, [promptNativeInstall]);

  const selectedFolderName = useMemo(
    () => findFolderName(folders, selectedFolderId),
    [folders, selectedFolderId],
  );

  const allFlatFolders = useMemo(() => flattenFolders(folders), [folders]);

  // Global keyboard shortcuts (Cmd/Ctrl+K, /, ?, t, a, s, x, e, 1-4, g->i)
  useEffect(() => {
    if (archives.length === 0) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteShortcuts(false);
        setCommandPaletteOpen((v) => !v);
        return;
      }

      if (document.querySelector('dialog[open]')) return;

      const target = e.target as HTMLElement | null;
      const isTextInput =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable;
      if (isTextInput || e.metaKey || e.ctrlKey || e.altKey) return;

      const key = e.key;
      const now = Date.now();

      if (key === 'i' && now - lastKeyGRef.current < 900) {
        lastKeyGRef.current = 0;
        e.preventDefault();
        const inbox = allFlatFolders.find((f) => f.kind === 'inbox');
        if (inbox) {
          setWorkspaceMode('messages');
          streamFolder(inbox.id);
        }
        return;
      }

      if (key === 'g') {
        lastKeyGRef.current = now;
        return;
      }
      lastKeyGRef.current = 0;

      if (key === '/') {
        e.preventDefault();
        if (workspaceMode !== 'messages') setWorkspaceMode('messages');
        setSearchFocusSeq((n) => n + 1);
      } else if (key === '?') {
        e.preventDefault();
        setCommandPaletteShortcuts(true);
        setCommandPaletteOpen(true);
      } else if (key === 't') {
        e.preventDefault();
        setThreadMode((v) => !v);
      } else if (key === 'a') {
        e.preventDefault();
        handleWorkspaceModeChange(workspaceMode === 'attachments' ? 'messages' : 'attachments');
      } else if (key === 's' && selectedMessageId) {
        e.preventDefault();
        handleToggleStar(selectedMessageId);
      } else if (key === 'x' && selectedMessageId) {
        e.preventDefault();
        handleToggleCheck(selectedMessageId, false);
      } else if (key === 'e' && selectedMessageId) {
        e.preventDefault();
        void handleExportEml(selectedMessageId);
      } else if (key === '1' || key === '2' || key === '3' || key === '4') {
        e.preventDefault();
        const tabMap: Record<string, ReadingViewTab> = {
          '1': 'html',
          '2': 'text',
          '3': 'security',
          '4': 'raw',
        };
        setRequestedTab((prev) => ({ tab: tabMap[key], seq: (prev?.seq ?? 0) + 1 }));
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    allFlatFolders,
    archives.length,
    handleExportEml,
    handleToggleCheck,
    handleToggleStar,
    handleWorkspaceModeChange,
    selectedMessageId,
    streamFolder,
    workspaceMode,
  ]);

  const commandPaletteItems = useMemo<CommandPaletteItem[]>(() => {
    const items: CommandPaletteItem[] = [
      {
        id: 'act-threads',
        group: 'Actions',
        label: threadMode ? 'Disable conversation threads' : 'Enable conversation threads',
        hint: 'Group replies by RFC Message-ID & subject',
        shortcut: 't',
        keywords: 'conversation thread group',
        onSelect: () => setThreadMode((v) => !v),
      },
      {
        id: 'act-attachments',
        group: 'Actions',
        label: workspaceMode === 'attachments' ? 'Return to message list' : 'Open Attachment Browser',
        hint: 'Browse, filter and preview all files across folders',
        shortcut: 'a',
        keywords: 'attachments files pdf browser',
        onSelect: () =>
          handleWorkspaceModeChange(workspaceMode === 'attachments' ? 'messages' : 'attachments'),
      },
      {
        id: 'act-body-search',
        group: 'Actions',
        label: filter.searchBodies ? 'Disable full-body search' : 'Enable streaming full-body search',
        hint: 'Search inside message bodies without keeping them in RAM',
        keywords: 'body fulltext search',
        onSelect: () => {
          setWorkspaceMode('messages');
          handleFilterChange({ searchBodies: !filter.searchBodies });
        },
      },
      {
        id: 'act-sort',
        group: 'Actions',
        label:
          sortOrder === 'desc'
            ? 'Sort oldest first'
            : sortOrder === 'asc'
              ? 'Sort newest first'
              : 'Sort newest first (exit relevance)',
        keywords: 'sort chronological date order relevance',
        onSelect: () => handleSortOrderChange(sortOrder === 'desc' ? 'asc' : 'desc'),
      },
      {
        id: 'act-security-tab',
        group: 'Actions',
        label: 'Inspect Security & Phishing analysis',
        hint: 'SPF/DKIM/DMARC, SMTP hops & extracted links',
        shortcut: '3',
        keywords: 'security phishing spf dkim dmarc headers',
        onSelect: () =>
          setRequestedTab((prev) => ({ tab: 'security', seq: (prev?.seq ?? 0) + 1 })),
      },
      {
        id: 'act-export-eml',
        group: 'Actions',
        label: 'Export current message (.eml)',
        shortcut: 'e',
        keywords: 'download eml export',
        onSelect: () => {
          if (selectedMessageId) void handleExportEml(selectedMessageId);
        },
      },
      {
        id: 'act-export-folder',
        group: 'Actions',
        label: `Export folder "${selectedFolderName}" (.zip)`,
        keywords: 'zip archive export folder',
        onSelect: () => void handleExportFolderZip(),
      },
      ...(checkedIds.size > 0
        ? [
            {
              id: 'act-audit-csv',
              group: 'Actions' as const,
              label: `Export ${checkedIds.size} selected as Audit CSV (SHA-256)`,
              keywords: 'audit csv ediscovery sha256',
              onSelect: () => void handleExportAudit('csv'),
            },
            {
              id: 'act-audit-json',
              group: 'Actions' as const,
              label: `Export ${checkedIds.size} selected as Audit JSON (SHA-256)`,
              keywords: 'audit json ediscovery sha256',
              onSelect: () => void handleExportAudit('json'),
            },
          ]
        : []),
      {
        id: 'act-theme',
        group: 'Actions',
        label: `Cycle color theme (current: ${colorScheme})`,
        keywords: 'dark light system theme appearance',
        onSelect: () => {
          const next: ColorSchemePreference =
            colorScheme === 'system' ? 'light' : colorScheme === 'light' ? 'dark' : 'system';
          handleColorSchemeChange(next);
        },
      },
      {
        id: 'act-clear',
        group: 'Actions',
        label: 'Unload files & purge memory',
        hint: 'Terminates worker and releases all Blob URLs',
        keywords: 'clear reset unload close',
        onSelect: () => void handleClearSession(),
      },
      // Quick filters
      {
        id: 'flt-att',
        group: 'Quick Filters',
        label: 'Filter: Has attachments',
        hint: 'has:attachment',
        keywords: 'attachment file',
        onSelect: () => {
          setWorkspaceMode('messages');
          handleFilterChange({ hasAttachmentsOnly: true, scope: 'archive' });
        },
      },
      {
        id: 'flt-pdf',
        group: 'Quick Filters',
        label: 'Filter: PDF attachments (all folders)',
        hint: 'ext:pdf',
        keywords: 'pdf document invoice',
        onSelect: () => {
          setWorkspaceMode('messages');
          handleFilterChange({ query: 'ext:pdf', scope: 'archive' });
        },
      },
      {
        id: 'flt-large',
        group: 'Quick Filters',
        label: 'Filter: Large emails (> 5 MB)',
        hint: 'larger:5mb',
        keywords: 'large big size mb',
        onSelect: () => {
          setWorkspaceMode('messages');
          handleFilterChange({ query: 'larger:5mb', scope: 'archive' });
        },
      },
      {
        id: 'flt-starred',
        group: 'Quick Filters',
        label: `Filter: Starred messages (${starredIds.size})`,
        hint: 'is:starred',
        keywords: 'starred bookmark favorite',
        onSelect: () => {
          setWorkspaceMode('messages');
          handleFilterChange({ starredOnly: true, scope: 'archive' });
        },
      },
      {
        id: 'flt-unread',
        group: 'Quick Filters',
        label: 'Filter: Unread messages',
        hint: 'is:unread',
        keywords: 'unread new',
        onSelect: () => {
          setWorkspaceMode('messages');
          handleFilterChange({ query: 'is:unread', scope: 'archive' });
        },
      },
      {
        id: 'flt-calendar',
        group: 'Quick Filters',
        label: 'Filter: Calendar events (all folders)',
        hint: 'type:calendar',
        keywords: 'calendar meeting appointment ics',
        onSelect: () => {
          setWorkspaceMode('messages');
          handleFilterChange({ query: 'type:calendar', scope: 'archive' });
        },
      },
      {
        id: 'flt-contacts',
        group: 'Quick Filters',
        label: 'Filter: Contacts (all folders)',
        hint: 'type:contact',
        keywords: 'contact vcard vcf address book',
        onSelect: () => {
          setWorkspaceMode('messages');
          handleFilterChange({ query: 'type:contact', scope: 'archive' });
        },
      },
      {
        id: 'flt-tasks',
        group: 'Quick Filters',
        label: 'Filter: Tasks (all folders)',
        hint: 'type:task',
        keywords: 'task todo',
        onSelect: () => {
          setWorkspaceMode('messages');
          handleFilterChange({ query: 'type:task', scope: 'archive' });
        },
      },
      {
        id: 'flt-reset',
        group: 'Quick Filters',
        label: 'Clear all active search filters',
        keywords: 'reset clear filter',
        onSelect: () => {
          setWorkspaceMode('messages');
          handleResetSearch();
        },
      },
      // Jump to folders
      ...allFlatFolders.map((f) => ({
        id: `fld-${f.id}`,
        group: 'Folders' as const,
        label: f.name,
        hint: `${f.path} · ${f.totalCount.toLocaleString()} items`,
        keywords: f.path,
        onSelect: () => {
          setWorkspaceMode('messages');
          streamFolder(f.id);
        },
      })),
    ];

    return items;
  }, [
    allFlatFolders,
    checkedIds.size,
    colorScheme,
    filter.searchBodies,
    handleClearSession,
    handleColorSchemeChange,
    handleExportAudit,
    handleExportEml,
    handleExportFolderZip,
    handleFilterChange,
    handleResetSearch,
    handleSortOrderChange,
    handleWorkspaceModeChange,
    selectedFolderName,
    selectedMessageId,
    sortOrder,
    starredIds.size,
    streamFolder,
    threadMode,
    workspaceMode,
  ]);

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <TopBar
        archives={archives}
        colorScheme={colorScheme}
        effectiveTheme={effectiveTheme}
        isStandalone={isStandalone}
        canPromptInstall={canPromptNatively}
        pwaPlatform={platform}
        onColorSchemeChange={handleColorSchemeChange}
        onAddFiles={handleFilesSelected}
        onClearSession={handleClearSession}
        onTriggerInstall={handleTriggerInstall}
        onOpenCommandPalette={() => {
          setCommandPaletteShortcuts(false);
          setCommandPaletteOpen(true);
        }}
      />

      {archives.length === 0 ? (
        <DropzoneScreen
          onFilesSelected={handleFilesSelected}
          onLoadSample={handleLoadSample}
          isLoading={isLoadingFiles}
          progressText={progressText}
          errorMessages={warnings}
        />
      ) : (
        <MailWorkspace
          folders={folders}
          selectedFolderId={selectedFolderId}
          selectedFolderName={selectedFolderName}
          messages={messages}
          threads={threads}
          threadMode={threadMode}
          activeThreadMessages={activeThreadMessages}
          isSearchActive={isSearchActive}
          hasTextTerms={parsedQuery.hasTextTerms}
          requiresBodySearch={parsedQuery.requiresBodySearch}
          highlightTerms={parsedQuery.highlightTerms}
          senderSuggestions={senderSuggestions}
          recentQueries={recentQueries}
          selectedMessageId={selectedMessageId}
          activeDetail={activeDetail}
          starredIds={starredIds}
          checkedIds={checkedIds}
          workspaceMode={workspaceMode}
          attachmentScope={attachmentScope}
          indexedAttachments={indexedAttachments}
          isScanningAttachments={isScanningAttachments}
          attachmentScanProgress={attachmentScanProgress}
          filter={filter}
          sortOrder={sortOrder}
          sortAnnouncement={sortAnnouncement}
          theme={effectiveTheme}
          isFolderLoading={isFolderLoading}
          scanProgress={scanProgress}
          isMessageLoading={isMessageLoading}
          isExportingZip={isExportingZip}
          isExportingBatch={isExportingBatch}
          hideReadingPaneOnPrint={Boolean(batchPrintDetails)}
          requestedTab={requestedTab}
          searchFocusSeq={searchFocusSeq}
          progressText={progressText}
          warnings={warnings}
          onDismissWarnings={() => setWarnings([])}
          onSelectFolder={streamFolder}
          onSelectMessage={handleUserSelectMessage}
          onLoadThreadMessage={handleLoadThreadMessage}
          onToggleStar={handleToggleStar}
          onToggleCheck={handleToggleCheck}
          onSelectAllChecked={handleSelectAllChecked}
          onClearChecked={handleClearChecked}
          onToggleThreadMode={() => setThreadMode((v) => !v)}
          onWorkspaceModeChange={handleWorkspaceModeChange}
          onAttachmentScopeChange={handleAttachmentScopeChange}
          onCancelAttachmentScan={cancelAttachmentScan}
          onRescanAttachments={() => startAttachmentScan(attachmentScope, selectedFolderId || '')}
          onPreviewAttachmentItem={handlePreviewAttachmentItem}
          onPreviewIndexedAttachment={handlePreviewIndexedAttachment}
          onDownloadIndexedAttachment={handleDownloadIndexedAttachment}
          onOpenAttachmentSourceMessage={handleOpenAttachmentSourceMessage}
          onDownloadSelectedAttachmentsZip={handleDownloadSelectedAttachmentsZip}
          onFilterChange={handleFilterChange}
          onCommitQuery={handleCommitQuery}
          onResetSearch={handleResetSearch}
          onSortOrderChange={handleSortOrderChange}
          onCancelScan={cancelActiveStream}
          onExportEml={handleExportEml}
          onExportFolderZip={handleExportFolderZip}
          onExportSelectedZip={handleExportSelectedZip}
          onExportAudit={handleExportAudit}
          onPrintSelected={handlePrintSelected}
          registerObjectUrls={registerObjectUrls}
          revokeObjectUrls={revokeObjectUrls}
        />
      )}

      {/* Inline Attachment Preview Modal */}
      <AttachmentPreviewDialog
        attachment={previewAttachment}
        open={previewOpen}
        isLoading={previewLoading}
        error={previewError}
        theme={effectiveTheme}
        onClose={() => {
          setPreviewOpen(false);
          setPreviewAttachment(null);
          setPreviewError(null);
        }}
        onParseEmbedded={handleParseEmbeddedFile}
        onImportEmbeddedFile={handleImportEmbeddedFile}
      />

      {/* Command Palette & Keyboard Shortcuts Modal */}
      <CommandPalette
        open={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        items={commandPaletteItems}
        initialShowShortcuts={commandPaletteShortcuts}
      />

      {/* Batch PDF Print View (visible only during window.print() when multiple messages selected) */}
      {batchPrintDetails && batchPrintDetails.length > 0 && (
        <div className="hidden print:block">
          {batchPrintDetails.map((detail) => (
            <article key={detail.id} className="print-batch-item text-black">
              <h1 className="text-base font-bold">{detail.subject || '(No Subject)'}</h1>
              <div className="mt-1 space-y-0.5 text-xs">
                <div>
                  <strong>Date:</strong> {formatFullDate(detail.date)}
                </div>
                <div>
                  <strong>From:</strong> {formatEmailAddress(detail.from)}
                </div>
                {detail.to.length > 0 && (
                  <div>
                    <strong>To:</strong> {detail.to.map(formatEmailAddress).join(', ')}
                  </div>
                )}
                {detail.attachments.length > 0 && (
                  <div>
                    <strong>Attachments:</strong>{' '}
                    {detail.attachments.map((a) => a.filename).join(', ')}
                  </div>
                )}
              </div>
              <pre className="mt-3 whitespace-pre-wrap break-words font-sans text-xs leading-relaxed">
                {detail.textBody || '(Empty message body)'}
              </pre>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
