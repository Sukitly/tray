import { describe, expect, it } from "bun:test";
import { parseGmailPrintDate } from "./date";
import {
  extractAtFromHtmlFallback,
  extractAtomFeed,
  extractMetaRefreshUrl,
  extractSpreauthUrl,
  extractThreadMail,
  isSpreauthResponse,
  parseAccountSlot,
  parseAddressField,
  parseGmailActionError,
  rewriteUrlSlot,
} from "./parser";

describe("parseAccountSlot & rewriteUrlSlot", () => {
  it("parses slot numbers across Gmail URL variants", () => {
    expect(parseAccountSlot("https://mail.google.com/mail/u/0/feed/atom")).toBe(
      0,
    );
    expect(parseAccountSlot("https://mail.google.com/mail/u/3/?ui=2")).toBe(3);
    expect(parseAccountSlot("https://mail.google.com/mail/u/7#inbox")).toBe(7);
    expect(parseAccountSlot("https://mail.google.com/sync/u/2/i/s")).toBe(2);
    expect(
      parseAccountSlot("https://accounts.google.com/ServiceLogin"),
    ).toBeNull();
  });

  it("rewrites hardcoded /u/0 entry links to the real slot", () => {
    const raw =
      "https://mail.google.com/mail/u/0?account_id=work@gmail.com&message_id=1973531a7027620c&view=conv&extsrc=atom";
    expect(rewriteUrlSlot(raw, 4)).toBe(
      "https://mail.google.com/mail/u/4?account_id=work@gmail.com&message_id=1973531a7027620c&view=conv&extsrc=atom",
    );
  });
});

describe("extractAtomFeed", () => {
  it("parses empty inbox feed and preserves email + fullCount", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<feed version="0.3" xmlns="http://purl.org/atom/ns#">
  <title>Gmail - Inbox for Alice@Gmail.com</title>
  <fullcount>0</fullcount>
  <modified>2025-06-03T09:23:46Z</modified>
</feed>`;
    const feed = extractAtomFeed(xml, 1);
    expect(feed).toEqual({
      slot: 1,
      email: "alice@gmail.com",
      modified: "2025-06-03T09:23:46Z",
      fullCount: 0,
      mails: [],
    });
  });

  it("rewrites hardcoded /u/0 links to target slot and extracts fullCount > entries.length", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<feed version="0.3" xmlns="http://purl.org/atom/ns#">
  <title>Gmail - work@gmail.com 的收件箱</title>
  <fullcount>42</fullcount>
  <modified>2025-06-03T09:49:33Z</modified>
  <entry>
    <title>Deploy Report &amp; Metrics</title>
    <summary>All checks passed</summary>
    <link rel="alternate" href="https://mail.google.com/mail/u/0?account_id=work@gmail.com&amp;message_id=1973531a7027620c&amp;view=conv&amp;extsrc=atom" type="text/html"/>
    <modified>2025-06-03T09:48:55Z</modified>
    <id>tag:gmail.google.com,2004:1833900846285808140</id>
    <author><name>CI Bot</name><email>ci@example.com</email></author>
  </entry>
</feed>`;
    const feed = extractAtomFeed(xml, 3);
    expect(feed.slot).toBe(3);
    expect(feed.email).toBe("work@gmail.com");
    expect(feed.fullCount).toBe(42);
    expect(feed.mails).toHaveLength(1);
    expect(feed.mails[0]).toEqual({
      key: "work@gmail.com:1973531a7027620c",
      messageId: "1973531a7027620c",
      accountEmail: "work@gmail.com",
      slot: 3,
      title: "Deploy Report & Metrics",
      summary: "All checks passed",
      url: "https://mail.google.com/mail/u/3?account_id=work@gmail.com&message_id=1973531a7027620c&view=conv&extsrc=atom",
      modified: "2025-06-03T09:48:55Z",
      author: { name: "CI Bot", email: "ci@example.com" },
    });
  });
});

