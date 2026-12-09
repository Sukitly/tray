import type { GmailActionKind, ThreadDetail } from "../types";
import {
  type AtomFeedResult,
  extractAtFromHtmlFallback,
  extractAtomFeed,
  extractIkFromHtml,
  extractMetaRefreshUrl,
  extractSpreauthUrl,
  extractThreadMail,
  getOpenWebLink,
  isSpreauthResponse,
  parseAccountSlot,
  parseGmailActionError,
} from "./parser";

export const MAX_ACCOUNT_SLOTS = 10;
const GMAIL_ORIGIN = "https://mail.google.com";
const TAB_RECOVERY_TIMEOUT_MS = 10_000;
const TAB_LINGER_MS = 300;

export class GmailReauthError extends Error {
  readonly slot: number;
  readonly reason: string;
  readonly reauthUrl?: string;

  constructor(slot: number, reason: string, reauthUrl?: string) {
    super(`Gmail slot ${slot} requires re-authentication: ${reason}`);
    this.name = "GmailReauthError";
    this.slot = slot;
    this.reason = reason;
    this.reauthUrl = reauthUrl;
  }
}

export class GmailActionTokenError extends Error {
  readonly slot: number;
  readonly reason: string;

  constructor(slot: number, reason: string) {
    super(`Gmail slot ${slot} rejected action token: ${reason}`);
    this.name = "GmailActionTokenError";
    this.slot = slot;
    this.reason = reason;
  }
}

export interface TabPostResult {
  ok: boolean;
  status: number;
  url: string;
  text: string;
}

export interface GmailClientDeps {
  fetch: (input: string | URL, init?: RequestInit) => Promise<Response>;
  getCookie: (name: string, url: string) => Promise<string | undefined>;
  storageGet: (key: string) => Promise<string | undefined>;
  storageSet: (key: string, value: string) => Promise<void>;
  findOpenGmailTab: (slot: number) => Promise<number | null>;
  openAndWaitGmailTab: (
    slot: number,
    url: string,
    checkCookieReady: () => Promise<boolean>,
  ) => Promise<number | null>;
  closeTab: (tabId: number) => Promise<void>;
  execPostInTab: (
    tabId: number,
    url: string,
    sjr: string,
  ) => Promise<TabPostResult | null>;
  execFetchIkInTab: (tabId: number, slot: number) => Promise<string | null>;
  queryGmailTabs: () => Promise<
    Array<{ id?: number; url?: string; windowId?: number }>
  >;
  createTab: (url: string) => Promise<void>;
  updateTab: (tabId: number, url: string, windowId?: number) => Promise<void>;
  now: () => number;
  tabLingerMs?: number;
}

const ACTION_CODE_MAP: Record<GmailActionKind, number> = {
  archive: 1,
  unread: 2,
  read: 3,
  star: 5,
  unstar: 6,
  spam: 7,
  delete: 9,
};

export interface GmailClient {
  scanAccounts: (options?: {
    skipSlots?: ReadonlySet<number>;
    maxSlots?: number;
  }) => Promise<AtomFeedResult[]>;
  fetchFeedForSlot: (slot: number) => Promise<AtomFeedResult | null>;
  fetchThreadDetail: (input: {
    accountEmail: string;
    slot: number;
    messageId: string;
    skipRecovery?: boolean;
  }) => Promise<ThreadDetail>;
  executeAction: (input: {
    slot: number;
    threadId: string;
    action: GmailActionKind;
  }) => Promise<void>;
  openInGmail: (slot: number, messageId?: string) => Promise<void>;
  openUrl: (url: string) => Promise<void>;
  clearIkCache: (slot?: number) => void;
}

interface BackgroundTabLease {
  tabPromise: Promise<number | null>;
  tabId: number | null;
  users: number;
  closeTimer: ReturnType<typeof setTimeout> | null;
}

