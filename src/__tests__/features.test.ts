// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { classifyAttachmentPreview } from '../components/AttachmentPreviewDialog';
import type { MessageDetail, MessageSummary } from '../types/mail';
import { buildAuditCsv, buildAuditJson, computeSha256Hex } from '../utils/auditExport';
import { analyzeMessageSecurity } from '../utils/headerForensics';
import {
  applyDomSearchHighlights,
  buildFoldedMatchSnippet,
  splitHighlightSegments,
} from '../utils/highlightText';
import { serializeCalendarToIcs, serializeContactToVcf } from '../utils/icsVcfSerializer';
import {
  evaluateMessageHeaderFilter,
  extractQueryOperatorTokens,
  folderPathCouldMatchQuery,
  matchesAttachmentFilenames,
  matchesBodyTerms,
  matchesClauseBody,
  parseSearchQuery,
  removeTokenFromQuery,
} from '../utils/searchQuery';
import { sortMessages } from '../utils/sortMessages';
import { groupMessagesIntoThreads, normalizeSubjectTopic } from '../utils/threadMessages';
import { classifyMessageClass } from '../worker/parsers/pstAdapter';

function makeSummary(overrides: Partial<MessageSummary> = {}): MessageSummary {
  return {
    id: 'm-1',
    folderId: 'f-inbox',
    folderPath: 'Archive / Inbox',
    archiveId: 'arch-1',
    format: 'pst',
    itemKind: 'mail',
    subject: 'Quartalsbericht Q4 für Zürich',
    senderName: 'Anna Müller',
    senderAddress: 'anna.mueller@example.ch',
    toSummary: 'laurin@scheuber.dev',
    date: '2026-05-15T10:30:00.000Z',
    timestamp: Date.parse('2026-05-15T10:30:00.000Z'),
    snippet: 'Anbei der Prüfbericht zur Freigabe.',
    hasAttachments: true,
    isRead: false,
    size: 4096,
    ...overrides,
  };
}

function makeDetail(overrides: Partial<MessageDetail> = {}): MessageDetail {
  const base = makeSummary(overrides);
  return {
    ...base,
    from: { name: base.senderName, address: base.senderAddress },
    to: [{ name: 'Laurin', address: 'laurin@scheuber.dev' }],
    cc: [],
    bcc: [],
    headersRaw: '',
    attachments: [],
    ...overrides,
  };
}

