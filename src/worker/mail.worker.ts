import { Buffer } from 'buffer';
import JSZip from 'jszip';
import type {
  AttachmentItem,
  EmailAddress,
  FolderKind,
  FolderNode,
  IndexedAttachmentItem,
  LoadedArchiveInfo,
  MessageDetail,
  MessageSummary,
  SearchFilter,
  SearchScope,
  WorkerRequest,
  WorkerResponse,
} from '../types/mail';
import {
  buildAuditCsv,
  buildAuditJson,
  computeSha256Hex,
  type AuditMessageRow,
} from '../utils/auditExport';
import { sanitizeExportFilename, serializeMessageToEml } from '../utils/emlSerializer';
import { buildFoldedMatchSnippet } from '../utils/highlightText';
import {
  evaluateMessageHeaderFilter,
  folderPathCouldMatchQuery,
  matchesClauseAttachments,
  matchesClauseBody,
  parseSearchQuery,
  type ClauseEvaluation,
} from '../utils/searchQuery';
import { sortMessages } from '../utils/sortMessages';
import {
  indexMboxFile,
  listMboxMessageAttachmentsMeta,
  loadMboxMessageDetail,
  loadMboxSingleAttachment,
  parseEmlBytes,
  parseEmlFile,
  readMboxMessageBodyText,
  type MboxArchiveSession,
  type ParsedEmlRecord,
} from './parsers/emlMboxAdapter';
import { parseMsgBytes, parseMsgFile, type ParsedMsgRecord } from './parsers/msgAdapter';
import {
  listPstMessageAttachmentsMeta,
  loadPstMessageDetail,
  loadPstSingleAttachment,
  openPstArchive,
  parsePstMessageId,
  readPstMessageBodyText,
  streamPstFolderHeaders,
  type PstArchiveSession,
} from './parsers/pstAdapter';

// Ensure Buffer global is available for @kenjiuno/msgreader's iconv-lite / safer-buffer dependency
(globalThis as typeof globalThis & { Buffer: typeof Buffer }).Buffer = Buffer;

const VIRTUAL_IMPORTED_FOLDER_ID = 'virtual:imported';

const pstSessions = new Map<string, PstArchiveSession>();
const mboxSessions = new Map<string, MboxArchiveSession>();
const importedRecords = new Map<string, ParsedMsgRecord | ParsedEmlRecord>();
const importedOrder: string[] = [];
const loadedArchives: LoadedArchiveInfo[] = [];
const folderToArchive = new Map<string, { kind: 'pst' | 'mbox'; archiveId: string }>();
const cancelledRequests = new Set<string>();

let archiveSeq = 0;

const yieldTick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function post(response: WorkerResponse, transfer?: Transferable[]): void {
  if (transfer && transfer.length > 0) {
    self.postMessage(response, { transfer });
  } else {
    self.postMessage(response);
  }
}

function emitProgress(requestId: string, label: string, current: number, total: number): void {
  post({ type: 'PROGRESS', requestId, label, current, total });
}

function getExtension(filename: string): string {
  return filename.split('.').pop()?.toLowerCase() ?? '';
}

function buildFolderTree(): FolderNode[] {
  const tree: FolderNode[] = [];
  if (importedOrder.length > 0) {
    tree.push({
      id: VIRTUAL_IMPORTED_FOLDER_ID,
      archiveId: 'virtual',
      archiveName: 'Imported Messages',
      name: 'Imported Messages',
      path: 'Imported Messages',
      kind: 'imported',
      totalCount: importedOrder.length,
      unreadCount: 0,
      children: [],
    });
  }
  for (const pst of pstSessions.values()) {
    tree.push(...pst.rootFolders);
  }
  for (const mbox of mboxSessions.values()) {
    tree.push(mbox.folderNode);
  }
  return tree;
}

function registerPstFolders(session: PstArchiveSession): void {
  for (const folderId of session.foldersById.keys()) {
    folderToArchive.set(folderId, { kind: 'pst', archiveId: session.archiveId });
  }
}

function getImportedSummaries(): MessageSummary[] {
  const list: MessageSummary[] = [];
  for (const id of importedOrder) {
    const rec = importedRecords.get(id);
    if (rec) list.push(rec.summary);
  }
  return sortMessages(list, 'desc');
}

function countPstTotalMessages(session: PstArchiveSession): number {
  let total = 0;
  for (const meta of session.foldersById.values()) {
    total += meta.node.totalCount;
  }
  return total;
}

async function resolveMessageDetail(messageId: string): Promise<MessageDetail | null> {
  const imported = importedRecords.get(messageId);
  if (imported) {
    return imported.detail;
  }

  for (const mbox of mboxSessions.values()) {
    if (mbox.spansById.has(messageId)) {
      return await loadMboxMessageDetail(mbox, messageId);
    }
  }

  const pstId = parsePstMessageId(messageId);
  if (pstId) {
    const pst = pstSessions.get(pstId.archiveId);
    if (pst) {
      return await loadPstMessageDetail(pst, messageId);
    }
  }

  return null;
}

