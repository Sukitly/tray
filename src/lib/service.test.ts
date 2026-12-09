import { describe, expect, it } from "bun:test";
import { type GmailClient, GmailReauthError } from "./gmail/client";
import type { AtomFeedResult } from "./gmail/parser";
import { TrayService } from "./service";
import type {
  NotificationTarget,
  PersistedState,
  TrayStorage,
} from "./storage";
import { DEFAULT_SETTINGS, type MailSummary } from "./types";

function makeMail(email: string, slot: number, id: string): MailSummary {
  return {
    key: `${email}:${id}`,
    messageId: id,
    accountEmail: email,
    slot,
    title: `Subject ${id}`,
    summary: `Summary ${id}`,
    url: `https://mail.google.com/mail/u/${slot}?account_id=${email}&message_id=${id}&view=conv&extsrc=atom`,
    modified: "2025-06-03T10:00:00Z",
    author: { name: "Alice", email: "alice@example.com" },
  };
}

function makeMemoryStorage(initial?: Partial<PersistedState>): TrayStorage {
  let state: PersistedState = {
    settings: { ...DEFAULT_SETTINGS, accountModes: {} },
    accounts: [],
    knownAccounts: [],
    notifiedKeys: [],
    lastSyncedAt: null,
    ...initial,
  };
  const notifMap = new Map<string, NotificationTarget>();

  return {
    async load() {
      return structuredClone(state);
    },
    async saveSettings(settings) {
      state = { ...state, settings: structuredClone(settings) };
    },
    async saveSyncState(sync) {
      state = {
        ...state,
        accounts: structuredClone(sync.accounts),
        knownAccounts: structuredClone(sync.knownAccounts),
        notifiedKeys: [...sync.notifiedKeys],
        lastSyncedAt: sync.lastSyncedAt,
      };
    },
    async saveNotificationTarget(id, target) {
      notifMap.set(id, target);
    },
    async getNotificationTarget(id) {
      return notifMap.get(id);
    },
    async deleteNotificationTarget(id) {
      notifMap.delete(id);
    },
  };
}

function makeMockClient(overrides: Partial<GmailClient>): GmailClient {
  return {
    scanAccounts: async () => [],
    fetchFeedForSlot: async () => null,
    fetchThreadDetail: async () => {
      throw new Error("not stubbed");
    },
    executeAction: async () => {},
    openInGmail: async () => {},
    openUrl: async () => {},
    clearIkCache: () => {},
    ...overrides,
  };
}