export function createGmailClient(deps: GmailClientDeps): GmailClient {
  const ikCache = new Map<number, string>();
  const ikInFlight = new Map<number, Promise<string>>();
  const leases = new Map<number, BackgroundTabLease>();
  const lingerMs = deps.tabLingerMs ?? TAB_LINGER_MS;

  async function readCookieAt(slot: number): Promise<string | undefined> {
    // Prefer /mail/u/{slot}/s/ first (RFC 6265 matches both /mail/u/{slot}/s/
    // and parent /mail/u/{slot}/), then fall back to /mail/u/{slot}/.
    const sScoped = await deps.getCookie(
      "GMAIL_AT",
      `${GMAIL_ORIGIN}/mail/u/${slot}/s/`,
    );
    if (sScoped) {
      return sScoped;
    }
    return deps.getCookie("GMAIL_AT", `${GMAIL_ORIGIN}/mail/u/${slot}/`);
  }

  async function readFreshAt(slot: number): Promise<string | null> {
    const cookieAt = await readCookieAt(slot);
    if (cookieAt) {
      return cookieAt;
    }

    // Fallback to Gmail basic HTML endpoint only when cookie lookup misses.
    const resp = await deps.fetch(`${GMAIL_ORIGIN}/mail/u/${slot}/h/`, {
      credentials: "include",
    });
    const html = await resp.text();
    if (!resp.ok || isSpreauthResponse(resp.url, html)) {
      return null;
    }
    return extractAtFromHtmlFallback(html);
  }

  async function resolveIk(
    slot: number,
    options?: { forceRefresh?: boolean; tabId?: number | null },
  ): Promise<string> {
    if (!options?.forceRefresh) {
      const cached = ikCache.get(slot);
      if (cached) {
        return cached;
      }
      const pending = ikInFlight.get(slot);
      if (pending) {
        return pending;
      }
    }

    const ikTokenKey = `tray:ik:${slot}`;
    const task = (async (): Promise<string> => {
      if (!options?.forceRefresh) {
        const persistedIk = await deps.storageGet(ikTokenKey);
        if (persistedIk) {
          ikCache.set(slot, persistedIk);
          return persistedIk;
        }
      }

      if (options?.tabId != null) {
        const tabIk = await deps.execFetchIkInTab(options.tabId, slot);
        if (tabIk) {
          ikCache.set(slot, tabIk);
          void deps.storageSet(ikTokenKey, tabIk).catch(() => {});
          return tabIk;
        }
      }

      const storageKey = `tray:ik-page:${slot}`;
      const storedPage = await deps.storageGet(storageKey);
      const startUrl = storedPage || `${GMAIL_ORIGIN}/mail/u/${slot}/s/`;

      let currentUrl = startUrl;
      for (let hop = 0; hop < 5; hop++) {
        const resp = await deps.fetch(currentUrl, { credentials: "include" });
        const html = await resp.text();
        if (!resp.ok || isSpreauthResponse(resp.url, html)) {
          const reauthUrl = extractSpreauthUrl(html) ?? undefined;
          throw new GmailReauthError(
            slot,
            "re-auth redirect while resolving ik",
            reauthUrl,
          );
        }
        const ik = extractIkFromHtml(html);
        if (ik) {
          ikCache.set(slot, ik);
          void deps.storageSet(ikTokenKey, ik).catch(() => {});
          return ik;
        }
        const refreshUrl = extractMetaRefreshUrl(html, currentUrl);
        if (refreshUrl) {
          await deps.storageSet(storageKey, refreshUrl);
          currentUrl = refreshUrl;
          continue;
        }
        break;
      }

      throw new GmailReauthError(slot, "unable to extract ID_KEY");
    })();

    if (!options?.forceRefresh) {
      ikInFlight.set(slot, task);
    }
    try {
      return await task;
    } finally {
      if (ikInFlight.get(slot) === task) {
        ikInFlight.delete(slot);
      }
    }
  }

  function borrowRecoveryTab(
    slot: number,
    targetUrl?: string,
  ): BackgroundTabLease {
    let lease = leases.get(slot);
    if (!lease) {
      const url = targetUrl || `${GMAIL_ORIGIN}/mail/u/${slot}/`;
      const created: BackgroundTabLease = {
        tabPromise: Promise.resolve(null),
        tabId: null,
        users: 0,
        closeTimer: null,
      };
      created.tabPromise = deps
        .openAndWaitGmailTab(slot, url, async () =>
          Boolean(await readCookieAt(slot)),
        )
        .then((id) => {
          created.tabId = id;
          if (id === null && leases.get(slot) === created) {
            leases.delete(slot);
          }
          return id;
        })
        .catch(() => {
          if (leases.get(slot) === created) {
            leases.delete(slot);
          }
          return null;
        });
      leases.set(slot, created);
      lease = created;
    }

    if (lease.closeTimer !== null) {
      clearTimeout(lease.closeTimer);
      lease.closeTimer = null;
    }
    lease.users += 1;
    return lease;
  }

  function releaseRecoveryTab(slot: number, lease: BackgroundTabLease): void {
    lease.users = Math.max(0, lease.users - 1);
    if (lease.users > 0) {
      return;
    }
    const finalize = () => {
      if (leases.get(slot) === lease) {
        leases.delete(slot);
      }
      void lease.tabPromise.then((id) => {
        if (id !== null) {
          void deps.closeTab(id).catch(() => {});
        }
      });
    };
    if (lingerMs <= 0) {
      finalize();
      return;
    }
    lease.closeTimer = setTimeout(finalize, lingerMs);
  }

  async function postActionOnce(
    slot: number,
    threadId: string,
    action: GmailActionKind,
    options: { forceFreshIk: boolean; tabId: number | null },
  ): Promise<void> {
    const [at, ik] = await Promise.all([
      readFreshAt(slot),
      resolveIk(slot, {
        forceRefresh: options.forceFreshIk,
        tabId: options.tabId,
      }),
    ]);
    if (!at) {
      throw new GmailReauthError(slot, "missing GMAIL_AT cookie");
    }
    const code = ACTION_CODE_MAP[action];

    const sjr = JSON.stringify([
      null,
      [
        [
          null,
          null,
          null,
          [null, code, threadId, threadId, "l:all", [], [], []],
        ],
        [null, null, null, null, null, null, [null, true, false]],
        [null, null, null, null, null, null, [null, true, false]],
      ],
      2,
      null,
      null,
      null,
      ik,
    ]);

    const endpoint = `${GMAIL_ORIGIN}/mail/u/${slot}/s/?v=or&ik=${encodeURIComponent(ik)}&at=${encodeURIComponent(at)}&subui=chrome&hl=en&ts=${deps.now()}`;

    let result: TabPostResult | null = null;
    if (options.tabId !== null) {
      result = await deps.execPostInTab(options.tabId, endpoint, sjr);
    }
    if (!result) {
      const body = new FormData();
      body.append("s_jr", sjr);
      const resp = await deps.fetch(endpoint, {
        method: "POST",
        credentials: "include",
        body,
      });
      result = {
        ok: resp.ok,
        status: resp.status,
        url: resp.url,
        text: await resp.text(),
      };
    }

    // Gmail frequently responds HTTP 200 with a /spreauth redirect body or an
    // embedded error payload; never trust resp.ok alone.
    if (isSpreauthResponse(result.url, result.text)) {
      const reauthUrl = extractSpreauthUrl(result.text) ?? undefined;
      throw new GmailReauthError(slot, "/spreauth redirect", reauthUrl);
    }
    if (!result.ok) {
      throw new Error(`Gmail action ${action} HTTP ${result.status}`);
    }
    const actionError = parseGmailActionError(result.text);
    if (actionError) {
      throw new GmailActionTokenError(slot, actionError);
    }
  }

  async function fetchFeedForSlot(
    slot: number,
  ): Promise<AtomFeedResult | null> {
    const resp = await deps.fetch(
      `${GMAIL_ORIGIN}/mail/u/${slot}/feed/atom?t=${deps.now()}`,
      { credentials: "include" },
    );
    // Out-of-range slots 302 redirect back to /u/0; signed-out sessions redirect
    // to accounts.google.com. Verify resp.url BEFORE reading the body so
    // redirected responses are cancelled immediately without decoding XML.
    if (!resp.ok || parseAccountSlot(resp.url) !== slot) {
      void resp.body?.cancel?.().catch(() => {});
      return null;
    }
    const text = await resp.text();
    return extractAtomFeed(text, slot);
  }

  async function scanAccounts(options?: {
    skipSlots?: ReadonlySet<number>;
    maxSlots?: number;
  }): Promise<AtomFeedResult[]> {
    const maxSlots = options?.maxSlots ?? MAX_ACCOUNT_SLOTS;
    const skipSlots = options?.skipSlots;
    const slots: number[] = [];
    for (let slot = 0; slot < maxSlots; slot++) {
      if (!skipSlots?.has(slot)) {
        slots.push(slot);
      }
    }

    const settled = await Promise.allSettled(
      slots.map((slot) => fetchFeedForSlot(slot)),
    );
    const seenEmails = new Set<string>();
    const results: AtomFeedResult[] = [];

    for (const item of settled) {
      if (item.status !== "fulfilled" || !item.value) {
        continue;
      }
      if (seenEmails.has(item.value.email)) {
        continue;
      }
      seenEmails.add(item.value.email);
      results.push(item.value);
    }

    return results.sort((a, b) => a.slot - b.slot);
  }

  async function fetchThreadDetailOnce(input: {
    accountEmail: string;
    slot: number;
    messageId: string;
  }): Promise<ThreadDetail> {
    const baseUrl = `${GMAIL_ORIGIN}/mail/u/${input.slot}`;
    const url = `${baseUrl}/?ui=2&view=pt&search=all&th=${encodeURIComponent(input.messageId)}`;
    const resp = await deps.fetch(url, { credentials: "include" });
    const html = await resp.text();
    if (
      !resp.ok ||
      isSpreauthResponse(resp.url, html) ||
      parseAccountSlot(resp.url) !== input.slot
    ) {
      throw new GmailReauthError(
        input.slot,
        `unable to load print view (status ${resp.status})`,
        extractSpreauthUrl(html) ?? undefined,
      );
    }
    return extractThreadMail(html, {
      accountEmail: input.accountEmail,
      slot: input.slot,
      messageId: input.messageId,
      baseUrl,
    });
  }

  async function fetchThreadDetail(input: {
    accountEmail: string;
    slot: number;
    messageId: string;
    skipRecovery?: boolean;
  }): Promise<ThreadDetail> {
    try {
      return await fetchThreadDetailOnce(input);
    } catch (err) {
      if (!(err instanceof GmailReauthError) || input.skipRecovery) {
        throw err;
      }
      const lease = borrowRecoveryTab(input.slot, err.reauthUrl);
      try {
        const tabId = await lease.tabPromise;
        if (tabId === null) {
          throw err;
        }
        return await fetchThreadDetailOnce(input);
      } finally {
        releaseRecoveryTab(input.slot, lease);
      }
    }
  }

  async function executeAction(input: {
    slot: number;
    threadId: string;
    action: GmailActionKind;
  }): Promise<void> {
    const { slot, threadId, action } = input;

    // If a fresh background recovery tab is already leased for this slot, reuse it directly.
    const existingLease = leases.has(slot) ? borrowRecoveryTab(slot) : null;
    try {
      const initialTabId =
        (existingLease ? await existingLease.tabPromise : null) ??
        (await deps.findOpenGmailTab(slot));

      try {
        await postActionOnce(slot, threadId, action, {
          forceFreshIk: false,
          tabId: initialTabId,
        });
        return;
      } catch (firstErr) {
        // Step 1: Drop cached ik, re-read fresh GMAIL_AT cookie, and retry once
        // before opening a background tab (handles plain token rotation quickly).
        ikCache.delete(slot);
        let retryErr: unknown = firstErr;
        if (!(firstErr instanceof GmailReauthError && firstErr.reauthUrl)) {
          try {
            await postActionOnce(slot, threadId, action, {
              forceFreshIk: true,
              tabId: initialTabId,
            });
            return;
          } catch (secondErr) {
            retryErr = secondErr;
          }
        }

        const needsTabRecovery =
          retryErr instanceof GmailReauthError ||
          retryErr instanceof GmailActionTokenError ||
          firstErr instanceof GmailReauthError;
        if (!needsTabRecovery || existingLease) {
          throw retryErr;
        }

        // Step 2: Open a silent background Gmail tab (loading the exact /spreauth
        // verification URL when Gmail provided one), wait until Gmail finishes
        // loading and sets GMAIL_AT, then replay the action same-origin from that tab.
        const reauthUrl =
          (retryErr instanceof GmailReauthError
            ? retryErr.reauthUrl
            : undefined) ??
          (firstErr instanceof GmailReauthError
            ? firstErr.reauthUrl
            : undefined);

        ikCache.delete(slot);
        const recoveryLease = borrowRecoveryTab(slot, reauthUrl);
        try {
          const tabId = await recoveryLease.tabPromise;
          if (tabId === null) {
            if (retryErr instanceof GmailReauthError) {
              throw retryErr;
            }
            throw new GmailReauthError(
              slot,
              "background session renewal timed out",
              reauthUrl,
            );
          }
          try {
            await postActionOnce(slot, threadId, action, {
              forceFreshIk: true,
              tabId,
            });
          } catch (finalErr) {
            if (finalErr instanceof GmailReauthError) {
              throw finalErr;
            }
            const reason =
              finalErr instanceof Error ? finalErr.message : String(finalErr);
            throw new GmailReauthError(slot, reason, reauthUrl);
          }
        } finally {
          releaseRecoveryTab(slot, recoveryLease);
        }
      }
    } finally {
      if (existingLease) {
        releaseRecoveryTab(slot, existingLease);
      }
    }
  }

  async function openInGmail(slot: number, messageId?: string): Promise<void> {
    const targetUrl = getOpenWebLink(slot, messageId);
    const tabs = await deps.queryGmailTabs();
    const sameSlotTab = tabs.find(
      (tab) => tab.url !== undefined && parseAccountSlot(tab.url) === slot,
    );
    if (sameSlotTab?.id !== undefined) {
      await deps.updateTab(sameSlotTab.id, targetUrl, sameSlotTab.windowId);
      return;
    }
    await deps.createTab(targetUrl);
  }

  async function openUrl(url: string): Promise<void> {
    await deps.createTab(url);
  }

  function clearIkCache(slot?: number): void {
    if (slot === undefined) {
      ikCache.clear();
      ikInFlight.clear();
    } else {
      ikCache.delete(slot);
      ikInFlight.delete(slot);
    }
  }

  return {
    scanAccounts,
    fetchFeedForSlot,
    fetchThreadDetail,
    executeAction,
    openInGmail,
    openUrl,
    clearIkCache,
  };
}

