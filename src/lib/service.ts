import { type GmailClient, GmailReauthError } from "./gmail/client";
import { normalizeEmail } from "./gmail/parser";
import type { NotificationTarget, TrayStorage } from "./storage";
import {
  type AccountFilterMode,
  type AccountState,
  DEFAULT_SETTINGS,
  type GmailActionKind,
  type KnownAccount,
  type MailSummary,
  type ThreadDetail,
  type TraySettings,
  type TraySnapshot,
} from "./types";

export interface TrayServiceDeps {
  client: GmailClient;
  storage: TrayStorage;
  updateBadge: (unreadCount: number) => Promise<void>;
  notifyNewMail: (mail: MailSummary) => Promise<string | null>;
  clearNotification: (notificationId: string) => Promise<void>;
  onSnapshotChanged?: (snapshot: TraySnapshot) => void;
  onPollIntervalChanged?: (minutes: number) => Promise<void>;
  now?: () => Date;
}

const REMOVES_FROM_UNREAD: ReadonlySet<GmailActionKind> = new Set([
  "read",
  "archive",
  "spam",
  "delete",
]);

const MAX_NOTIFICATIONS_PER_SYNC = 3;

export class TrayService {
  private readonly deps: TrayServiceDeps;
  private settings: TraySettings = { ...DEFAULT_SETTINGS, accountModes: {} };
  private accounts: AccountState[] = [];
  private knownAccounts: KnownAccount[] = [];
  private notifiedKeys = new Set<string>();
  private lastSyncedAt: string | null = null;
  private isSyncing = false;
  private error: string | null = null;
  private hydrated = false;
  private hydratePromise: Promise<void> | null = null;
  private refreshPromise: Promise<TraySnapshot> | null = null;

  constructor(deps: TrayServiceDeps) {
    this.deps = deps;
  }

