import JSZip from 'jszip';
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  Calendar,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  File,
  FileCode,
  FileImage,
  FileSpreadsheet,
  FileText,
  Globe,
  Link2,
  Loader2,
  Mail,
  MapPin,
  MessagesSquare,
  Paperclip,
  Phone,
  Printer,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Star,
  User,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AttachmentItem, MessageDetail, MessageSummary } from '../types/mail';
import { sanitizeExportFilename } from '../utils/emlSerializer';
import {
  formatBytes,
  formatEmailAddress,
  formatFullDate,
  formatShortDate,
  triggerBlobDownload,
} from '../utils/formatters';
import { analyzeMessageSecurity, type AuthVerdict } from '../utils/headerForensics';
import {
  applyDomSearchHighlights,
  type SearchHighlightController,
} from '../utils/highlightText';
import { serializeCalendarToIcs, serializeContactToVcf } from '../utils/icsVcfSerializer';
import { sanitizeEmailHtml } from '../utils/sanitizeEmailHtml';
import { isAttachmentPreviewable } from './AttachmentPreviewDialog';

export type ReadingViewTab = 'html' | 'text' | 'security' | 'raw';

interface ReadingPaneProps {
  message: MessageDetail | null;
  folderName: string;
  isLoading: boolean;
  theme: 'light' | 'dark';
  highlightTerms: string[];
  isStarred: boolean;
  onToggleStar: (messageId: string) => void;
  onExportEml: (messageId: string) => void;
  onPreviewAttachment: (att: AttachmentItem) => void;
  threadMessages?: MessageSummary[];
  onSelectMessage?: (messageId: string) => void;
  onLoadThreadMessage?: (messageId: string) => Promise<MessageDetail | null>;
  requestedTab?: { tab: ReadingViewTab; seq: number } | null;
  registerObjectUrls: (urls: string[]) => void;
  revokeObjectUrls: (urls: string[]) => void;
  onBackToMessages?: () => void;
  className?: string;
}

