import MsgReader, { type FieldsData } from '@kenjiuno/msgreader';
import type {
  AttachmentItem,
  EmailAddress,
  MapiPropertyItem,
  MessageDetail,
  MessageSummary,
} from '../../types/mail';
import { decodeMimeWords, decodeSmartHtmlBytes } from '../../utils/encoding';
import {
  buildSnippet,
  formatToSummary,
  guessMimeTypeFromFilename,
  normalizeCidValue,
  parseDateSafe,
  stripHtmlToText,
} from './helpers';
import { classifyMessageClass } from './pstAdapter';

export interface ParsedMsgRecord {
  summary: MessageSummary;
  detail: MessageDetail;
  searchText: string;
}

function getMsgCodepageHint(data: FieldsData): number | undefined {
  let internetCp: number | undefined;
  let messageCp: number | undefined;
  for (const prop of data.rawProps ?? []) {
    const tag = prop.propertyTag?.toLowerCase();
    if (tag === '3fde0003' && typeof prop.value === 'number' && prop.value > 0) {
      internetCp = prop.value;
    } else if (tag === '3ffd0003' && typeof prop.value === 'number' && prop.value > 0) {
      messageCp = prop.value;
    }
  }
  return internetCp ?? messageCp;
}

function decodeHtmlField(data: FieldsData): string {
  const codepageHint = getMsgCodepageHint(data);
  if (data.html instanceof Uint8Array && data.html.byteLength > 0) {
    const decoded = decodeSmartHtmlBytes(data.html, codepageHint);
    if (decoded.trim()) return decoded;
  }
  if (data.bodyHtml && data.bodyHtml.trim()) {
    return data.bodyHtml;
  }
  return '';
}

function mapMsgRecipients(recipients: FieldsData[] | undefined): {
  to: EmailAddress[];
  cc: EmailAddress[];
  bcc: EmailAddress[];
} {
  const to: EmailAddress[] = [];
  const cc: EmailAddress[] = [];
  const bcc: EmailAddress[] = [];
  for (const r of recipients ?? []) {
    const addr: EmailAddress = {
      name: decodeMimeWords((r.name || '').trim()),
      address: (r.smtpAddress || r.email || '').trim(),
    };
    if (r.recipType === 'cc') {
      cc.push(addr);
    } else if (r.recipType === 'bcc') {
      bcc.push(addr);
    } else {
      to.push(addr);
    }
  }
  return { to, cc, bcc };
}

function buildMsgMapiProperties(data: FieldsData): MapiPropertyItem[] {
  const items: MapiPropertyItem[] = [];
  for (const prop of data.rawProps ?? []) {
    let valStr = '';
    if (typeof prop.value === 'string') {
      valStr = prop.value;
    } else if (prop.value instanceof Uint8Array) {
      const hex = Array.from(prop.value.subarray(0, 24))
        .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
        .join(' ');
      valStr = `[${prop.value.byteLength} bytes] ${hex}`;
    }
    items.push({
      tag: prop.propertyTag ? `0x${prop.propertyTag}` : prop.propertyLid ? `LID:0x${prop.propertyLid}` : 'Named',
      name: prop.propertyName || prop.propertySet || 'MAPI Property',
      type: prop.propertyTag ? prop.propertyTag.slice(-4) : 'Raw',
      value: valStr.length > 2000 ? `${valStr.slice(0, 2000)}…` : valStr,
    });
  }
  return items;
}

function getMsgRawStringProp(data: FieldsData, prefixHex4: string): string {
  const lower = prefixHex4.toLowerCase();
  for (const prop of data.rawProps ?? []) {
    if (prop.propertyTag?.toLowerCase().startsWith(lower) && typeof prop.value === 'string') {
      const trimmed = prop.value.trim();
      if (trimmed) return trimmed;
    }
  }
  return '';
}

function extractRfcHeader(headers: string, headerName: string): string {
  if (!headers) return '';
  const unfolded = headers.replace(/\r?\n[ \t]+/g, ' ');
  const re = new RegExp(`^${headerName}:\\s*(.+)$`, 'im');
  const m = unfolded.match(re);
  return m ? m[1].trim() : '';
}

function parseReferencesHeader(raw: string): string[] | undefined {
  if (!raw.trim()) return undefined;
  const ids = raw.match(/<[^>]+>/g);
  if (ids && ids.length > 0) return ids;
  const parts = raw.split(/\s+/).filter(Boolean);
  return parts.length > 0 ? parts : undefined;
}

