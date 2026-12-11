import type { IPSTAttachment, IPSTMessage, IPSTRecipient } from '@hiraokahypertools/pst-extractor';
import type {
  ArchiveFormat,
  AttachmentItem,
  CalendarEventInfo,
  ContactInfo,
  EmailAddress,
  FolderNode,
  IndexedAttachmentItem,
  ItemKind,
  MapiPropertyItem,
  MessageDetail,
  MessageSummary,
  TaskInfo,
} from '../../types/mail';
import {
  decodeMimeWords,
  decodeSmartHtmlBytes,
  extractRtfBody,
} from '../../utils/encoding';
import { sortMessages } from '../../utils/sortMessages';
import { toMapiPropertyItem } from '../mapiTags';
import { createPstBlockReader } from '../pstBlockReader';
import {
  Consts,
  NID_ROOT_FOLDER,
  NID_TYPE_CONTENTS_TABLE,
  NID_TYPE_HIERARCHY_TABLE,
  NID_TYPE_NORMAL_MESSAGE,
  PstEngine,
  makeSiblingNid,
} from '../pstEngine';
import {
  buildSnippet,
  guessMimeTypeFromFilename,
  inferFolderKind,
  normalizeCidValue,
  parseAddressStringList,
  parseDateSafe,
  stripHtmlToText,
} from './helpers';

export interface PstFolderMeta {
  folderNid: number;
  node: FolderNode;
}

export interface PstArchiveSession {
  archiveId: string;
  archiveName: string;
  format: ArchiveFormat;
  engine: PstEngine;
  rootFolders: FolderNode[];
  foldersById: Map<string, PstFolderMeta>;
  allFolderIds: string[];
  headerCache: Map<string, MessageSummary[]>;
}

const MAX_CACHED_FOLDERS = 16;
const MAX_CACHED_FOLDER_ROWS = 25000;
const MAX_TOTAL_CACHED_HEADERS = 60000;
const HEADER_BATCH_SIZE = 500;

const FOLDER_KEYS = new Set<number>([0x3001, 0x3602, 0x3603, 0x360a, 0x3613]);

const HEADER_KEYS = new Set<number>([
  0x001a, // PR_MESSAGE_CLASS
  0x0037, // PR_SUBJECT
  0x0039, // PR_CLIENT_SUBMIT_TIME
  0x0040, // PR_RECEIVED_BY_NAME
  0x0042, // PR_SENT_REPRESENTING_NAME
  0x0065, // PR_SENT_REPRESENTING_EMAIL_ADDRESS
  0x0070, // PR_CONVERSATION_TOPIC
  0x0c1a, // PR_SENDER_NAME
  0x0c1f, // PR_SENDER_EMAIL_ADDRESS
  0x0e04, // PR_DISPLAY_TO
  0x0e06, // PR_MESSAGE_DELIVERY_TIME
  0x0e07, // PR_MESSAGE_FLAGS
  0x0e08, // PR_MESSAGE_SIZE
  0x0e1b, // PR_HASATTACH
  0x0e1d, // PR_NORMALIZED_SUBJECT
  0x1035, // PidTagInternetMessageId
  0x1039, // PidTagInternetReferences
  0x1042, // PidTagInReplyToId
  0x3001, // PR_DISPLAY_NAME
  0x3007, // PR_CREATION_TIME
  0x3008, // PR_LAST_MODIFICATION_TIME
  0x3fde, // PidTagInternetCodepage
  0x3ffd, // PidTagMessageCodepage
  0x5d01, // PR_SENDER_SMTP_ADDRESS
  0x5d02, // PR_SENT_REPRESENTING_SMTP_ADDRESS
  0x67f2, // PidTagLtpRowId
]);

const BODY_KEYS = new Set<number>([0x1000, 0x1013, 0x3fde, 0x3ffd]);

const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function cleanSubjectPrefix(raw: string): string {
  if (!raw) return '';
  if (raw.length >= 2 && raw.charCodeAt(0) === 0x01) {
    return raw.length === 2 ? '' : raw.slice(2);
  }
  return raw;
}

function getStr(props: Map<number, unknown>, key: number): string {
  const val = props.get(key);
  return typeof val === 'string' ? val.trim() : '';
}

function getBool(props: Map<number, unknown>, key: number): boolean {
  const val = props.get(key);
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  return false;
}