async function readMessageBodyForSearch(msg: MessageSummary): Promise<string> {
  if (msg.format === 'msg' || msg.format === 'eml') {
    const rec = importedRecords.get(msg.id);
    return rec?.detail.textBody || rec?.detail.htmlBody || '';
  }
  if (msg.format === 'mbox') {
    const mbox = mboxSessions.get(msg.archiveId);
    if (!mbox) return '';
    return await readMboxMessageBodyText(mbox, msg.id);
  }
  const pst = pstSessions.get(msg.archiveId);
  const parsed = parsePstMessageId(msg.id);
  if (!pst || !parsed) return '';
  return await readPstMessageBodyText(pst, parsed.msgNid);
}

async function listMessageAttachmentsMeta(
  msg: MessageSummary,
): Promise<IndexedAttachmentItem[]> {
  if (!msg.hasAttachments) return [];
  if (msg.format === 'msg' || msg.format === 'eml') {
    const rec = importedRecords.get(msg.id);
    if (!rec) return [];
    return rec.detail.attachments.map((att, idx) => ({
      id: att.id,
      messageId: msg.id,
      attachmentIndex: idx,
      filename: att.filename,
      mimeType: att.mimeType,
      size: att.size,
      isInline: att.isInline,
      messageSubject: msg.subject,
      senderName: msg.senderName,
      senderAddress: msg.senderAddress,
      date: msg.date,
      timestamp: msg.timestamp,
      folderId: msg.folderId,
      folderPath: msg.folderPath,
    }));
  }
  if (msg.format === 'mbox') {
    const mbox = mboxSessions.get(msg.archiveId);
    if (!mbox) return [];
    return await listMboxMessageAttachmentsMeta(mbox, msg);
  }
  const pst = pstSessions.get(msg.archiveId);
  if (!pst) return [];
  return await listPstMessageAttachmentsMeta(pst, msg);
}

async function resolveSingleAttachment(
  messageId: string,
  attachmentIndex: number,
): Promise<AttachmentItem | null> {
  const imported = importedRecords.get(messageId);
  if (imported) {
    const att = imported.detail.attachments[attachmentIndex];
    if (!att) return null;
    // Clone bytes so transferring to the main thread does not detach our in-memory copy
    return { ...att, data: att.data.slice() };
  }

  for (const mbox of mboxSessions.values()) {
    if (mbox.spansById.has(messageId)) {
      return await loadMboxSingleAttachment(mbox, messageId, attachmentIndex);
    }
  }

  const pstId = parsePstMessageId(messageId);
  if (pstId) {
    const pst = pstSessions.get(pstId.archiveId);
    if (pst) {
      return await loadPstSingleAttachment(pst, messageId, attachmentIndex);
    }
  }

  return null;
}

function formatAddressList(list: readonly EmailAddress[]): string {
  return list
    .map((a) => (a.name && a.address ? `${a.name} <${a.address}>` : a.address || a.name))
    .filter(Boolean)
    .join('; ');
}

async function buildAuditRow(detail: MessageDetail, emlBytes: Uint8Array): Promise<AuditMessageRow> {
  const sha256 = await computeSha256Hex(emlBytes);
  return {
    id: detail.id,
    dateUtc: detail.date ?? '',
    folderPath: detail.folderPath,
    itemKind: detail.itemKind ?? 'mail',
    fromName: detail.from.name || detail.senderName,
    fromAddress: detail.from.address || detail.senderAddress,
    to: formatAddressList(detail.to) || detail.toSummary,
    cc: formatAddressList(detail.cc),
    subject: detail.subject,
    attachmentCount: detail.attachments.length,
    attachmentNames: detail.attachments.map((a) => a.filename).join('; '),
    messageIdHeader: detail.messageIdHeader ?? '',
    sizeBytes: detail.size ?? emlBytes.byteLength,
    sha256,
  };
}