describe('Power Search Operators & Highlighting', () => {
  it('parses operators, quoted phrases, negations, and dates', () => {
    const q = parseSearchQuery(
      'from:mueller to:scheuber subject:"Quartalsbericht Q4" ext:pdf has:attachment is:unread is:starred type:mail after:2026-01-01 before:2026-12-31 -spam "Prüfbericht"',
    );
    expect(q.fromTerms).toEqual(['mueller']);
    expect(q.toTerms).toEqual(['scheuber']);
    expect(q.subjectTerms).toEqual(['quartalsbericht q4']);
    expect(q.extensions).toEqual(['pdf']);
    expect(q.hasAttachment).toBe(true);
    expect(q.isUnread).toBe(true);
    expect(q.isStarred).toBe(true);
    expect(q.itemKinds).toEqual(['mail']);
    expect(q.excludedTerms).toEqual(['spam']);
    expect(q.textTerms).toEqual(['prufbericht']);
    expect(q.highlightTerms).toContain('Prüfbericht');
    expect(q.afterTs).not.toBeNull();
    expect(q.beforeTs).not.toBeNull();

    const msg = makeSummary();
    const res = evaluateMessageHeaderFilter(msg, q, {
      hasAttachmentsOnly: false,
      fromTs: null,
      toTs: null,
      starredSet: new Set(['m-1']),
    });
    expect(res.passesPreFilter).toBe(true);
    expect(res.matchesHeaderText).toBe(true);
    expect(res.needsAttachmentCheck).toBe(true);

    expect(matchesAttachmentFilenames(['Rechnung_2026.PDF', 'notes.txt'], q)).toBe(true);
    expect(matchesAttachmentFilenames(['notes.txt'], q)).toBe(false);
    expect(matchesBodyTerms('hier ist der prüfbericht ohne probleme', q)).toBe(true);
    expect(matchesBodyTerms('hier ist der prüfbericht aber spam', q)).toBe(false);
  });

  it('rejects excluded senders and non-matching item types', () => {
    const q = parseSearchQuery('-from:noreply type:calendar');
    const mail = makeSummary({ itemKind: 'mail', senderAddress: 'team@example.ch' });
    const cal = makeSummary({ itemKind: 'calendar', senderAddress: 'team@example.ch' });
    const noreplyCal = makeSummary({ itemKind: 'calendar', senderAddress: 'noreply@example.ch' });

    expect(
      evaluateMessageHeaderFilter(mail, q, {
        hasAttachmentsOnly: false,
        fromTs: null,
        toTs: null,
      }).passesPreFilter,
    ).toBe(false);
    expect(
      evaluateMessageHeaderFilter(cal, q, {
        hasAttachmentsOnly: false,
        fromTs: null,
        toTs: null,
      }).passesPreFilter,
    ).toBe(true);
    expect(
      evaluateMessageHeaderFilter(noreplyCal, q, {
        hasAttachmentsOnly: false,
        fromTs: null,
        toTs: null,
      }).passesPreFilter,
    ).toBe(false);
  });

  it('highlights search terms via splitHighlightSegments and DOM TreeWalker fallback', () => {
    const segs = splitHighlightSegments('Quartalsbericht für Zürich', ['Zürich', 'Quartal']);
    expect(segs.filter((s) => s.highlighted).map((s) => s.text)).toEqual(['Quartal', 'Zürich']);

    const div = document.createElement('div');
    div.textContent = 'Prüfbericht für Zürich und Bern an der Bahnhofstraße';
    const ctrl = applyDomSearchHighlights(div, document, window, ['Zuerich', 'strasse']);
    expect(ctrl.count).toBe(2);
    const marks = div.querySelectorAll('mark.pb-search-mark');
    expect(marks.length).toBe(2);
    expect(marks[0].textContent).toBe('Zürich');
    expect(marks[1].textContent).toBe('straße');

    ctrl.focusMatch(0);
    expect(marks[0].classList.contains('pb-search-mark-active')).toBe(true);
    ctrl.focusMatch(1);
    expect(marks[0].classList.contains('pb-search-mark-active')).toBe(false);
    expect(marks[1].classList.contains('pb-search-mark-active')).toBe(true);

    ctrl.cleanup();
    expect(div.querySelectorAll('mark.pb-search-mark').length).toBe(0);
    expect(div.textContent).toBe('Prüfbericht für Zürich und Bern an der Bahnhofstraße');
  });

  it('matches German umlauts/digraphs, OR groups, flexible dates, sizes, and combined subject+body queries', () => {
    const msg = makeSummary({
      id: 'm-de',
      subject: 'Rechnung für Zürich — Bahnhofstraße 10',
      senderName: 'Anna Müller',
      senderAddress: 'anna.mueller@example.ch',
      snippet: 'Kurzinfo',
      size: 6 * 1024 * 1024,
      date: '2026-05-15T10:30:00.000Z',
      timestamp: Date.parse('2026-05-15T10:30:00.000Z'),
    });

    // Umlaut & digraph tolerance (mueller -> Müller, zuerich -> Zürich, strasse -> straße)
    const umlautQ = parseSearchQuery('from:muller zuerich bahnhofstrasse larger:5mb after:2026-05');
    const umlautEval = evaluateMessageHeaderFilter(msg, umlautQ, {
      hasAttachmentsOnly: false,
      fromTs: null,
      toTs: null,
    });
    expect(umlautEval.passesPreFilter).toBe(true);
    expect(umlautEval.matchesHeaderText).toBe(true);

    // Boolean OR binds free-text alternatives tightly while preserving shared operators
    const orQ = parseSearchQuery('offerte OR rechnung ext:docx|pdf');
    expect(orQ.clauses).toHaveLength(1);
    expect(
      evaluateMessageHeaderFilter(msg, orQ, {
        hasAttachmentsOnly: false,
        fromTs: null,
        toTs: null,
      }).matchesHeaderText,
    ).toBe(true);
    expect(matchesAttachmentFilenames(['beleg.pdf'], orQ)).toBe(true);
    expect(matchesAttachmentFilenames(['photo.png'], orQ)).toBe(false);

    // Heterogeneous operator OR splits into independent top-level clauses
    const heteroOrQ = parseSearchQuery('from:someoneelse OR to:scheuber');
    expect(heteroOrQ.clauses).toHaveLength(2);
    expect(
      evaluateMessageHeaderFilter(msg, heteroOrQ, {
        hasAttachmentsOnly: false,
        fromTs: null,
        toTs: null,
      }).matchesHeaderText,
    ).toBe(true);

    // Combined subject + body query: "rechnung" in subject, "geheimwort" only in body
    const splitQ = parseSearchQuery('rechnung geheimwort');
    const splitEval = evaluateMessageHeaderFilter(msg, splitQ, {
      hasAttachmentsOnly: false,
      fromTs: null,
      toTs: null,
    });
    expect(splitEval.passesPreFilter).toBe(true);
    expect(splitEval.matchesHeaderText).toBe(false);
    expect(splitEval.needsBodyCheck).toBe(true);
    expect(splitEval.candidateClauses[0].missingTextTerms.flat().map((t) => t.raw)).toEqual([
      'geheimwort',
    ]);
    const bodyHit = matchesClauseBody(
      'Der Text enthält das Geheimwort für die Prüfung.',
      splitEval.candidateClauses[0],
    );
    expect(bodyHit.matched).toBe(true);
    expect(buildFoldedMatchSnippet('Hallo aus Zürich, Geheimwort hier!', ['geheimwort'])).toContain(
      'Geheimwort',
    );

    // Explicit body: operator triggers requiresBodySearch automatically
    const explicitBodyQ = parseSearchQuery('body:vertragsnummer');
    expect(explicitBodyQ.requiresBodySearch).toBe(true);

    // Folder pruning & relative date filtering
    const folderQ = parseSearchQuery('folder:inbox -folder:trash newer_than:30d', Date.parse('2026-06-01T00:00:00.000Z'));
    expect(folderPathCouldMatchQuery('Archive / Inbox', folderQ)).toBe(true);
    expect(folderPathCouldMatchQuery('Archive / Trash', folderQ)).toBe(false);
    expect(
      evaluateMessageHeaderFilter(msg, folderQ, {
        hasAttachmentsOnly: false,
        fromTs: null,
        toTs: null,
      }).passesPreFilter,
    ).toBe(true);

    // Active operator chip extraction & removal
    const ops = extractQueryOperatorTokens('from:mueller ext:pdf "Q4 report" larger:5mb');
    expect(ops.map((o) => o.rawToken)).toEqual(['from:mueller', 'ext:pdf', 'larger:5mb']);
    expect(removeTokenFromQuery('from:mueller ext:pdf "Q4 report"', 'ext:pdf')).toBe(
      'from:mueller "Q4 report"',
    );
  });

  it('ranks exact subject matches above sender/snippet matches in relevance sort', () => {
    const q = parseSearchQuery('Quartalsbericht');
    const exactSubject = makeSummary({
      id: 'm-exact',
      subject: 'Quartalsbericht',
      senderName: 'Other',
      snippet: 'Details inside',
      timestamp: Date.parse('2025-01-01T00:00:00.000Z'),
    });
    const snippetOnly = makeSummary({
      id: 'm-snippet',
      subject: 'Weekly Update',
      senderName: 'Other',
      snippet: 'See attached Quartalsbericht soon',
      timestamp: Date.parse('2026-05-20T00:00:00.000Z'),
    });

    const e1 = evaluateMessageHeaderFilter(exactSubject, q, {
      hasAttachmentsOnly: false,
      fromTs: null,
      toTs: null,
    });
    const e2 = evaluateMessageHeaderFilter(snippetOnly, q, {
      hasAttachmentsOnly: false,
      fromTs: null,
      toTs: null,
    });

    const ranked = sortMessages(
      [
        { ...snippetOnly, searchScore: e2.score },
        { ...exactSubject, searchScore: e1.score },
      ],
      'relevance',
    );
    expect(ranked.map((m) => m.id)).toEqual(['m-exact', 'm-snippet']);
  });
});