function getAttachmentIcon(att: AttachmentItem) {
  const mime = att.mimeType.toLowerCase();
  const name = att.filename.toLowerCase();
  if (mime.startsWith('image/')) return FileImage;
  if (mime.includes('zip') || name.endsWith('.zip') || name.endsWith('.gz')) return Archive;
  if (mime.includes('csv') || name.endsWith('.csv') || name.endsWith('.xlsx')) {
    return FileSpreadsheet;
  }
  if (mime.includes('json') || mime.includes('xml') || mime.includes('html')) return FileCode;
  if (mime.startsWith('text/') || mime.includes('pdf')) return FileText;
  return File;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDelay(seconds: number | null): string {
  if (seconds === null) return '—';
  if (seconds < 0) return `${seconds}s`;
  if (seconds < 60) return `+${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  if (mins < 60) return `+${mins}m ${rem}s`;
  const hrs = Math.floor(mins / 60);
  return `+${hrs}h ${mins % 60}m`;
}

function renderVerdictBadge(verdict: AuthVerdict) {
  switch (verdict) {
    case 'pass':
      return (
        <span className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-emerald-700 dark:text-emerald-400">
          <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
          Pass
        </span>
      );
    case 'fail':
      return (
        <span className="inline-flex items-center gap-1 rounded border border-rose-500/30 bg-rose-500/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-rose-700 dark:text-rose-400">
          <XCircle className="h-3 w-3" aria-hidden="true" />
          Fail
        </span>
      );
    case 'softfail':
      return (
        <span
          className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase"
          style={{
            borderColor: 'var(--pb-warn-border)',
            backgroundColor: 'var(--pb-warn-bg)',
            color: 'var(--pb-warn-text)',
          }}
        >
          <AlertTriangle className="h-3 w-3" aria-hidden="true" />
          Softfail
        </span>
      );
    case 'neutral':
      return (
        <span
          className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase"
          style={{ borderColor: 'var(--pb-border)', color: 'var(--pb-text-secondary)' }}
        >
          Neutral
        </span>
      );
    default:
      return (
        <span
          className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase"
          style={{ borderColor: 'var(--pb-border)', color: 'var(--pb-text-muted)' }}
        >
          None
        </span>
      );
  }
}

const TAB_ORDER: ReadingViewTab[] = ['html', 'text', 'security', 'raw'];

export function ReadingPane({
  message,
  folderName,
  isLoading,
  theme,
  highlightTerms,
  isStarred,
  onToggleStar,
  onExportEml,
  onPreviewAttachment,
  threadMessages,
  onSelectMessage,
  onLoadThreadMessage,
  requestedTab,
  registerObjectUrls,
  revokeObjectUrls,
  onBackToMessages,
  className = '',
}: ReadingPaneProps) {
  const [activeTab, setActiveTab] = useState<ReadingViewTab>('html');
  const [showRawHeaders, setShowRawHeaders] = useState(false);
  const [blockExternalImages, setBlockExternalImages] = useState(true);
  const [mapiFilter, setMapiFilter] = useState('');
  const [isZippingAtts, setIsZippingAtts] = useState(false);
  const [iframeHeight, setIframeHeight] = useState<number>(480);
  const [highlightCount, setHighlightCount] = useState(0);
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const [showThreadPanel, setShowThreadPanel] = useState(true);
  const [expandedThreadDetails, setExpandedThreadDetails] = useState<Record<string, MessageDetail>>({});
  const [loadingThreadIds, setLoadingThreadIds] = useState<Record<string, boolean>>({});

  const readingPaneRef = useRef<HTMLElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const plainTextRef = useRef<HTMLPreElement>(null);
  const tabButtonRefs = useRef<Partial<Record<ReadingViewTab, HTMLButtonElement | null>>>({});
  const highlightControllerRef = useRef<SearchHighlightController | null>(null);

  useEffect(() => {
    setActiveTab('html');
    setShowRawHeaders(false);
    setBlockExternalImages(true);
    setMapiFilter('');
    setIframeHeight(480);
    setHighlightCount(0);
    setActiveMatchIndex(0);
  }, [message?.id]);

  // Reset cached expanded thread previews only when the thread group changes
  const threadSignature = useMemo(
    () => (threadMessages ? threadMessages.map((m) => m.id).join('|') : ''),
    [threadMessages],
  );
  useEffect(() => {
    setExpandedThreadDetails({});
    setLoadingThreadIds({});
  }, [threadSignature]);

  useEffect(() => {
    if (requestedTab) {
      setActiveTab(requestedTab.tab);
    }
  }, [requestedTab]);

  const sanitized = useMemo(() => {
    if (!message) return null;
    const htmlInput =
      message.htmlBody ||
      `<pre style="white-space:pre-wrap;font-family:inherit;margin:0;">${escapeHtml(
        message.textBody || '(Empty message body)',
      )}</pre>`;
    return sanitizeEmailHtml(htmlInput, {
      attachments: message.attachments,
      blockExternalImages,
      theme,
    });
  }, [message, blockExternalImages, theme]);

  const security = useMemo(
    () => (message ? analyzeMessageSecurity(message) : null),
    [message],
  );

  useEffect(() => {
    if (!sanitized || sanitized.objectUrls.length === 0) return;
    registerObjectUrls(sanitized.objectUrls);
    return () => {
      revokeObjectUrls(sanitized.objectUrls);
    };
  }, [sanitized, registerObjectUrls, revokeObjectUrls]);

  const applyIframeHighlights = useCallback(() => {
    highlightControllerRef.current?.cleanup();
    highlightControllerRef.current = null;
    const iframe = iframeRef.current;
    if (!iframe || activeTab !== 'html') return;
    try {
      const doc = iframe.contentDocument;
      const win = iframe.contentWindow;
      if (!doc?.body || !win) return;
      const controller = applyDomSearchHighlights(doc.body, doc, win, highlightTerms);
      highlightControllerRef.current = controller;
      setHighlightCount(controller.count);
      setActiveMatchIndex(0);
      if (controller.count > 0) {
        controller.focusMatch(0);
      }
    } catch {
      setHighlightCount(0);
      setActiveMatchIndex(0);
    }
  }, [activeTab, highlightTerms]);

  // Re-apply highlights inside iframe when highlightTerms changes
  useEffect(() => {
    if (activeTab === 'html') {
      applyIframeHighlights();
    }
    return () => {
      if (activeTab === 'html') {
        highlightControllerRef.current?.cleanup();
        highlightControllerRef.current = null;
      }
    };
  }, [activeTab, applyIframeHighlights, sanitized?.srcDoc]);

  // Apply highlights inside Plain Text view
  useEffect(() => {
    if (activeTab !== 'text' || !plainTextRef.current) return;
    highlightControllerRef.current?.cleanup();
    const controller = applyDomSearchHighlights(
      plainTextRef.current,
      document,
      window,
      highlightTerms,
    );
    highlightControllerRef.current = controller;
    setHighlightCount(controller.count);
    setActiveMatchIndex(0);
    if (controller.count > 0) {
      controller.focusMatch(0);
    }
    return () => {
      controller.cleanup();
      if (highlightControllerRef.current === controller) {
        highlightControllerRef.current = null;
      }
    };
  }, [activeTab, message?.id, message?.textBody, highlightTerms]);

  const handleJumpMatch = useCallback(
    (delta: number) => {
      const ctrl = highlightControllerRef.current;
      const pane = readingPaneRef.current;
      if (!ctrl || ctrl.count === 0) return;

      const nextIdx = (activeMatchIndex + delta + ctrl.count) % ctrl.count;
      setActiveMatchIndex(nextIdx);
      const rect = ctrl.focusMatch(nextIdx);
      if (!rect || !pane) return;

      const paneRect = pane.getBoundingClientRect();
      if (activeTab === 'html' && iframeRef.current) {
        const iframeRect = iframeRef.current.getBoundingClientRect();
        const targetTop = pane.scrollTop + (iframeRect.top - paneRect.top) + rect.top - paneRect.height / 3;
        pane.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
      } else {
        const targetTop = pane.scrollTop + (rect.top - paneRect.top) - paneRect.height / 3;
        pane.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
      }
    },
    [activeMatchIndex, activeTab],
  );

  const syncIframeHeight = () => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    try {
      const doc = iframe.contentDocument;
      if (doc?.body) {
        const measured = Math.max(doc.documentElement.scrollHeight, doc.body.scrollHeight, 360);
        setIframeHeight(measured + 24);
      }
    } catch {
      // Cross-origin safeguard fallback
    }
    applyIframeHighlights();
  };

  const handlePrint = () => {
    syncIframeHeight();
    setTimeout(() => {
      window.print();
    }, 60);
  };

  const handleDownloadAllZip = async () => {
    if (!message || message.attachments.length === 0) return;
    setIsZippingAtts(true);
    try {
      const zip = new JSZip();
      const used = new Map<string, number>();
      for (const att of message.attachments) {
        const count = used.get(att.filename) ?? 0;
        used.set(att.filename, count + 1);
        const name = count === 0 ? att.filename : `${count + 1}-${att.filename}`;
        zip.file(name, att.data);
      }
      const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
      const zipName = sanitizeExportFilename(
        `${message.subject || 'attachments'}-attachments`,
        '.zip',
      );
      triggerBlobDownload(bytes, 'application/zip', zipName);
    } finally {
      setIsZippingAtts(false);
    }
  };

  const handleExportIcs = () => {
    if (!message) return;
    const bytes = serializeCalendarToIcs(message);
    const filename = sanitizeExportFilename(message.subject || 'event', '.ics');
    triggerBlobDownload(bytes, 'text/calendar;charset=utf-8', filename);
  };

  const handleExportVcf = () => {
    if (!message) return;
    const bytes = serializeContactToVcf(message);
    const filename = sanitizeExportFilename(
      message.contactInfo?.displayName || message.subject || 'contact',
      '.vcf',
    );
    triggerBlobDownload(bytes, 'text/vcard;charset=utf-8', filename);
  };

  const handleToggleThreadExpand = async (msgId: string) => {
    if (expandedThreadDetails[msgId]) {
      setExpandedThreadDetails((prev) => {
        const next = { ...prev };
        delete next[msgId];
        return next;
      });
      return;
    }
    if (!onLoadThreadMessage) return;
    setLoadingThreadIds((prev) => ({ ...prev, [msgId]: true }));
    try {
      const detail = await onLoadThreadMessage(msgId);
      if (detail) {
        setExpandedThreadDetails((prev) => ({ ...prev, [msgId]: detail }));
      }
    } finally {
      setLoadingThreadIds((prev) => ({ ...prev, [msgId]: false }));
    }
  };

  const handleExpandAllThread = async () => {
    if (!threadMessages || !onLoadThreadMessage) return;
    const others = threadMessages.filter((m) => m.id !== message?.id);
    const allExpanded = others.every((m) => Boolean(expandedThreadDetails[m.id]));
    if (allExpanded) {
      setExpandedThreadDetails({});
      return;
    }
    for (const m of others) {
      if (expandedThreadDetails[m.id]) continue;
      setLoadingThreadIds((prev) => ({ ...prev, [m.id]: true }));
      try {
        const detail = await onLoadThreadMessage(m.id);
        if (detail) {
          setExpandedThreadDetails((prev) => ({ ...prev, [m.id]: detail }));
        }
      } finally {
        setLoadingThreadIds((prev) => ({ ...prev, [m.id]: false }));
      }
    }
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, currentIdx: number) => {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = (currentIdx + 1) % TAB_ORDER.length;
    else if (e.key === 'ArrowLeft') nextIdx = (currentIdx - 1 + TAB_ORDER.length) % TAB_ORDER.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = TAB_ORDER.length - 1;
    if (nextIdx !== null) {
      e.preventDefault();
      const targetTab = TAB_ORDER[nextIdx];
      setActiveTab(targetTab);
      tabButtonRefs.current[targetTab]?.focus();
    }
  };

  const filteredMapi = useMemo(() => {
    const props = message?.mapiProperties ?? [];
    const q = mapiFilter.trim().toLowerCase();
    if (!q) return props;
    return props.filter(
      (p) =>
        p.tag.toLowerCase().includes(q) ||
        p.name.toLowerCase().includes(q) ||
        p.value.toLowerCase().includes(q),
    );
  }, [message?.mapiProperties, mapiFilter]);

  if (isLoading) {
    return (
      <section
        className={`workspace-pane flex flex-1 items-center justify-center ${className}`}
        style={{ backgroundColor: 'var(--pb-bg-surface)' }}
      >
        <div
          className="flex items-center gap-2 text-xs"
          style={{ color: 'var(--pb-text-muted)' }}
        >
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          <span>Loading message…</span>
        </div>
      </section>
    );
  }

  if (!message) {
    return (
      <section
        className={`no-print workspace-pane flex flex-1 flex-col items-center justify-center p-8 text-center ${className}`}
        style={{ backgroundColor: 'var(--pb-bg-surface)' }}
      >
        <Mail
          className="h-6 w-6"
          style={{ color: 'var(--pb-text-muted)' }}
          aria-hidden="true"
        />
        <h3 className="mt-3 text-sm font-medium">No message selected</h3>
        <p className="mt-1 max-w-xs text-xs" style={{ color: 'var(--pb-text-muted)' }}>
          Choose a message from the list, navigate with <kbd className="font-mono-code">j</kbd> /{' '}
          <kbd className="font-mono-code">k</kbd>, or press <kbd className="font-mono-code">⌘K</kbd>.
        </p>
      </section>
    );
  }

  const regularAttachments = message.attachments.filter((a) => !a.isInline || !a.contentId);
  const allDownloadableAttachments =
    regularAttachments.length > 0 ? regularAttachments : message.attachments;

  const hasThread = Boolean(threadMessages && threadMessages.length > 1);

  return (
    <section
      ref={readingPaneRef}
      className={`print-reading-pane workspace-pane pb-safe-bottom flex min-w-0 flex-1 flex-col overflow-y-auto ${className}`}
      style={{ backgroundColor: 'var(--pb-bg-surface)' }}
      aria-label="Reading pane"
    >
      {/* Mobile back navigation bar */}
      {onBackToMessages && (
        <div
          className="no-print sticky top-0 z-10 flex items-center border-b px-3 py-1.5 md:hidden"
          style={{
            backgroundColor: 'var(--pb-bg-surface)',
            borderColor: 'var(--pb-border)',
          }}
        >
          <button
            type="button"
            onClick={onBackToMessages}
            className="pb-control pb-hover inline-flex items-center gap-1.5 rounded-md px-2 text-xs font-medium"
            style={{ color: 'var(--pb-text-secondary)' }}
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span className="truncate">{folderName}</span>
          </button>
        </div>
      )}

      {/* Message Header */}
      <div className="border-b px-4 py-4 sm:px-6" style={{ borderColor: 'var(--pb-border)' }}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div
              className="flex flex-wrap items-center gap-2 text-xs"
              style={{ color: 'var(--pb-text-muted)' }}
            >
              <span className="font-mono-code text-[11px] uppercase">.{message.format}</span>
              {message.itemKind && message.itemKind !== 'mail' && (
                <>
                  <span aria-hidden="true">·</span>
                  <span
                    className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium uppercase"
                    style={{
                      borderColor: 'var(--pb-border)',
                      backgroundColor: 'var(--pb-bg-app)',
                      color: 'var(--pb-text-secondary)',
                    }}
                  >
                    {message.itemKind === 'calendar' && <Calendar className="h-3 w-3" aria-hidden="true" />}
                    {message.itemKind === 'contact' && <User className="h-3 w-3" aria-hidden="true" />}
                    {message.itemKind === 'task' && <CheckSquare className="h-3 w-3" aria-hidden="true" />}
                    {message.itemKind}
                  </span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{formatFullDate(message.date)}</span>
            </div>
            <h1 className="mt-1 text-base font-semibold leading-snug tracking-tight break-words sm:text-lg">
              {message.subject || '(No Subject)'}
            </h1>
          </div>

          <div className="no-print flex shrink-0 flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => onToggleStar(message.id)}
              aria-pressed={isStarred}
              aria-label={isStarred ? 'Remove star' : 'Star message'}
              title={isStarred ? 'Remove star (s)' : 'Star message (s)'}
              className="pb-control pb-hover inline-flex items-center justify-center rounded-md border px-2 py-1 text-xs transition-colors"
              style={{
                borderColor: 'var(--pb-border)',
                color: isStarred ? '#d97706' : 'var(--pb-text-muted)',
              }}
            >
              <Star
                className="h-3.5 w-3.5"
                fill={isStarred ? 'currentColor' : 'none'}
                aria-hidden="true"
              />
            </button>

            {message.calendarEvent && (
              <button
                type="button"
                onClick={handleExportIcs}
                className="pb-control pb-hover inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors"
                style={{
                  borderColor: 'var(--pb-border)',
                  color: 'var(--pb-text-secondary)',
                }}
              >
                <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Export .ics</span>
              </button>
            )}

            {message.contactInfo && (
              <button
                type="button"
                onClick={handleExportVcf}
                className="pb-control pb-hover inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors"
                style={{
                  borderColor: 'var(--pb-border)',
                  color: 'var(--pb-text-secondary)',
                }}
              >
                <User className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Export .vcf</span>
              </button>
            )}

            <button
              type="button"
              onClick={handlePrint}
              className="pb-control pb-hover inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors"
              style={{
                borderColor: 'var(--pb-border)',
                color: 'var(--pb-text-secondary)',
              }}
            >
              <Printer className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Print</span>
            </button>

            <button
              type="button"
              onClick={() => onExportEml(message.id)}
              className="pb-control pb-hover inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors"
              style={{
                borderColor: 'var(--pb-border-strong)',
                color: 'var(--pb-text-primary)',
              }}
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Export .eml</span>
            </button>
          </div>
        </div>

        <dl className="mt-3 grid gap-1 text-xs">
          <div className="flex gap-2">
            <dt className="w-11 shrink-0 font-medium" style={{ color: 'var(--pb-text-muted)' }}>
              From
            </dt>
            <dd className="min-w-0 break-words font-medium">
              {formatEmailAddress(message.from)}
            </dd>
          </div>

          {message.to.length > 0 && (
            <div className="flex gap-2">
              <dt className="w-11 shrink-0 font-medium" style={{ color: 'var(--pb-text-muted)' }}>
                To
              </dt>
              <dd className="min-w-0 break-words" style={{ color: 'var(--pb-text-secondary)' }}>
                {message.to.map(formatEmailAddress).join(', ')}
              </dd>
            </div>
          )}

          {message.cc.length > 0 && (
            <div className="flex gap-2">
              <dt className="w-11 shrink-0 font-medium" style={{ color: 'var(--pb-text-muted)' }}>
                CC
              </dt>
              <dd className="min-w-0 break-words" style={{ color: 'var(--pb-text-secondary)' }}>
                {message.cc.map(formatEmailAddress).join(', ')}
              </dd>
            </div>
          )}

          {message.bcc.length > 0 && (
            <div className="flex gap-2">
              <dt className="w-11 shrink-0 font-medium" style={{ color: 'var(--pb-text-muted)' }}>
                BCC
              </dt>
              <dd className="min-w-0 break-words" style={{ color: 'var(--pb-text-secondary)' }}>
                {message.bcc.map(formatEmailAddress).join(', ')}
              </dd>
            </div>
          )}
        </dl>

        {/* Structured PIM Cards (Calendar / Contact / Task) */}
        {message.calendarEvent && (
          <div
            className="mt-3 rounded-md border p-3 text-xs"
            style={{
              borderColor: 'var(--pb-border)',
              backgroundColor: 'var(--pb-bg-app)',
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold">
                <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Calendar Event</span>
                {message.calendarEvent.allDay && (
                  <span
                    className="rounded border px-1.5 py-0.5 text-[10px] font-medium"
                    style={{ borderColor: 'var(--pb-border)', color: 'var(--pb-text-muted)' }}
                  >
                    All day
                  </span>
                )}
              </div>
              {message.calendarEvent.busyStatus && (
                <span className="text-[11px]" style={{ color: 'var(--pb-text-muted)' }}>
                  Status: {message.calendarEvent.busyStatus}
                </span>
              )}
            </div>
            <dl className="mt-2 grid gap-1 sm:grid-cols-2">
              <div>
                <dt className="text-[11px]" style={{ color: 'var(--pb-text-muted)' }}>Start</dt>
                <dd className="font-medium tabular-nums">
                  {formatFullDate(message.calendarEvent.startDate)}
                </dd>
              </div>
              <div>
                <dt className="text-[11px]" style={{ color: 'var(--pb-text-muted)' }}>End</dt>
                <dd className="font-medium tabular-nums">
                  {formatFullDate(message.calendarEvent.endDate)}
                </dd>
              </div>
              {message.calendarEvent.location && (
                <div className="sm:col-span-2 flex items-center gap-1.5 pt-1">
                  <MapPin className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--pb-text-muted)' }} aria-hidden="true" />
                  <span>{message.calendarEvent.location}</span>
                </div>
              )}
              {message.calendarEvent.recurrence && (
                <div className="sm:col-span-2 text-[11px]" style={{ color: 'var(--pb-text-secondary)' }}>
                  Recurrence: {message.calendarEvent.recurrence}
                </div>
              )}
            </dl>
          </div>
        )}

        {message.contactInfo && (
          <div
            className="mt-3 rounded-md border p-3 text-xs"
            style={{
              borderColor: 'var(--pb-border)',
              backgroundColor: 'var(--pb-bg-app)',
            }}
          >
            <div className="flex items-center gap-2">
              <User className="h-4 w-4 shrink-0" style={{ color: 'var(--pb-text-muted)' }} aria-hidden="true" />
              <div>
                <div className="font-semibold">{message.contactInfo.displayName}</div>
                {(message.contactInfo.jobTitle || message.contactInfo.company) && (
                  <div style={{ color: 'var(--pb-text-secondary)' }}>
                    {[message.contactInfo.jobTitle, message.contactInfo.company, message.contactInfo.department]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                )}
              </div>
            </div>
            <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
              {message.contactInfo.emails.map((email) => (
                <div key={email} className="flex items-center gap-1.5">
                  <Mail className="h-3 w-3 shrink-0" style={{ color: 'var(--pb-text-muted)' }} aria-hidden="true" />
                  <span className="truncate">{email}</span>
                </div>
              ))}
              {message.contactInfo.phones.map((p, idx) => (
                <div key={`${p.label}-${idx}`} className="flex items-center gap-1.5">
                  <Phone className="h-3 w-3 shrink-0" style={{ color: 'var(--pb-text-muted)' }} aria-hidden="true" />
                  <span style={{ color: 'var(--pb-text-muted)' }}>{p.label}:</span>
                  <span className="font-mono-code">{p.number}</span>
                </div>
              ))}
              {message.contactInfo.website && (
                <div className="flex items-center gap-1.5">
                  <Globe className="h-3 w-3 shrink-0" style={{ color: 'var(--pb-text-muted)' }} aria-hidden="true" />
                  <span className="truncate">{message.contactInfo.website}</span>
                </div>
              )}
              {message.contactInfo.address && (
                <div className="sm:col-span-2 flex items-start gap-1.5">
                  <MapPin className="mt-0.5 h-3 w-3 shrink-0" style={{ color: 'var(--pb-text-muted)' }} aria-hidden="true" />
                  <span>{message.contactInfo.address}</span>
                </div>
              )}
            </div>
          </div>
        )}

        {message.taskInfo && (
          <div
            className="mt-3 rounded-md border p-3 text-xs"
            style={{
              borderColor: 'var(--pb-border)',
              backgroundColor: 'var(--pb-bg-app)',
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold">
                <CheckSquare className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Task · {message.taskInfo.status}</span>
              </div>
              <span className="font-mono-code text-[11px] tabular-nums">
                {message.taskInfo.percentComplete}% complete
              </span>
            </div>
            <div
              className="mt-2 h-1.5 w-full overflow-hidden rounded-full"
              style={{ backgroundColor: 'var(--pb-bg-muted)' }}
            >
              <div
                className="h-full rounded-full"
                style={{
                  width: `${message.taskInfo.percentComplete}%`,
                  backgroundColor: 'var(--pb-accent)',
                }}
              />
            </div>
            <div className="mt-2 flex flex-wrap gap-4 text-[11px]" style={{ color: 'var(--pb-text-secondary)' }}>
              {message.taskInfo.startDate && (
                <span>Start: {formatFullDate(message.taskInfo.startDate)}</span>
              )}
              {message.taskInfo.dueDate && (
                <span>Due: {formatFullDate(message.taskInfo.dueDate)}</span>
              )}
              {message.taskInfo.owner && <span>Owner: {message.taskInfo.owner}</span>}
            </div>
          </div>
        )}

        {message.headersRaw && (
          <div className="no-print mt-3">
            <button
              type="button"
              onClick={() => setShowRawHeaders((v) => !v)}
              aria-expanded={showRawHeaders}
              className="inline-flex items-center gap-1 text-[11px] font-medium hover:underline"
              style={{ color: 'var(--pb-text-secondary)' }}
            >
              {showRawHeaders ? (
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{showRawHeaders ? 'Hide headers' : 'Show internet headers'}</span>
            </button>

            {showRawHeaders && (
              <pre className="code-surface-dark font-mono-code mt-2 max-h-56 overflow-auto rounded-md p-3 text-[11px] leading-relaxed">
                {message.headersRaw}
              </pre>
            )}
          </div>
        )}
      </div>

      {/* Conversation Thread Timeline */}
      {hasThread && threadMessages && (
        <div
          className="no-print border-b px-4 py-2.5 sm:px-6"
          style={{
            borderColor: 'var(--pb-border)',
            backgroundColor: 'var(--pb-bg-app)',
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowThreadPanel((v) => !v)}
              aria-expanded={showThreadPanel}
              className="inline-flex items-center gap-1.5 text-xs font-medium"
              style={{ color: 'var(--pb-text-secondary)' }}
            >
              {showThreadPanel ? (
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <MessagesSquare className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Conversation ({threadMessages.length} messages)</span>
            </button>

            {showThreadPanel && onLoadThreadMessage && (
              <button
                type="button"
                onClick={handleExpandAllThread}
                className="text-[11px] font-medium hover:underline"
                style={{ color: 'var(--pb-text-muted)' }}
              >
                {threadMessages
                  .filter((m) => m.id !== message.id)
                  .every((m) => Boolean(expandedThreadDetails[m.id]))
                  ? 'Collapse previews'
                  : 'Expand all'}
              </button>
            )}
          </div>

          {showThreadPanel && (
            <div className="mt-2 space-y-1">
              {threadMessages.map((tm) => {
                const isCurrent = tm.id === message.id;
                const expandedDetail = expandedThreadDetails[tm.id];
                const isLoadingItem = Boolean(loadingThreadIds[tm.id]);

                return (
                  <div
                    key={tm.id}
                    className="rounded-md border text-xs"
                    style={{
                      borderColor: isCurrent ? 'var(--pb-border-strong)' : 'var(--pb-border)',
                      backgroundColor: isCurrent ? 'var(--pb-bg-selected)' : 'var(--pb-bg-surface)',
                    }}
                  >
                    <div className="flex items-center gap-2 px-2.5 py-1.5">
                      {!isCurrent && onLoadThreadMessage && (
                        <button
                          type="button"
                          onClick={() => void handleToggleThreadExpand(tm.id)}
                          aria-label={expandedDetail ? 'Collapse message preview' : 'Expand message preview'}
                          className="pb-hover rounded p-0.5"
                          style={{ color: 'var(--pb-text-muted)' }}
                        >
                          {isLoadingItem ? (
                            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                          ) : expandedDetail ? (
                            <ChevronDown className="h-3 w-3" aria-hidden="true" />
                          ) : (
                            <ChevronRight className="h-3 w-3" aria-hidden="true" />
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onSelectMessage?.(tm.id)}
                        className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
                      >
                        <span className="truncate font-medium">
                          {tm.senderName}
                          {isCurrent && (
                            <span
                              className="ml-1.5 text-[10px] font-normal"
                              style={{ color: 'var(--pb-text-muted)' }}
                            >
                              (viewing)
                            </span>
                          )}
                        </span>
                        <span
                          className="shrink-0 text-[11px] tabular-nums"
                          style={{ color: 'var(--pb-text-muted)' }}
                        >
                          {formatShortDate(tm.date)}
                        </span>
                      </button>
                    </div>
                    {expandedDetail && (
                      <div
                        className="border-t px-3 py-2 text-xs"
                        style={{ borderColor: 'var(--pb-border)' }}
                      >
                        <pre
                          className="whitespace-pre-wrap break-words font-sans text-xs leading-relaxed"
                          style={{ color: 'var(--pb-text-secondary)' }}
                        >
                          {(expandedDetail.textBody || '(Empty message body)').slice(0, 4000)}
                        </pre>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Attachments */}
      {allDownloadableAttachments.length > 0 && (
        <div
          className="no-print border-b px-4 py-3 sm:px-6"
          style={{
            borderColor: 'var(--pb-border)',
            backgroundColor: 'var(--pb-bg-app)',
          }}
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <div
              className="flex items-center gap-1.5 text-xs font-medium"
              style={{ color: 'var(--pb-text-secondary)' }}
            >
              <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {allDownloadableAttachments.length}{' '}
                {allDownloadableAttachments.length === 1 ? 'attachment' : 'attachments'}
              </span>
            </div>

            {allDownloadableAttachments.length > 1 && (
              <button
                type="button"
                disabled={isZippingAtts}
                onClick={handleDownloadAllZip}
                className="pb-hover inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50"
                style={{
                  borderColor: 'var(--pb-border)',
                  backgroundColor: 'var(--pb-bg-surface)',
                  color: 'var(--pb-text-secondary)',
                }}
              >
                {isZippingAtts ? (
                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                ) : (
                  <Archive className="h-3 w-3" aria-hidden="true" />
                )}
                <span>Download all (.zip)</span>
              </button>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            {allDownloadableAttachments.map((att) => {
              const Icon = getAttachmentIcon(att);
              const canPreview = isAttachmentPreviewable(att.filename, att.mimeType);
              return (
                <div
                  key={att.id}
                  className="flex max-w-xs items-stretch overflow-hidden rounded-md border text-xs"
                  style={{
                    borderColor: 'var(--pb-border)',
                    backgroundColor: 'var(--pb-bg-surface)',
                  }}
                >
                  <button
                    type="button"
                    onClick={() =>
                      canPreview
                        ? onPreviewAttachment(att)
                        : triggerBlobDownload(att.data, att.mimeType, att.filename)
                    }
                    className="pb-control pb-hover flex min-w-0 flex-1 items-center gap-2 px-2.5 py-1.5 text-left transition-colors"
                    title={
                      canPreview
                        ? `Preview ${att.filename} (${formatBytes(att.size)})`
                        : `Download ${att.filename} (${formatBytes(att.size)})`
                    }
                  >
                    <Icon
                      className="h-3.5 w-3.5 shrink-0"
                      style={{ color: 'var(--pb-text-muted)' }}
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{att.filename}</div>
                      <div
                        className="font-mono-code text-[10px] tabular-nums"
                        style={{ color: 'var(--pb-text-muted)' }}
                      >
                        {formatBytes(att.size)}
                        {canPreview ? ' · preview' : ''}
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => triggerBlobDownload(att.data, att.mimeType, att.filename)}
                    className="pb-control pb-hover inline-flex items-center justify-center border-l px-2 transition-colors"
                    style={{
                      borderColor: 'var(--pb-border)',
                      color: 'var(--pb-text-muted)',
                    }}
                    title={`Download ${att.filename}`}
                    aria-label={`Download ${att.filename}`}
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* External image privacy notice */}
      {sanitized && (sanitized.blockedExternalCount > 0 || !blockExternalImages) && (
        <div
          className="no-print flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-xs sm:px-6"
          style={{
            borderColor: 'var(--pb-warn-border)',
            backgroundColor: 'var(--pb-warn-bg)',
            color: 'var(--pb-warn-text)',
          }}
        >
          <div className="flex items-center gap-2">
            <Shield className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              {blockExternalImages
                ? `External images blocked (${sanitized.blockedExternalCount} remote ${
                    sanitized.blockedExternalCount === 1 ? 'reference' : 'references'
                  } stripped)`
                : 'External image tags unstripped (still blocked from loading by CSP)'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setBlockExternalImages((v) => !v)}
            className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium"
            style={{
              borderColor: 'var(--pb-warn-border)',
              backgroundColor: 'var(--pb-bg-surface)',
              color: 'var(--pb-text-primary)',
            }}
          >
            {blockExternalImages ? (
              <>
                <Eye className="h-3 w-3" aria-hidden="true" />
                <span>Show URLs</span>
              </>
            ) : (
              <>
                <EyeOff className="h-3 w-3" aria-hidden="true" />
                <span>Strip URLs</span>
              </>
            )}
          </button>
        </div>
      )}

      {/* View mode tabs (single scrollable row, ARIA tablist with arrow-key focus) */}
      <div
        className="no-print flex items-center justify-between gap-3 border-b px-4 sm:px-6"
        style={{
          borderColor: 'var(--pb-border)',
          backgroundColor: 'var(--pb-bg-surface)',
        }}
      >
        <div
          className="flex items-center gap-5 overflow-x-auto whitespace-nowrap"
          role="tablist"
          aria-label="Message view mode"
        >
          {(
            [
              { id: 'html', label: 'HTML' },
              { id: 'text', label: 'Plain text' },
              { id: 'security', label: 'Security' },
              {
                id: 'raw',
                label:
                  message.mapiProperties && message.mapiProperties.length > 0
                    ? 'Source / MAPI'
                    : 'Source',
              },
            ] as const
          ).map(({ id, label }, idx) => {
            const active = activeTab === id;
            const showSecurityWarning = id === 'security' && security?.riskLevel === 'warning';
            return (
              <button
                key={id}
                ref={(el) => {
                  tabButtonRefs.current[id] = el;
                }}
                id={`pb-tab-${id}`}
                type="button"
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                onClick={() => setActiveTab(id)}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
                className="pb-tab inline-flex shrink-0 items-center gap-1.5 py-2.5 text-xs font-medium transition-colors"
                style={{
                  color: active ? 'var(--pb-text-primary)' : 'var(--pb-text-muted)',
                }}
              >
                <span>{label}</span>
                {showSecurityWarning && (
                  <AlertTriangle
                    className="h-3 w-3 text-rose-600 dark:text-rose-400"
                    aria-label="Security warnings detected"
                  />
                )}
              </button>
            );
          })}
        </div>

        {highlightTerms.length > 0 && (activeTab === 'html' || activeTab === 'text') && highlightCount > 0 && (
          <div className="flex shrink-0 items-center gap-1">
            <span
              className="font-mono-code rounded border px-1.5 py-0.5 text-[10px] tabular-nums"
              style={{
                borderColor: 'var(--pb-warn-border)',
                backgroundColor: 'var(--pb-warn-bg)',
                color: 'var(--pb-warn-text)',
              }}
            >
              {activeMatchIndex + 1} / {highlightCount}
            </span>
            <button
              type="button"
              onClick={() => handleJumpMatch(-1)}
              aria-label="Previous search match"
              title="Previous match"
              className="pb-hover inline-flex h-6 w-6 items-center justify-center rounded border"
              style={{
                borderColor: 'var(--pb-border)',
                color: 'var(--pb-text-secondary)',
              }}
            >
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => handleJumpMatch(1)}
              aria-label="Next search match"
              title="Next match"
              className="pb-hover inline-flex h-6 w-6 items-center justify-center rounded border"
              style={{
                borderColor: 'var(--pb-border)',
                color: 'var(--pb-text-secondary)',
              }}
            >
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      {/* Body content */}
      <div className="flex-1" role="tabpanel" aria-labelledby={`pb-tab-${activeTab}`}>
        {activeTab === 'html' && sanitized && (
          <iframe
            ref={iframeRef}
            title={message.subject || 'Sanitized Email Content'}
            sandbox="allow-same-origin"
            srcDoc={sanitized.srcDoc}
            onLoad={syncIframeHeight}
            className="block w-full border-0"
            style={{ height: `${iframeHeight}px`, minHeight: '360px' }}
          />
        )}

        {activeTab === 'text' && (
          <div className="p-4 sm:p-6">
            <pre
              ref={plainTextRef}
              className="font-mono-code whitespace-pre-wrap break-words text-xs leading-relaxed"
              style={{ color: 'var(--pb-text-primary)' }}
            >
              {message.textBody || '(No plain text body present in this message)'}
            </pre>
          </div>
        )}

        {activeTab === 'security' && security && (
          <div className="space-y-6 p-4 sm:p-6">
            {/* Risk Summary */}
            <div
              className="rounded-md border p-3.5 text-xs"
              style={
                security.riskLevel === 'warning'
                  ? {
                      borderColor: 'var(--pb-warn-border)',
                      backgroundColor: 'var(--pb-warn-bg)',
                      color: 'var(--pb-warn-text)',
                    }
                  : {
                      borderColor: 'var(--pb-border)',
                      backgroundColor: 'var(--pb-bg-app)',
                      color: 'var(--pb-text-primary)',
                    }
              }
            >
              <div className="flex items-center gap-2 font-semibold">
                {security.riskLevel === 'warning' ? (
                  <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
                ) : (
                  <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                )}
                <span>
                  {security.riskLevel === 'warning'
                    ? 'Potential spoofing or authentication warnings detected'
                    : security.riskLevel === 'notice'
                      ? 'Minor header notices found — review details below'
                      : 'No phishing indicators or authentication failures detected'}
                </span>
              </div>
              {security.findings.length > 0 && (
                <ul className="mt-2 list-disc space-y-1 pl-5">
                  {security.findings.map((f, i) => (
                    <li key={i}>{f.message}</li>
                  ))}
                </ul>
              )}
            </div>

            {/* SPF / DKIM / DMARC */}
            <div>
              <h2
                className="mb-2 text-xs font-semibold"
                style={{ color: 'var(--pb-text-secondary)' }}
              >
                Email Authentication (SPF / DKIM / DMARC)
              </h2>
              <div className="grid gap-2.5 sm:grid-cols-3">
                {security.authChecks.map((check) => (
                  <div
                    key={check.mechanism}
                    className="rounded-md border p-3 text-xs"
                    style={{
                      borderColor: 'var(--pb-border)',
                      backgroundColor: 'var(--pb-bg-app)',
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono-code font-semibold">{check.mechanism}</span>
                      {renderVerdictBadge(check.verdict)}
                    </div>
                    <p
                      className="font-mono-code mt-2 break-all text-[11px] leading-relaxed"
                      style={{ color: 'var(--pb-text-muted)' }}
                    >
                      {check.detail}
                    </p>
                  </div>
                ))}
              </div>
            </div>

            {/* Domain alignment */}
            <div>
              <h2
                className="mb-2 text-xs font-semibold"
                style={{ color: 'var(--pb-text-secondary)' }}
              >
                Sender Domain Alignment
              </h2>
              <dl
                className="grid gap-2 rounded-md border p-3 text-xs sm:grid-cols-3"
                style={{
                  borderColor: 'var(--pb-border)',
                  backgroundColor: 'var(--pb-bg-app)',
                }}
              >
                <div>
                  <dt className="text-[11px]" style={{ color: 'var(--pb-text-muted)' }}>From domain</dt>
                  <dd className="font-mono-code mt-0.5 font-medium">
                    {security.fromDomain || '—'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px]" style={{ color: 'var(--pb-text-muted)' }}>Reply-To domain</dt>
                  <dd className="font-mono-code mt-0.5 font-medium">
                    {security.replyToDomain || '—'}
                    {security.replyToMismatch && (
                      <span className="ml-1.5 text-[10px] font-semibold text-rose-600 dark:text-rose-400">
                        (mismatch)
                      </span>
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px]" style={{ color: 'var(--pb-text-muted)' }}>Return-Path domain</dt>
                  <dd className="font-mono-code mt-0.5 font-medium">
                    {security.returnPathDomain || '—'}
                    {security.returnPathMismatch && (
                      <span className="ml-1.5 text-[10px] font-semibold text-amber-600 dark:text-amber-400">
                        (differs)
                      </span>
                    )}
                  </dd>
                </div>
              </dl>
            </div>

            {/* Received Routing Hops */}
            <div>
              <h2
                className="mb-2 text-xs font-semibold"
                style={{ color: 'var(--pb-text-secondary)' }}
              >
                Received Relay Hops ({security.hops.length})
              </h2>
              {security.hops.length === 0 ? (
                <p className="text-xs" style={{ color: 'var(--pb-text-muted)' }}>
                  No SMTP Received headers stored on this message.
                </p>
              ) : (
                <div
                  className="overflow-auto rounded-md border"
                  style={{ borderColor: 'var(--pb-border)' }}
                  tabIndex={0}
                  role="region"
                  aria-label="SMTP relay hops table"
                >
                  <table className="w-full border-collapse text-left text-xs">
                    <thead
                      className="border-b text-[11px]"
                      style={{
                        backgroundColor: 'var(--pb-bg-app)',
                        borderColor: 'var(--pb-border)',
                        color: 'var(--pb-text-secondary)',
                      }}
                    >
                      <tr>
                        <th className="px-3 py-2 font-medium">#</th>
                        <th className="px-3 py-2 font-medium">From</th>
                        <th className="px-3 py-2 font-medium">By</th>
                        <th className="px-3 py-2 font-medium">IP / Proto</th>
                        <th className="px-3 py-2 font-medium">Delay</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y" style={{ borderColor: 'var(--pb-border)' }}>
                      {security.hops.map((hop) => (
                        <tr key={hop.index} className="align-top">
                          <td className="font-mono-code px-3 py-1.5 text-[11px] tabular-nums">
                            {hop.index}
                          </td>
                          <td className="font-mono-code break-all px-3 py-1.5 text-[11px]">
                            {hop.from}
                          </td>
                          <td className="font-mono-code break-all px-3 py-1.5 text-[11px]">
                            {hop.by}
                          </td>
                          <td
                            className="font-mono-code whitespace-nowrap px-3 py-1.5 text-[11px]"
                            style={{ color: 'var(--pb-text-muted)' }}
                          >
                            {[hop.ip, hop.protocol].filter(Boolean).join(' · ') || '—'}
                          </td>
                          <td className="font-mono-code whitespace-nowrap px-3 py-1.5 text-[11px] tabular-nums">
                            {formatDelay(hop.delaySeconds)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Extracted Links Audit */}
            <div>
              <h2
                className="mb-2 flex items-center gap-1.5 text-xs font-semibold"
                style={{ color: 'var(--pb-text-secondary)' }}
              >
                <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Extracted Links ({security.links.length})</span>
              </h2>
              {security.links.length === 0 ? (
                <p className="text-xs" style={{ color: 'var(--pb-text-muted)' }}>
                  No HTTP/HTTPS links found in this message.
                </p>
              ) : (
                <div
                  className="max-h-80 overflow-auto rounded-md border"
                  style={{ borderColor: 'var(--pb-border)' }}
                  tabIndex={0}
                  role="region"
                  aria-label="Extracted links security audit"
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
                        <th className="px-3 py-2 font-medium">Status</th>
                        <th className="px-3 py-2 font-medium">Visible text</th>
                        <th className="px-3 py-2 font-medium">Target URL</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y" style={{ borderColor: 'var(--pb-border)' }}>
                      {security.links.map((link, idx) => (
                        <tr key={idx} className="align-top">
                          <td className="whitespace-nowrap px-3 py-1.5">
                            {link.suspiciousReason ? (
                              <span
                                className="inline-flex items-center gap-1 rounded border border-rose-500/30 bg-rose-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700 dark:text-rose-400"
                                title={link.suspiciousReason}
                              >
                                <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                                {link.isMismatched
                                  ? 'Spoofed'
                                  : link.isPunycode
                                    ? 'Punycode'
                                    : 'IP URL'}
                              </span>
                            ) : (
                              <span
                                className="font-mono-code text-[11px]"
                                style={{ color: 'var(--pb-text-muted)' }}
                              >
                                OK
                              </span>
                            )}
                          </td>
                          <td className="max-w-[14rem] break-words px-3 py-1.5">
                            <div>{link.displayText}</div>
                            {link.suspiciousReason && (
                              <div className="mt-0.5 text-[11px] text-rose-600 dark:text-rose-400">
                                {link.suspiciousReason}
                              </div>
                            )}
                          </td>
                          <td className="font-mono-code break-all px-3 py-1.5 text-[11px]">
                            <a
                              href={link.href}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 hover:underline"
                              style={{ color: 'var(--pb-accent-ink)' }}
                            >
                              <span>{link.href}</span>
                              <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                            </a>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === 'raw' && (
          <div className="space-y-6 p-4 sm:p-6">
            {message.mapiProperties && message.mapiProperties.length > 0 && (
              <div>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <h2
                    className="text-xs font-semibold"
                    style={{ color: 'var(--pb-text-secondary)' }}
                  >
                    MAPI Properties ({filteredMapi.length})
                  </h2>
                  <input
                    type="text"
                    value={mapiFilter}
                    onChange={(e) => setMapiFilter(e.target.value)}
                    placeholder="Filter tag, name, or value…"
                    aria-label="Filter MAPI properties"
                    className="rounded-md border bg-transparent px-2.5 py-1 text-xs outline-none"
                    style={{ borderColor: 'var(--pb-border)' }}
                  />
                </div>
                <div
                  className="max-h-96 overflow-auto rounded-md border"
                  style={{ borderColor: 'var(--pb-border)' }}
                  tabIndex={0}
                  role="region"
                  aria-label="MAPI properties table"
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
                        <th className="px-3 py-2 font-medium">Tag</th>
                        <th className="px-3 py-2 font-medium">Name</th>
                        <th className="px-3 py-2 font-medium">Type</th>
                        <th className="px-3 py-2 font-medium">Value</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y" style={{ borderColor: 'var(--pb-border)' }}>
                      {filteredMapi.map((prop, i) => (
                        <tr key={`${prop.tag}-${i}`} className="align-top">
                          <td className="font-mono-code whitespace-nowrap px-3 py-1.5 text-[11px]">
                            {prop.tag}
                          </td>
                          <td className="px-3 py-1.5 font-medium">{prop.name}</td>
                          <td
                            className="font-mono-code whitespace-nowrap px-3 py-1.5 text-[11px]"
                            style={{ color: 'var(--pb-text-muted)' }}
                          >
                            {prop.type}
                          </td>
                          <td className="font-mono-code break-all px-3 py-1.5 text-[11px]">
                            {prop.value}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div>
              <h2
                className="mb-2 text-xs font-semibold"
                style={{ color: 'var(--pb-text-secondary)' }}
              >
                {message.format === 'eml' || message.format === 'mbox'
                  ? 'Raw RFC 5322 Source'
                  : 'Transport Internet Headers'}
              </h2>
              <pre className="code-surface-dark font-mono-code max-h-[32rem] overflow-auto rounded-md p-4 text-[11px] leading-relaxed">
                {message.rawSource ||
                  message.headersRaw ||
                  '(No transport internet headers stored on this item)'}
              </pre>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