async function streamFolderToClient(requestId: string, folderId: string): Promise<void> {
  const isCancelled = () => cancelledRequests.has(requestId);

  if (folderId === VIRTUAL_IMPORTED_FOLDER_ID) {
    const all = getImportedSummaries();
    post({
      type: 'FOLDER_MESSAGES_BATCH',
      requestId,
      folderId,
      batch: all,
      loadedCount: all.length,
      totalCount: all.length,
      done: true,
    });
    return;
  }

  const ref = folderToArchive.get(folderId);
  if (!ref) {
    post({
      type: 'FOLDER_MESSAGES_BATCH',
      requestId,
      folderId,
      batch: [],
      loadedCount: 0,
      totalCount: 0,
      done: true,
    });
    return;
  }

  if (ref.kind === 'mbox') {
    const list = mboxSessions.get(ref.archiveId)?.messages ?? [];
    const CHUNK = 500;
    if (list.length === 0) {
      post({
        type: 'FOLDER_MESSAGES_BATCH',
        requestId,
        folderId,
        batch: [],
        loadedCount: 0,
        totalCount: 0,
        done: true,
      });
      return;
    }
    for (let i = 0; i < list.length; i += CHUNK) {
      if (isCancelled()) {
        post({
          type: 'FOLDER_MESSAGES_BATCH',
          requestId,
          folderId,
          batch: [],
          loadedCount: i,
          totalCount: list.length,
          done: true,
          cancelled: true,
        });
        return;
      }
      const batch = list.slice(i, i + CHUNK);
      const loadedCount = Math.min(i + batch.length, list.length);
      const isLast = loadedCount >= list.length;
      post({
        type: 'FOLDER_MESSAGES_BATCH',
        requestId,
        folderId,
        batch,
        loadedCount,
        totalCount: list.length,
        done: isLast,
      });
      if (!isLast) await yieldTick();
    }
    return;
  }

  const pst = pstSessions.get(ref.archiveId);
  if (!pst) return;

  let lastCount = 0;
  let lastTotal = 0;
  const { cancelled } = await streamPstFolderHeaders(pst, folderId, {
    batchSize: 500,
    useCache: true,
    isCancelled,
    onBatch: async (batch, loadedCount, totalCount) => {
      lastCount = loadedCount;
      lastTotal = totalCount;
      post({
        type: 'FOLDER_MESSAGES_BATCH',
        requestId,
        folderId,
        batch,
        loadedCount,
        totalCount,
        done: false,
      });
    },
  });

  post({
    type: 'FOLDER_MESSAGES_BATCH',
    requestId,
    folderId,
    batch: [],
    loadedCount: lastCount,
    totalCount: lastTotal,
    done: true,
    cancelled,
  });
}

function getFolderPathForId(folderId: string): string {
  if (folderId === VIRTUAL_IMPORTED_FOLDER_ID) return 'Imported Messages';
  const ref = folderToArchive.get(folderId);
  if (!ref) return '';
  if (ref.kind === 'mbox') return mboxSessions.get(ref.archiveId)?.folderNode.path ?? '';
  return pstSessions.get(ref.archiveId)?.foldersById.get(folderId)?.node.path ?? '';
}

function getFolderKindPriority(folderId: string, activeFolderId: string): number {
  if (folderId === activeFolderId) return 0;
  if (folderId === VIRTUAL_IMPORTED_FOLDER_ID) return 2;
  const ref = folderToArchive.get(folderId);
  if (!ref) return 4;
  if (ref.kind === 'mbox') return 2;
  const kind: FolderKind | undefined = pstSessions.get(ref.archiveId)?.foldersById.get(folderId)?.node.kind;
  switch (kind) {
    case 'inbox':
      return 1;
    case 'sent':
      return 2;
    case 'archive':
    case 'custom':
    case 'root':
    case 'imported':
      return 3;
    case 'drafts':
      return 4;
    case 'trash':
    case 'junk':
      return 5;
    default:
      return 3;
  }
}

function collectTargetFolderIds(scope: SearchScope, folderId: string): string[] {
  if (scope === 'folder') {
    return folderId ? [folderId] : [];
  }
  const ids: string[] = [];
  if (importedOrder.length > 0) ids.push(VIRTUAL_IMPORTED_FOLDER_ID);
  for (const pst of pstSessions.values()) {
    for (const fId of pst.allFolderIds) {
      const meta = pst.foldersById.get(fId);
      if (meta && meta.node.totalCount > 0) {
        ids.push(fId);
      }
    }
  }
  for (const mbox of mboxSessions.values()) {
    ids.push(mbox.folderNode.id);
  }

  // Prioritize active folder -> Inbox -> Sent -> Custom/Archive -> Drafts -> Trash/Junk
  // so relevant hits stream into the UI in milliseconds even on 40 GB+ PST archives.
  return ids.toSorted((a, b) => getFolderKindPriority(a, folderId) - getFolderKindPriority(b, folderId));
}

function estimateTotalMessages(folderIds: readonly string[]): number {
  let total = 0;
  for (const fId of folderIds) {
    if (fId === VIRTUAL_IMPORTED_FOLDER_ID) {
      total += importedOrder.length;
    } else {
      const ref = folderToArchive.get(fId);
      if (ref?.kind === 'mbox') {
        total += mboxSessions.get(ref.archiveId)?.messages.length ?? 0;
      } else if (ref?.kind === 'pst') {
        total += pstSessions.get(ref.archiveId)?.foldersById.get(fId)?.node.totalCount ?? 0;
      }
    }
  }
  return total;
}

