import type {
  AccountFilterMode,
  GmailActionKind,
  MailSummary,
  ThreadDetail,
  TraySettings,
  TraySnapshot,
} from "./types";

export const SNAPSHOT_EVENT_TYPE = "tray:snapshot";
export const POPUP_PORT_NAME = "tray:ui";

export type TrayRequest =
  | { type: "tray:getSnapshot" }
  | { type: "tray:refresh"; fullDiscovery?: boolean }
  | {
      type: "tray:mailAction";
      accountEmail: string;
      messageId: string;
      action: GmailActionKind;
      mailHint?: MailSummary;
    }
  | { type: "tray:markAllAsRead"; accountEmail: string }
  | {
      type: "tray:fetchThread";
      accountEmail: string;
      messageId: string;
      prefetch?: boolean;
    }
  | { type: "tray:setAccountMode"; email: string; mode: AccountFilterMode }
  | {
      type: "tray:updateSettings";
      patch: Partial<
        Pick<TraySettings, "pollIntervalMinutes" | "notificationsEnabled">
      >;
    }
  | { type: "tray:openInGmail"; accountEmail: string; messageId?: string }
  | { type: "tray:openReauth"; accountEmail: string }
  | { type: "tray:openOptions" };

export type TrayResponse<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: string };

async function sendRequest<T>(request: TrayRequest): Promise<T> {
  const response = (await chrome.runtime.sendMessage(
    request,
  )) as TrayResponse<T>;
  if (!response) {
    throw new Error("No response from Tray background service");
  }
  if (!response.ok) {
    throw new Error(response.error);
  }
  return response.data;
}

export function getSnapshot(): Promise<TraySnapshot> {
  return sendRequest<TraySnapshot>({ type: "tray:getSnapshot" });
}

export function refreshAccounts(fullDiscovery = false): Promise<TraySnapshot> {
  return sendRequest<TraySnapshot>({ type: "tray:refresh", fullDiscovery });
}

export function performMailAction(input: {
  accountEmail: string;
  messageId: string;
  action: GmailActionKind;
  mailHint?: MailSummary;
}): Promise<TraySnapshot> {
  return sendRequest<TraySnapshot>({ type: "tray:mailAction", ...input });
}

export function markAllAsRead(accountEmail: string): Promise<TraySnapshot> {
  return sendRequest<TraySnapshot>({
    type: "tray:markAllAsRead",
    accountEmail,
  });
}

export function fetchThreadDetail(
  accountEmail: string,
  messageId: string,
  options?: { prefetch?: boolean },
): Promise<ThreadDetail> {
  return sendRequest<ThreadDetail>({
    type: "tray:fetchThread",
    accountEmail,
    messageId,
    prefetch: options?.prefetch,
  });
}

export function setAccountMode(
  email: string,
  mode: AccountFilterMode,
): Promise<TraySnapshot> {
  return sendRequest<TraySnapshot>({
    type: "tray:setAccountMode",
    email,
    mode,
  });
}

export function updateSettings(
  patch: Partial<
    Pick<TraySettings, "pollIntervalMinutes" | "notificationsEnabled">
  >,
): Promise<TraySnapshot> {
  return sendRequest<TraySnapshot>({ type: "tray:updateSettings", patch });
}

export function openInGmail(
  accountEmail: string,
  messageId?: string,
): Promise<void> {
  return sendRequest<void>({
    type: "tray:openInGmail",
    accountEmail,
    messageId,
  });
}

export function openReauth(accountEmail: string): Promise<TraySnapshot> {
  return sendRequest<TraySnapshot>({
    type: "tray:openReauth",
    accountEmail,
  });
}

export function openOptionsPage(): Promise<void> {
  return sendRequest<void>({ type: "tray:openOptions" });
}
