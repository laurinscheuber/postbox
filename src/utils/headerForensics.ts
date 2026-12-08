import type { MessageDetail } from '../types/mail';

export type AuthVerdict = 'pass' | 'fail' | 'softfail' | 'neutral' | 'none';

export interface AuthCheck {
  mechanism: 'SPF' | 'DKIM' | 'DMARC';
  verdict: AuthVerdict;
  detail: string;
}

export interface ReceivedHop {
  index: number;
  from: string;
  by: string;
  ip: string;
  protocol: string;
  timestamp: string | null;
  delaySeconds: number | null;
}

export interface ExtractedLink {
  href: string;
  displayText: string;
  hostname: string;
  isMismatched: boolean;
  isIpAddress: boolean;
  isPunycode: boolean;
  suspiciousReason?: string;
}

export interface SecurityAnalysis {
  riskLevel: 'clean' | 'notice' | 'warning';
  authChecks: AuthCheck[];
  fromDomain: string;
  replyToDomain: string;
  returnPathDomain: string;
  replyToMismatch: boolean;
  returnPathMismatch: boolean;
  hops: ReceivedHop[];
  links: ExtractedLink[];
  findings: Array<{ severity: 'warning' | 'notice'; message: string }>;
}

function unfoldHeaders(raw: string): Array<{ name: string; value: string }> {
  if (!raw.trim()) return [];
  const unfolded = raw.replace(/\r?\n[ \t]+/g, ' ');
  const out: Array<{ name: string; value: string }> = [];
  for (const line of unfolded.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const name = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (name) out.push({ name, value });
  }
  return out;
}