function getNum(props: Map<number, unknown>, key: number): number {
  const val = props.get(key);
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const parsed = Number(val);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function findDefaultPstFolder(nodes: FolderNode[]): string | null {
  for (const n of nodes) {
    if (n.kind === 'inbox' && n.totalCount > 0) return n.id;
  }
  for (const n of nodes) {
    const child = findDefaultPstFolder(n.children);
    if (child) return child;
  }
  for (const n of nodes) {
    if (n.totalCount > 0) return n.id;
  }
  for (const n of nodes) {
    const nested = findFirstNonEmpty(n.children);
    if (nested) return nested;
  }
  return nodes[0]?.id ?? null;
}

function findFirstNonEmpty(nodes: FolderNode[]): string | null {
  for (const n of nodes) {
    if (n.totalCount > 0) return n.id;
    const nested = findFirstNonEmpty(n.children);
    if (nested) return nested;
  }
  return null;
}

export function classifyMessageClass(rawClass: string): ItemKind {
  const cls = (rawClass || '').trim().toLowerCase();
  if (cls.startsWith('ipm.appointment') || cls.startsWith('ipm.schedule.meeting')) {
    return 'calendar';
  }
  if (cls.startsWith('ipm.contact') || cls.startsWith('ipm.distlist')) {
    return 'contact';
  }
  if (cls.startsWith('ipm.task')) {
    return 'task';
  }
  return 'mail';
}

function parseReferencesList(raw: string): string[] | undefined {
  if (!raw.trim()) return undefined;
  const ids = raw.match(/<[^>]+>/g);
  if (ids && ids.length > 0) return ids;
  const parts = raw.split(/\s+/).filter(Boolean);
  return parts.length > 0 ? parts : undefined;
}

function buildSummaryFromProps(
  props: Map<number, unknown>,
  meta: {
    archiveId: string;
    folderId: string;
    folderPath: string;
    folderNid: number;
    msgNid: number;
    format: ArchiveFormat;
  },
): MessageSummary {
  const itemKind = classifyMessageClass(getStr(props, 0x001a));
  const rawSubject =
    decodeMimeWords(
      cleanSubjectPrefix(getStr(props, 0x0037)) ||
        getStr(props, 0x0e1d) ||
        getStr(props, 0x3001) ||
        getStr(props, 0x0070),
    ) || '(No Subject)';

  const smtp = getStr(props, 0x5d01) || getStr(props, 0x5d02);
  const rawAddr = getStr(props, 0x0c1f) || getStr(props, 0x0065);
  const senderAddress = (smtp.includes('@') ? smtp : rawAddr) || '';
  const senderName =
    decodeMimeWords(getStr(props, 0x0c1a) || getStr(props, 0x0042)) ||
    senderAddress ||
    (itemKind === 'contact' ? rawSubject : 'Unknown Sender');

  const deliveryTime = props.get(0x0e06);
  const submitTime = props.get(0x0039);
  const creationTime = props.get(0x3007);
  const modificationTime = props.get(0x3008);
  const { iso, timestamp } = parseDateSafe(
    (deliveryTime instanceof Date ? deliveryTime : null) ??
      (submitTime instanceof Date ? submitTime : null) ??
      (creationTime instanceof Date ? creationTime : null) ??
      (modificationTime instanceof Date ? modificationTime : null),
  );

  const flags = getNum(props, 0x0e07);
  const isRead = (flags & 0x01) !== 0;
  const hasAttachments = getBool(props, 0x0e1b);
  const sizeVal = getNum(props, 0x0e08);
  const conversationTopic = decodeMimeWords(getStr(props, 0x0070)) || undefined;
  const messageIdHeader = getStr(props, 0x1035) || undefined;
  const inReplyTo = getStr(props, 0x1042) || undefined;
  const references = parseReferencesList(getStr(props, 0x1039));

  return {
    id: `${meta.archiveId}:pst:${meta.folderNid}:${meta.msgNid}`,
    folderId: meta.folderId,
    folderPath: meta.folderPath,
    archiveId: meta.archiveId,
    format: meta.format,
    itemKind,
    subject: rawSubject,
    senderName,
    senderAddress,
    toSummary: decodeMimeWords(getStr(props, 0x0e04) || getStr(props, 0x0040)),
    date: iso,
    timestamp,
    snippet: '',
    hasAttachments,
    isRead,
    size: sizeVal > 0 ? sizeVal : undefined,
    conversationTopic,
    messageIdHeader,
    inReplyTo,
    references,
  };
}

export function parsePstMessageId(
  messageId: string,
): { archiveId: string; folderNid: number; msgNid: number } | null {
  const match = messageId.match(/^([^:]+):pst:(\d+):(\d+)$/);
  if (!match) return null;
  return {
    archiveId: match[1],
    folderNid: Number(match[2]),
    msgNid: Number(match[3]),
  };
}

/**
 * Opens a `.pst` or `.ost` archive via 64 KB paged `File.slice()` I/O and parses ONLY
 * the root folder hierarchy so 40 GB+ archives open in under 2 seconds.
 */
export async function openPstArchive(
  file: File,
  archiveId: string,
  format: 'pst' | 'ost',
  onProgress?: (label: string) => void,
): Promise<{ session: PstArchiveSession; defaultFolderId: string | null }> {
  const reader = createPstBlockReader(file);
  const engine = await PstEngine.open(reader, 'windows-1252');

  const foldersById = new Map<string, PstFolderMeta>();
  const allFolderIds: string[] = [];
  const visitedNids = new Set<number>();

  async function getChildFolderNids(
    folderNid: number,
    isRootWrapper: boolean,
  ): Promise<number[]> {
    const hierNid = makeSiblingNid(folderNid, NID_TYPE_HIERARCHY_TABLE);
    const hierEntry = await engine.lookupNode(hierNid);
    if (hierEntry) {
      const hierSub = engine.createSubNodeHandle(
        hierEntry.nid,
        hierEntry.bidData,
        hierEntry.bidSub,
        `hier(${folderNid})`,
      );
      const childNids: number[] = [];
      await engine.streamTableRows(
        hierSub,
        new Set([0x67f2]),
        1000,
        (rows) => {
          for (const row of rows) {
            const nid = row.get(0x67f2);
            if (typeof nid === 'number' && nid !== 0 && nid !== folderNid) {
              childNids.push(nid);
            }
          }
        },
      );
      if (!isRootWrapper || childNids.length > 0) {
        return childNids;
      }
    }

    if (isRootWrapper) {
      const ipmSubTreeNid = await engine.readIpmSubTreeNid();
      if (ipmSubTreeNid !== null && ipmSubTreeNid !== folderNid) {
        return [ipmSubTreeNid];
      }
    }

    // One-time cached folder-only NBT fallback (never scans per leaf folder)
    return await engine.getFallbackChildFolderNids(folderNid);
  }

  async function walkFolder(
    folderNid: number,
    parentDisplayPath: string,
    isRootWrapper: boolean,
  ): Promise<FolderNode | null> {
    if (visitedNids.has(folderNid)) return null;
    visitedNids.add(folderNid);
    if (visitedNids.size === 1 || visitedNids.size % 10 === 0) {
      onProgress?.(`Scanning folder tree (${visitedNids.size} folders)…`);
    }

    const entry = await engine.lookupNode(folderNid);
    if (!entry) return null;

    const subNode = engine.createSubNodeHandle(
      entry.nid,
      entry.bidData,
      entry.bidSub,
      `folder(${folderNid})`,
    );
    const props = await engine.readProperties(subNode, FOLDER_KEYS);
    const propMap = new Map(props.map((p) => [p.key, p.value]));

    const rawName = getStr(propMap, 0x3001);
    const totalCount = Math.max(0, getNum(propMap, 0x3602));
    const unreadCount = Math.max(0, getNum(propMap, 0x3603));
    const hasSubfoldersProp = propMap.has(0x360a) ? getBool(propMap, 0x360a) : true;
    const childNids =
      !isRootWrapper && !hasSubfoldersProp
        ? []
        : await getChildFolderNids(folderNid, isRootWrapper);

    // Unwrap nameless PST root wrapper
    if (isRootWrapper && !rawName && totalCount === 0 && childNids.length > 0) {
      const unwrappedChildren: FolderNode[] = [];
      for (const childNid of childNids) {
        const child = await walkFolder(childNid, '', false);
        if (child) unwrappedChildren.push(child);
      }

      if (
        unwrappedChildren.length === 1 &&
        unwrappedChildren[0].totalCount === 0 &&
        unwrappedChildren[0].children.length > 0
      ) {
        const top = unwrappedChildren[0];
        const archiveRoot: FolderNode = {
          ...top,
          name: file.name,
          kind: 'root',
        };
        const topMeta = foldersById.get(top.id);
        if (topMeta) {
          topMeta.node = archiveRoot;
        }
        return archiveRoot;
      }

      const rootId = `${archiveId}:folder:${folderNid}`;
      const rootNode: FolderNode = {
        id: rootId,
        archiveId,
        archiveName: file.name,
        name: file.name,
        path: file.name,
        kind: 'root',
        totalCount: 0,
        unreadCount: 0,
        children: unwrappedChildren,
      };
      foldersById.set(rootId, { folderNid, node: rootNode });
      allFolderIds.push(rootId);
      return rootNode;
    }

    const displayName = rawName || 'Folder';
    const isTopContainer =
      !parentDisplayPath &&
      totalCount === 0 &&
      /^top of (outlook data file|personal folders)$/i.test(displayName);
    const nextParentPath = isTopContainer
      ? ''
      : parentDisplayPath
        ? `${parentDisplayPath} / ${displayName}`
        : displayName;

    const children: FolderNode[] = [];
    for (const childNid of childNids) {
      const childNode = await walkFolder(childNid, nextParentPath, false);
      if (childNode) children.push(childNode);
    }

    const folderId = `${archiveId}:folder:${folderNid}`;
    const node: FolderNode = {
      id: folderId,
      archiveId,
      archiveName: file.name,
      name: displayName,
      path: nextParentPath || displayName,
      kind: inferFolderKind(displayName),
      totalCount,
      unreadCount,
      children,
    };

    foldersById.set(folderId, { folderNid, node });
    allFolderIds.push(folderId);
    return node;
  }

  const rootNode = await walkFolder(NID_ROOT_FOLDER, '', true);
  const rootFolders = rootNode ? [rootNode] : [];

  const session: PstArchiveSession = {
    archiveId,
    archiveName: file.name,
    format,
    engine,
    rootFolders,
    foldersById,
    allFolderIds,
    headerCache: new Map(),
  };

  return {
    session,
    defaultFolderId: findDefaultPstFolder(rootFolders),
  };
}

function countCachedHeaders(session: PstArchiveSession): number {
  let total = 0;
  for (const list of session.headerCache.values()) {
    total += list.length;
  }
  return total;
}

function storeCachedFolderHeaders(
  session: PstArchiveSession,
  folderId: string,
  headers: MessageSummary[],
): void {
  if (headers.length > MAX_CACHED_FOLDER_ROWS) return;
  session.headerCache.delete(folderId);

  let currentTotal = countCachedHeaders(session);
  while (
    session.headerCache.size > 0 &&
    (session.headerCache.size >= MAX_CACHED_FOLDERS ||
      currentTotal + headers.length > MAX_TOTAL_CACHED_HEADERS)
  ) {
    const oldestKey = session.headerCache.keys().next().value;
    if (oldestKey === undefined) break;
    const evicted = session.headerCache.get(oldestKey);
    session.headerCache.delete(oldestKey);
    currentTotal -= evicted?.length ?? 0;
  }

  if (currentTotal + headers.length <= MAX_TOTAL_CACHED_HEADERS) {
    session.headerCache.set(folderId, headers);
  }
}

/**
 * Streams message headers for a single folder in 500-item chunks using the Contents Table (`0x0e`)
 * and selective Property Context lookups, never loading email bodies or attachments.
 */
export async function streamPstFolderHeaders(
  session: PstArchiveSession,
  folderId: string,
  options: {
    batchSize?: number;
    useCache?: boolean;
    onBatch: (
      batch: MessageSummary[],
      loadedCount: number,
      totalCount: number,
    ) => Promise<void> | void;
    isCancelled?: () => boolean;
  },
): Promise<{ total: number; cancelled: boolean }> {
  const meta = session.foldersById.get(folderId);
  if (!meta) return { total: 0, cancelled: false };

  const batchSize = options.batchSize ?? HEADER_BATCH_SIZE;
  const folderPath = meta.node.path || meta.node.name;

  // Always serve cached folder headers when available (refreshes LRU recency)
  const cached = session.headerCache.get(folderId);
  if (cached) {
    session.headerCache.delete(folderId);
    session.headerCache.set(folderId, cached);
    for (let i = 0; i < cached.length; i += batchSize) {
      if (options.isCancelled?.()) return { total: cached.length, cancelled: true };
      const slice = cached.slice(i, i + batchSize);
      await options.onBatch(slice, Math.min(i + slice.length, cached.length), cached.length);
    }
    return { total: cached.length, cancelled: false };
  }

  const contentsNid = makeSiblingNid(meta.folderNid, NID_TYPE_CONTENTS_TABLE);
  const contentsEntry = await session.engine.lookupNode(contentsNid);
  const collected: MessageSummary[] = [];
  let canCache = options.useCache !== false;
  let handledByTable = false;

  if (contentsEntry) {
    const contentsSub = session.engine.createSubNodeHandle(
      contentsEntry.nid,
      contentsEntry.bidData,
      contentsEntry.bidSub,
      `contents(${meta.folderNid})`,
    );

    const streamResult = await session.engine.streamTableRows(
      contentsSub,
      HEADER_KEYS,
      batchSize,
      async (rows, processed, totalRows, tableSchemaKeys) => {
        const hasSubjectCol =
          tableSchemaKeys.has(0x0037) ||
          tableSchemaKeys.has(0x0e1d) ||
          tableSchemaKeys.has(0x0070) ||
          tableSchemaKeys.has(0x3001);
        const hasSenderOrToCol =
          tableSchemaKeys.has(0x0c1a) ||
          tableSchemaKeys.has(0x0042) ||
          tableSchemaKeys.has(0x5d01) ||
          tableSchemaKeys.has(0x0c1f) ||
          tableSchemaKeys.has(0x0e04);
        const hasDateCol =
          tableSchemaKeys.has(0x0e06) ||
          tableSchemaKeys.has(0x0039) ||
          tableSchemaKeys.has(0x3007) ||
          tableSchemaKeys.has(0x3008);

        const rowEntries: Array<{ rowNid: number; rowMap: Map<number, unknown>; needsFallback: boolean }> = [];
        for (let idx = 0; idx < rows.length; idx += 1) {
          const rowMap = rows[idx];
          const rowNid = rowMap.get(0x67f2);
          if (typeof rowNid !== 'number' || rowNid === 0) continue;

          const missingSubject =
            !hasSubjectCol ||
            (!rowMap.get(0x0037) && !rowMap.get(0x0e1d) && !rowMap.get(0x0070) && !rowMap.get(0x3001));
          const missingSenderAndTo =
            !hasSenderOrToCol ||
            (!rowMap.get(0x0c1a) &&
              !rowMap.get(0x0042) &&
              !rowMap.get(0x5d01) &&
              !rowMap.get(0x0c1f) &&
              !rowMap.get(0x0e04));
          const missingDate =
            !hasDateCol ||
            (!(rowMap.get(0x0e06) instanceof Date) &&
              !(rowMap.get(0x0039) instanceof Date) &&
              !(rowMap.get(0x3007) instanceof Date) &&
              !(rowMap.get(0x3008) instanceof Date));

          rowEntries.push({
            rowNid,
            rowMap,
            needsFallback: missingSubject || missingSenderAndTo || missingDate,
          });
        }

        const batch: MessageSummary[] = [];
        for (let offset = 0; offset < rowEntries.length; offset += 20) {
          if (options.isCancelled?.()) return;
          const chunk = rowEntries.slice(offset, offset + 20);
          const resolvedChunk = await Promise.all(
            chunk.map(async ({ rowNid, rowMap, needsFallback }) => {
              let finalProps = rowMap;
              if (needsFallback) {
                const msgEntry = await session.engine.lookupNode(rowNid);
                if (msgEntry) {
                  const msgSub = session.engine.createSubNodeHandle(
                    msgEntry.nid,
                    msgEntry.bidData,
                    msgEntry.bidSub,
                    `hdr(${rowNid})`,
                  );
                  const extra = await session.engine.readProperties(msgSub, HEADER_KEYS);
                  finalProps = new Map(rowMap);
                  for (const p of extra) {
                    if (!finalProps.has(p.key)) finalProps.set(p.key, p.value);
                  }
                }
              }
              return buildSummaryFromProps(finalProps, {
                archiveId: session.archiveId,
                folderId,
                folderPath,
                folderNid: meta.folderNid,
                msgNid: rowNid,
                format: session.format,
              });
            }),
          );
          batch.push(...resolvedChunk);
        }

        if (canCache) {
          if (collected.length + batch.length <= MAX_CACHED_FOLDER_ROWS) {
            collected.push(...batch);
          } else {
            canCache = false;
            collected.length = 0;
          }
        }

        if (batch.length > 0) {
          await options.onBatch(batch, processed, totalRows || meta.node.totalCount);
        }
        await yieldToEventLoop();
      },
      options.isCancelled,
    );

    const total = streamResult.total;
    if (options.isCancelled?.()) {
      return { total, cancelled: true };
    }
    if (total > 0 || meta.node.totalCount === 0) {
      handledByTable = true;
      meta.node.totalCount = total;
      if (canCache) {
        storeCachedFolderHeaders(session, folderId, sortMessages(collected, 'desc'));
      }
      return { total, cancelled: false };
    }
  }

  // Fallback for folders without a readable Contents Table
  if (!handledByTable) {
    const childEntries = await session.engine.scanChildNidsByParent(
      meta.folderNid,
      NID_TYPE_NORMAL_MESSAGE,
    );
    const total = childEntries.length;
    meta.node.totalCount = total;

    let batch: MessageSummary[] = [];
    for (let i = 0; i < total; i += 1) {
      if (options.isCancelled?.()) {
        return { total, cancelled: true };
      }
      const entry = childEntries[i];
      const msgSub = session.engine.createSubNodeHandle(
        entry.nid,
        entry.bidData,
        entry.bidSub,
        `msgHdr(${entry.nid})`,
      );
      const props = await session.engine.readProperties(msgSub, HEADER_KEYS);
      const propMap = new Map(props.map((p) => [p.key, p.value]));
      batch.push(
        buildSummaryFromProps(propMap, {
          archiveId: session.archiveId,
          folderId,
          folderPath,
          folderNid: meta.folderNid,
          msgNid: entry.nid,
          format: session.format,
        }),
      );

      if (batch.length >= batchSize || i === total - 1) {
        if (canCache) {
          if (collected.length + batch.length <= MAX_CACHED_FOLDER_ROWS) {
            collected.push(...batch);
          } else {
            canCache = false;
            collected.length = 0;
          }
        }
        await options.onBatch(batch, i + 1, total);
        batch = [];
        await yieldToEventLoop();
      }
    }

    if (canCache) {
      storeCachedFolderHeaders(session, folderId, sortMessages(collected, 'desc'));
    }
    return { total, cancelled: false };
  }

  return { total: 0, cancelled: false };
}

function getMsgCodepage(msg: IPSTMessage): number | undefined {
  const internetCp = msg.getProperty(0x3fde)?.value;
  if (typeof internetCp === 'number' && internetCp > 0) return internetCp;
  const msgCp = msg.getProperty(0x3ffd)?.value;
  if (typeof msgCp === 'number' && msgCp > 0) return msgCp;
  return undefined;
}

/**
 * Reads ONLY the plain/HTML body text of a single message for streaming body search,
 * allowing the caller to discard the string immediately so RAM stays flat.
 */
export async function readPstMessageBodyText(
  session: PstArchiveSession,
  msgNid: number,
): Promise<string> {
  const entry = await session.engine.lookupNode(msgNid);
  if (!entry) return '';
  const subNode = session.engine.createSubNodeHandle(
    entry.nid,
    entry.bidData,
    entry.bidSub,
    `body(${msgNid})`,
  );
  const props = await session.engine.readProperties(subNode, BODY_KEYS);
  const cpVal =
    props.find((p) => p.key === 0x3fde)?.value ??
    props.find((p) => p.key === 0x3ffd)?.value;
  const codepageHint = typeof cpVal === 'number' && cpVal > 0 ? cpVal : undefined;

  const textProp = props.find((p) => p.key === 0x1000)?.value;
  if (typeof textProp === 'string' && textProp.trim()) {
    return textProp;
  }
  const htmlProp = props.find((p) => p.key === 0x1013)?.value;
  if (typeof htmlProp === 'string' && htmlProp.trim()) {
    return stripHtmlToText(htmlProp);
  }
  if (htmlProp instanceof ArrayBuffer && htmlProp.byteLength > 0) {
    return stripHtmlToText(decodeSmartHtmlBytes(new Uint8Array(htmlProp), codepageHint));
  }
  if (htmlProp instanceof Uint8Array && htmlProp.byteLength > 0) {
    return stripHtmlToText(decodeSmartHtmlBytes(htmlProp, codepageHint));
  }

  // Fallback for RTF-only messages (`0x1009`) when both plain text and HTML are absent
  const msg = await session.engine.openMessageByNid(msgNid);
  if (msg && msg.getProperty(0x1009)?.value && msg.bodyRTF) {
    const rtf = extractRtfBody(msg.bodyRTF, getMsgCodepage(msg) ?? codepageHint);
    if (rtf.text) return rtf.text;
    if (rtf.html) return stripHtmlToText(rtf.html);
  }
  return '';
}

function extractBestSenderEmail(msg: IPSTMessage): string {
  const smtpProp = msg.getProperty(0x5d01)?.value;
  if (typeof smtpProp === 'string' && smtpProp.includes('@')) return smtpProp.trim();
  const repSmtpProp = msg.getProperty(0x5d02)?.value;
  if (typeof repSmtpProp === 'string' && repSmtpProp.includes('@')) return repSmtpProp.trim();
  if (msg.senderEmailAddress && msg.senderEmailAddress.trim()) {
    return msg.senderEmailAddress.trim();
  }
  if (msg.sentRepresentingEmailAddress && msg.sentRepresentingEmailAddress.trim()) {
    return msg.sentRepresentingEmailAddress.trim();
  }
  return '';
}

function extractPstHtmlBody(msg: IPSTMessage): string {
  const rawHtmlProp = msg.getProperty(0x1013)?.value;
  if (rawHtmlProp instanceof ArrayBuffer && rawHtmlProp.byteLength > 0) {
    return decodeSmartHtmlBytes(new Uint8Array(rawHtmlProp), getMsgCodepage(msg));
  }
  if (rawHtmlProp instanceof Uint8Array && rawHtmlProp.byteLength > 0) {
    return decodeSmartHtmlBytes(rawHtmlProp, getMsgCodepage(msg));
  }
  if (typeof rawHtmlProp === 'string' && rawHtmlProp.trim()) {
    return rawHtmlProp;
  }
  const htmlStr = msg.bodyHTML;
  if (htmlStr && htmlStr.trim()) {
    return htmlStr;
  }
  return '';
}

function mapRecipients(recipients: IPSTRecipient[], msg: IPSTMessage): {
  to: EmailAddress[];
  cc: EmailAddress[];
  bcc: EmailAddress[];
} {
  const to: EmailAddress[] = [];
  const cc: EmailAddress[] = [];
  const bcc: EmailAddress[] = [];

  for (const r of recipients) {
    const addr: EmailAddress = {
      name: decodeMimeWords((r.displayName || '').trim()),
      address: (r.smtpAddress || r.emailAddress || '').trim(),
    };
    if (r.recipientType === Consts.MAPI_CC) {
      cc.push(addr);
    } else if (r.recipientType === Consts.MAPI_BCC) {
      bcc.push(addr);
    } else {
      to.push(addr);
    }
  }

  if (to.length === 0 && msg.displayTo) {
    to.push(...parseAddressStringList(decodeMimeWords(msg.displayTo)));
  }
  if (cc.length === 0 && msg.displayCC) {
    cc.push(...parseAddressStringList(decodeMimeWords(msg.displayCC)));
  }
  if (bcc.length === 0 && msg.displayBCC) {
    bcc.push(...parseAddressStringList(decodeMimeWords(msg.displayBCC)));
  }

  return { to, cc, bcc };
}

async function extractAttachments(
  pstAtts: IPSTAttachment[],
  messageId: string,
): Promise<AttachmentItem[]> {
  const result: AttachmentItem[] = [];
  for (let idx = 0; idx < pstAtts.length; idx += 1) {
    const att = pstAtts[idx];
    let bytes: Uint8Array | null = null;
    if (att.fileData instanceof ArrayBuffer && att.fileData.byteLength > 0) {
      bytes = new Uint8Array(att.fileData);
    }
    if (!bytes && att.attachMethod === 5) {
      try {
        const embedded = await att.getEmbeddedPSTMessage();
        if (embedded) {
          const text = `Subject: ${embedded.subject}\nFrom: ${embedded.senderName}\n\n${embedded.body || ''}`;
          bytes = new TextEncoder().encode(text);
        }
      } catch {
        // Ignore unreadable embedded message
      }
    }
    if (!bytes) continue;

    const rawName = (att.longFilename || att.filename || `attachment-${idx + 1}.bin`).trim();
    const contentId = normalizeCidValue(att.contentId);
    const mimeType =
      (att.mimeTag && att.mimeTag.trim()) || guessMimeTypeFromFilename(rawName);

    result.push({
      id: `${messageId}:att:${idx}`,
      filename: rawName,
      mimeType,
      size: bytes.byteLength,
      contentId,
      isInline: Boolean(contentId) || att.isAttachmentInvisibleInHtml,
      data: bytes,
    });
  }
  return result;
}

const ATTACH_META_KEYS = new Set<number>([
  0x0e20, // PR_ATTACH_SIZE
  0x3704, // PR_ATTACH_FILENAME
  0x3705, // PR_ATTACH_METHOD
  0x3707, // PR_ATTACH_LONG_FILENAME
  0x370e, // PR_ATTACH_MIME_TAG
  0x3712, // PR_ATTACH_CONTENT_ID
  0x67f2, // PidTagLtpRowId
  0x7ffe, // PR_ATTACHMENT_HIDDEN
]);

/**
 * Reads ONLY attachment filenames, sizes, and MIME metadata for a PST message without
 * decoding `0x3701` binary payloads so global attachment scans & `ext:` searches stay fast
 * with flat RAM usage even on 40 GB+ archives.
 */
export async function listPstMessageAttachmentsMeta(
  session: PstArchiveSession,
  summary: MessageSummary,
): Promise<IndexedAttachmentItem[]> {
  const parsed = parsePstMessageId(summary.id);
  if (!parsed) return [];
  const entry = await session.engine.lookupNode(parsed.msgNid);
  if (!entry) return [];

  const msgSub = session.engine.createSubNodeHandle(
    entry.nid,
    entry.bidData,
    entry.bidSub,
    `attScan(${parsed.msgNid})`,
  );
  const attTableSub = await msgSub.getChildBy(0x671);
  if (!attTableSub) return [];

  const out: IndexedAttachmentItem[] = [];
  let rowIdx = 0;

  await session.engine.streamTableRows(
    attTableSub,
    ATTACH_META_KEYS,
    100,
    async (rows) => {
      for (const rowMap of rows) {
        const idx = rowIdx;
        rowIdx += 1;

        const ltpRowId = rowMap.get(0x67f2);
        let props = rowMap;
        const hasNameInRow = Boolean(rowMap.get(0x3707) || rowMap.get(0x3704));
        if (!hasNameInRow && typeof ltpRowId === 'number' && ltpRowId > 0) {
          const attSub = await msgSub.getChildBy(ltpRowId);
          if (attSub) {
            const pcProps = await session.engine.readProperties(attSub, ATTACH_META_KEYS);
            props = new Map(rowMap);
            for (const p of pcProps) {
              if (!props.has(p.key)) props.set(p.key, p.value);
            }
          }
        }

        const rawName = (
          getStr(props, 0x3707) ||
          getStr(props, 0x3704) ||
          `attachment-${idx + 1}.bin`
        ).trim();
        const contentId = normalizeCidValue(getStr(props, 0x3712));
        const mimeType = getStr(props, 0x370e) || guessMimeTypeFromFilename(rawName);
        const size = Math.max(0, getNum(props, 0x0e20));
        const isInline = Boolean(contentId) || getBool(props, 0x7ffe);

        out.push({
          id: `${summary.id}:att:${idx}`,
          messageId: summary.id,
          attachmentIndex: idx,
          filename: rawName,
          mimeType,
          size,
          isInline,
          messageSubject: summary.subject,
          senderName: summary.senderName,
          senderAddress: summary.senderAddress,
          date: summary.date,
          timestamp: summary.timestamp,
          folderId: summary.folderId,
          folderPath: summary.folderPath,
        });
      }
    },
  );

  return out;
}

export async function loadPstSingleAttachment(
  session: PstArchiveSession,
  messageId: string,
  attachmentIndex: number,
): Promise<AttachmentItem | null> {
  const detail = await loadPstMessageDetail(session, messageId);
  if (!detail) return null;
  return detail.attachments[attachmentIndex] ?? null;
}

function getNamedPropValue(
  session: PstArchiveSession,
  msg: IPSTMessage,
  lid: number,
  guidIdx: number,
): unknown {
  const propId = session.engine.getNamedPropertyId(lid, guidIdx);
  if (!propId) return undefined;
  return msg.getProperty(propId)?.value;
}

function extractCalendarEvent(
  session: PstArchiveSession,
  msg: IPSTMessage,
  senderName: string,
): CalendarEventInfo {
  const startRaw = getNamedPropValue(session, msg, 0x820d, 4);
  const endRaw = getNamedPropValue(session, msg, 0x820e, 4);
  const locRaw = getNamedPropValue(session, msg, 0x8208, 4);
  const allDayRaw = getNamedPropValue(session, msg, 0x8215, 4);
  const busyRaw = getNamedPropValue(session, msg, 0x8205, 4);
  const recurRaw = getNamedPropValue(session, msg, 0x8232, 4);

  const busyLabels: Record<number, string> = {
    0: 'Free',
    1: 'Tentative',
    2: 'Busy',
    3: 'Out of Office',
    4: 'Working Elsewhere',
  };

  return {
    startDate: parseDateSafe(startRaw instanceof Date ? startRaw : null).iso,
    endDate: parseDateSafe(endRaw instanceof Date ? endRaw : null).iso,
    location: typeof locRaw === 'string' ? locRaw.trim() : '',
    allDay: Boolean(allDayRaw),
    organizer: senderName,
    recurrence: typeof recurRaw === 'string' && recurRaw.trim() ? recurRaw.trim() : undefined,
    busyStatus: typeof busyRaw === 'number' ? busyLabels[busyRaw] : undefined,
  };
}

function extractContactInfo(
  session: PstArchiveSession,
  msg: IPSTMessage,
  fallbackName: string,
): ContactInfo {
  const strProp = (key: number): string => {
    const val = msg.getProperty(key)?.value;
    return typeof val === 'string' ? val.trim() : '';
  };
  const namedStr = (lid: number, guidIdx: number): string => {
    const val = getNamedPropValue(session, msg, lid, guidIdx);
    return typeof val === 'string' ? val.trim() : '';
  };

  const emails = Array.from(
    new Set(
      [
        namedStr(0x8083, 2),
        namedStr(0x8084, 2),
        namedStr(0x8093, 2),
        namedStr(0x80a3, 2),
      ].filter((e) => e.includes('@')),
    ),
  );

  const phones: Array<{ label: string; number: string }> = [];
  const pushPhone = (label: string, key: number) => {
    const num = strProp(key);
    if (num) phones.push({ label, number: num });
  };
  pushPhone('Mobile', 0x3a1c);
  pushPhone('Business', 0x3a08);
  pushPhone('Home', 0x3a09);
  pushPhone('Direct', 0x3a1d);

  const givenName = strProp(0x3a06);
  const surname = strProp(0x3a11);
  const displayName =
    strProp(0x3001) || `${givenName} ${surname}`.trim() || fallbackName || 'Contact';

  const postal =
    namedStr(0x801a, 2) ||
    [strProp(0x3a29), strProp(0x3a2a), strProp(0x3a27), strProp(0x3a26)]
      .filter(Boolean)
      .join(', ');

  return {
    displayName,
    givenName,
    surname,
    company: strProp(0x3a16),
    jobTitle: strProp(0x3a17),
    department: strProp(0x3a18),
    emails,
    phones,
    website: strProp(0x3a51),
    address: postal,
  };
}

function extractTaskInfo(session: PstArchiveSession, msg: IPSTMessage): TaskInfo {
  const statusRaw = getNamedPropValue(session, msg, 0x8101, 10);
  const pctRaw = getNamedPropValue(session, msg, 0x8102, 10);
  const startRaw = getNamedPropValue(session, msg, 0x8104, 10);
  const dueRaw = getNamedPropValue(session, msg, 0x8105, 10);
  const completeRaw = getNamedPropValue(session, msg, 0x811c, 10);
  const ownerRaw = getNamedPropValue(session, msg, 0x811f, 10);

  const statusLabels: Record<number, string> = {
    0: 'Not Started',
    1: 'In Progress',
    2: 'Complete',
    3: 'Waiting',
    4: 'Deferred',
  };

  const pct =
    typeof pctRaw === 'number' && Number.isFinite(pctRaw)
      ? Math.round(pctRaw <= 1 ? pctRaw * 100 : pctRaw)
      : completeRaw
        ? 100
        : 0;

  return {
    status: typeof statusRaw === 'number' ? (statusLabels[statusRaw] ?? 'Open') : 'Open',
    percentComplete: Math.max(0, Math.min(100, pct)),
    startDate: parseDateSafe(startRaw instanceof Date ? startRaw : null).iso,
    dueDate: parseDateSafe(dueRaw instanceof Date ? dueRaw : null).iso,
    complete: Boolean(completeRaw) || statusRaw === 2,
    owner: typeof ownerRaw === 'string' ? ownerRaw.trim() : '',
  };
}

/**
 * Loads full HTML/plain-text body, MAPI properties, recipients, PIM metadata, and attachments
 * ONLY when an individual email is clicked or exported.
 */
export async function loadPstMessageDetail(
  session: PstArchiveSession,
  messageId: string,
): Promise<MessageDetail | null> {
  const parsed = parsePstMessageId(messageId);
  if (!parsed) return null;

  const folderId = `${session.archiveId}:folder:${parsed.folderNid}`;
  const folderPath = session.foldersById.get(folderId)?.node.path || 'Folder';
  const msg = await session.engine.openMessageByNid(parsed.msgNid);
  if (!msg) return null;

  const [recipients, pstAtts] = await Promise.all([
    msg.getRecipients().catch(() => [] as IPSTRecipient[]),
    msg.getAttachments().catch(() => [] as IPSTAttachment[]),
  ]);

  const msgClassRaw = msg.getProperty(0x001a)?.value;
  const itemKind = classifyMessageClass(typeof msgClassRaw === 'string' ? msgClassRaw : '');

  const { to, cc, bcc } = mapRecipients(recipients, msg);
  const senderAddress = extractBestSenderEmail(msg);
  const senderName =
    decodeMimeWords((msg.senderName || msg.sentRepresentingName || '').trim()) ||
    senderAddress ||
    'Unknown Sender';
  let htmlBody = extractPstHtmlBody(msg);
  let rtfText = '';
  if ((!htmlBody || !(msg.body || '').trim()) && msg.getProperty(0x1009)?.value && msg.bodyRTF) {
    const rtf = extractRtfBody(msg.bodyRTF, getMsgCodepage(msg));
    if (!htmlBody && rtf.html) htmlBody = rtf.html;
    if (rtf.text) rtfText = rtf.text;
  }
  const textBody = (msg.body || '').trim() ? msg.body : rtfText || (htmlBody ? stripHtmlToText(htmlBody) : '');
  const attachments = await extractAttachments(pstAtts, messageId);
  const modTime = msg.getProperty(0x3008)?.value;
  const { iso, timestamp } = parseDateSafe(
    msg.messageDeliveryTime ??
      msg.clientSubmitTime ??
      msg.creationTime ??
      (modTime instanceof Date ? modTime : null),
  );
  const subject = decodeMimeWords((msg.subject || msg.displayName || '').trim()) || '(No Subject)';

  const rawTopic = msg.getProperty(0x0070)?.value;
  const rawMsgId = msg.getProperty(0x1035)?.value;
  const rawInReplyTo = msg.getProperty(0x1042)?.value;
  const rawRefs = msg.getProperty(0x1039)?.value;

  const calendarEvent =
    itemKind === 'calendar' ? extractCalendarEvent(session, msg, senderName) : undefined;
  const contactInfo =
    itemKind === 'contact' ? extractContactInfo(session, msg, subject) : undefined;
  const taskInfo = itemKind === 'task' ? extractTaskInfo(session, msg) : undefined;

  const mapiProperties: MapiPropertyItem[] = msg
    .getAllProperties()
    .map((p) => toMapiPropertyItem(p.key, p.type, p.value));

  return {
    id: messageId,
    folderId,
    folderPath,
    archiveId: session.archiveId,
    format: session.format,
    itemKind,
    subject,
    senderName: itemKind === 'contact' && contactInfo ? contactInfo.displayName : senderName,
    senderAddress:
      itemKind === 'contact' && contactInfo && contactInfo.emails[0]
        ? contactInfo.emails[0]
        : senderAddress,
    toSummary: decodeMimeWords(msg.displayTo || msg.receivedByName || ''),
    date: iso,
    timestamp,
    snippet: buildSnippet(textBody, htmlBody),
    hasAttachments: msg.hasAttachments || attachments.length > 0,
    isRead: msg.isRead,
    size: msg.messageSize?.toNumber?.() ?? undefined,
    conversationTopic: typeof rawTopic === 'string' && rawTopic.trim() ? decodeMimeWords(rawTopic.trim()) : undefined,
    messageIdHeader: typeof rawMsgId === 'string' && rawMsgId.trim() ? rawMsgId.trim() : undefined,
    inReplyTo: typeof rawInReplyTo === 'string' && rawInReplyTo.trim() ? rawInReplyTo.trim() : undefined,
    references: typeof rawRefs === 'string' ? parseReferencesList(rawRefs) : undefined,
    from: { name: senderName, address: senderAddress },
    to,
    cc,
    bcc,
    headersRaw: msg.transportMessageHeaders || '',
    htmlBody: htmlBody || undefined,
    textBody: textBody || undefined,
    rawSource: msg.transportMessageHeaders || undefined,
    mapiProperties,
    attachments,
    calendarEvent,
    contactInfo,
    taskInfo,
  };
}
