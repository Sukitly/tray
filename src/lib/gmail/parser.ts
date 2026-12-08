import { decodeHTML } from "entities";
import { parse } from "parse5";
import type {
  MailAttachment,
  MailSummary,
  ThreadDetail,
  ThreadMessage,
} from "../types";
import { parseGmailPrintDate } from "./date";
import {
  getAttribute,
  getInnerHTML,
  getTextContent,
  type P5Element,
  querySelector,
  querySelectorAll,
  removeAttribute,
  removeNode,
  setAttribute,
} from "./dom";
import { liftBackgroundImages } from "./email-background";

export interface AtomFeedResult {
  slot: number;
  email: string;
  modified: string;
  fullCount: number;
  mails: MailSummary[];
}

const EMAIL_PATTERN = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
const ATTACHMENT_EXT_PATTERN =
  /\.(pdf|docx?|xlsx?|pptx?|zip|rar|7z|tar|gz|png|jpg|jpeg|gif|webp|svg|md|txt|csv)(\?|$)/i;
const DANGEROUS_TAGS = "script, iframe, object, embed, base, form, meta";

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function parseAccountSlot(url: string): number | null {
  const match = url.match(/\/u\/(\d+)(?:[/?#]|$)/);
  if (!match) {
    return null;
  }
  const slot = Number.parseInt(match[1]!, 10);
  return Number.isNaN(slot) ? null : slot;
}

export function rewriteUrlSlot(url: string, slot: number): string {
  if (/\/u\/\d+/.test(url)) {
    return url.replace(/\/u\/\d+/, `/u/${slot}`);
  }
  return url;
}

export function extractMessageIdFromUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    const id =
      parsed.searchParams.get("message_id") ?? parsed.searchParams.get("th");
    if (id) {
      return id;
    }
  } catch {
    // Fallback to regex for partial/non-standard URLs
  }
  const match = url.match(/(?:message_id|th)=([^&#]+)/);
  return match ? match[1]! : null;
}

export function getInboxUrl(slot: number): string {
  return `https://mail.google.com/mail/u/${slot}/#inbox`;
}

export function getOpenWebLink(slot: number, messageId?: string): string {
  if (!messageId) {
    return getInboxUrl(slot);
  }
  return `https://mail.google.com/mail/u/${slot}/#inbox/${encodeURIComponent(messageId)}`;
}

export function extractAtomFeed(xml: string, slot: number): AtomFeedResult {
  const doc = parse(xml);
  const feedTitle = getTextContent(
    querySelector("feed > title", doc) ?? querySelector("title", doc),
  ).trim();
  const modified = getTextContent(
    querySelector("feed > modified", doc) ?? querySelector("modified", doc),
  ).trim();
  const fullCountRaw = getTextContent(querySelector("fullcount", doc)).trim();
  const parsedFullCount = Number.parseInt(fullCountRaw, 10);

  if (!feedTitle || !modified) {
    throw new Error(
      "Invalid Gmail Atom feed: missing title or modified timestamp",
    );
  }

  let email = feedTitle.match(EMAIL_PATTERN)?.[0] ?? "";
  const entries = querySelectorAll("entry", doc);

  if (!email) {
    for (const entry of entries) {
      const href = getAttribute(querySelector("link", entry), "href");
      if (!href) continue;
      try {
        const accountId = new URL(href).searchParams.get("account_id");
        if (accountId && EMAIL_PATTERN.test(accountId)) {
          email = accountId;
          break;
        }
      } catch {
        // Ignore malformed entry href when scanning for account_id
      }
    }
  }

  if (!email) {
    throw new Error(
      "Invalid Gmail Atom feed: unable to determine account email",
    );
  }

  const normalizedEmail = normalizeEmail(email);
  const mails: MailSummary[] = [];

  for (const entry of entries) {
    const rawHref = getAttribute(querySelector("link", entry), "href");
    if (!rawHref) {
      continue;
    }
    const rewrittenUrl = rewriteUrlSlot(rawHref, slot);
    const entryIdTag = getTextContent(querySelector("id", entry)).trim();
    const messageId = extractMessageIdFromUrl(rewrittenUrl) ?? entryIdTag;
    if (!messageId) {
      continue;
    }

    const title = getTextContent(querySelector("title", entry)).trim();
    const summary = getTextContent(querySelector("summary", entry)).trim();
    const entryModified =
      getTextContent(querySelector("modified", entry)).trim() || modified;
    const authorName = getTextContent(
      querySelector("author > name", entry),
    ).trim();
    const authorEmail = getTextContent(
      querySelector("author > email", entry),
    ).trim();

    mails.push({
      key: `${normalizedEmail}:${messageId}`,
      messageId,
      accountEmail: normalizedEmail,
      slot,
      title: title || "(No subject)",
      summary,
      url: rewrittenUrl,
      modified: entryModified,
      author: {
        name: authorName || authorEmail || "Unknown",
        email: authorEmail,
      },
    });
  }

  const fullCount = Number.isNaN(parsedFullCount)
    ? mails.length
    : Math.max(parsedFullCount, mails.length);

  return {
    slot,
    email: normalizedEmail,
    modified,
    fullCount,
    mails,
  };
}

export function parseAddressField(html: string): string[] {
  const result: string[] = [];
  const decoded = decodeHTML(html);
  const regex = /,?\s*"?([^",<]*?)"?\s*<([^>]+)>/g;
  let match = regex.exec(decoded);
  while (match !== null) {
    const name = match[1]?.trim() ?? "";
    const email = match[2]?.trim() ?? "";
    if (email) {
      if (name && name !== email) {
        result.push(`${name} <${email}>`);
      } else {
        result.push(email);
      }
    }
    match = regex.exec(decoded);
  }
  if (result.length === 0) {
    const emails = decoded.match(
      /[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+/g,
    );
    if (emails) {
      result.push(...emails);
    }
  }
  return result;
}

function sanitizeEmailTree(container: P5Element): void {
  for (const dangerous of querySelectorAll(DANGEROUS_TAGS, container)) {
    removeNode(dangerous);
  }
  for (const el of querySelectorAll("*", container)) {
    const attrsToRemove = el.attrs
      .map((attr) => attr.name)
      .filter((name) => {
        const lower = name.toLowerCase();
        if (lower.startsWith("on")) {
          return true;
        }
        if (lower === "href" || lower === "src") {
          const val = (getAttribute(el, name) ?? "").trim().toLowerCase();
          if (val.startsWith("javascript:") || val.startsWith("vbscript:")) {
            return true;
          }
        }
        return false;
      });
    for (const name of attrsToRemove) {
      removeAttribute(el, name);
    }
  }
}

export function extractThreadMail(
  html: string,
  meta: {
    accountEmail: string;
    slot: number;
    messageId: string;
    baseUrl?: string;
  },
): ThreadDetail {
  const doc = parse(html);

  let subject =
    getTextContent(querySelector("title", doc)).trim() ||
    getTextContent(
      querySelector('.maincontent font[size="+1"] b', doc),
    ).trim() ||
    "";
  if (subject.startsWith("Gmail - ")) {
    subject = subject.slice("Gmail - ".length).trim();
  }

  const messageCountText = getTextContent(
    querySelector('.maincontent font[color="#777"]', doc),
  );
  const messageCountMatch = messageCountText.match(/(\d+)\s+messages?/i);

  const styles = querySelectorAll("style", doc)
    .map((style) => getTextContent(style).trim())
    .filter(Boolean);

  const messageTables = querySelectorAll("table.message", doc);
  const messages: ThreadMessage[] = [];
  const baseUrl = meta.baseUrl ?? `https://mail.google.com/mail/u/${meta.slot}`;

  for (const table of messageTables) {
    const senderName = getTextContent(querySelector("b", table)).trim();
    const senderEmailMatch = getInnerHTML(table).match(
      /<b>.*?<\/b>\s*&lt;([^&]+)&gt;/,
    );
    const senderEmail = senderEmailMatch ? senderEmailMatch[1]!.trim() : "";

    const rawTime = getTextContent(
      querySelector('td[align="right"] font[size="-1"]', table),
    ).trim();
    const time = rawTime ? parseGmailPrintDate(rawTime) : "";

    const to: string[] = [];
    const cc: string[] = [];
    let replyTo: string | undefined;

    for (const div of querySelectorAll(".recipient div", table)) {
      const divHtml = getInnerHTML(div);
      if (divHtml.startsWith("To:")) {
        to.push(...parseAddressField(divHtml.slice("To:".length).trim()));
      } else if (divHtml.startsWith("Cc:")) {
        cc.push(...parseAddressField(divHtml.slice("Cc:".length).trim()));
      } else if (divHtml.startsWith("Reply-To:")) {
        replyTo = decodeHTML(divHtml.slice("Reply-To:".length).trim());
      }
    }

    const contentDiv = querySelector('div[style*="overflow: hidden"]', table);
    const attachments: MailAttachment[] = [];

    if (contentDiv) {
      sanitizeEmailTree(contentDiv);

      for (const anchor of querySelectorAll("a[href]", contentDiv)) {
        const rawHref = getAttribute(anchor, "href");
        if (!rawHref) {
          continue;
        }
        const resolvedHref =
          rawHref.startsWith("http://") ||
          rawHref.startsWith("https://") ||
          rawHref.startsWith("mailto:")
            ? rawHref
            : new URL(rawHref, `${baseUrl}/`).href;
        setAttribute(anchor, "href", resolvedHref);
        setAttribute(anchor, "target", "_blank");
        setAttribute(anchor, "rel", "noopener noreferrer");

        const fileName = getTextContent(anchor).trim() || resolvedHref;
        if (ATTACHMENT_EXT_PATTERN.test(resolvedHref)) {
          attachments.push({ fileName, url: resolvedHref });
        }
      }

      liftBackgroundImages(contentDiv);

      for (const img of querySelectorAll("img[src]", contentDiv)) {
        if (
          getAttribute(img, "height") === "1" &&
          getAttribute(img, "width") === "1"
        ) {
          continue;
        }
        const src = getAttribute(img, "src") ?? "";
        if (
          src &&
          !src.startsWith("http://") &&
          !src.startsWith("https://") &&
          !src.startsWith("data:")
        ) {
          setAttribute(img, "src", new URL(src, `${baseUrl}/`).href);
        }
      }
    }

    messages.push({
      senderName: senderName || senderEmail || "Unknown",
      senderEmail,
      time,
      to,
      cc,
      replyTo,
      contentHtml: getInnerHTML(contentDiv).trim(),
      contentText: getTextContent(contentDiv).trim(),
      attachments,
    });
  }

  const messageCount = messageCountMatch
    ? Number.parseInt(messageCountMatch[1]!, 10)
    : messages.length;

  return {
    accountEmail: normalizeEmail(meta.accountEmail),
    slot: meta.slot,
    messageId: meta.messageId,
    subject: subject || "(No subject)",
    messageCount,
    messages,
    styles,
  };
}

export function parseGmailActionError(text: string): string | null {
  return (
    text.match(/^\)\]\}'\s*\d+&\[null,\[\[null,\[null,"([^"]+)",\d+\]/)?.[1] ??
    null
  );
}

export function isSpreauthResponse(url: string, text: string): boolean {
  if (
    url.includes("/spreauth") ||
    url.includes("accounts.google.com") ||
    url.includes("/ServiceLogin")
  ) {
    return true;
  }
  return text.includes("/spreauth");
}

function isTrustedGoogleUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return (
      parsed.protocol === "https:" &&
      (parsed.hostname === "google.com" ||
        parsed.hostname.endsWith(".google.com"))
    );
  } catch {
    return false;
  }
}

