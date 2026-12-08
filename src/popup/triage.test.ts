import { describe, expect, it } from "bun:test";
import type { AccountState, MailSummary } from "@/lib/types";
import {
  buildTriageList,
  buildUnifiedMails,
  formatAccountLabel,
  getFilteredUnreadTotal,
  getUnreadAccounts,
  pickNextMailAfterDispose,
} from "./triage";

function makeMail(email: string, id: string, modified: string): MailSummary {
  return {
    key: `${email}:${id}`,
    messageId: id,
    accountEmail: email,
    slot: 0,
    title: `Subject ${id}`,
    summary: `Summary ${id}`,
    url: `https://mail.google.com/mail/u/0?message_id=${id}`,
    modified,
    author: { name: "Sender", email: "sender@example.com" },
  };
}

function makeAccount(
  email: string,
  mails: MailSummary[],
  unreadCount = mails.length,
): AccountState {
  return {
    email,
    slot: 0,
    mode: "active",
    unreadCount,
    modified: "2025-06-03T10:00:00Z",
    mails,
    needsReauth: false,
  };
}

describe("formatAccountLabel", () => {
  it("strips @gmail.com while keeping custom Workspace domains intact", () => {
    expect(formatAccountLabel("sukitly@gmail.com")).toBe("sukitly");
    expect(formatAccountLabel("fastagent.sh@gmail.com")).toBe("fastagent.sh");
    expect(formatAccountLabel("alex@company.io")).toBe("alex@company.io");
  });
});

describe("buildUnifiedMails", () => {
  const m1 = makeMail("a@gmail.com", "1", "2025-06-03T08:00:00Z");
  const m2 = makeMail("b@gmail.com", "2", "2025-06-03T10:30:00Z");
  const m3 = makeMail("a@gmail.com", "3", "2025-06-03T09:15:00Z");
  const accounts = [
    makeAccount("a@gmail.com", [m1, m3]),
    makeAccount("b@gmail.com", [m2]),
    makeAccount("c@gmail.com", []),
  ];

  it("merges unread messages across accounts in reverse chronological order", () => {
    const unified = buildUnifiedMails(accounts, null);
    expect(unified.map((m) => m.key)).toEqual([
      "b@gmail.com:2",
      "a@gmail.com:3",
      "a@gmail.com:1",
    ]);
  });

  it("filters to a single account when selected", () => {
    const filtered = buildUnifiedMails(accounts, "a@gmail.com");
    expect(filtered.map((m) => m.key)).toEqual([
      "a@gmail.com:3",
      "a@gmail.com:1",
    ]);
  });

  it("returns only accounts with unread mail and computes totals accurately", () => {
    expect(getUnreadAccounts(accounts).map((a) => a.email)).toEqual([
      "a@gmail.com",
      "b@gmail.com",
    ]);
    expect(getFilteredUnreadTotal(accounts, null)).toBe(3);
    expect(getFilteredUnreadTotal(accounts, "b@gmail.com")).toBe(1);
  });
});

describe("buildTriageList", () => {
  const m1 = makeMail("a@gmail.com", "1", "2025-06-03T08:00:00Z");
  const m2 = makeMail("a@gmail.com", "2", "2025-06-03T10:00:00Z");
  const m3 = makeMail("b@gmail.com", "3", "2025-06-03T09:00:00Z");

  it("keeps session-read messages in place chronologically without duplicating live unread items", () => {
    const accounts = [
      makeAccount("a@gmail.com", [m1]),
      makeAccount("b@gmail.com", []),
    ];
    const sessionRead = new Map<string, MailSummary>([
      [m2.key, m2],
      [m3.key, m3],
      [m1.key, m1], // live unread wins over stale sessionRead entry
    ]);

    const list = buildTriageList(accounts, null, sessionRead);
    expect(
      list.map((m) => ({ key: m.key, isRead: m.isReadInSession })),
    ).toEqual([
      { key: "a@gmail.com:2", isRead: true },
      { key: "b@gmail.com:3", isRead: true },
      { key: "a@gmail.com:1", isRead: false },
    ]);

    const filtered = buildTriageList(accounts, "b@gmail.com", sessionRead);
    expect(filtered.map((m) => m.key)).toEqual(["b@gmail.com:3"]);
  });
});

describe("pickNextMailAfterDispose", () => {
  const m1 = makeMail("a@gmail.com", "1", "2025-06-03T10:00:00Z");
  const m2 = makeMail("a@gmail.com", "2", "2025-06-03T09:00:00Z");
  const m3 = makeMail("a@gmail.com", "3", "2025-06-03T08:00:00Z");

  it("advances to the next item or falls back to previous when disposing the last", () => {
    expect(pickNextMailAfterDispose([m1, m2, m3], m1.key)?.key).toBe(m2.key);
    expect(pickNextMailAfterDispose([m1, m2, m3], m2.key)?.key).toBe(m3.key);
    expect(pickNextMailAfterDispose([m1, m2, m3], m3.key)?.key).toBe(m2.key);
    expect(pickNextMailAfterDispose([m1], m1.key)).toBeNull();
  });
});
