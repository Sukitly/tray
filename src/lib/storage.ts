import {
  type AccountState,
  DEFAULT_SETTINGS,
  type KnownAccount,
  type TraySettings,
  type TraySnapshot,
} from "./types";

const STORAGE_KEYS = {
  settings: "tray:settings",
  accounts: "tray:accounts",
  knownAccounts: "tray:knownAccounts",
  notifiedKeys: "tray:notifiedKeys",
  lastSyncedAt: "tray:lastSyncedAt",
} as const;

const SESSION_NOTIFICATIONS_KEY = "tray:notificationMap";
const MAX_NOTIFIED_KEYS = 500;

export interface NotificationTarget {
  accountEmail: string;
  slot: number;
  messageId: string;
}

export interface PersistedState {
  settings: TraySettings;
  accounts: AccountState[];
  knownAccounts: KnownAccount[];
  notifiedKeys: string[];
  lastSyncedAt: string | null;
}

export interface TrayStorage {
  load: () => Promise<PersistedState>;
  saveSettings: (settings: TraySettings) => Promise<void>;
  saveSyncState: (state: {
    accounts: AccountState[];
    knownAccounts: KnownAccount[];
    notifiedKeys: string[];
    lastSyncedAt: string | null;
  }) => Promise<void>;
  saveNotificationTarget: (
    notificationId: string,
    target: NotificationTarget,
  ) => Promise<void>;
  getNotificationTarget: (
    notificationId: string,
  ) => Promise<NotificationTarget | undefined>;
  deleteNotificationTarget: (notificationId: string) => Promise<void>;
}

function normalizeSettings(raw: unknown): TraySettings {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_SETTINGS, accountModes: {} };
  }
  const obj = raw as Partial<TraySettings>;
  const accountModes: TraySettings["accountModes"] = {};
  if (obj.accountModes && typeof obj.accountModes === "object") {
    for (const [email, mode] of Object.entries(obj.accountModes)) {
      if (mode === "active" || mode === "muted" || mode === "ignored") {
        accountModes[email.trim().toLowerCase()] = mode;
      }
    }
  }
  const poll =
    typeof obj.pollIntervalMinutes === "number" &&
    Number.isFinite(obj.pollIntervalMinutes) &&
    obj.pollIntervalMinutes >= 0.5
      ? obj.pollIntervalMinutes
      : DEFAULT_SETTINGS.pollIntervalMinutes;

  return {
    accountModes,
    pollIntervalMinutes: poll,
    notificationsEnabled:
      typeof obj.notificationsEnabled === "boolean"
        ? obj.notificationsEnabled
        : DEFAULT_SETTINGS.notificationsEnabled,
  };
}

/**
 * Reads the last persisted TraySnapshot directly from chrome.storage.local so
 * UI views (popup / options) can render cached mail on frame 1 without waiting
 * for the MV3 service worker to wake and round-trip IPC.
 */
export async function readCachedSnapshotFromStorage(): Promise<TraySnapshot | null> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) {
    return null;
  }
  try {
    const raw = await chrome.storage.local.get([
      STORAGE_KEYS.settings,
      STORAGE_KEYS.accounts,
      STORAGE_KEYS.knownAccounts,
      STORAGE_KEYS.lastSyncedAt,
    ]);
    const lastSyncedRaw = raw[STORAGE_KEYS.lastSyncedAt];
    const lastSyncedAt =
      typeof lastSyncedRaw === "string" ? lastSyncedRaw : null;
    const accounts = Array.isArray(raw[STORAGE_KEYS.accounts])
      ? (raw[STORAGE_KEYS.accounts] as AccountState[])
      : [];
    const knownAccounts = Array.isArray(raw[STORAGE_KEYS.knownAccounts])
      ? (raw[STORAGE_KEYS.knownAccounts] as KnownAccount[])
      : [];
    if (lastSyncedAt === null && accounts.length === 0) {
      return null;
    }
    const settings = normalizeSettings(raw[STORAGE_KEYS.settings]);
    let totalActiveUnread = 0;
    for (const account of accounts) {
      if (account.mode === "active") {
        totalActiveUnread += account.unreadCount;
      }
    }
    return {
      accounts,
      knownAccounts,
      settings,
      totalActiveUnread,
      lastSyncedAt,
      isSyncing: false,
      error: null,
    };
  } catch {
    return null;
  }
}