function extractEmailDomain(raw: string): string {
  const match = raw.match(/@([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
  return match ? match[1].toLowerCase() : '';
}

function getBaseDomain(domain: string): string {
  const parts = domain.toLowerCase().split('.').filter(Boolean);
  if (parts.length <= 2) return domain.toLowerCase();
  return parts.slice(-2).join('.');
}

function normalizeVerdict(raw: string | undefined): AuthVerdict {
  const v = (raw || '').toLowerCase();
  if (v === 'pass') return 'pass';
  if (v === 'fail' || v === 'hardfail' || v === 'permerror') return 'fail';
  if (v === 'softfail' || v === 'temperror') return 'softfail';
  if (v === 'neutral' || v === 'bestguesspass') return 'neutral';
  return 'none';
}

function parseAuthChecks(headers: Array<{ name: string; value: string }>): AuthCheck[] {
  const authHeaders = headers
    .filter((h) => h.name.toLowerCase() === 'authentication-results')
    .map((h) => h.value);
  const spfHeaders = headers
    .filter((h) => h.name.toLowerCase() === 'received-spf')
    .map((h) => h.value);

  const combinedAuth = authHeaders.join(' ; ');

  const findMechanism = (mech: 'spf' | 'dkim' | 'dmarc'): { verdict: AuthVerdict; detail: string } => {
    const re = new RegExp(`\\b${mech}\\s*=\\s*([a-zA-Z]+)([^;]*)`, 'i');
    const match = combinedAuth.match(re);
    if (match) {
      return {
        verdict: normalizeVerdict(match[1]),
        detail: `${match[1]}${match[2] ? ` ${match[2].trim()}` : ''}`.trim().slice(0, 140),
      };
    }
    if (mech === 'spf' && spfHeaders.length > 0) {
      const spfMatch = spfHeaders[0].match(/^([a-zA-Z]+)(.*)/);
      if (spfMatch) {
        return {
          verdict: normalizeVerdict(spfMatch[1]),
          detail: spfHeaders[0].slice(0, 140),
        };
      }
    }
    return { verdict: 'none', detail: 'No authentication header found' };
  };

  const spf = findMechanism('spf');
  const dkim = findMechanism('dkim');
  const dmarc = findMechanism('dmarc');

  return [
    { mechanism: 'SPF', verdict: spf.verdict, detail: spf.detail },
    { mechanism: 'DKIM', verdict: dkim.verdict, detail: dkim.detail },
    { mechanism: 'DMARC', verdict: dmarc.verdict, detail: dmarc.detail },
  ];
}

function parseReceivedHops(headers: Array<{ name: string; value: string }>): ReceivedHop[] {
  const receivedValues = headers
    .filter((h) => h.name.toLowerCase() === 'received')
    .map((h) => h.value)
    .toReversed(); // Chronological: sender -> recipient

  const parsed: Array<Omit<ReceivedHop, 'index' | 'delaySeconds'> & { tsMs: number | null }> = [];

  for (const val of receivedValues) {
    const fromMatch = val.match(/\bfrom\s+([^\s(;]+)/i);
    const byMatch = val.match(/\bby\s+([^\s(;]+)/i);
    const withMatch = val.match(/\bwith\s+([A-Za-z0-9/_-]+)/i);
    const ipMatch = val.match(
      /\[(\d{1,3}(?:\.\d{1,3}){3}|(?:[0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4})\]/,
    );
    const semiIdx = val.lastIndexOf(';');
    let timestamp: string | null = null;
    let tsMs: number | null = null;
    if (semiIdx !== -1) {
      const dateStr = val.slice(semiIdx + 1).trim();
      const d = new Date(dateStr);
      if (!Number.isNaN(d.getTime())) {
        timestamp = d.toISOString();
        tsMs = d.getTime();
      }
    }

    parsed.push({
      from: fromMatch?.[1] ?? '—',
      by: byMatch?.[1] ?? '—',
      ip: ipMatch?.[1] ?? '',
      protocol: withMatch?.[1] ?? '',
      timestamp,
      tsMs,
    });
  }

  return parsed.map((hop, idx) => {
    const prevTs = idx > 0 ? parsed[idx - 1].tsMs : null;
    const delaySeconds =
      prevTs !== null && hop.tsMs !== null ? Math.round((hop.tsMs - prevTs) / 1000) : null;
    return {
      index: idx + 1,
      from: hop.from,
      by: hop.by,
      ip: hop.ip,
      protocol: hop.protocol,
      timestamp: hop.timestamp,
      delaySeconds,
    };
  });
}

function extractHost(urlStr: string): string {
  try {
    return new URL(urlStr).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function isIpHost(host: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(':');
}

function extractLinks(htmlBody?: string, textBody?: string): ExtractedLink[] {
  const seen = new Set<string>();
  const results: ExtractedLink[] = [];

  const pushLink = (href: string, displayText: string) => {
    const trimmed = href.trim();
    if (!/^https?:\/\//i.test(trimmed)) return;
    const key = `${trimmed}::${displayText.trim()}`;
    if (seen.has(key)) return;
    seen.add(key);

    const hostname = extractHost(trimmed);
    const isIpAddress = isIpHost(hostname);
    const isPunycode = hostname.includes('xn--');

    let isMismatched = false;
    let suspiciousReason: string | undefined;

    const cleanDisplay = displayText.trim();
    const displayUrlMatch = cleanDisplay.match(/^(?:https?:\/\/)?([a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+)(?:\/|$)/i);
    if (displayUrlMatch && hostname) {
      const displayHost = displayUrlMatch[1].toLowerCase();
      if (getBaseDomain(displayHost) !== getBaseDomain(hostname)) {
        isMismatched = true;
        suspiciousReason = `Link text shows ${displayHost}, but points to ${hostname}`;
      }
    }

    if (isIpAddress && !suspiciousReason) {
      suspiciousReason = 'Link points directly to a numeric IP address';
    } else if (isPunycode && !suspiciousReason) {
      suspiciousReason = 'Hostname uses Punycode (potential homograph domain)';
    }

    results.push({
      href: trimmed,
      displayText: cleanDisplay || trimmed,
      hostname,
      isMismatched,
      isIpAddress,
      isPunycode,
      suspiciousReason,
    });
  };

  if (htmlBody) {
    const anchorRe = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi;
    let m: RegExpExecArray | null;
    while ((m = anchorRe.exec(htmlBody)) !== null) {
      const href = m[1] ?? m[2] ?? m[3] ?? '';
      const text = (m[4] ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      pushLink(href, text);
    }
  }

  if (textBody) {
    const urlRe = /https?:\/\/[^\s<>"')\]]+/gi;
    let m: RegExpExecArray | null;
    while ((m = urlRe.exec(textBody)) !== null) {
      pushLink(m[0], m[0]);
    }
  }

  return results.slice(0, 200);
}

export function analyzeMessageSecurity(detail: MessageDetail): SecurityAnalysis {
  const headers = unfoldHeaders(detail.headersRaw || detail.rawSource || '');
  const authChecks = parseAuthChecks(headers);
  const hops = parseReceivedHops(headers);
  const links = extractLinks(detail.htmlBody, detail.textBody);

  const fromDomain = extractEmailDomain(detail.from.address || '');
  const replyToHeader = headers.find((h) => h.name.toLowerCase() === 'reply-to')?.value ?? '';
  const returnPathHeader = headers.find((h) => h.name.toLowerCase() === 'return-path')?.value ?? '';
  const replyToDomain = extractEmailDomain(replyToHeader);
  const returnPathDomain = extractEmailDomain(returnPathHeader);

  const replyToMismatch = Boolean(
    fromDomain && replyToDomain && getBaseDomain(fromDomain) !== getBaseDomain(replyToDomain),
  );
  const returnPathMismatch = Boolean(
    fromDomain && returnPathDomain && getBaseDomain(fromDomain) !== getBaseDomain(returnPathDomain),
  );

  const findings: Array<{ severity: 'warning' | 'notice'; message: string }> = [];

  for (const check of authChecks) {
    if (check.verdict === 'fail') {
      findings.push({
        severity: 'warning',
        message: `${check.mechanism} check failed (${check.detail})`,
      });
    } else if (check.verdict === 'softfail') {
      findings.push({
        severity: 'notice',
        message: `${check.mechanism} returned softfail (${check.detail})`,
      });
    }
  }

  if (replyToMismatch) {
    findings.push({
      severity: 'warning',
      message: `Reply-To domain (${replyToDomain}) differs from sender domain (${fromDomain})`,
    });
  }

  if (returnPathMismatch) {
    findings.push({
      severity: 'notice',
      message: `Return-Path domain (${returnPathDomain}) differs from sender domain (${fromDomain})`,
    });
  }

  const mismatchedLinks = links.filter((l) => l.isMismatched);
  if (mismatchedLinks.length > 0) {
    findings.push({
      severity: 'warning',
      message: `${mismatchedLinks.length} ${mismatchedLinks.length === 1 ? 'link has' : 'links have'} mismatched visible text vs target domain`,
    });
  }

  const ipOrPunyLinks = links.filter((l) => !l.isMismatched && (l.isIpAddress || l.isPunycode));
  if (ipOrPunyLinks.length > 0) {
    findings.push({
      severity: 'notice',
      message: `${ipOrPunyLinks.length} ${ipOrPunyLinks.length === 1 ? 'link uses' : 'links use'} an IP literal or Punycode domain`,
    });
  }

  const hasWarning = findings.some((f) => f.severity === 'warning');
  const hasNotice = findings.some((f) => f.severity === 'notice');

  return {
    riskLevel: hasWarning ? 'warning' : hasNotice ? 'notice' : 'clean',
    authChecks,
    fromDomain,
    replyToDomain,
    returnPathDomain,
    replyToMismatch,
    returnPathMismatch,
    hops,
    links,
    findings,
  };
}
