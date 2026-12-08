import { Buffer } from 'buffer';
import JSZip from 'jszip';
import type {
  AttachmentItem,
  EmailAddress,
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
import {
  evaluateMessageHeaderFilter,
  matchesAttachmentFilenames,
  matchesBodyTerms,
  parseSearchQuery,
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

function buildMatchSnippet(text: string, terms: readonly string[]): string {
  if (!text || terms.length === 0) return '';
  const lower = text.toLowerCase();
  let bestIdx = -1;
  let bestLen = 0;
  for (const t of terms) {
    if (!t) continue;
    const idx = lower.indexOf(t);
    if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) {
      bestIdx = idx;
      bestLen = t.length;
    }
  }
  if (bestIdx === -1) return '';
  const start = Math.max(0, bestIdx - 45);
  const end = Math.min(text.length, bestIdx + bestLen + 95);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  return `${prefix}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${suffix}`;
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
  return ids;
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

async function handleStreamingSearch(requestId: string, filter: SearchFilter): Promise<void> {
  const isCancelled = () => cancelledRequests.has(requestId);
  const parsedQuery = parseSearchQuery(filter.query);
  const fromTs = filter.dateFrom ? new Date(`${filter.dateFrom}T00:00:00`).getTime() : null;
  const toTs = filter.dateTo ? new Date(`${filter.dateTo}T23:59:59.999`).getTime() : null;
  const starredSet = filter.starredIds ? new Set(filter.starredIds) : undefined;

  let targetFolderIds = collectTargetFolderIds(filter.scope, filter.folderId);
  if (parsedQuery.folderTerms.length > 0) {
    targetFolderIds = targetFolderIds.filter((fId) => {
      const pathLower = getFolderPathForId(fId).toLowerCase();
      return parsedQuery.folderTerms.every((term) => pathLower.includes(term));
    });
  }

  const totalFolders = targetFolderIds.length;
  const totalMessagesEst = estimateTotalMessages(targetFolderIds);

  let scannedFolders = 0;
  let scannedMessages = 0;

  const processBatch = async (headers: MessageSummary[]) => {
    const matched: MessageSummary[] = [];
    let expensiveReadsInTick = 0;

    for (const msg of headers) {
      if (isCancelled()) break;
      scannedMessages += 1;

      const { passesPreFilter, matchesHeaderText, needsAttachmentCheck } =
        evaluateMessageHeaderFilter(msg, parsedQuery, {
          hasAttachmentsOnly: filter.hasAttachmentsOnly,
          fromTs,
          toTs,
          starredOnly: filter.starredOnly,
          starredSet,
        });
      if (!passesPreFilter) continue;

      if (needsAttachmentCheck) {
        if (!msg.hasAttachments) continue;
        const attMeta = await listMessageAttachmentsMeta(msg);
        expensiveReadsInTick += 1;
        const filenames = attMeta.map((a) => a.filename);
        if (!matchesAttachmentFilenames(filenames, parsedQuery)) {
          if (expensiveReadsInTick >= 25) {
            expensiveReadsInTick = 0;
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
            await yieldTick();
          }
          continue;
        }
      }

      if (matchesHeaderText) {
        matched.push(msg);
        continue;
      }

      if (filter.searchBodies && parsedQuery.textTerms.length > 0) {
        // Stream body check for this message and immediately let body string be GC'd
        const bodyText = await readMessageBodyForSearch(msg);
        expensiveReadsInTick += 1;
        if (bodyText && matchesBodyTerms(bodyText.toLowerCase(), parsedQuery)) {
          const hitSnippet = buildMatchSnippet(bodyText, parsedQuery.textTerms);
          matched.push(hitSnippet ? { ...msg, snippet: hitSnippet } : msg);
        }
        if (expensiveReadsInTick >= 25) {
          expensiveReadsInTick = 0;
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
          await yieldTick();
        }
      }
    }

    if (!isCancelled()) {
      post({
        type: 'SEARCH_RESULTS_BATCH',
        requestId,
        batch: matched,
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
          await streamPstFolderHeaders(pst, fId, {
            batchSize: 500,
            // Avoid polluting headerCache during full-archive sweeps
            useCache: filter.scope === 'folder',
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