export function createChromeTrayStorage(): TrayStorage {
  return {
    async load(): Promise<PersistedState> {
      const raw = await chrome.storage.local.get([
        STORAGE_KEYS.settings,
        STORAGE_KEYS.accounts,
        STORAGE_KEYS.knownAccounts,
        STORAGE_KEYS.notifiedKeys,
        STORAGE_KEYS.lastSyncedAt,
      ]);

      const lastSyncedRaw = raw[STORAGE_KEYS.lastSyncedAt];
      return {
        settings: normalizeSettings(raw[STORAGE_KEYS.settings]),
        accounts: Array.isArray(raw[STORAGE_KEYS.accounts])
          ? (raw[STORAGE_KEYS.accounts] as AccountState[])
          : [],
        knownAccounts: Array.isArray(raw[STORAGE_KEYS.knownAccounts])
          ? (raw[STORAGE_KEYS.knownAccounts] as KnownAccount[])
          : [],
        notifiedKeys: Array.isArray(raw[STORAGE_KEYS.notifiedKeys])
          ? (raw[STORAGE_KEYS.notifiedKeys] as string[])
          : [],
        lastSyncedAt: typeof lastSyncedRaw === "string" ? lastSyncedRaw : null,
      };
    },

    async saveSettings(settings: TraySettings): Promise<void> {
      await chrome.storage.local.set({ [STORAGE_KEYS.settings]: settings });
    },

    async saveSyncState(state): Promise<void> {
      const trimmedKeys =
        state.notifiedKeys.length > MAX_NOTIFIED_KEYS
          ? state.notifiedKeys.slice(
              state.notifiedKeys.length - MAX_NOTIFIED_KEYS,
            )
          : state.notifiedKeys;
      await chrome.storage.local.set({
        [STORAGE_KEYS.accounts]: state.accounts,
        [STORAGE_KEYS.knownAccounts]: state.knownAccounts,
        [STORAGE_KEYS.notifiedKeys]: trimmedKeys,
        [STORAGE_KEYS.lastSyncedAt]: state.lastSyncedAt,
      });
    },

    async saveNotificationTarget(notificationId, target): Promise<void> {
      const raw = await chrome.storage.session.get(SESSION_NOTIFICATIONS_KEY);
      const map = (raw[SESSION_NOTIFICATIONS_KEY] ?? {}) as Record<
        string,
        NotificationTarget
      >;
      map[notificationId] = target;
      const entries = Object.entries(map);
      if (entries.length > 50) {
        const trimmed = Object.fromEntries(entries.slice(entries.length - 50));
        await chrome.storage.session.set({
          [SESSION_NOTIFICATIONS_KEY]: trimmed,
        });
        return;
      }
      await chrome.storage.session.set({ [SESSION_NOTIFICATIONS_KEY]: map });
    },

    async getNotificationTarget(
      notificationId: string,
    ): Promise<NotificationTarget | undefined> {
      const raw = await chrome.storage.session.get(SESSION_NOTIFICATIONS_KEY);
      const map = (raw[SESSION_NOTIFICATIONS_KEY] ?? {}) as Record<
        string,
        NotificationTarget
      >;
      return map[notificationId];
    },

    async deleteNotificationTarget(notificationId: string): Promise<void> {
      const raw = await chrome.storage.session.get(SESSION_NOTIFICATIONS_KEY);
      const map = (raw[SESSION_NOTIFICATIONS_KEY] ?? {}) as Record<
        string,
        NotificationTarget
      >;
      if (notificationId in map) {
        delete map[notificationId];
        await chrome.storage.session.set({ [SESSION_NOTIFICATIONS_KEY]: map });
      }
    },
  };
}