const BODY_SCAN_CONCURRENCY = 6;

async function handleStreamingSearch(requestId: string, filter: SearchFilter): Promise<void> {
  const isCancelled = () => cancelledRequests.has(requestId);
  const parsedQuery = parseSearchQuery(filter.query);
  const effectiveSearchBodies = filter.searchBodies || parsedQuery.requiresBodySearch;
  const fromTs = filter.dateFrom ? new Date(`${filter.dateFrom}T00:00:00`).getTime() : null;
  const toTs = filter.dateTo ? new Date(`${filter.dateTo}T23:59:59.999`).getTime() : null;
  const starredSet = filter.starredIds ? new Set(filter.starredIds) : undefined;

  let targetFolderIds = collectTargetFolderIds(filter.scope, filter.folderId);
  if (parsedQuery.clauses.some((c) => c.folderTerms.length > 0 || c.excludedFolderTerms.length > 0)) {
    targetFolderIds = targetFolderIds.filter((fId) =>
      folderPathCouldMatchQuery(getFolderPathForId(fId), parsedQuery),
    );
  }

  const totalFolders = targetFolderIds.length;
  const totalMessagesEst = estimateTotalMessages(targetFolderIds);

  let scannedFolders = 0;
  let scannedMessages = 0;

  const evaluateDeferredCandidate = async (
    msg: MessageSummary,
    clauses: ClauseEvaluation[],
  ): Promise<MessageSummary | null> => {
    let surviving = clauses;

    // 1. Attachment filename / extension check (only when a clause requires it)
    const anyNeedsAtt = surviving.some((ev) => ev.needsAttachmentCheck);
    let matchedAttachmentFilename = false;
    if (anyNeedsAtt) {
      const attMeta = msg.hasAttachments ? await listMessageAttachmentsMeta(msg) : [];
      const filenames = attMeta.map((a) => a.filename);
      surviving = surviving.filter((ev) => {
        if (!ev.needsAttachmentCheck) return true;
        const ok = matchesClauseAttachments(filenames, ev.clause);
        if (ok && filenames.length > 0) matchedAttachmentFilename = true;
        return ok;
      });
      if (surviving.length === 0) return null;
    }

    // 2. Check if any surviving clause is already fully satisfied without reading body
    let bestImmediate: ClauseEvaluation | null = null;
    for (const ev of surviving) {
      if (!ev.needsBodyCheck) {
        if (!bestImmediate || ev.score > bestImmediate.score) {
          bestImmediate = ev;
        }
      }
    }
    if (bestImmediate) {
      return {
        ...msg,
        searchScore: bestImmediate.score + (matchedAttachmentFilename ? 25 : 0),
        matchSource: bestImmediate.matchSource ?? (matchedAttachmentFilename ? 'attachment' : undefined),
      };
    }

    // 3. Body check (only if searchBodies or explicit `body:` operator is active)
    if (!effectiveSearchBodies) return null;
    const bodyClauses = surviving.filter((ev) => ev.needsBodyCheck);
    if (bodyClauses.length === 0) return null;

    const bodyText = await readMessageBodyForSearch(msg);
    if (!bodyText) return null;

    let bestScore = -1;
    let bestSource: MessageSummary['matchSource'] = 'body';
    let snippetTerms: string[] = [];

    for (const ev of bodyClauses) {
      const bodyRes = matchesClauseBody(bodyText, ev);
      if (!bodyRes.matched) continue;
      const totalScore =
        ev.score + bodyRes.bonusScore + (matchedAttachmentFilename ? 25 : 0);
      if (totalScore > bestScore) {
        bestScore = totalScore;
        bestSource = ev.matchSource ?? 'body';
        snippetTerms = [
          ...ev.missingTextTerms.flatMap((g) => g.map((t) => t.raw)),
          ...ev.clause.bodyTerms.map((t) => t.raw),
          ...ev.clause.textTerms.flatMap((g) => g.map((t) => t.raw)),
        ];
      }
    }

    if (bestScore < 0) return null;
    const hitSnippet = buildFoldedMatchSnippet(bodyText, snippetTerms);
    return {
      ...msg,
      snippet: hitSnippet || msg.snippet,
      searchScore: bestScore,
      matchSource: bestSource,
    };
  };

  const processBatch = async (headers: MessageSummary[]) => {
    const matched: MessageSummary[] = [];
    const deferred: Array<{ msg: MessageSummary; clauses: ClauseEvaluation[] }> = [];

    for (const msg of headers) {
      if (isCancelled()) break;
      scannedMessages += 1;

      const evalRes = evaluateMessageHeaderFilter(msg, parsedQuery, {
        hasAttachmentsOnly: filter.hasAttachmentsOnly,
        fromTs,
        toTs,
        starredOnly: filter.starredOnly,
        starredSet,
        minSizeBytes: filter.minSizeBytes,
        itemKind: filter.itemKind,
      });
      if (!evalRes.passesPreFilter) continue;

      // Fast path: matched completely in headers with no attachment/body checks required
      const readyClauses = evalRes.candidateClauses.filter(
        (ev) => ev.matchesHeaderText && !ev.needsAttachmentCheck,
      );
      if (readyClauses.length > 0) {
        let best = readyClauses[0];
        for (let i = 1; i < readyClauses.length; i += 1) {
          if (readyClauses[i].score > best.score) best = readyClauses[i];
        }
        matched.push({
          ...msg,
          searchScore: best.score,
          matchSource: best.matchSource,
        });
        continue;
      }

      // Only enqueue deferred work if attachment check is needed OR body search is enabled
      const actionableClauses = evalRes.candidateClauses.filter(
        (ev) => ev.needsAttachmentCheck || (effectiveSearchBodies && ev.needsBodyCheck),
      );
      if (actionableClauses.length > 0) {
        deferred.push({ msg, clauses: actionableClauses });
      }
    }

    // Stream instant header hits immediately before performing slower disk body/attachment reads
    if (!isCancelled() && matched.length > 0) {
      post({
        type: 'SEARCH_RESULTS_BATCH',
        requestId,
        batch: matched.splice(0, matched.length),
        scannedFolders,
        totalFolders,
        scannedMessages,
        totalMessages: Math.max(totalMessagesEst, scannedMessages),
        done: false,
      });
    }

    // Process deferred attachment / body inspections with bounded concurrency (6 parallel reads)
    for (let i = 0; i < deferred.length; i += BODY_SCAN_CONCURRENCY * 3) {
      if (isCancelled()) break;
      const windowSlice = deferred.slice(i, i + BODY_SCAN_CONCURRENCY * 3);
      const windowHits: MessageSummary[] = [];

      for (let j = 0; j < windowSlice.length; j += BODY_SCAN_CONCURRENCY) {
        if (isCancelled()) break;
        const group = windowSlice.slice(j, j + BODY_SCAN_CONCURRENCY);
        const results = await Promise.all(
          group.map((item) => evaluateDeferredCandidate(item.msg, item.clauses)),
        );
        for (const r of results) {
          if (r) windowHits.push(r);
        }
      }

      if (!isCancelled()) {
        post({
          type: 'SEARCH_RESULTS_BATCH',
          requestId,
          batch: windowHits,
          scannedFolders,
          totalFolders,
          scannedMessages,
          totalMessages: Math.max(totalMessagesEst, scannedMessages),
          done: false,
        });
        await yieldTick();
      }
    }

    if (!isCancelled() && deferred.length === 0) {
      post({
        type: 'SEARCH_RESULTS_BATCH',
        requestId,
        batch: [],
        scannedFolders,
        totalFolders,
        scannedMessages,
        totalMessages: Math.max(totalMessagesEst, scannedMessages),
        done: false,
      });
    }
  };

  for (let fIdx = 0; fIdx < targetFolderIds.length; fIdx += 1) {
    if (isCancelled()) break;
    const fId = targetFolderIds[fIdx];

    if (fId === VIRTUAL_IMPORTED_FOLDER_ID) {
      await processBatch(getImportedSummaries());
    } else {
      const ref = folderToArchive.get(fId);
      if (ref?.kind === 'mbox') {
        const list = mboxSessions.get(ref.archiveId)?.messages ?? [];
        for (let i = 0; i < list.length; i += 250) {
          if (isCancelled()) break;
          await processBatch(list.slice(i, i + 250));
          await yieldTick();
        }
      } else if (ref?.kind === 'pst') {
        const pst = pstSessions.get(ref.archiveId);
        if (pst) {
          const folderTotal = pst.foldersById.get(fId)?.node.totalCount ?? 0;
          await streamPstFolderHeaders(pst, fId, {
            batchSize: 500,
            // Warm bounded LRU cache (60k total headers max) for folders <= 12k rows so refinements are instant
            useCache: filter.scope === 'folder' || folderTotal <= 12000,
            isCancelled,
            onBatch: async (batch) => {
              await processBatch(batch);
            },
          });
        }
      }
    }

    scannedFolders = fIdx + 1;
    await yieldTick();
  }

  post({
    type: 'SEARCH_RESULTS_BATCH',
    requestId,
    batch: [],
    scannedFolders,
    totalFolders,
    scannedMessages,
    totalMessages: Math.max(totalMessagesEst, scannedMessages),
    done: true,
    cancelled: isCancelled(),
  });
}

