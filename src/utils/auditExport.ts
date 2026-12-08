import { toBlobPart } from './formatters';

export interface AuditMessageRow {
  id: string;
  dateUtc: string;
  folderPath: string;
  itemKind: string;
  fromName: string;
  fromAddress: string;
  to: string;
  cc: string;
  subject: string;
  attachmentCount: number;
  attachmentNames: string;
  messageIdHeader: string;
  sizeBytes: number;
  sha256: string;
}

const textEncoder = new TextEncoder();

export async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const hashBuffer = await crypto.subtle.digest('SHA-256', toBlobPart(bytes) as BufferSource);
  const hashArray = new Uint8Array(hashBuffer);
  let hex = '';
  for (let i = 0; i < hashArray.byteLength; i += 1) {
    hex += hashArray[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function escapeCsvCell(value: string | number): string {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Generates an RFC 4180 UTF-8 CSV audit report with a leading BOM (`\uFEFF`) so
 * Excel preserves German umlauts (`öäüß€`) cleanly on open.
 */
export function buildAuditCsv(rows: readonly AuditMessageRow[]): Uint8Array {
  const header = [
    'Date (UTC)',
    'Folder',
    'Type',
    'From Name',
    'From Address',
    'To',
    'CC',
    'Subject',
    'Attachments',
    'Attachment Names',
    'Message-ID',
    'Size (Bytes)',
    'SHA-256 (.eml)',
  ].join(',');

  const bodyLines = rows.map((r) =>
    [
      r.dateUtc,
      r.folderPath,
      r.itemKind,
      r.fromName,
      r.fromAddress,
      r.to,
      r.cc,
      r.subject,
      r.attachmentCount,
      r.attachmentNames,
      r.messageIdHeader,
      r.sizeBytes,
      r.sha256,
    ]
      .map(escapeCsvCell)
      .join(','),
  );

  return textEncoder.encode(`\uFEFF${[header, ...bodyLines].join('\r\n')}\r\n`);
}

export function buildAuditJson(
  rows: readonly AuditMessageRow[],
  archiveNames: readonly string[],
): Uint8Array {
  const payload = {
    tool: 'Postbox (Local Zero-Upload Mail Archive Viewer)',
    exportedAt: new Date().toISOString(),
    archives: archiveNames,
    count: rows.length,
    messages: rows,
  };
  return textEncoder.encode(`${JSON.stringify(payload, null, 2)}\n`);
}
