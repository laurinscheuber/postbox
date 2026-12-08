import type { ItemKind, MessageSummary } from '../types/mail';

export interface ParsedSearchQuery {
  raw: string;
  textTerms: string[];
  excludedTerms: string[];
  fromTerms: string[];
  excludedFromTerms: string[];
  toTerms: string[];
  subjectTerms: string[];
  folderTerms: string[];
  filenameTerms: string[];
  extensions: string[];
  itemKinds: ItemKind[];
  hasAttachment: boolean;
  isUnread?: boolean;
  isStarred?: boolean;
  afterTs: number | null;
  beforeTs: number | null;
  highlightTerms: string[];
  hasAnyCriteria: boolean;
}

function tokenizeQuery(raw: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  const len = raw.length;

  while (i < len) {
    while (i < len && /\s/.test(raw[i])) i += 1;
    if (i >= len) break;

    let token = '';
    while (i < len && !/\s/.test(raw[i])) {
      if (raw[i] === '"') {
        i += 1;
        while (i < len && raw[i] !== '"') {
          token += raw[i];
          i += 1;
        }
        if (i < len && raw[i] === '"') i += 1;
      } else {
        token += raw[i];
        i += 1;
      }
    }
    if (token) tokens.push(token);
  }
  return tokens;
}

function parseDateToken(val: string, endOfDay: boolean): number | null {
  const match = val.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const suffix = endOfDay ? 'T23:59:59.999' : 'T00:00:00.000';
  const ts = new Date(`${val}${suffix}`).getTime();
  return Number.isNaN(ts) ? null : ts;
}

/**
 * Parses Gmail/Outlook-style power search queries:
 * `from:`, `to:`, `subject:`, `folder:`, `has:attachment`, `ext:pdf`, `filename:`,
 * `type:mail|calendar|contact|task`, `after:YYYY-MM-DD`, `before:YYYY-MM-DD`,
 * `is:unread|read|starred`, quoted phrases `"..."`, and `-negation`.
 */
