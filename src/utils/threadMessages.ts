import type { MessageSortOrder, MessageSummary } from '../types/mail';
import { compareMessagesByDate } from './sortMessages';

export interface ConversationThread {
  id: string;
  subject: string;
  latestMessage: MessageSummary;
  messages: MessageSummary[];
  participants: string[];
  hasAttachments: boolean;
  unreadCount: number;
  latestTimestamp: number;
}

const PREFIX_RE = /^(?:(?:re|fwd|fw|aw|wg|sv|antw|betr|rv)\s*(?:\[\d+\])?:\s*|\[(?:ext|external)\]\s*)+/i;

export function normalizeSubjectTopic(subject: string): string {
  const cleaned = (subject || '').trim().replace(PREFIX_RE, '').replace(/\s+/g, ' ').trim();
  return cleaned.toLowerCase();
}

function normalizeMessageId(id: string | undefined): string {
  if (!id) return '';
  return id.trim().replace(/^<|>$/g, '').toLowerCase();
}

/**
 * Groups messages into conversation threads using RFC `Message-ID` / `In-Reply-To` / `References`
 * first and Outlook `ConversationTopic` / normalized subject (`Re:`/`AW:`/`WG:`/`Fwd:`) second.
 */
export function groupMessagesIntoThreads(
  messages: readonly MessageSummary[],
  order: MessageSortOrder = 'desc',
): ConversationThread[] {
  const count = messages.length;
  if (count === 0) return [];

  const parent = new Int32Array(count);
  for (let i = 0; i < count; i += 1) parent[i] = i;

  const find = (x: number): number => {
    let root = x;
    while (parent[root] !== root) root = parent[root];
    let cur = x;
    while (parent[cur] !== root) {
      const next = parent[cur];
      parent[cur] = root;
      cur = next;
    }
    return root;
  };

  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const byMsgId = new Map<string, number>();
  const byTopic = new Map<string, number>();

  for (let i = 0; i < count; i += 1) {
    const m = messages[i];
    const mid = normalizeMessageId(m.messageIdHeader);
    if (mid) {
      const prev = byMsgId.get(mid);
      if (prev !== undefined) union(prev, i);
      else byMsgId.set(mid, i);
    }
  }

  for (let i = 0; i < count; i += 1) {
    const m = messages[i];
    const replyTo = normalizeMessageId(m.inReplyTo);
    if (replyTo) {
      const target = byMsgId.get(replyTo);
      if (target !== undefined) union(target, i);
    }
    if (m.references) {
      for (const ref of m.references) {
        const cleanRef = normalizeMessageId(ref);
        if (!cleanRef) continue;
        const target = byMsgId.get(cleanRef);
        if (target !== undefined) union(target, i);
      }
    }

    const topicSource = m.conversationTopic?.trim() || m.subject;
    const topicKey = normalizeSubjectTopic(topicSource);
    if (topicKey.length >= 3 && topicKey !== '(no subject)') {
      const prev = byTopic.get(topicKey);
      if (prev !== undefined) union(prev, i);
      else byTopic.set(topicKey, i);
    }
  }

  const buckets = new Map<number, MessageSummary[]>();
  for (let i = 0; i < count; i += 1) {
    const root = find(i);
    const list = buckets.get(root);
    if (list) list.push(messages[i]);
    else buckets.set(root, [messages[i]]);
  }

  const threads: ConversationThread[] = [];
  for (const group of buckets.values()) {
    // Chronological ascending inside a conversation (oldest -> newest)
    const ordered = group.toSorted((a, b) => compareMessagesByDate(a, b, 'asc'));
    const latestMessage = ordered[ordered.length - 1];
    const participantSet = new Set<string>();
    let hasAttachments = false;
    let unreadCount = 0;

    for (const m of ordered) {
      const name = (m.senderName || m.senderAddress || 'Unknown').trim();
      if (name) participantSet.add(name);
      if (m.hasAttachments) hasAttachments = true;
      if (!m.isRead) unreadCount += 1;
    }

    threads.push({
      id: `thread:${latestMessage.id}`,
      subject: latestMessage.subject || '(No Subject)',
      latestMessage,
      messages: ordered,
      participants: Array.from(participantSet),
      hasAttachments,
      unreadCount,
      latestTimestamp: latestMessage.timestamp,
    });
  }

  return threads.toSorted((a, b) => {
    if (order === 'relevance') {
      const aMax = Math.max(...a.messages.map((m) => m.searchScore ?? 0));
      const bMax = Math.max(...b.messages.map((m) => m.searchScore ?? 0));
      if (bMax !== aMax) return bMax - aMax;
      return compareMessagesByDate(a.latestMessage, b.latestMessage, 'desc');
    }
    return compareMessagesByDate(a.latestMessage, b.latestMessage, order);
  });
}