export function extractSpreauthUrl(text: string): string | null {
  const abs = text.match(/https?:\/\/[^\s"'<>()]*spreauth[^\s"'<>()]*/i);
  if (abs?.[0]) {
    const cleaned = abs[0].replace(/&amp;/g, "&");
    if (isTrustedGoogleUrl(cleaned)) {
      return cleaned;
    }
  }
  const rel = text.match(
    /(?:^|[\s"'(=])(\/mail\/u\/\d+\/[^\s"'<>()]*spreauth[^\s"'<>()]*)/i,
  );
  if (rel?.[1]) {
    return `https://mail.google.com${rel[1].replace(/&amp;/g, "&")}`;
  }
  return null;
}

export function extractIkFromHtml(html: string): string | null {
  const match = html.match(/ID_KEY\s*=\s*['"]([^'"]+)['"]/);
  return match ? match[1]! : null;
}

export function extractMetaRefreshUrl(
  html: string,
  baseUrl: string,
): string | null {
  const doc = parse(html);
  const meta = querySelector('meta[http-equiv="refresh"]', doc);
  const content = getAttribute(meta, "content");
  if (!content) {
    return null;
  }
  const urlMatch = content.match(/url\s*=\s*['"]?([^'";]+)['"]?/i);
  if (!urlMatch?.[1]) {
    return null;
  }
  try {
    const resolved = new URL(
      urlMatch[1].trim().replace(/&amp;/g, "&"),
      baseUrl,
    );
    if (resolved.origin !== "https://mail.google.com") {
      return null;
    }
    return resolved.href;
  } catch {
    return null;
  }
}

export function extractAtFromHtmlFallback(html: string): string | null {
  const doc = parse(html);
  const anchor = querySelector('a[href*="at="]', doc);
  if (anchor) {
    const href = getAttribute(anchor, "href") ?? "";
    const query = href.split("?")[1];
    if (query) {
      const at = new URLSearchParams(query).get("at");
      if (at) {
        return at;
      }
    }
  }
  const input = querySelector('[name="at"]', doc);
  const val = getAttribute(input, "value");
  if (val && val !== "null") {
    return val;
  }
  return null;
}
