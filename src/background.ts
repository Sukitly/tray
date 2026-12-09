import { createChromeGmailClient } from "./lib/gmail/client";
import {
  POPUP_PORT_NAME,
  SNAPSHOT_EVENT_TYPE,
  type TrayRequest,
  type TrayResponse,
} from "./lib/messages";
import { TrayService } from "./lib/service";
import { createChromeTrayStorage } from "./lib/storage";
import type { MailSummary, TraySnapshot } from "./lib/types";

const POLL_ALARM_NAME = "tray:poll";
const WEBREQUEST_COOLDOWN_MS = 8_000;
const WEBREQUEST_DEBOUNCE_MS = 1_200;

const connectedPorts = new Set<chrome.runtime.Port>();

function broadcastSnapshot(snapshot: TraySnapshot): void {
  for (const port of connectedPorts) {
    try {
      port.postMessage({ type: SNAPSHOT_EVENT_TYPE, snapshot });
    } catch {
      connectedPorts.delete(port);
    }
  }
}

let lastBadgeCount: number | null = null;
let badgeColorsConfigured = false;

async function updateBadge(unreadCount: number): Promise<void> {
  if (lastBadgeCount === unreadCount) {
    return;
  }
  lastBadgeCount = unreadCount;
  if (unreadCount <= 0) {
    await chrome.action.setBadgeText({ text: "" });
    return;
  }
  const text = unreadCount > 999 ? "999+" : String(unreadCount);
  if (badgeColorsConfigured) {
    await chrome.action.setBadgeText({ text });
    return;
  }
  badgeColorsConfigured = true;
  await Promise.all([
    chrome.action.setBadgeText({ text }),
    chrome.action.setBadgeBackgroundColor({ color: "#171717" }),
    chrome.action.setBadgeTextColor({ color: "#FAFAFA" }),
  ]);
}

async function notifyNewMail(mail: MailSummary): Promise<string | null> {
  if (!chrome.notifications) {
    return null;
  }
  const id = `tray:${Date.now()}:${mail.slot}:${mail.messageId}`;
  await chrome.notifications.create(id, {
    type: "basic",
    iconUrl: chrome.runtime.getURL("icons/tray-128.png"),
    title: mail.title,
    message: `${mail.author.name}${mail.summary ? ` — ${mail.summary}` : ""}`,
    contextMessage: mail.accountEmail,
    buttons: [{ title: "Mark as read" }, { title: "Open in Gmail" }],
  });
  return id;
}

async function ensurePollAlarm(intervalMinutes: number): Promise<void> {
  await chrome.alarms.clear(POLL_ALARM_NAME);
  await chrome.alarms.create(POLL_ALARM_NAME, {
    periodInMinutes: Math.max(0.5, intervalMinutes),
  });
}

const service = new TrayService({
  client: createChromeGmailClient(),
  storage: createChromeTrayStorage(),
  updateBadge,
  notifyNewMail,
  async clearNotification(id) {
    await chrome.notifications.clear(id);
  },
  onSnapshotChanged: broadcastSnapshot,
  hasSnapshotListeners: () => connectedPorts.size > 0,
  onPollIntervalChanged: ensurePollAlarm,
});

// Register all MV3 event listeners synchronously at top level so Chrome can wake
// the service worker cleanly after suspension.

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== POPUP_PORT_NAME) {
    return;
  }
  connectedPorts.add(port);
  port.onDisconnect.addListener(() => {
    connectedPorts.delete(port);
  });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === POLL_ALARM_NAME) {
    void service.refresh();
  }
});

chrome.notifications.onClicked.addListener((notificationId) => {
  if (!notificationId.startsWith("tray:")) {
    return;
  }
  void service.handleNotificationClick(notificationId);
});

chrome.notifications.onButtonClicked.addListener(
  (notificationId, buttonIndex) => {
    if (!notificationId.startsWith("tray:")) {
      return;
    }
    void service.handleNotificationButtonClick(notificationId, buttonIndex);
  },
);