// Self-contained functions injected into a Gmail tab via chrome.scripting.executeScript
// so requests carry true same-origin headers (Origin: https://mail.google.com).
async function injectedPostAction(
  url: string,
  sjr: string,
): Promise<TabPostResult> {
  try {
    const body = new FormData();
    body.append("s_jr", sjr);
    const resp = await fetch(url, {
      method: "POST",
      credentials: "include",
      body,
    });
    const text = await resp.text();
    return {
      ok: resp.ok,
      status: resp.status,
      url: resp.url,
      text,
    };
  } catch {
    return { ok: false, status: 0, url, text: "" };
  }
}

async function injectedFetchIk(
  origin: string,
  slot: number,
): Promise<string | null> {
  try {
    let url = `${origin}/mail/u/${slot}/s/`;
    for (let hop = 0; hop < 5; hop++) {
      const resp = await fetch(url, { credentials: "include" });
      if (!resp.ok) {
        break;
      }
      const html = await resp.text();
      const match = html.match(/ID_KEY\s*=\s*['"]([^'"]+)['"]/);
      if (match?.[1]) {
        return match[1];
      }
      const refresh = html.match(
        /http-equiv=["']?refresh["']?[^>]*content=["'][^"']*url=([^"'>\s]+)/i,
      );
      if (!refresh?.[1]) {
        break;
      }
      const nextUrl = new URL(refresh[1].replace(/&amp;/g, "&"), url);
      if (nextUrl.origin !== origin) {
        break;
      }
      url = nextUrl.href;
    }
  } catch {
    // Ignore transient network failures in injected script
  }
  return null;
}

export function createChromeGmailClient(): GmailClient {
  const ownBackgroundTabs = new Set<number>();

  if (typeof chrome !== "undefined" && chrome.tabs?.onRemoved) {
    chrome.tabs.onRemoved.addListener((tabId) => {
      ownBackgroundTabs.delete(tabId);
    });
  }

  return createGmailClient({
    fetch: (input, init) => globalThis.fetch(input, init),
    async getCookie(name, url) {
      const direct = await chrome.cookies.get({ url, name });
      if (direct?.value) {
        return direct.value;
      }
      const stores = await chrome.cookies.getAllCookieStores();
      const results = await Promise.all(
        stores.map((store) =>
          chrome.cookies
            .get({ url, name, storeId: store.id })
            .catch(() => null),
        ),
      );
      for (const found of results) {
        if (found?.value) {
          return found.value;
        }
      }
      return undefined;
    },
    async storageGet(key) {
      const result = await chrome.storage.local.get(key);
      const val = result[key];
      return typeof val === "string" ? val : undefined;
    },
    async storageSet(key, value) {
      await chrome.storage.local.set({ [key]: value });
    },
    async findOpenGmailTab(slot) {
      const tabs = await chrome.tabs.query({
        url: `${GMAIL_ORIGIN}/mail/*`,
        status: "complete",
        discarded: false,
      });
      const found = tabs.find(
        (tab) =>
          tab.id !== undefined &&
          !ownBackgroundTabs.has(tab.id) &&
          tab.url !== undefined &&
          !tab.url.includes("spreauth") &&
          parseAccountSlot(tab.url) === slot,
      );
      return found?.id ?? null;
    },
    async openAndWaitGmailTab(slot, url, checkCookieReady) {
      const windows = await chrome.windows.getAll({ windowTypes: ["normal"] });
      if (windows.length === 0) {
        return null;
      }
      const tab = await chrome.tabs.create({ url, active: false });
      const tabId = tab.id;
      if (tabId === undefined) {
        return null;
      }
      ownBackgroundTabs.add(tabId);

      // Event-driven readiness check: wakes immediately on tab load completion
      // or GMAIL_AT cookie writes instead of fixed 250ms polling.
      return new Promise<number | null>((resolve) => {
        let settled = false;
        let checking = false;
        let tabLoaded = false;

        const finish = (result: number | null) => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timeoutId);
          chrome.tabs.onUpdated.removeListener(onUpdated);
          chrome.tabs.onRemoved.removeListener(onRemoved);
          chrome.cookies.onChanged.removeListener(onCookieChanged);
          if (result === null) {
            ownBackgroundTabs.delete(tabId);
            void chrome.tabs.remove(tabId).catch(() => {});
          }
          resolve(result);
        };

        const evaluate = async () => {
          if (settled || checking) {
            return;
          }
          checking = true;
          try {
            const current = await chrome.tabs.get(tabId).catch(() => null);
            if (!current) {
              finish(null);
              return;
            }
            const currentUrl = current.url ?? "";
            const isLoadedTargetSlot =
              current.status === "complete" &&
              currentUrl.startsWith(`${GMAIL_ORIGIN}/mail/`) &&
              !currentUrl.includes("spreauth") &&
              parseAccountSlot(currentUrl) === slot;
            tabLoaded = isLoadedTargetSlot;
            if (isLoadedTargetSlot && (await checkCookieReady())) {
              finish(tabId);
            }
          } finally {
            checking = false;
          }
        };

        const onUpdated = (
          updatedTabId: number,
          changeInfo: chrome.tabs.OnUpdatedInfo,
        ) => {
          if (
            updatedTabId === tabId &&
            (changeInfo.status === "complete" || changeInfo.url !== undefined)
          ) {
            void evaluate();
          }
        };

        const onRemoved = (removedTabId: number) => {
          if (removedTabId === tabId) {
            finish(null);
          }
        };

        const onCookieChanged = (
          changeInfo: chrome.cookies.CookieChangeInfo,
        ) => {
          if (
            tabLoaded &&
            !changeInfo.removed &&
            changeInfo.cookie.name === "GMAIL_AT"
          ) {
            void evaluate();
          }
        };

        const timeoutId = setTimeout(() => {
          finish(null);
        }, TAB_RECOVERY_TIMEOUT_MS);

        chrome.tabs.onUpdated.addListener(onUpdated);
        chrome.tabs.onRemoved.addListener(onRemoved);
        chrome.cookies.onChanged.addListener(onCookieChanged);
        void evaluate();
      });
    },
    async closeTab(tabId) {
      ownBackgroundTabs.delete(tabId);
      await chrome.tabs.remove(tabId);
    },
    async execPostInTab(tabId, url, sjr) {
      if (!chrome.scripting?.executeScript) {
        return null;
      }
      try {
        const [frame] = await chrome.scripting.executeScript({
          target: { tabId },
          func: injectedPostAction,
          args: [url, sjr],
        });
        return (frame?.result as TabPostResult | undefined) ?? null;
      } catch {
        return null;
      }
    },
    async execFetchIkInTab(tabId, slot) {
      if (!chrome.scripting?.executeScript) {
        return null;
      }
      try {
        const [frame] = await chrome.scripting.executeScript({
          target: { tabId },
          func: injectedFetchIk,
          args: [GMAIL_ORIGIN, slot],
        });
        return typeof frame?.result === "string" ? frame.result : null;
      } catch {
        return null;
      }
    },
    async queryGmailTabs() {
      const tabs = await chrome.tabs.query({
        url: `${GMAIL_ORIGIN}/*`,
      });
      return tabs
        .filter((tab) => tab.id === undefined || !ownBackgroundTabs.has(tab.id))
        .map((tab) => ({
          id: tab.id,
          url: tab.url,
          windowId: tab.windowId,
        }));
    },
    async createTab(url) {
      await chrome.tabs.create({ url, active: true });
    },
    async updateTab(tabId, url, windowId) {
      await chrome.tabs.update(tabId, { url, active: true });
      if (windowId !== undefined) {
        await chrome.windows
          .update(windowId, { focused: true })
          .catch(() => {});
      }
    },
    now: () => Date.now(),
  });
}