describe("parseGmailPrintDate", () => {
  it("parses common Gmail print view date formats", () => {
    const a = parseGmailPrintDate("Tue, Jun 3, 2025 at 10:12 AM");
    expect(a).not.toBe("");
    expect(new Date(a).getFullYear()).toBe(2025);
    expect(new Date(a).getHours()).toBe(10);
    expect(new Date(a).getMinutes()).toBe(12);

    const b = parseGmailPrintDate("Jun 3, 2025,\u202f14:05");
    expect(b).not.toBe("");
    expect(new Date(b).getHours()).toBe(14);
    expect(new Date(b).getMinutes()).toBe(5);

    const c = parseGmailPrintDate("3 June 2025 at 8:30 PM");
    expect(c).not.toBe("");
    expect(new Date(c).getHours()).toBe(20);
    expect(new Date(c).getMinutes()).toBe(30);

    expect(parseGmailPrintDate("completely invalid text")).toBe("");
  });
});

describe("extractThreadMail", () => {
  it("extracts messages, styles, marks background images, resolves relative URLs, and strips scripts", () => {
    const html = `<!doctype html>
<html>
  <head>
    <title>Gmail - Weekly Digest</title>
    <style>body { font-family: sans-serif; }</style>
  </head>
  <body>
    <div class="maincontent">
      <font size="+1"><b>Weekly Digest</b></font>
      <font color="#777">1 message</font>
      <table class="message">
        <tr>
          <td><b>Alice</b> &lt;alice@example.com&gt;</td>
          <td align="right"><font size="-1">Tue, Jun 3, 2025 at 10:12 AM</font></td>
        </tr>
        <tr class="recipient">
          <td>
            <div>To: "Bob" &lt;bob@gmail.com&gt;, carol@gmail.com</div>
            <div>Cc: dave@gmail.com</div>
          </td>
        </tr>
        <tr>
          <td>
            <div style="overflow: hidden">
              <script>alert(1)</script>
              <table background="https://cdn.example.com/banner.jpg"><tr><td>Hero</td></tr></table>
              <p onclick="evil()">Hello <a href="javascript:alert(2)">bad</a> <a href="/files/report.pdf">report.pdf</a></p>
              <div><img src="?ui=2&amp;attid=0.1" /></div>
            </div>
          </td>
        </tr>
      </table>
    </div>
  </body>
</html>`;

    const detail = extractThreadMail(html, {
      accountEmail: "bob@gmail.com",
      slot: 2,
      messageId: "msg-1",
    });

    expect(detail.subject).toBe("Weekly Digest");
    expect(detail.messageCount).toBe(1);
    expect(detail.styles).toEqual(["body { font-family: sans-serif; }"]);
    expect(detail.messages).toHaveLength(1);

    const msg = detail.messages[0]!;
    expect(msg.senderName).toBe("Alice");
    expect(msg.senderEmail).toBe("alice@example.com");
    expect(msg.to).toEqual(["Bob <bob@gmail.com>"]);
    expect(msg.cc).toEqual(["dave@gmail.com"]);
    expect(msg.contentHtml).toContain("data-email-bg");
    expect(msg.contentHtml).not.toContain("<script>");
    expect(msg.contentHtml).not.toContain("onclick");
    expect(msg.contentHtml).not.toContain("javascript:");
    expect(msg.contentHtml).toContain(
      "https://mail.google.com/mail/u/2/?ui=2&amp;attid=0.1",
    );
    expect(msg.attachments).toEqual([
      {
        fileName: "report.pdf",
        url: "https://mail.google.com/files/report.pdf",
      },
    ]);
  });

  it("parses multiple address formats", () => {
    expect(
      parseAddressField(
        "&quot;Jane Doe&quot; &lt;jane@a.com&gt;, &lt;raw@b.com&gt;",
      ),
    ).toEqual(["Jane Doe <jane@a.com>", "raw@b.com"]);
  });
});

