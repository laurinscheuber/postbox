import type { MessageDetail } from '../types/mail';

const textEncoder = new TextEncoder();

function escapeIcsText(val: string): string {
  return val
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function formatIcsUtc(iso: string | null): string {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return '19700101T000000Z';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(
    d.getUTCHours(),
  )}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

function formatIcsDateOnly(iso: string | null): string {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return '19700101';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
}

function foldIcsLine(line: string): string {
  if (line.length <= 74) return line;
  const parts: string[] = [];
  let cursor = 0;
  while (cursor < line.length) {
    const chunkLen = cursor === 0 ? 74 : 73;
    parts.push((cursor === 0 ? '' : ' ') + line.slice(cursor, cursor + chunkLen));
    cursor += chunkLen;
  }
  return parts.join('\r\n');
}

export function serializeCalendarToIcs(detail: MessageDetail): Uint8Array {
  const ev = detail.calendarEvent;
  const uid = `${detail.id.replace(/[^a-zA-Z0-9._-]/g, '-')}@postbox.local`;
  const startIso = ev?.startDate ?? detail.date;
  const endIso = ev?.endDate ?? startIso;
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Postbox//Local Mail Archive Viewer//EN',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${formatIcsUtc(detail.date)}`,
  ];

  if (ev?.allDay) {
    lines.push(`DTSTART;VALUE=DATE:${formatIcsDateOnly(startIso)}`);
    lines.push(`DTEND;VALUE=DATE:${formatIcsDateOnly(endIso)}`);
  } else {
    lines.push(`DTSTART:${formatIcsUtc(startIso)}`);
    lines.push(`DTEND:${formatIcsUtc(endIso)}`);
  }

  lines.push(`SUMMARY:${escapeIcsText(detail.subject || 'Untitled Event')}`);
  if (ev?.location) {
    lines.push(`LOCATION:${escapeIcsText(ev.location)}`);
  }
  if (detail.from.address) {
    const cn = detail.from.name ? `;CN="${detail.from.name.replace(/"/g, '')}"` : '';
    lines.push(`ORGANIZER${cn}:mailto:${detail.from.address}`);
  }
  for (const recipient of [...detail.to, ...detail.cc]) {
    if (!recipient.address) continue;
    const cn = recipient.name ? `;CN="${recipient.name.replace(/"/g, '')}"` : '';
    lines.push(`ATTENDEE${cn}:mailto:${recipient.address}`);
  }
  if (detail.textBody) {
    lines.push(`DESCRIPTION:${escapeIcsText(detail.textBody.slice(0, 8000))}`);
  }

  lines.push('END:VEVENT', 'END:VCALENDAR', '');
  return textEncoder.encode(lines.map(foldIcsLine).join('\r\n'));
}

function escapeVcfValue(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/\r\n|\r|\n/g, '\\n').replace(/;/g, '\\;').replace(/,/g, '\\,');
}

export function serializeContactToVcf(detail: MessageDetail): Uint8Array {
  const c = detail.contactInfo;
  const fullName = c?.displayName || detail.subject || 'Unnamed Contact';
  const lines: string[] = [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `FN:${escapeVcfValue(fullName)}`,
    `N:${escapeVcfValue(c?.surname || '')};${escapeVcfValue(c?.givenName || '')};;;`,
  ];

  if (c?.company || c?.department) {
    lines.push(`ORG:${escapeVcfValue(c.company || '')};${escapeVcfValue(c.department || '')}`);
  }
  if (c?.jobTitle) {
    lines.push(`TITLE:${escapeVcfValue(c.jobTitle)}`);
  }
  for (const email of c?.emails ?? []) {
    lines.push(`EMAIL;TYPE=INTERNET:${email}`);
  }
  for (const phone of c?.phones ?? []) {
    const type = phone.label.toUpperCase().includes('MOBILE')
      ? 'CELL'
      : phone.label.toUpperCase().includes('HOME')
        ? 'HOME'
        : 'WORK';
    lines.push(`TEL;TYPE=${type}:${phone.number}`);
  }
  if (c?.website) {
    lines.push(`URL:${c.website}`);
  }
  if (c?.address) {
    lines.push(`ADR;TYPE=WORK:;;${escapeVcfValue(c.address)};;;;`);
  }
  if (detail.textBody) {
    lines.push(`NOTE:${escapeVcfValue(detail.textBody.slice(0, 4000))}`);
  }
  lines.push('END:VCARD', '');

  return textEncoder.encode(lines.join('\r\n'));
}