function parseMsgArrayBuffer(
  arrayBuffer: ArrayBuffer,
  meta: {
    id: string;
    archiveId: string;
    folderId: string;
    folderPath: string;
    filename: string;
    size: number;
    lastModified: number;
  },
): ParsedMsgRecord {
  const reader = new MsgReader(arrayBuffer);
  reader.parserConfig = { includeRawProps: true };
  const data = reader.getFileData();

  if (data.error) {
    throw new Error(`Failed to parse MSG file "${meta.filename}": ${data.error}`);
  }

  const msgId = meta.id;
  const senderAddress = (
    data.senderSmtpAddress ||
    data.sentRepresentingSmtpAddress ||
    data.senderEmail ||
    ''
  ).trim();
  const senderName =
    decodeMimeWords((data.senderName || '').trim()) || senderAddress || 'Unknown Sender';
  const { to, cc, bcc } = mapMsgRecipients(data.recipients);
  const { iso, timestamp } = parseDateSafe(
    data.messageDeliveryTime ?? data.clientSubmitTime ?? data.creationTime ?? meta.lastModified,
  );

  const htmlBody = decodeHtmlField(data);
  const textBody = (data.body || '').trim() || (htmlBody ? stripHtmlToText(htmlBody) : '');
  const subject =
    decodeMimeWords((data.subject || '').trim()) ||
    meta.filename.replace(/\.msg$/i, '') ||
    '(No Subject)';
  const toSummary = formatToSummary(to);

  const rawClass = getMsgRawStringProp(data, '001a');
  const itemKind = classifyMessageClass(rawClass);
  const rawTopic = getMsgRawStringProp(data, '0070');
  const headersRaw = data.headers || '';
  const messageIdHeader =
    getMsgRawStringProp(data, '1035') || extractRfcHeader(headersRaw, 'Message-ID') || undefined;
  const inReplyTo =
    getMsgRawStringProp(data, '1042') || extractRfcHeader(headersRaw, 'In-Reply-To') || undefined;
  const rawRefs =
    getMsgRawStringProp(data, '1039') || extractRfcHeader(headersRaw, 'References');
  const references = parseReferencesHeader(rawRefs);

  const attachments: AttachmentItem[] = [];
  const rawAtts = data.attachments ?? [];
  for (let i = 0; i < rawAtts.length; i += 1) {
    const attMeta = rawAtts[i];
    try {
      const attContent = reader.getAttachment(attMeta);
      const filename = (attContent.fileName || attMeta.fileName || `attachment-${i + 1}.bin`).trim();
      const bytes =
        attContent.content instanceof Uint8Array
          ? attContent.content
          : new Uint8Array(attContent.content);
      const contentId = normalizeCidValue(attMeta.pidContentId);
      const mimeType = (attMeta.attachMimeTag || '').trim() || guessMimeTypeFromFilename(filename);

      attachments.push({
        id: `${msgId}:att:${i}`,
        filename,
        mimeType,
        size: bytes.byteLength,
        contentId,
        isInline: Boolean(contentId) || Boolean(attMeta.attachmentHidden),
        data: bytes,
      });
    } catch {
      // Skip unreadable attachment
    }
  }

  const summary: MessageSummary = {
    id: msgId,
    folderId: meta.folderId,
    folderPath: meta.folderPath,
    archiveId: meta.archiveId,
    format: 'msg',
    itemKind,
    subject,
    senderName,
    senderAddress,
    toSummary,
    date: iso,
    timestamp,
    snippet: buildSnippet(textBody, htmlBody),
    hasAttachments: attachments.length > 0,
    isRead: true,
    size: meta.size,
    conversationTopic: rawTopic ? decodeMimeWords(rawTopic) : subject,
    messageIdHeader,
    inReplyTo,
    references,
  };

  const detail: MessageDetail = {
    ...summary,
    from: { name: senderName, address: senderAddress },
    to,
    cc,
    bcc,
    headersRaw,
    htmlBody: htmlBody || undefined,
    textBody: textBody || undefined,
    rawSource: headersRaw || undefined,
    mapiProperties: buildMsgMapiProperties(data),
    attachments,
  };

  const searchText = `${subject}\n${senderName}\n${senderAddress}\n${toSummary}\n${textBody.slice(0, 20000)}`.toLowerCase();

  return { summary, detail, searchText };
}

export async function parseMsgFile(
  file: File,
  archiveId: string,
  folderId: string,
): Promise<ParsedMsgRecord> {
  const arrayBuffer = await file.arrayBuffer();
  return parseMsgArrayBuffer(arrayBuffer, {
    id: `${archiveId}:msg:0`,
    archiveId,
    folderId,
    folderPath: 'Imported Messages',
    filename: file.name,
    size: file.size,
    lastModified: file.lastModified,
  });
}

export async function parseMsgBytes(
  bytes: Uint8Array,
  filename: string,
  id: string,
): Promise<MessageDetail> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const parsed = parseMsgArrayBuffer(copy.buffer, {
    id,
    archiveId: 'embedded',
    folderId: 'embedded',
    folderPath: 'Embedded Message',
    filename,
    size: bytes.byteLength,
    lastModified: Date.now(),
  });
  return parsed.detail;
}
