import { describe, expect, it } from "bun:test";
import {
  createGmailClient,
  type GmailClientDeps,
  GmailReauthError,
} from "./client";

function makeResponse(body: string, url: string, status = 200): Response {
  const resp = new Response(body, { status });
  Object.defineProperty(resp, "url", { value: url });
  return resp;
}

function makeAtom(email: string, msgId?: string): string {
  const entry = msgId
    ? `<entry>
        <title>Hi ${msgId}</title>
        <summary>Snippet</summary>
        <link rel="alternate" href="https://mail.google.com/mail/u/0?account_id=${email}&amp;message_id=${msgId}&amp;view=conv&amp;extsrc=atom" />
        <modified>2025-06-03T09:48:55Z</modified>
        <author><name>Sender</name><email>sender@example.com</email></author>
      </entry>`
    : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed version="0.3" xmlns="http://purl.org/atom/ns#">
  <title>Gmail - Inbox for ${email}</title>
  <fullcount>${msgId ? 1 : 0}</fullcount>
  <modified>2025-06-03T09:49:33Z</modified>
  ${entry}
</feed>`;
}

function createMockDeps(overrides: Partial<GmailClientDeps>): GmailClientDeps {
  const storage = new Map<string, string>();
  return {
    fetch: (async () => {
      throw new Error("fetch not stubbed");
    }) as unknown as GmailClientDeps["fetch"],
    getCookie: async () => "cookie-at-1",
    storageGet: async (k) => storage.get(k),
    storageSet: async (k, v) => {
      storage.set(k, v);
    },
    findOpenGmailTab: async () => null,
    openAndWaitGmailTab: async () => 101,
    closeTab: async () => {},
    execPostInTab: async () => null,
    execFetchIkInTab: async () => null,
    queryGmailTabs: async () => [],
    createTab: async () => {},
    updateTab: async () => {},
    now: () => 1700000000000,
    tabLingerMs: 0,
    ...overrides,
  };
}

describe("createGmailClient.scanAccounts", () => {
  it("scans u/0..u/9, drops out-of-range slots redirected to /u/0, and rewrites links", async () => {
    const requestedSlots: number[] = [];
    const client = createGmailClient(
      createMockDeps({
        fetch: async (input) => {
          const url = String(input);
          const slot = Number(url.match(/\/u\/(\d+)\//)?.[1]);
          requestedSlots.push(slot);
          if (slot === 0) {
            return makeResponse(makeAtom("primary@gmail.com", "m0"), url);
          }
          if (slot === 1) {
            return makeResponse(makeAtom("work@gmail.com", "m1"), url);
          }
          return makeResponse(
            makeAtom("primary@gmail.com", "m0"),
            "https://mail.google.com/mail/u/0/feed/atom",
          );
        },
      }),
    );

    const accounts = await client.scanAccounts({ maxSlots: 5 });
    expect(requestedSlots.sort()).toEqual([0, 1, 2, 3, 4]);
    expect(accounts.map((a) => ({ slot: a.slot, email: a.email }))).toEqual([
      { slot: 0, email: "primary@gmail.com" },
      { slot: 1, email: "work@gmail.com" },
    ]);
    expect(accounts[1]!.mails[0]!.url).toContain("/mail/u/1?");
  });

  it("skips explicitly excluded slots", async () => {
    const requestedSlots: number[] = [];
    const client = createGmailClient(
      createMockDeps({
        fetch: async (input) => {
          const url = String(input);
          const slot = Number(url.match(/\/u\/(\d+)\//)?.[1]);
          requestedSlots.push(slot);
          return makeResponse(makeAtom(`u${slot}@gmail.com`), url);
        },
      }),
    );

    await client.scanAccounts({ maxSlots: 4, skipSlots: new Set([1, 3]) });
    expect(requestedSlots.sort()).toEqual([0, 2]);
  });
});

describe("createGmailClient.executeAction", () => {
  it("always reads fresh GMAIL_AT cookie without caching across calls", async () => {
    const cookieValues = ["at-fresh-1", "at-fresh-2"];
    const seenAtParams: string[] = [];

    const client = createGmailClient(
      createMockDeps({
        getCookie: async () => cookieValues.shift(),
        fetch: async (input) => {
          const url = String(input);
          if (url.endsWith("/s/")) {
            return makeResponse("var ID_KEY = 'ik-abc';", url);
          }
          seenAtParams.push(new URL(url).searchParams.get("at") ?? "");
          return makeResponse(")]}'\n10&[null,[[null,null]]]", url);
        },
      }),
    );

    await client.executeAction({ slot: 0, threadId: "t1", action: "read" });
    await client.executeAction({ slot: 0, threadId: "t2", action: "archive" });
    expect(seenAtParams).toEqual(["at-fresh-1", "at-fresh-2"]);
  });

  it("retries once with fresh GMAIL_AT and ik on HTTP 200 Invalid action token without opening a tab", async () => {
    let atCount = 0;
    let postCount = 0;
    const openedUrls: string[] = [];

    const client = createGmailClient(
      createMockDeps({
        getCookie: async () => `at-${++atCount}`,
        openAndWaitGmailTab: async (_slot, url) => {
          openedUrls.push(url);
          return 77;
        },
        fetch: async (input) => {
          const url = String(input);
          if (url.endsWith("/s/")) {
            return makeResponse("var ID_KEY = 'ik-1';", url);
          }
          postCount++;
          if (postCount === 1) {
            return makeResponse(
              ')]}\'\n134&[null,[[null,[null,"Invalid action token",10],null]]]',
              url,
            );
          }
          return makeResponse(")]}'\n10&[null,[[null,null]]]", url);
        },
      }),
    );

    await client.executeAction({ slot: 1, threadId: "t1", action: "read" });
    expect(postCount).toBe(2);
    expect(atCount).toBe(2);
    expect(openedUrls).toEqual([]);
  });

  it("loads the exact /spreauth URL in a background tab and replays same-origin from that tab", async () => {
    const opened: string[] = [];
    const closed: number[] = [];
    const tabPosts: Array<{ tabId: number; url: string }> = [];

    const client = createGmailClient(
      createMockDeps({
        getCookie: async () => (opened.length > 0 ? "at-renewed" : "at-stale"),
        openAndWaitGmailTab: async (_slot, url) => {
          opened.push(url);
          return 999;
        },
        closeTab: async (id) => {
          closed.push(id);
        },
        execFetchIkInTab: async () => "ik-renewed",
        execPostInTab: async (tabId, url) => {
          tabPosts.push({ tabId, url });
          return {
            ok: true,
            status: 200,
            url,
            text: ")]}'\n10&[null,[[null,null]]]",
          };
        },
        fetch: async (input) => {
          const url = String(input);
          if (url.endsWith("/s/")) {
            return makeResponse("var ID_KEY = 'ik-2';", url);
          }
          return makeResponse(
            '<script>window.location="https://mail.google.com/mail/u/6/spreauth?verify=1"</script>',
            url,
          );
        },
      }),
    );

    await client.executeAction({ slot: 6, threadId: "t9", action: "read" });
    expect(opened).toEqual([
      "https://mail.google.com/mail/u/6/spreauth?verify=1",
    ]);
    expect(tabPosts).toHaveLength(1);
    expect(tabPosts[0]!.tabId).toBe(999);
    expect(tabPosts[0]!.url).toContain("at=at-renewed");
    expect(tabPosts[0]!.url).toContain("ik=ik-renewed");
    expect(closed).toEqual([999]);
  });

  it("throws GmailReauthError if background tab recovery times out or still fails", async () => {
    const client = createGmailClient(
      createMockDeps({
        openAndWaitGmailTab: async () => null,
        fetch: async (input) => {
          const url = String(input);
          if (url.endsWith("/s/")) {
            return makeResponse("var ID_KEY = 'ik-3';", url);
          }
          return makeResponse(
            '<script>window.location="/mail/u/0/spreauth"</script>',
            url,
          );
        },
      }),
    );

    await expect(
      client.executeAction({ slot: 0, threadId: "t9", action: "read" }),
    ).rejects.toBeInstanceOf(GmailReauthError);
  });

  it("persists ik across client restarts and deduplicates concurrent ik fetches", async () => {
    const sharedStorage = new Map<string, string>();
    let ikFetchCount = 0;

    const makeDeps = () =>
      createMockDeps({
        storageGet: async (k) => sharedStorage.get(k),
        storageSet: async (k, v) => {
          sharedStorage.set(k, v);
        },
        fetch: async (input) => {
          const url = String(input);
          if (url.endsWith("/s/")) {
            ikFetchCount++;
            return makeResponse("var ID_KEY = 'ik-persisted';", url);
          }
          return makeResponse(")]}'\n10&[null,[[null,null]]]", url);
        },
      });

    // 5 concurrent actions on a cold cache should trigger only 1 /s/ fetch.
    const client1 = createGmailClient(makeDeps());
    await Promise.all(
      ["t1", "t2", "t3", "t4", "t5"].map((threadId) =>
        client1.executeAction({ slot: 0, threadId, action: "read" }),
      ),
    );
    expect(ikFetchCount).toBe(1);

    // Simulated service worker restart: new client reuses persisted ik with 0 /s/ fetches.
    const client2 = createGmailClient(makeDeps());
    await client2.executeAction({ slot: 0, threadId: "t6", action: "read" });
    expect(ikFetchCount).toBe(1);
  });

  it("skips reading redirected feed bodies and avoids tab recovery on prefetch", async () => {
    let textCalled = false;
    let tabOpened = false;

    const client = createGmailClient(
      createMockDeps({
        openAndWaitGmailTab: async () => {
          tabOpened = true;
          return 123;
        },
        fetch: async (input) => {
          const url = String(input);
          if (url.includes("/feed/atom")) {
            const resp = makeResponse(
              makeAtom("primary@gmail.com"),
              "https://mail.google.com/mail/u/0/feed/atom",
            );
            resp.text = async () => {
              textCalled = true;
              return "";
            };
            return resp;
          }
          return makeResponse(
            '<script>location="/mail/u/0/spreauth"</script>',
            url,
          );
        },
      }),
    );

    const feed = await client.fetchFeedForSlot(4);
    expect(feed).toBeNull();
    expect(textCalled).toBe(false);

    await expect(
      client.fetchThreadDetail({
        accountEmail: "primary@gmail.com",
        slot: 0,
        messageId: "m1",
        skipRecovery: true,
      }),
    ).rejects.toBeInstanceOf(GmailReauthError);
    expect(tabOpened).toBe(false);
  });
});

describe("createGmailClient.openInGmail", () => {
  it("reuses only a tab matching the same account slot, never another slot", async () => {
    const updated: Array<{ id: number; url: string }> = [];
    const created: string[] = [];

    const client = createGmailClient(
      createMockDeps({
        queryGmailTabs: async () => [
          {
            id: 10,
            url: "https://mail.google.com/mail/u/0/#inbox",
            windowId: 1,
          },
          {
            id: 20,
            url: "https://mail.google.com/mail/u/2/#inbox",
            windowId: 1,
          },
        ],
        updateTab: async (id, url) => {
          updated.push({ id, url });
        },
        createTab: async (url) => {
          created.push(url);
        },
      }),
    );

    await client.openInGmail(2, "msg-xyz");
    expect(updated).toEqual([
      { id: 20, url: "https://mail.google.com/mail/u/2/#inbox/msg-xyz" },
    ]);
    expect(created).toEqual([]);

    await client.openInGmail(1, "msg-abc");
    expect(created).toEqual([
      "https://mail.google.com/mail/u/1/#inbox/msg-abc",
    ]);
  });
});