async function handleScanAttachments(
  requestId: string,
  scope: SearchScope,
  folderId: string,
): Promise<void> {
  const isCancelled = () => cancelledRequests.has(requestId);
  const targetFolderIds = collectTargetFolderIds(scope, folderId);
  const totalFolders = targetFolderIds.length;
  const totalMessagesEst = estimateTotalMessages(targetFolderIds);

  let scannedFolders = 0;
  let scannedMessages = 0;

  const inspectHeaders = async (headers: MessageSummary[]) => {
    const batch: IndexedAttachmentItem[] = [];
    let inspectsInTick = 0;

    for (const msg of headers) {
      if (isCancelled()) break;
      scannedMessages += 1;
      if (!msg.hasAttachments) continue;

      const items = await listMessageAttachmentsMeta(msg);
      inspectsInTick += 1;
      if (items.length > 0) {
        batch.push(...items);
      }

      if (batch.length >= 40 || inspectsInTick >= 30) {
        inspectsInTick = 0;
        post({
          type: 'ATTACHMENTS_BATCH',
          requestId,
          batch: batch.splice(0, batch.length),
          scannedFolders,
          totalFolders,
          scannedMessages,
          totalMessages: Math.max(totalMessagesEst, scannedMessages),
          done: false,
        });
        await yieldTick();
      }
    }

    if (!isCancelled()) {
      post({
        type: 'ATTACHMENTS_BATCH',
        requestId,
        batch,
        scannedFolders,
        totalFolders,
        scannedMessages,
        totalMessages: Math.max(totalMessagesEst, scannedMessages),
        done: false,
      });
    }
  };

  for (let fIdx = 0; fIdx < targetFolderIds.length; fIdx += 1) {
    if (isCancelled()) break;
    const fId = targetFolderIds[fIdx];

    if (fId === VIRTUAL_IMPORTED_FOLDER_ID) {
      await inspectHeaders(getImportedSummaries());
    } else {
      const ref = folderToArchive.get(fId);
      if (ref?.kind === 'mbox') {
        const list = mboxSessions.get(ref.archiveId)?.messages ?? [];
        for (let i = 0; i < list.length; i += 250) {
          if (isCancelled()) break;
          await inspectHeaders(list.slice(i, i + 250));
          await yieldTick();
        }
      } else if (ref?.kind === 'pst') {
        const pst = pstSessions.get(ref.archiveId);
        if (pst) {
          await streamPstFolderHeaders(pst, fId, {
            batchSize: 500,
            useCache: scope === 'folder',
            isCancelled,
            onBatch: async (batch) => {
              await inspectHeaders(batch);
            },
          });
        }
      }
    }

    scannedFolders = fIdx + 1;
    await yieldTick();
  }

  post({
    type: 'ATTACHMENTS_BATCH',
    requestId,
    batch: [],
    scannedFolders,
    totalFolders,
    scannedMessages,
    totalMessages: Math.max(totalMessagesEst, scannedMessages),
    done: true,
    cancelled: isCancelled(),
  });
}