describe("action response diagnostics", () => {
  it("parses Gmail HTTP 200 action errors", () => {
    const body = `)]}'\n134&[null,[[null,[null,"Invalid action token",10],null]]]`;
    expect(parseGmailActionError(body)).toBe("Invalid action token");
    expect(
      parseGmailActionError(`)]}'\n42&[null,[[null,null,null]]]`),
    ).toBeNull();
  });

  it("detects /spreauth and login redirects", () => {
    expect(
      isSpreauthResponse(
        "https://mail.google.com/mail/u/0/s/",
        '<script>location="/mail/u/0/spreauth"</script>',
      ),
    ).toBe(true);
    expect(
      isSpreauthResponse("https://accounts.google.com/ServiceLogin", ""),
    ).toBe(true);
    expect(
      isSpreauthResponse(
        "https://mail.google.com/mail/u/0/s/?v=or",
        ")]}'\n0&[]",
      ),
    ).toBe(false);
  });

  it("extracts Gmail /spreauth verification URLs safely", () => {
    expect(
      extractSpreauthUrl(
        '<script>location.replace("https://mail.google.com/mail/u/6/spreauth?a=1&amp;b=2")</script>',
      ),
    ).toBe("https://mail.google.com/mail/u/6/spreauth?a=1&b=2");
    expect(
      extractSpreauthUrl('<script>location="/mail/u/2/spreauth?x=9"</script>'),
    ).toBe("https://mail.google.com/mail/u/2/spreauth?x=9");
    expect(
      extractSpreauthUrl("https://evil.example.com/mail/u/0/spreauth"),
    ).toBeNull();
  });

  it("extracts meta refresh URLs and HTML fallback at tokens without full DOM parsing", () => {
    expect(
      extractMetaRefreshUrl(
        '<html><head><meta http-equiv="refresh" content="0; url=/mail/u/1/s/?ik=abc&amp;v=1"></head></html>',
        "https://mail.google.com/mail/u/1/s/",
      ),
    ).toBe("https://mail.google.com/mail/u/1/s/?ik=abc&v=1");
    expect(
      extractMetaRefreshUrl(
        '<meta http-equiv="refresh" content="0; url=https://evil.example.com/phish">',
        "https://mail.google.com/mail/u/1/s/",
      ),
    ).toBeNull();

    expect(
      extractAtFromHtmlFallback(
        '<a href="/mail/u/0/h/abc/?v=c&amp;at=AF6bup123&amp;th=1">Read</a>',
      ),
    ).toBe("AF6bup123");
    expect(
      extractAtFromHtmlFallback(
        '<form><input type="hidden" name="at" value="AF6bup456"></form>',
      ),
    ).toBe("AF6bup456");
  });

  it("strips obfuscated javascript URIs, iframes, forms, and preserves nested divs/tables", () => {
    const html = `<!doctype html>
<html>
  <head><title>Gmail - Security Test</title></head>
  <body>
    <table class="message">
      <tr><td><b>Sec</b> &lt;sec@example.com&gt;</td></tr>
      <tr><td>
        <div style="overflow: hidden">
          <!-- hidden comment -->
          <iframe src="https://evil.test"><iframe>nested</iframe></iframe>
          <form action="https://evil.test"><input name="pw" /></form>
          <div style="background-image: url(https://cdn.example.com/bg.png)">
            <table><tr><td><a href="  java&#x09;script:alert(1)">xss</a></td></tr></table>
          </div>
          <img src="?ui=2&amp;pixel=1" width="1" height="1" />
        </div>
      </td></tr>
    </table>
  </body>
</html>`;
    const detail = extractThreadMail(html, {
      accountEmail: "u@gmail.com",
      slot: 0,
      messageId: "m-sec",
    });
    expect(detail.messages).toHaveLength(1);
    const body = detail.messages[0]!.contentHtml;
    expect(body).not.toContain("iframe");
    expect(body).not.toContain("<form");
    expect(body).not.toContain("javascript:");
    expect(body).toContain('data-email-bg=""');
    // 1x1 tracking pixel src is left unrewritten
    expect(body).toContain('src="?ui=2&amp;pixel=1"');
  });
});