describe('Conversation Thread Grouping', () => {
  it('groups German AW:/WG:/Re: replies and RFC References chronologically', () => {
    expect(normalizeSubjectTopic('AW: Re: WG: [EXT] Vertragsentwurf 2026')).toBe(
      'vertragsentwurf 2026',
    );

    const m1 = makeSummary({
      id: 'm1',
      subject: 'Vertragsentwurf 2026',
      date: '2026-05-10T08:00:00.000Z',
      timestamp: Date.parse('2026-05-10T08:00:00.000Z'),
      messageIdHeader: '<root-1@example.ch>',
      senderName: 'Alice',
      isRead: true,
    });
    const m2 = makeSummary({
      id: 'm2',
      subject: 'AW: Vertragsentwurf 2026',
      date: '2026-05-11T09:00:00.000Z',
      timestamp: Date.parse('2026-05-11T09:00:00.000Z'),
      inReplyTo: '<root-1@example.ch>',
      messageIdHeader: '<reply-2@example.ch>',
      senderName: 'Bob',
      isRead: false,
    });
    const m3 = makeSummary({
      id: 'm3',
      subject: 'Ganz anderes Thema (linked via References)',
      date: '2026-05-12T10:00:00.000Z',
      timestamp: Date.parse('2026-05-12T10:00:00.000Z'),
      references: ['<root-1@example.ch>', '<reply-2@example.ch>'],
      senderName: 'Clara',
      isRead: true,
    });
    const separate = makeSummary({
      id: 'm4',
      subject: 'Unabhängige Nachricht',
      date: '2026-05-09T12:00:00.000Z',
      timestamp: Date.parse('2026-05-09T12:00:00.000Z'),
      senderName: 'David',
    });

    const threads = groupMessagesIntoThreads([m2, separate, m3, m1], 'desc');
    expect(threads).toHaveLength(2);
    expect(threads[0].messages.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
    expect(threads[0].latestMessage.id).toBe('m3');
    expect(threads[0].unreadCount).toBe(1);
    expect(threads[0].participants).toEqual(['Alice', 'Bob', 'Clara']);
    expect(threads[1].messages.map((m) => m.id)).toEqual(['m4']);
  });
});

describe('Header & Phishing Forensics', () => {
  it('detects SPF/DMARC failure, Reply-To mismatch, relay hop delays, and spoofed links', () => {
    const detail = makeDetail({
      from: { name: 'Bank Support', address: 'security@trusted-bank.ch' },
      headersRaw: [
        'Received: from mx2.receiver.ch ([203.0.113.20]) by inbox.receiver.ch with ESMTPS; Thu, 19 Nov 2026 08:15:30 +0000',
        'Received: from smtp.evil-host.example ([198.51.100.44]) by mx2.receiver.ch with SMTP; Thu, 19 Nov 2026 08:15:00 +0000',
        'Authentication-Results: mx2.receiver.ch; spf=fail smtp.mailfrom=evil.example; dkim=pass header.d=evil.example; dmarc=fail',
        'Reply-To: Attacker <collect@phish-reply.example>',
        'Return-Path: <bounce@mailer-evil.example>',
      ].join('\r\n'),
      htmlBody:
        '<p>Verify at <a href="https://login-evil.example/steal">https://trusted-bank.ch/login</a> or <a href="https://xn--pypal-4ve.example/a">PayPal</a> or <a href="http://198.51.100.7/x">direct</a></p>',
    });

    const report = analyzeMessageSecurity(detail);
    expect(report.riskLevel).toBe('warning');
    expect(report.authChecks.find((c) => c.mechanism === 'SPF')?.verdict).toBe('fail');
    expect(report.authChecks.find((c) => c.mechanism === 'DKIM')?.verdict).toBe('pass');
    expect(report.authChecks.find((c) => c.mechanism === 'DMARC')?.verdict).toBe('fail');
    expect(report.replyToMismatch).toBe(true);
    expect(report.returnPathMismatch).toBe(true);

    expect(report.hops).toHaveLength(2);
    expect(report.hops[0].from).toBe('smtp.evil-host.example');
    expect(report.hops[0].ip).toBe('198.51.100.44');
    expect(report.hops[1].delaySeconds).toBe(30);

    expect(report.links).toHaveLength(3);
    expect(report.links[0].isMismatched).toBe(true);
    expect(report.links[1].isPunycode).toBe(true);
    expect(report.links[2].isIpAddress).toBe(true);
  });
});

describe('PIM Classification & .ics / .vcf Serialization', () => {
  it('classifies MAPI IPM message classes correctly', () => {
    expect(classifyMessageClass('IPM.Note')).toBe('mail');
    expect(classifyMessageClass('IPM.Appointment')).toBe('calendar');
    expect(classifyMessageClass('IPM.Schedule.Meeting.Request')).toBe('calendar');
    expect(classifyMessageClass('IPM.Contact')).toBe('contact');
    expect(classifyMessageClass('IPM.Task')).toBe('task');
  });

  it('serializes calendar appointments to RFC 5545 .ics and contacts to vCard 3.0 .vcf', () => {
    const calDetail = makeDetail({
      itemKind: 'calendar',
      subject: 'Projekt-Review Zürich',
      calendarEvent: {
        startDate: '2026-06-01T09:00:00.000Z',
        endDate: '2026-06-01T10:30:00.000Z',
        location: 'Sitzungszimmer Säntis, 3. OG',
        allDay: false,
        organizer: 'Anna Müller',
      },
      textBody: 'Agenda:\n1. Rückblick\n2. Nächste Schritte',
    });
    const icsText = new TextDecoder().decode(serializeCalendarToIcs(calDetail));
    expect(icsText).toContain('BEGIN:VCALENDAR');
    expect(icsText).toContain('BEGIN:VEVENT');
    expect(icsText).toContain('DTSTART:20260601T090000Z');
    expect(icsText).toContain('DTEND:20260601T103000Z');
    expect(icsText).toContain('SUMMARY:Projekt-Review Zürich');
    expect(icsText).toContain('LOCATION:Sitzungszimmer Säntis\\, 3. OG');

    const contactDetail = makeDetail({
      itemKind: 'contact',
      contactInfo: {
        displayName: 'Dr. Lukas Bär',
        givenName: 'Lukas',
        surname: 'Bär',
        company: 'Alpen AG',
        jobTitle: 'CTO',
        department: 'Engineering',
        emails: ['lukas.baer@alpen.ch'],
        phones: [{ label: 'Mobile', number: '+41 79 555 01 02' }],
        website: 'https://alpen.ch',
        address: 'Bahnhofstrasse 10, 8001 Zürich',
      },
    });
    const vcfText = new TextDecoder().decode(serializeContactToVcf(contactDetail));
    expect(vcfText).toContain('BEGIN:VCARD');
    expect(vcfText).toContain('FN:Dr. Lukas Bär');
    expect(vcfText).toContain('N:Bär;Lukas;;;');
    expect(vcfText).toContain('ORG:Alpen AG;Engineering');
    expect(vcfText).toContain('EMAIL;TYPE=INTERNET:lukas.baer@alpen.ch');
    expect(vcfText).toContain('TEL;TYPE=CELL:+41 79 555 01 02');
  });
});

describe('Audit / eDiscovery Export & Attachment Classification', () => {
  it('computes SHA-256 hashes and emits BOM-prefixed RFC 4180 CSV and JSON reports', async () => {
    // Official NIST FIPS 180-4 SHA-256 test vector for "abc"
    const abcHash = await computeSha256Hex(new TextEncoder().encode('abc'));
    expect(abcHash).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');

    const hash = await computeSha256Hex(new TextEncoder().encode('postbox'));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);

    const row = {
      id: 'm-1',
      dateUtc: '2026-05-15T10:30:00.000Z',
      folderPath: 'Inbox / Verträge',
      itemKind: 'mail',
      fromName: 'Müller, Anna',
      fromAddress: 'anna@example.ch',
      to: 'laurin@scheuber.dev',
      cc: '',
      subject: 'Angebot "2026" — geprüft',
      attachmentCount: 1,
      attachmentNames: 'vertrag.pdf',
      messageIdHeader: '<msg-1@example.ch>',
      sizeBytes: 2048,
      sha256: hash,
    };

    const csvBytes = buildAuditCsv([row]);
    expect([csvBytes[0], csvBytes[1], csvBytes[2]]).toEqual([0xef, 0xbb, 0xbf]);
    const csvText = new TextDecoder('utf-8', { ignoreBOM: true }).decode(csvBytes);
    expect(csvText.startsWith('\uFEFFDate (UTC),')).toBe(true);
    expect(csvText).toContain('"Müller, Anna"');
    expect(csvText).toContain('"Angebot ""2026"" — geprüft"');
    expect(csvText).toContain(hash);

    const jsonObj = JSON.parse(
      new TextDecoder().decode(buildAuditJson([row], ['company.pst'])),
    );
    expect(jsonObj.count).toBe(1);
    expect(jsonObj.archives).toEqual(['company.pst']);
    expect(jsonObj.messages[0].sha256).toBe(hash);
  });

  it('classifies previewable attachment types safely', () => {
    expect(classifyAttachmentPreview('invoice.pdf', 'application/pdf')).toBe('pdf');
    expect(classifyAttachmentPreview('logo.svg', 'image/svg+xml')).toBe('image');
    expect(classifyAttachmentPreview('report.csv', 'text/csv')).toBe('csv');
    expect(classifyAttachmentPreview('config.json', 'application/json')).toBe('text');
    expect(classifyAttachmentPreview('forwarded.eml', 'message/rfc822')).toBe('embedded');
    expect(classifyAttachmentPreview('nested.msg', 'application/vnd.ms-outlook')).toBe('embedded');
    expect(classifyAttachmentPreview('archive.bin', 'application/octet-stream')).toBe('binary');
  });
});
