import type { MessageSortOrder, MessageSummary } from '../types/mail';

/**
 * Compares two messages chronologically while keeping undated items (`timestamp <= 0`)
 * at the bottom regardless of sort direction.
 */
export function compareMessagesByDate(
  a: MessageSummary,
  b: MessageSummary,
  order: 'desc' | 'asc' = 'desc',
): number {
  const aValid = a.timestamp > 0;
  const bValid = b.timestamp > 0;
  if (aValid && !bValid) return -1;
  if (!aValid && bValid) return 1;

  if (aValid && bValid && a.timestamp !== b.timestamp) {
    return order === 'desc' ? b.timestamp - a.timestamp : a.timestamp - b.timestamp;
  }

  return a.id === b.id ? 0 : a.id.localeCompare(b.id);
}

/**
 * Compares two messages by search relevance score (highest first), falling back to newest date.
 */
export function compareMessagesByRelevance(a: MessageSummary, b: MessageSummary): number {
  const scoreDiff = (b.searchScore ?? 0) - (a.searchScore ?? 0);
  if (scoreDiff !== 0) return scoreDiff;
  return compareMessagesByDate(a, b, 'desc');
}

/**
 * Returns a non-mutated sorted copy of `messages` by date (`desc`/`asc`) or `relevance`.
 */
export function sortMessages(
  messages: readonly MessageSummary[],
  order: MessageSortOrder = 'desc',
): MessageSummary[] {
  if (order === 'relevance') {
    return messages.toSorted(compareMessagesByRelevance);
  }
  return messages.toSorted((a, b) => compareMessagesByDate(a, b, order));
}