let lastSyncTriggerAt = 0;
let pendingSyncTimer: ReturnType<typeof setTimeout> | null = null;

chrome.webRequest.onBeforeRequest.addListener(
  () => {
    const now = Date.now();
    if (now - lastSyncTriggerAt < WEBREQUEST_COOLDOWN_MS) {
      return undefined;
    }
    lastSyncTriggerAt = now;
    if (pendingSyncTimer !== null) {
      clearTimeout(pendingSyncTimer);
    }
    pendingSyncTimer = setTimeout(() => {
      pendingSyncTimer = null;
      void service.refresh();
    }, WEBREQUEST_DEBOUNCE_MS);
    return undefined;
  },
  { urls: ["https://mail.google.com/sync/*"] },
);

async function handleRequest(request: TrayRequest): Promise<TrayResponse> {
  try {
    switch (request.type) {
      case "tray:getSnapshot": {
        await service.ensureHydrated();
        return { ok: true, data: service.getSnapshot() };
      }
      case "tray:refresh": {
        const snapshot = await service.refresh({
          fullDiscovery: request.fullDiscovery,
        });
        return { ok: true, data: snapshot };
      }
      case "tray:mailAction": {
        const snapshot = await service.performMailAction({
          accountEmail: request.accountEmail,
          messageId: request.messageId,
          action: request.action,
          mailHint: request.mailHint,
        });
        return { ok: true, data: snapshot };
      }
      case "tray:markAllAsRead": {
        const snapshot = await service.markAllAsRead(request.accountEmail);
        return { ok: true, data: snapshot };
      }
      case "tray:fetchThread": {
        const detail = await service.fetchThreadDetail({
          accountEmail: request.accountEmail,
          messageId: request.messageId,
          prefetch: request.prefetch,
        });
        return { ok: true, data: detail };
      }
      case "tray:setAccountMode": {
        const snapshot = await service.setAccountMode(
          request.email,
          request.mode,
        );
        return { ok: true, data: snapshot };
      }
      case "tray:updateSettings": {
        const snapshot = await service.updateSettings(request.patch);
        return { ok: true, data: snapshot };
      }
      case "tray:openInGmail": {
        await service.openInGmail(request.accountEmail, request.messageId);
        return { ok: true, data: undefined };
      }
      case "tray:openReauth": {
        const snapshot = await service.openReauth(request.accountEmail);
        return { ok: true, data: snapshot };
      }
      case "tray:openOptions": {
        await chrome.runtime.openOptionsPage();
        return { ok: true, data: undefined };
      }
    }
  } catch (caught) {
    return {
      ok: false,
      error: caught instanceof Error ? caught.message : String(caught),
    };
  }
}

chrome.runtime.onMessage.addListener(
  (message: unknown, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) {
      return false;
    }
    if (
      !message ||
      typeof message !== "object" ||
      !("type" in message) ||
      typeof (message as { type: unknown }).type !== "string" ||
      !(message as { type: string }).type.startsWith("tray:")
    ) {
      return false;
    }
    void handleRequest(message as TrayRequest).then(sendResponse);
    return true;
  },
);

async function bootstrap(fullDiscovery: boolean): Promise<void> {
  await service.ensureHydrated();
  const snapshot = service.getSnapshot();
  await ensurePollAlarm(snapshot.settings.pollIntervalMinutes);
  await service.refresh({ fullDiscovery });
}

chrome.runtime.onInstalled.addListener(() => {
  void bootstrap(true);
});

chrome.runtime.onStartup.addListener(() => {
  void bootstrap(true);
});

void service.ensureHydrated().then(async () => {
  const existingAlarm = await chrome.alarms.get(POLL_ALARM_NAME);
  if (!existingAlarm) {
    await ensurePollAlarm(service.getSnapshot().settings.pollIntervalMinutes);
  }
});
