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
  const visibleAccountSlot = new Map<string, number>();
  const liveKeys = new Set<string>();
  const merged: TriageMailItem[] = [];

  for (const account of accounts) {
    visibleAccountSlot.set(account.email, account.slot);
    if (filterEmail && account.email !== filterEmail) {
      continue;
    }
    for (const mail of account.mails) {
      liveKeys.add(mail.key);
      merged.push({
        ...mail,
        isReadInSession: false,
      });
    }
  }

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
  if (items.length <= 1) {
    return items.slice();
  }
  const keyed = items.map((item) => ({
    item,
    ts: Date.parse(item.modified),
  }));
  keyed.sort((a, b) => {
    if (!Number.isNaN(a.ts) && !Number.isNaN(b.ts) && a.ts !== b.ts) {
      return b.ts - a.ts;
    }
    return b.item.modified.localeCompare(a.item.modified);
  });
  const result = new Array<T>(keyed.length);
  for (let i = 0; i < keyed.length; i++) {
    result[i] = keyed[i]!.item;
  }
  return result;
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