  private now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }

  async ensureHydrated(): Promise<void> {
    if (this.hydrated) {
      return;
    }
    if (!this.hydratePromise) {
      this.hydratePromise = (async () => {
        const persisted = await this.deps.storage.load();
        this.settings = persisted.settings;
        this.accounts = persisted.accounts;
        this.knownAccounts = persisted.knownAccounts;
        this.notifiedKeys = new Set(persisted.notifiedKeys);
        this.lastSyncedAt = persisted.lastSyncedAt;
        this.hydrated = true;
        await this.syncBadge();
      })();
    }
    await this.hydratePromise;
  }

  getAccountMode(email: string): AccountFilterMode {
    const normalized = normalizeEmail(email);
    return this.settings.accountModes[normalized] ?? "active";
  }

  getTotalActiveUnread(): number {
    let total = 0;
    for (const account of this.accounts) {
      if (account.mode === "active") {
        total += account.unreadCount;
      }
    }
    return total;
  }

  getSnapshot(): TraySnapshot {
    return {
      accounts: this.accounts.map((account) => ({
        ...account,
        mails: account.mails.map((mail) => ({ ...mail })),
      })),
      knownAccounts: this.knownAccounts.map((k) => ({ ...k })),
      settings: {
        ...this.settings,
        accountModes: { ...this.settings.accountModes },
      },
      totalActiveUnread: this.getTotalActiveUnread(),
      lastSyncedAt: this.lastSyncedAt,
      isSyncing: this.isSyncing,
      error: this.error,
    };
  }

  private emitSnapshot(): void {
    this.deps.onSnapshotChanged?.(this.getSnapshot());
  }

  private async syncBadge(): Promise<void> {
    await this.deps.updateBadge(this.getTotalActiveUnread());
  }

  private async persistSyncState(): Promise<void> {
    await this.deps.storage.saveSyncState({
      accounts: this.accounts,
      knownAccounts: this.knownAccounts,
      notifiedKeys: Array.from(this.notifiedKeys),
      lastSyncedAt: this.lastSyncedAt,
    });
  }

  private computeIgnoredSkipSlots(): Set<number> {
    const skipSlots = new Set<number>();
    for (const known of this.knownAccounts) {
      if (this.getAccountMode(known.email) === "ignored") {
        skipSlots.add(known.lastSlot);
      }
    }
    return skipSlots;
  }

  private detectSlotShift(
    scanned: Array<{ email: string; slot: number }>,
  ): boolean {
    const knownByEmail = new Map(
      this.knownAccounts.map((k) => [normalizeEmail(k.email), k.lastSlot]),
    );
    for (const item of scanned) {
      const prevSlot = knownByEmail.get(normalizeEmail(item.email));
      if (prevSlot !== undefined && prevSlot !== item.slot) {
        return true;
      }
    }
    return false;
  }

  async refresh(options?: { fullDiscovery?: boolean }): Promise<TraySnapshot> {
    await this.ensureHydrated();
    if (this.refreshPromise && !options?.fullDiscovery) {
      return this.refreshPromise;
    }

    const task = this.runRefresh(Boolean(options?.fullDiscovery));
    this.refreshPromise = task;
    try {
      return await task;
    } finally {
      if (this.refreshPromise === task) {
        this.refreshPromise = null;
      }
    }
  }

  private async runRefresh(fullDiscovery: boolean): Promise<TraySnapshot> {
    const wasFirstSync = this.lastSyncedAt === null;
    this.isSyncing = true;
    this.error = null;
    this.emitSnapshot();

    try {
      const skipSlots =
        fullDiscovery || wasFirstSync
          ? new Set<number>()
          : this.computeIgnoredSkipSlots();

      let feeds = await this.deps.client.scanAccounts({ skipSlots });

      // If any account shifted slots (e.g. sign-out/re-login reshuffled /u/n),
      // immediately re-scan all slots so previously skipped slots don't mask active accounts.
      if (skipSlots.size > 0 && this.detectSlotShift(feeds)) {
        feeds = await this.deps.client.scanAccounts();
      }

      const nowIso = this.now().toISOString();
      const prevReauthByEmail = new Map(
        this.accounts.map((a) => [
          a.email,
          { needsReauth: a.needsReauth, reauthUrl: a.reauthUrl },
        ]),
      );
      const prevStarredKeys = new Set<string>();
      for (const acc of this.accounts) {
        for (const m of acc.mails) {
          if (m.starred) {
            prevStarredKeys.add(m.key);
          }
        }
      }

      // Update known accounts table keyed by normalized email.
      const knownMap = new Map<string, KnownAccount>(
        this.knownAccounts.map((item) => [normalizeEmail(item.email), item]),
      );
      for (const feed of feeds) {
        knownMap.set(feed.email, {
          email: feed.email,
          lastSlot: feed.slot,
          lastSeenAt: nowIso,
        });
      }
      this.knownAccounts = Array.from(knownMap.values()).sort(
        (a, b) => a.lastSlot - b.lastSlot,
      );

      // Build visible account list (exclude ignored accounts).
      const nextAccounts: AccountState[] = [];
      const newActiveMails: MailSummary[] = [];

      for (const feed of feeds) {
        const mode = this.getAccountMode(feed.email);
        if (mode === "ignored") {
          continue;
        }
        const mails = feed.mails.map((mail) => ({
          ...mail,
          starred: prevStarredKeys.has(mail.key) ? true : undefined,
        }));

        if (mode === "active") {
          for (const mail of mails) {
            if (!this.notifiedKeys.has(mail.key)) {
              this.notifiedKeys.add(mail.key);
              if (!wasFirstSync) {
                newActiveMails.push(mail);
              }
            }
          }
        }

        const prevReauth = prevReauthByEmail.get(feed.email);
        nextAccounts.push({
          email: feed.email,
          slot: feed.slot,
          mode,
          unreadCount: feed.fullCount,
          modified: feed.modified,
          mails,
          needsReauth: prevReauth?.needsReauth ?? false,
          reauthUrl: prevReauth?.reauthUrl,
        });
      }

      this.accounts = nextAccounts;
      this.lastSyncedAt = nowIso;
      this.isSyncing = false;

      await this.syncBadge();
      await this.persistSyncState();
      this.emitSnapshot();

      if (this.settings.notificationsEnabled && newActiveMails.length > 0) {
        const toNotify = newActiveMails.slice(0, MAX_NOTIFICATIONS_PER_SYNC);
        for (const mail of toNotify) {
          const notifId = await this.deps.notifyNewMail(mail);
          if (notifId) {
            await this.deps.storage.saveNotificationTarget(notifId, {
              accountEmail: mail.accountEmail,
              slot: mail.slot,
              messageId: mail.messageId,
            });
          }
        }
      }

      return this.getSnapshot();
    } catch (caught) {
      this.isSyncing = false;
      this.error =
        caught instanceof Error ? caught.message : "Failed to sync Gmail";
      this.emitSnapshot();
      return this.getSnapshot();
    }
  }

  private findAccount(accountEmail: string): AccountState | undefined {
    const normalized = normalizeEmail(accountEmail);
    return this.accounts.find((a) => a.email === normalized);
  }

  private resolveSlotForEmail(accountEmail: string): number | null {
    const normalized = normalizeEmail(accountEmail);
    const active = this.accounts.find((a) => a.email === normalized);
    if (active) {
      return active.slot;
    }
    const known = this.knownAccounts.find(
      (k) => normalizeEmail(k.email) === normalized,
    );
    return known ? known.lastSlot : null;
  }

  async performMailAction(input: {
    accountEmail: string;
    messageId: string;
    action: GmailActionKind;
    /** Optional fallback mail object for optimistic re-insertion on mark-as-unread. */
    mailHint?: MailSummary;
  }): Promise<TraySnapshot> {
    await this.ensureHydrated();
    const account = this.findAccount(input.accountEmail);
    const slot = account?.slot ?? this.resolveSlotForEmail(input.accountEmail);
    if (slot === null) {
      throw new Error(`Unknown Gmail account: ${input.accountEmail}`);
    }

    // Snapshot previous account state for rollback on write failure.
    const previousAccount = account
      ? {
          ...account,
          mails: account.mails.map((m) => ({ ...m })),
        }
      : null;

    // Apply optimistic state update.
    if (account) {
      if (REMOVES_FROM_UNREAD.has(input.action)) {
        const beforeLen = account.mails.length;
        account.mails = account.mails.filter(
          (m) => m.messageId !== input.messageId,
        );
        if (account.mails.length < beforeLen) {
          account.unreadCount = Math.max(0, account.unreadCount - 1);
        }
      } else if (input.action === "unread") {
        const exists = account.mails.some(
          (m) => m.messageId === input.messageId,
        );
        if (!exists && input.mailHint) {
          account.mails = [
            { ...input.mailHint, slot: account.slot },
            ...account.mails,
          ];
          account.unreadCount += 1;
        }
      } else if (input.action === "star" || input.action === "unstar") {
        const target = account.mails.find(
          (m) => m.messageId === input.messageId,
        );
        if (target) {
          target.starred = input.action === "star";
        }
      }
      account.lastError = undefined;
      await this.syncBadge();
      this.emitSnapshot();
    }

    try {
      await this.deps.client.executeAction({
        slot,
        threadId: input.messageId,
        action: input.action,
      });

      if (account) {
        account.needsReauth = false;
        account.reauthUrl = undefined;
        account.lastError = undefined;
      }
      await this.persistSyncState();
      this.emitSnapshot();
      return this.getSnapshot();
    } catch (caught) {
      // Roll back optimistic UI mutation when Gmail write fails.
      if (account && previousAccount) {
        const idx = this.accounts.findIndex((a) => a.email === account.email);
        if (idx !== -1) {
          this.accounts[idx] = {
            ...previousAccount,
            needsReauth: caught instanceof GmailReauthError,
            reauthUrl:
              caught instanceof GmailReauthError ? caught.reauthUrl : undefined,
            lastError:
              caught instanceof Error ? caught.message : "Gmail action failed",
          };
        }
        await this.syncBadge();
        await this.persistSyncState();
        this.emitSnapshot();
      }
      throw caught;
    }
  }

  async markAllAsRead(accountEmail: string): Promise<TraySnapshot> {
    await this.ensureHydrated();
    const account = this.findAccount(accountEmail);
    if (!account || account.mails.length === 0) {
      return this.getSnapshot();
    }

    const mailsToRead = [...account.mails];
    const previousAccount: AccountState = {
      ...account,
      mails: account.mails.map((m) => ({ ...m })),
    };

    // Optimistically clear currently listed unread mails.
    account.mails = [];
    account.unreadCount = Math.max(0, account.unreadCount - mailsToRead.length);
    account.lastError = undefined;
    await this.syncBadge();
    this.emitSnapshot();

    const results = await Promise.allSettled(
      mailsToRead.map((mail) =>
        this.deps.client.executeAction({
          slot: account.slot,
          threadId: mail.messageId,
          action: "read",
        }),
      ),
    );

    const failedMails: MailSummary[] = [];
    let sawReauthError = false;
    let capturedReauthUrl: string | undefined;
    let firstErrorMessage: string | undefined;

    for (let i = 0; i < results.length; i++) {
      const outcome = results[i]!;
      if (outcome.status === "rejected") {
        failedMails.push(mailsToRead[i]!);
        if (outcome.reason instanceof GmailReauthError) {
          sawReauthError = true;
          capturedReauthUrl ??= outcome.reason.reauthUrl;
        }
        if (!firstErrorMessage) {
          firstErrorMessage =
            outcome.reason instanceof Error
              ? outcome.reason.message
              : String(outcome.reason);
        }
      }
    }

    if (failedMails.length > 0) {
      const idx = this.accounts.findIndex((a) => a.email === account.email);
      if (idx !== -1) {
        this.accounts[idx] = {
          ...previousAccount,
          mails: failedMails,
          unreadCount: Math.max(
            failedMails.length,
            previousAccount.unreadCount -
              (mailsToRead.length - failedMails.length),
          ),
          needsReauth: sawReauthError,
          reauthUrl: capturedReauthUrl,
          lastError: firstErrorMessage,
        };
      }
      await this.syncBadge();
      await this.persistSyncState();
      this.emitSnapshot();
      throw new Error(
        firstErrorMessage ?? "Failed to mark all messages as read",
      );
    }

    account.needsReauth = false;
    account.reauthUrl = undefined;
    await this.persistSyncState();
    this.emitSnapshot();
    return this.getSnapshot();
  }

  async fetchThreadDetail(input: {
    accountEmail: string;
    messageId: string;
  }): Promise<ThreadDetail> {
    await this.ensureHydrated();
    const account = this.findAccount(input.accountEmail);
    const slot = account?.slot ?? this.resolveSlotForEmail(input.accountEmail);
    if (slot === null) {
      throw new Error(`Unknown Gmail account: ${input.accountEmail}`);
    }

    try {
      const detail = await this.deps.client.fetchThreadDetail({
        accountEmail: input.accountEmail,
        slot,
        messageId: input.messageId,
      });
      if (account?.needsReauth) {
        account.needsReauth = false;
        account.lastError = undefined;
        this.emitSnapshot();
      }
      return detail;
    } catch (caught) {
      if (account && caught instanceof GmailReauthError) {
        account.needsReauth = true;
        account.reauthUrl = caught.reauthUrl;
        account.lastError = caught.message;
        await this.persistSyncState();
        this.emitSnapshot();
      }
      throw caught;
    }
  }

  async setAccountMode(
    email: string,
    mode: AccountFilterMode,
  ): Promise<TraySnapshot> {
    await this.ensureHydrated();
    const normalized = normalizeEmail(email);
    const prevMode = this.getAccountMode(normalized);

    if (mode === "active") {
      delete this.settings.accountModes[normalized];
    } else {
      this.settings.accountModes[normalized] = mode;
    }
    await this.deps.storage.saveSettings(this.settings);

    if (mode === "ignored") {
      this.accounts = this.accounts.filter((a) => a.email !== normalized);
    } else {
      const existing = this.accounts.find((a) => a.email === normalized);
      if (existing) {
        existing.mode = mode;
      }
    }

    await this.syncBadge();
    await this.persistSyncState();
    this.emitSnapshot();

    if (prevMode === "ignored" && mode !== "ignored") {
      return this.refresh({ fullDiscovery: true });
    }
    return this.getSnapshot();
  }

  async updateSettings(
    patch: Partial<
      Pick<TraySettings, "pollIntervalMinutes" | "notificationsEnabled">
    >,
  ): Promise<TraySnapshot> {
    await this.ensureHydrated();
    const prevInterval = this.settings.pollIntervalMinutes;

    if (
      typeof patch.pollIntervalMinutes === "number" &&
      Number.isFinite(patch.pollIntervalMinutes) &&
      patch.pollIntervalMinutes >= 0.5
    ) {
      this.settings.pollIntervalMinutes = patch.pollIntervalMinutes;
    }
    if (typeof patch.notificationsEnabled === "boolean") {
      this.settings.notificationsEnabled = patch.notificationsEnabled;
    }

    await this.deps.storage.saveSettings(this.settings);
    if (this.settings.pollIntervalMinutes !== prevInterval) {
      await this.deps.onPollIntervalChanged?.(
        this.settings.pollIntervalMinutes,
      );
    }
    this.emitSnapshot();
    return this.getSnapshot();
  }

  async openInGmail(accountEmail: string, messageId?: string): Promise<void> {
    await this.ensureHydrated();
    const slot = this.resolveSlotForEmail(accountEmail);
    if (slot === null) {
      await this.deps.client.openInGmail(0, messageId);
      return;
    }
    await this.deps.client.openInGmail(slot, messageId);
  }

  async openReauth(accountEmail: string): Promise<TraySnapshot> {
    await this.ensureHydrated();
    const account = this.findAccount(accountEmail);
    const targetUrl = account?.reauthUrl;
    if (account) {
      account.needsReauth = false;
      account.reauthUrl = undefined;
      account.lastError = undefined;
      await this.persistSyncState();
      this.emitSnapshot();
    }
    if (targetUrl) {
      await this.deps.client.openUrl(targetUrl);
    } else {
      await this.openInGmail(accountEmail);
    }
    return this.getSnapshot();
  }

  async handleNotificationClick(notificationId: string): Promise<void> {
    await this.ensureHydrated();
    const target =
      await this.deps.storage.getNotificationTarget(notificationId);
    await this.deps.clearNotification(notificationId);
    await this.deps.storage.deleteNotificationTarget(notificationId);
    if (!target) {
      return;
    }
    await this.openInGmail(target.accountEmail, target.messageId);
  }

  async handleNotificationButtonClick(
    notificationId: string,
    buttonIndex: number,
  ): Promise<void> {
    await this.ensureHydrated();
    const target: NotificationTarget | undefined =
      await this.deps.storage.getNotificationTarget(notificationId);
    await this.deps.clearNotification(notificationId);
    await this.deps.storage.deleteNotificationTarget(notificationId);
    if (!target) {
      return;
    }
    if (buttonIndex === 0) {
      await this.performMailAction({
        accountEmail: target.accountEmail,
        messageId: target.messageId,
        action: "read",
      }).catch(() => {});
      return;
    }
    await this.openInGmail(target.accountEmail, target.messageId);
  }
}
