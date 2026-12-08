import type { AccountState, MailSummary } from "@/lib/types";

export interface TriageMailItem extends MailSummary {
  isReadInSession: boolean;
}

/**
 * Shortens standard @gmail.com addresses to their local part for compact
 * source badges, while keeping full addresses for custom Workspace domains.
 */
export function formatAccountLabel(email: string): string {
  const lower = email.trim().toLowerCase();
  if (lower.endsWith("@gmail.com")) {
    return lower.slice(0, -"@gmail.com".length);
  }
  return lower;
}

/**
 * Flattens unread messages across visible accounts (or one filtered account)
 * into a single reverse-chronological triage stream.
 */
export function buildUnifiedMails(
  accounts: AccountState[],
  filterEmail: string | null,
): MailSummary[] {
  const source = filterEmail
    ? accounts.filter((a) => a.email === filterEmail)
    : accounts;

  const list: MailSummary[] = [];
  for (const account of source) {
    for (const mail of account.mails) {
      list.push(mail);
    }
  }

  return sortMailsNewestFirst(list);
}

/**
 * Merges live unread mail with messages marked as read during the current popup
 * session so recently viewed messages stay accessible in place until the popup
 * closes or the user refreshes.
 */
export function buildTriageList(
  accounts: AccountState[],
  filterEmail: string | null,
  sessionReadMails: ReadonlyMap<string, MailSummary>,
): TriageMailItem[] {
  const liveUnread = buildUnifiedMails(accounts, filterEmail);
  const liveKeys = new Set(liveUnread.map((m) => m.key));
  const visibleAccountSlot = new Map(accounts.map((a) => [a.email, a.slot]));

  const merged: TriageMailItem[] = liveUnread.map((mail) => ({
    ...mail,
    isReadInSession: false,
  }));

  for (const mail of sessionReadMails.values()) {
    if (liveKeys.has(mail.key)) {
      continue;
    }
    const currentSlot = visibleAccountSlot.get(mail.accountEmail);
    if (currentSlot === undefined) {
      continue;
    }
    if (filterEmail && mail.accountEmail !== filterEmail) {
      continue;
    }
    merged.push({
      ...mail,
      slot: currentSlot,
      isReadInSession: true,
    });
  }

  return sortMailsNewestFirst(merged);
}

function sortMailsNewestFirst<T extends { modified: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const timeA = Date.parse(a.modified);
    const timeB = Date.parse(b.modified);
    if (!Number.isNaN(timeA) && !Number.isNaN(timeB) && timeA !== timeB) {
      return timeB - timeA;
    }
    return b.modified.localeCompare(a.modified);
  });
}

export function getUnreadAccounts(accounts: AccountState[]): AccountState[] {
  return accounts.filter((a) => a.unreadCount > 0 || a.mails.length > 0);
}

export function getFilteredUnreadTotal(
  accounts: AccountState[],
  filterEmail: string | null,
): number {
  const source = filterEmail
    ? accounts.filter((a) => a.email === filterEmail)
    : accounts;
  let total = 0;
  for (const account of source) {
    total += account.unreadCount;
  }
  return total;
}

/**
 * Picks the next message to preview after disposing of the current message in
 * detail view (prefers the next item at the same index, falling back to the
 * previous item, or null when the queue is now empty).
 */
export function pickNextMailAfterDispose(
  queueBeforeDispose: MailSummary[],
  disposedKey: string,
): MailSummary | null {
  const idx = queueBeforeDispose.findIndex((m) => m.key === disposedKey);
  if (idx === -1) {
    return queueBeforeDispose[0] ?? null;
  }
  const remaining = queueBeforeDispose.filter((m) => m.key !== disposedKey);
  if (remaining.length === 0) {
    return null;
  }
  return remaining[Math.min(idx, remaining.length - 1)] ?? null;
}