async function collectAllFolderHeadersForExport(folderId: string): Promise<MessageSummary[]> {
  if (folderId === VIRTUAL_IMPORTED_FOLDER_ID) {
    return getImportedSummaries();
  }
  const ref = folderToArchive.get(folderId);
  if (!ref) return [];
  if (ref.kind === 'mbox') {
    return mboxSessions.get(ref.archiveId)?.messages ?? [];
  }
  const pst = pstSessions.get(ref.archiveId);
  if (!pst) return [];
  const out: MessageSummary[] = [];
  await streamPstFolderHeaders(pst, folderId, {
    batchSize: 500,
    useCache: false,
    onBatch: (batch) => {
      out.push(...batch);
    },
  });
  return sortMessages(out, 'desc');
}

async function handleLoadFiles(requestId: string, files: File[]): Promise<void> {
  const warnings: string[] = [];
  let defaultFolderId: string | null = null;

  for (let i = 0; i < files.length; i += 1) {
    const file = files[i];
    const ext = getExtension(file.name);
    archiveSeq += 1;
    const archiveId = `arch-${archiveSeq}`;

    emitProgress(
      requestId,
      `Opening ${file.name}…`,
      files.length > 1 ? i : 0,
      files.length > 1 ? files.length : 0,
    );

    try {
      if (ext === 'pst' || ext === 'ost') {
        const { session, defaultFolderId: pstDefault } = await openPstArchive(
          file,
          archiveId,
          ext,
          (label) => emitProgress(requestId, label, 0, 0),
        );
        pstSessions.set(archiveId, session);
        registerPstFolders(session);
        if (!defaultFolderId) defaultFolderId = pstDefault;
        loadedArchives.push({
          id: archiveId,
          name: file.name,
          format: ext,
          size: file.size,
          messageCount: countPstTotalMessages(session),
        });
      } else if (ext === 'msg') {
        const parsed = await parseMsgFile(file, archiveId, VIRTUAL_IMPORTED_FOLDER_ID);
        importedRecords.set(parsed.summary.id, parsed);
        importedOrder.push(parsed.summary.id);
        if (!defaultFolderId) defaultFolderId = VIRTUAL_IMPORTED_FOLDER_ID;
        loadedArchives.push({
          id: archiveId,
          name: file.name,
          format: 'msg',
          size: file.size,
          messageCount: 1,
        });
      } else if (ext === 'eml') {
        const parsed = await parseEmlFile(file, archiveId, VIRTUAL_IMPORTED_FOLDER_ID);
        importedRecords.set(parsed.summary.id, parsed);
        importedOrder.push(parsed.summary.id);
        if (!defaultFolderId) defaultFolderId = VIRTUAL_IMPORTED_FOLDER_ID;
        loadedArchives.push({
          id: archiveId,
          name: file.name,
          format: 'eml',
          size: file.size,
          messageCount: 1,
        });
      } else if (ext === 'mbox') {
        const session = await indexMboxFile(file, archiveId, (bytesRead, totalBytes) => {
          emitProgress(requestId, `Scanning ${file.name}…`, bytesRead, totalBytes);
        });
        mboxSessions.set(archiveId, session);
        folderToArchive.set(session.folderNode.id, { kind: 'mbox', archiveId });
        if (!defaultFolderId) defaultFolderId = session.folderNode.id;
        loadedArchives.push({
          id: archiveId,
          name: file.name,
          format: 'mbox',
          size: file.size,
          messageCount: session.messages.length,
        });
      } else {
        warnings.push(`Unsupported file extension ".${ext || 'unknown'}" for ${file.name}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      warnings.push(`Could not parse ${file.name}: ${msg}`);
    }
  }

  const folders = buildFolderTree();
  if (!defaultFolderId && folders.length > 0) {
    defaultFolderId = folders[0].id;
  }

  post({
    type: 'FILES_LOADED',
    requestId,
    archives: [...loadedArchives],
    folders,
    defaultFolderId,
    warnings,
  });
}

async function handleClearSession(requestId: string): Promise<void> {
  for (const pst of pstSessions.values()) {
    pst.headerCache.clear();
    pst.engine.clearCaches();
    await pst.engine.close().catch(() => undefined);
  }
  pstSessions.clear();
  mboxSessions.clear();
  importedRecords.clear();
  importedOrder.length = 0;
  loadedArchives.length = 0;
  folderToArchive.clear();
  cancelledRequests.clear();
  post({ type: 'SESSION_CLEARED', requestId });
}

async function dispatchRequest(req: WorkerRequest): Promise<void> {
  try {
    switch (req.type) {
      case 'CANCEL_TASK': {
        cancelledRequests.add(req.targetRequestId);
        post({ type: 'TASK_CANCELLED', requestId: req.requestId });
        break;
      }
      case 'LOAD_FILES': {
        await handleLoadFiles(req.requestId, req.files);
        break;
      }
      case 'GET_FOLDER_MESSAGES': {
        await streamFolderToClient(req.requestId, req.folderId);
        cancelledRequests.delete(req.requestId);
        break;
      }
      case 'SEARCH_MESSAGES': {
        await handleStreamingSearch(req.requestId, req.filter);
        cancelledRequests.delete(req.requestId);
        break;
      }
      case 'SCAN_ATTACHMENTS': {
        await handleScanAttachments(req.requestId, req.scope, req.folderId);
        cancelledRequests.delete(req.requestId);
        break;
      }
      case 'GET_ATTACHMENT_DATA': {
        const attachment = await resolveSingleAttachment(req.messageId, req.attachmentIndex);
        if (!attachment) {
          post({
            type: 'ERROR',
            requestId: req.requestId,
            message: 'Attachment could not be loaded.',
          });
          return;
        }
        const ownedBytes =
          attachment.data.byteOffset === 0 &&
          attachment.data.byteLength === attachment.data.buffer.byteLength
            ? attachment.data
            : attachment.data.slice();
        post(
          {
            type: 'ATTACHMENT_DATA',
            requestId: req.requestId,
            attachment: { ...attachment, data: ownedBytes },
          },
          [ownedBytes.buffer],
        );
        break;
      }
      case 'PARSE_EMBEDDED_FILE': {
        const ext = getExtension(req.filename);
        const embeddedId = `embedded:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
        const detail =
          ext === 'msg'
            ? await parseMsgBytes(req.bytes, req.filename, embeddedId)
            : await parseEmlBytes(req.bytes, req.filename, embeddedId);
        post({ type: 'EMBEDDED_MESSAGE_DETAIL', requestId: req.requestId, detail });
        break;
      }
      case 'GET_MESSAGE_DETAIL': {
        const detail = await resolveMessageDetail(req.messageId);
        if (!detail) {
          post({
            type: 'ERROR',
            requestId: req.requestId,
            message: 'Message could not be located in memory.',
          });
          return;
        }
        post({ type: 'MESSAGE_DETAIL', requestId: req.requestId, detail });
        break;
      }
      case 'EXPORT_EML': {
        const detail = await resolveMessageDetail(req.messageId);
        if (!detail) {
          post({
            type: 'ERROR',
            requestId: req.requestId,
            message: 'Message not found for export.',
          });
          return;
        }
        const bytes = serializeMessageToEml(detail);
        const filename = sanitizeExportFilename(detail.subject || 'message', '.eml');
        post({ type: 'EML_EXPORTED', requestId: req.requestId, filename, bytes }, [bytes.buffer]);
        break;
      }
      case 'EXPORT_FOLDER_ZIP': {
        const messages = await collectAllFolderHeadersForExport(req.folderId);
        const zip = new JSZip();
        const usedNames = new Map<string, number>();

        for (let i = 0; i < messages.length; i += 1) {
          if (i === 0 || i % 10 === 0 || i === messages.length - 1) {
            emitProgress(req.requestId, 'Bundling .eml archive…', i + 1, messages.length);
          }
          const detail = await resolveMessageDetail(messages[i].id);
          if (!detail) continue;
          const baseName = sanitizeExportFilename(detail.subject || `message-${i + 1}`, '.eml');
          const count = usedNames.get(baseName) ?? 0;
          usedNames.set(baseName, count + 1);
          const uniqueName =
            count === 0 ? baseName : baseName.replace(/\.eml$/i, ` (${count + 1}).eml`);
          zip.file(uniqueName, serializeMessageToEml(detail));
        }

        const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
        const filename = sanitizeExportFilename(`postbox-folder-${Date.now()}`, '.zip');
        post(
          { type: 'FOLDER_ZIP_EXPORTED', requestId: req.requestId, filename, bytes },
          [bytes.buffer],
        );
        break;
      }
      case 'EXPORT_SELECTED_ZIP': {
        const zip = new JSZip();
        const usedNames = new Map<string, number>();
        const auditRows: AuditMessageRow[] = [];
        const includeManifest = req.includeManifest !== false;
        const total = req.messageIds.length;

        for (let i = 0; i < total; i += 1) {
          if (i === 0 || i % 5 === 0 || i === total - 1) {
            emitProgress(req.requestId, 'Bundling selected messages…', i + 1, total);
          }
          const detail = await resolveMessageDetail(req.messageIds[i]);
          if (!detail) continue;
          const emlBytes = serializeMessageToEml(detail);
          const baseName = sanitizeExportFilename(detail.subject || `message-${i + 1}`, '.eml');
          const count = usedNames.get(baseName) ?? 0;
          usedNames.set(baseName, count + 1);
          const uniqueName =
            count === 0 ? baseName : baseName.replace(/\.eml$/i, ` (${count + 1}).eml`);
          zip.file(uniqueName, emlBytes);
          if (includeManifest) {
            auditRows.push(await buildAuditRow(detail, emlBytes));
          }
        }

        if (includeManifest && auditRows.length > 0) {
          zip.file('audit-manifest.csv', buildAuditCsv(auditRows));
        }

        const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
        const filename = sanitizeExportFilename(`postbox-selection-${Date.now()}`, '.zip');
        post(
          { type: 'FOLDER_ZIP_EXPORTED', requestId: req.requestId, filename, bytes },
          [bytes.buffer],
        );
        break;
      }
      case 'EXPORT_AUDIT_REPORT': {
        const auditRows: AuditMessageRow[] = [];
        const total = req.messageIds.length;

        for (let i = 0; i < total; i += 1) {
          if (i === 0 || i % 10 === 0 || i === total - 1) {
            emitProgress(req.requestId, 'Computing SHA-256 audit hashes…', i + 1, total);
          }
          const detail = await resolveMessageDetail(req.messageIds[i]);
          if (!detail) continue;
          const emlBytes = serializeMessageToEml(detail);
          auditRows.push(await buildAuditRow(detail, emlBytes));
        }

        const archiveNames = loadedArchives.map((a) => a.name);
        const bytes =
          req.format === 'json'
            ? buildAuditJson(auditRows, archiveNames)
            : buildAuditCsv(auditRows);
        const ext = req.format === 'json' ? '.json' : '.csv';
        const mimeType =
          req.format === 'json' ? 'application/json;charset=utf-8' : 'text/csv;charset=utf-8';
        const filename = sanitizeExportFilename(`postbox-audit-${Date.now()}`, ext);
        post(
          {
            type: 'AUDIT_REPORT_EXPORTED',
            requestId: req.requestId,
            filename,
            mimeType,
            bytes,
          },
          [bytes.buffer],
        );
        break;
      }
      case 'CLEAR_SESSION': {
        await handleClearSession(req.requestId);
        break;
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    post({ type: 'ERROR', requestId: req.requestId, message });
  }
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  void dispatchRequest(event.data);
};