export function parseSearchQuery(raw: string): ParsedSearchQuery {
  const parsed: ParsedSearchQuery = {
    raw,
    textTerms: [],
    excludedTerms: [],
    fromTerms: [],
    excludedFromTerms: [],
    toTerms: [],
    subjectTerms: [],
    folderTerms: [],
    filenameTerms: [],
    extensions: [],
    itemKinds: [],
    hasAttachment: false,
    afterTs: null,
    beforeTs: null,
    highlightTerms: [],
    hasAnyCriteria: false,
  };

  const tokens = tokenizeQuery(raw.trim());
  for (const token of tokens) {
    const isNegated = token.startsWith('-') && token.length > 1;
    const body = isNegated ? token.slice(1) : token;
    const colonIdx = body.indexOf(':');

    if (colonIdx > 0 && colonIdx < body.length - 1) {
      const key = body.slice(0, colonIdx).toLowerCase();
      const val = body.slice(colonIdx + 1).trim();
      const valLower = val.toLowerCase();

      if (key === 'from') {
        if (isNegated) parsed.excludedFromTerms.push(valLower);
        else {
          parsed.fromTerms.push(valLower);
          parsed.highlightTerms.push(val);
        }
        continue;
      }
      if (key === 'to' || key === 'cc') {
        parsed.toTerms.push(valLower);
        parsed.highlightTerms.push(val);
        continue;
      }
      if (key === 'subject') {
        parsed.subjectTerms.push(valLower);
        parsed.highlightTerms.push(val);
        continue;
      }
      if (key === 'folder' || key === 'in') {
        parsed.folderTerms.push(valLower);
        continue;
      }
      if (key === 'has' && (valLower === 'attachment' || valLower === 'attachments')) {
        parsed.hasAttachment = true;
        continue;
      }
      if (key === 'ext') {
        const cleanExt = valLower.replace(/^\./, '');
        if (cleanExt) {
          parsed.extensions.push(cleanExt);
          parsed.hasAttachment = true;
        }
        continue;
      }
      if (key === 'filename' || key === 'file' || key === 'attachment') {
        parsed.filenameTerms.push(valLower);
        parsed.hasAttachment = true;
        continue;
      }
      if (key === 'type') {
        if (valLower === 'mail' || valLower === 'email') parsed.itemKinds.push('mail');
        else if (valLower === 'calendar' || valLower === 'event' || valLower === 'meeting') {
          parsed.itemKinds.push('calendar');
        } else if (valLower === 'contact' || valLower === 'contacts') {
          parsed.itemKinds.push('contact');
        } else if (valLower === 'task' || valLower === 'tasks') {
          parsed.itemKinds.push('task');
        }
        continue;
      }
      if (key === 'after' || key === 'since') {
        const ts = parseDateToken(val, false);
        if (ts !== null) parsed.afterTs = ts;
        continue;
      }
      if (key === 'before' || key === 'until') {
        const ts = parseDateToken(val, true);
        if (ts !== null) parsed.beforeTs = ts;
        continue;
      }
      if (key === 'is') {
        if (valLower === 'unread') parsed.isUnread = !isNegated;
        else if (valLower === 'read') parsed.isUnread = isNegated;
        else if (valLower === 'starred' || valLower === 'bookmarked') {
          parsed.isStarred = !isNegated;
        }
        continue;
      }
    }

    const termLower = body.toLowerCase();
    if (isNegated) {
      parsed.excludedTerms.push(termLower);
    } else if (termLower) {
      parsed.textTerms.push(termLower);
      parsed.highlightTerms.push(body);
    }
  }

  // Deduplicate highlight terms (longest first so substring highlights don't split longer matches)
  const uniqueHighlight = new Map<string, string>();
  for (const t of parsed.highlightTerms) {
    const clean = t.trim();
    if (clean.length >= 2) {
      uniqueHighlight.set(clean.toLowerCase(), clean);
    }
  }
  parsed.highlightTerms = Array.from(uniqueHighlight.values()).toSorted(
    (a, b) => b.length - a.length,
  );

  parsed.hasAnyCriteria =
    parsed.textTerms.length > 0 ||
    parsed.excludedTerms.length > 0 ||
    parsed.fromTerms.length > 0 ||
    parsed.excludedFromTerms.length > 0 ||
    parsed.toTerms.length > 0 ||
    parsed.subjectTerms.length > 0 ||
    parsed.folderTerms.length > 0 ||
    parsed.filenameTerms.length > 0 ||
    parsed.extensions.length > 0 ||
    parsed.itemKinds.length > 0 ||
    parsed.hasAttachment ||
    parsed.isUnread !== undefined ||
    parsed.isStarred !== undefined ||
    parsed.afterTs !== null ||
    parsed.beforeTs !== null;

  return parsed;
}

export interface HeaderMatchResult {
  passesPreFilter: boolean;
  matchesHeaderText: boolean;
  needsAttachmentCheck: boolean;
}