describe("TrayService", () => {
  it("applies active/muted/ignored rules bound to email address across slot reshuffles", async () => {
    const badges: number[] = [];
    const notified: MailSummary[] = [];
    const skippedSlotHistory: number[][] = [];

    let feeds: AtomFeedResult[] = [
      {
        slot: 0,
        email: "primary@gmail.com",
        modified: "2025-06-03T10:00:00Z",
        fullCount: 2,
        mails: [
          makeMail("primary@gmail.com", 0, "p1"),
          makeMail("primary@gmail.com", 0, "p2"),
        ],
      },
      {
        slot: 1,
        email: "muted@gmail.com",
        modified: "2025-06-03T10:00:00Z",
        fullCount: 5,
        mails: [makeMail("muted@gmail.com", 1, "m1")],
      },
      {
        slot: 2,
        email: "ignored@gmail.com",
        modified: "2025-06-03T10:00:00Z",
        fullCount: 10,
        mails: [makeMail("ignored@gmail.com", 2, "i1")],
      },
    ];

    const service = new TrayService({
      client: makeMockClient({
        scanAccounts: async (opts) => {
          skippedSlotHistory.push(Array.from(opts?.skipSlots ?? []));
          return feeds.filter((f) => !opts?.skipSlots?.has(f.slot));
        },
      }),
      storage: makeMemoryStorage({
        settings: {
          accountModes: {
            "muted@gmail.com": "muted",
            "ignored@gmail.com": "ignored",
          },
          pollIntervalMinutes: 0.5,
          notificationsEnabled: true,
        },
      }),
      updateBadge: async (count) => {
        badges.push(count);
      },
      notifyNewMail: async (mail) => {
        notified.push(mail);
        return `notif-${mail.key}`;
      },
      clearNotification: async () => {},
    });

    // First sync discovers all accounts, suppresses cold-start notification flood.
    const snap1 = await service.refresh({ fullDiscovery: true });
    expect(snap1.accounts.map((a) => a.email)).toEqual([
      "primary@gmail.com",
      "muted@gmail.com",
    ]);
    expect(snap1.knownAccounts.map((k) => k.email)).toEqual([
      "primary@gmail.com",
      "muted@gmail.com",
      "ignored@gmail.com",
    ]);
    expect(snap1.totalActiveUnread).toBe(2); // muted (5) & ignored (10) excluded from badge
    expect(notified).toHaveLength(0);

    // Next regular poll skips ignored slot (slot 2) and notifies only new active mail.
    feeds = [
      {
        slot: 0,
        email: "primary@gmail.com",
        modified: "2025-06-03T10:05:00Z",
        fullCount: 3,
        mails: [
          makeMail("primary@gmail.com", 0, "p3"),
          makeMail("primary@gmail.com", 0, "p1"),
          makeMail("primary@gmail.com", 0, "p2"),
        ],
      },
      {
        slot: 1,
        email: "muted@gmail.com",
        modified: "2025-06-03T10:05:00Z",
        fullCount: 6,
        mails: [
          makeMail("muted@gmail.com", 1, "m2"),
          makeMail("muted@gmail.com", 1, "m1"),
        ],
      },
      {
        slot: 2,
        email: "ignored@gmail.com",
        modified: "2025-06-03T10:05:00Z",
        fullCount: 11,
        mails: [makeMail("ignored@gmail.com", 2, "i2")],
      },
    ];

    const snap2 = await service.refresh();
    expect(skippedSlotHistory[1]).toEqual([2]);
    expect(snap2.totalActiveUnread).toBe(3);
    expect(notified.map((m) => m.key)).toEqual(["primary@gmail.com:p3"]);

    // Simulate sign-out/re-login reshuffling slots: primary moves from slot 0 -> slot 2, ignored moves to slot 0.
    feeds = [
      {
        slot: 0,
        email: "ignored@gmail.com",
        modified: "2025-06-03T10:10:00Z",
        fullCount: 11,
        mails: [makeMail("ignored@gmail.com", 0, "i2")],
      },
      {
        slot: 1,
        email: "muted@gmail.com",
        modified: "2025-06-03T10:10:00Z",
        fullCount: 6,
        mails: [makeMail("muted@gmail.com", 1, "m2")],
      },
      {
        slot: 2,
        email: "primary@gmail.com",
        modified: "2025-06-03T10:10:00Z",
        fullCount: 3,
        mails: [makeMail("primary@gmail.com", 2, "p3")],
      },
    ];

    // Because slot 0 changed email (ignored@gmail.com shifted from 2 -> 0), service detects shift and rescans all slots.
    const snap3 = await service.refresh();
    expect(
      snap3.accounts.map((a) => ({
        email: a.email,
        slot: a.slot,
        mode: a.mode,
      })),
    ).toEqual([
      { email: "muted@gmail.com", slot: 1, mode: "muted" },
      { email: "primary@gmail.com", slot: 2, mode: "active" },
    ]);
    expect(snap3.totalActiveUnread).toBe(3);
    expect(badges[badges.length - 1]).toBe(3);
  });

  it("rolls back optimistic removal, stores reauthUrl, and clears state via openReauth", async () => {
    const mail = makeMail("work@gmail.com", 1, "m100");
    const openedUrls: string[] = [];
    const service = new TrayService({
      client: makeMockClient({
        scanAccounts: async () => [
          {
            slot: 1,
            email: "work@gmail.com",
            modified: "2025-06-03T10:00:00Z",
            fullCount: 1,
            mails: [mail],
          },
        ],
        executeAction: async () => {
          throw new GmailReauthError(
            1,
            "/spreauth persisted",
            "https://mail.google.com/mail/u/1/spreauth?verify=1",
          );
        },
        openUrl: async (url) => {
          openedUrls.push(url);
        },
      }),
      storage: makeMemoryStorage(),
      updateBadge: async () => {},
      notifyNewMail: async () => null,
      clearNotification: async () => {},
    });

    await service.refresh({ fullDiscovery: true });
    expect(service.getSnapshot().totalActiveUnread).toBe(1);

    await expect(
      service.performMailAction({
        accountEmail: "work@gmail.com",
        messageId: "m100",
        action: "read",
      }),
    ).rejects.toBeInstanceOf(GmailReauthError);

    const afterRollback = service.getSnapshot();
    expect(afterRollback.totalActiveUnread).toBe(1);
    expect(afterRollback.accounts[0]!.mails).toHaveLength(1);
    expect(afterRollback.accounts[0]!.needsReauth).toBe(true);
    expect(afterRollback.accounts[0]!.reauthUrl).toBe(
      "https://mail.google.com/mail/u/1/spreauth?verify=1",
    );

    const afterVerify = await service.openReauth("work@gmail.com");
    expect(openedUrls).toEqual([
      "https://mail.google.com/mail/u/1/spreauth?verify=1",
    ]);
    expect(afterVerify.accounts[0]!.needsReauth).toBe(false);
    expect(afterVerify.accounts[0]!.reauthUrl).toBeUndefined();
  });

  it("handles markAllAsRead and notification button actions", async () => {
    const executed: Array<{ slot: number; threadId: string; action: string }> =
      [];
    const opened: Array<{ slot: number; messageId?: string }> = [];

    const service = new TrayService({
      client: makeMockClient({
        scanAccounts: async () => [
          {
            slot: 0,
            email: "me@gmail.com",
            modified: "2025-06-03T10:00:00Z",
            fullCount: 2,
            mails: [
              makeMail("me@gmail.com", 0, "a1"),
              makeMail("me@gmail.com", 0, "a2"),
            ],
          },
        ],
        executeAction: async (req) => {
          executed.push(req);
        },
        openInGmail: async (slot, messageId) => {
          opened.push({ slot, messageId });
        },
      }),
      storage: makeMemoryStorage(),
      updateBadge: async () => {},
      notifyNewMail: async () => "notif-1",
      clearNotification: async () => {},
    });

    await service.refresh({ fullDiscovery: true });
    const afterMarkAll = await service.markAllAsRead("me@gmail.com");
    expect(afterMarkAll.totalActiveUnread).toBe(0);
    expect(afterMarkAll.accounts[0]!.mails).toHaveLength(0);
    expect(executed).toEqual([
      { slot: 0, threadId: "a1", action: "read" },
      { slot: 0, threadId: "a2", action: "read" },
    ]);

    await service.openInGmail("me@gmail.com", "a1");
    expect(opened).toEqual([{ slot: 0, messageId: "a1" }]);
  });

  it("bounds regular slot scans, skips unchanged storage writes, and caches/deduplicates thread details", async () => {
    const scanMaxSlotsHistory: Array<number | undefined> = [];
    let saveSyncCalls = 0;
    let threadFetchCalls = 0;
    let emittedSnapshots = 0;

    let feeds: AtomFeedResult[] = [
      {
        slot: 0,
        email: "me@gmail.com",
        modified: "2025-06-03T10:00:00Z",
        fullCount: 1,
        mails: [makeMail("me@gmail.com", 0, "m1")],
      },
    ];

    const baseStorage = makeMemoryStorage();
    const storage: TrayStorage = {
      ...baseStorage,
      async saveSyncState(sync) {
        saveSyncCalls++;
        return baseStorage.saveSyncState(sync);
      },
    };

    const service = new TrayService({
      client: makeMockClient({
        scanAccounts: async (opts) => {
          scanMaxSlotsHistory.push(opts?.maxSlots);
          return feeds.filter(
            (f) =>
              (opts?.maxSlots === undefined || f.slot < opts.maxSlots) &&
              !opts?.skipSlots?.has(f.slot),
          );
        },
        fetchThreadDetail: async ({ accountEmail, slot, messageId }) => {
          threadFetchCalls++;
          await Promise.resolve();
          return {
            accountEmail,
            slot,
            messageId,
            subject: `Subject ${messageId}`,
            messageCount: 1,
            messages: [],
            styles: [],
          };
        },
      }),
      storage,
      updateBadge: async () => {},
      notifyNewMail: async () => null,
      clearNotification: async () => {},
      onSnapshotChanged: () => {
        emittedSnapshots++;
      },
      hasSnapshotListeners: () => false,
    });

    // First discovery scans all slots and saves state once; no listeners so 0 broadcasts.
    await service.refresh({ fullDiscovery: true });
    expect(scanMaxSlotsHistory).toEqual([undefined]);
    expect(saveSyncCalls).toBe(1);
    expect(emittedSnapshots).toBe(0);

    // Regular poll with unchanged feed scans only slot 0 + 1 probe slot (maxSlots=2)
    // and skips redundant saveSyncState write.
    await service.refresh();
    expect(scanMaxSlotsHistory).toEqual([undefined, 2]);
    expect(saveSyncCalls).toBe(1);

    // When a newly signed-in account appears in probe slot 1, service escalates to full scan.
    feeds = [
      ...feeds,
      {
        slot: 1,
        email: "second@gmail.com",
        modified: "2025-06-03T10:05:00Z",
        fullCount: 0,
        mails: [],
      },
    ];
    await service.refresh();
    expect(scanMaxSlotsHistory).toEqual([undefined, 2, 2, undefined]);
    expect(saveSyncCalls).toBe(2);

    // Concurrent prefetch + direct open deduplicates to 1 fetch and caches subsequent reads.
    const [d1, d2] = await Promise.all([
      service.fetchThreadDetail({
        accountEmail: "me@gmail.com",
        messageId: "m1",
        prefetch: true,
      }),
      service.fetchThreadDetail({
        accountEmail: "me@gmail.com",
        messageId: "m1",
      }),
    ]);
    expect(d1.messageId).toBe("m1");
    expect(d2.messageId).toBe("m1");
    expect(threadFetchCalls).toBe(1);

    const d3 = await service.fetchThreadDetail({
      accountEmail: "me@gmail.com",
      messageId: "m1",
    });
    expect(d3.messageId).toBe("m1");
    expect(threadFetchCalls).toBe(1);
  });
});
