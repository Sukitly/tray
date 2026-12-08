export type AccountFilterMode = "active" | "muted" | "ignored";

export type GmailActionKind =
  | "read"
  | "unread"
  | "archive"
  | "spam"
  | "delete"
  | "star"
  | "unstar";

export interface MailAuthor {
  name: string;
  email: string;
}

export interface MailSummary {
  /** Stable key: `${accountEmail}:${messageId}` */
  key: string;
  messageId: string;
  accountEmail: string;
  slot: number;
  title: string;
  summary: string;
  url: string;
  modified: string;
  author: MailAuthor;
  starred?: boolean;
}

export interface AccountState {
  email: string;
  slot: number;
  mode: AccountFilterMode;
  unreadCount: number;
  modified: string;
  mails: MailSummary[];
  needsReauth: boolean;
  reauthUrl?: string;
  lastError?: string;
}

export interface MailAttachment {
  fileName: string;
  url: string;
}

export interface ThreadMessage {
  senderName: string;
  senderEmail: string;
  time: string;
  to: string[];
  cc: string[];
  replyTo?: string;
  contentHtml: string;
  contentText: string;
  attachments: MailAttachment[];
}

export interface ThreadDetail {
  accountEmail: string;
  slot: number;
  messageId: string;
  subject: string;
  messageCount: number;
  messages: ThreadMessage[];
  styles: string[];
}

export interface KnownAccount {
  email: string;
  lastSlot: number;
  lastSeenAt: string;
}

export interface TraySettings {
  /** Account filter modes keyed strictly by normalized email address, never slot index. */
  accountModes: Record<string, AccountFilterMode>;
  /** Poll interval in minutes (minimum 0.5). */
  pollIntervalMinutes: number;
  /** Whether desktop notifications are enabled globally for active accounts. */
  notificationsEnabled: boolean;
}

export interface TraySnapshot {
  accounts: AccountState[];
  knownAccounts: KnownAccount[];
  settings: TraySettings;
  totalActiveUnread: number;
  lastSyncedAt: string | null;
  isSyncing: boolean;
  error: string | null;
}

export const DEFAULT_SETTINGS: TraySettings = {
  accountModes: {},
  pollIntervalMinutes: 0.5,
  notificationsEnabled: true,
};