export function evaluateMessageHeaderFilter(
  msg: MessageSummary,
  parsed: ParsedSearchQuery,
  options: {
    hasAttachmentsOnly: boolean;
    fromTs: number | null;
    toTs: number | null;
    starredOnly?: boolean;
    starredSet?: ReadonlySet<string>;
  },
): HeaderMatchResult {
  if ((options.hasAttachmentsOnly || parsed.hasAttachment) && !msg.hasAttachments) {
    return { passesPreFilter: false, matchesHeaderText: false, needsAttachmentCheck: false };
  }

  const effectiveFromTs =
    options.fromTs !== null && parsed.afterTs !== null
      ? Math.max(options.fromTs, parsed.afterTs)
      : (options.fromTs ?? parsed.afterTs);
  const effectiveToTs =
    options.toTs !== null && parsed.beforeTs !== null
      ? Math.min(options.toTs, parsed.beforeTs)
      : (options.toTs ?? parsed.beforeTs);

  if (
    effectiveFromTs !== null &&
    !Number.isNaN(effectiveFromTs) &&
    (msg.timestamp === 0 || msg.timestamp < effectiveFromTs)
  ) {
    return { passesPreFilter: false, matchesHeaderText: false, needsAttachmentCheck: false };
  }
  if (
    effectiveToTs !== null &&
    !Number.isNaN(effectiveToTs) &&
    (msg.timestamp === 0 || msg.timestamp > effectiveToTs)
  ) {
    return { passesPreFilter: false, matchesHeaderText: false, needsAttachmentCheck: false };
  }

  if (parsed.isUnread !== undefined) {
    const msgUnread = !msg.isRead;
    if (msgUnread !== parsed.isUnread) {
      return { passesPreFilter: false, matchesHeaderText: false, needsAttachmentCheck: false };
    }
  }

  const requireStarred = options.starredOnly ? true : parsed.isStarred;
  if (requireStarred !== undefined && options.starredSet) {
    const isMsgStarred = options.starredSet.has(msg.id);
    if (isMsgStarred !== requireStarred) {
      return { passesPreFilter: false, matchesHeaderText: false, needsAttachmentCheck: false };
    }
  }

  if (parsed.itemKinds.length > 0) {
    const kind = msg.itemKind ?? 'mail';
    if (!parsed.itemKinds.includes(kind)) {
      return { passesPreFilter: false, matchesHeaderText: false, needsAttachmentCheck: false };
    }
  }

  const senderHaystack = `${msg.senderName} ${msg.senderAddress}`.toLowerCase();
  for (const term of parsed.fromTerms) {
    if (!senderHaystack.includes(term)) {
      return { passesPreFilter: false, matchesHeaderText: false, needsAttachmentCheck: false };
    }
  }
  for (const term of parsed.excludedFromTerms) {
    if (senderHaystack.includes(term)) {
      return { passesPreFilter: false, matchesHeaderText: false, needsAttachmentCheck: false };
    }
  }

  const toLower = msg.toSummary.toLowerCase();
  for (const term of parsed.toTerms) {
    if (!toLower.includes(term)) {
      return { passesPreFilter: false, matchesHeaderText: false, needsAttachmentCheck: false };
    }
  }

  const subjectLower = msg.subject.toLowerCase();
  for (const term of parsed.subjectTerms) {
    if (!subjectLower.includes(term)) {
      return { passesPreFilter: false, matchesHeaderText: false, needsAttachmentCheck: false };
    }
  }

  const folderLower = msg.folderPath.toLowerCase();
  for (const term of parsed.folderTerms) {
    if (!folderLower.includes(term)) {
      return { passesPreFilter: false, matchesHeaderText: false, needsAttachmentCheck: false };
    }
  }

  const combinedHeader = `${subjectLower}\n${senderHaystack}\n${toLower}\n${(msg.date ?? '').toLowerCase()}\n${msg.snippet.toLowerCase()}`;

  for (const excluded of parsed.excludedTerms) {
    if (combinedHeader.includes(excluded)) {
      return { passesPreFilter: false, matchesHeaderText: false, needsAttachmentCheck: false };
    }
  }

  const needsAttachmentCheck = parsed.extensions.length > 0 || parsed.filenameTerms.length > 0;

  if (parsed.textTerms.length === 0) {
    return { passesPreFilter: true, matchesHeaderText: true, needsAttachmentCheck };
  }

  const allTextInHeader = parsed.textTerms.every((term) => combinedHeader.includes(term));
  return {
    passesPreFilter: true,
    matchesHeaderText: allTextInHeader,
    needsAttachmentCheck,
  };
}

export function matchesAttachmentFilenames(
  filenames: readonly string[],
  parsed: ParsedSearchQuery,
): boolean {
  if (parsed.extensions.length === 0 && parsed.filenameTerms.length === 0) return true;
  if (filenames.length === 0) return false;

  const lowerNames = filenames.map((n) => n.toLowerCase());
  const extMatch =
    parsed.extensions.length === 0 ||
    parsed.extensions.every((ext) => lowerNames.some((n) => n.endsWith(`.${ext}`)));
  if (!extMatch) return false;

  return parsed.filenameTerms.every((term) => lowerNames.some((n) => n.includes(term)));
}

export function matchesBodyTerms(bodyLower: string, parsed: ParsedSearchQuery): boolean {
  for (const excluded of parsed.excludedTerms) {
    if (bodyLower.includes(excluded)) return false;
  }
  return parsed.textTerms.every((term) => bodyLower.includes(term));
}
