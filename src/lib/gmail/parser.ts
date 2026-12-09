import type {
  MailAttachment,
  MailSummary,
  ThreadDetail,
  ThreadMessage,
} from "../types";
import { parseGmailPrintDate } from "./date";
import { EMAIL_BG_ATTR, hasBackgroundImageAttr } from "./email-background";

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
const SLOT_PATTERN = /\/u\/(\d+)(?:[/?#]|$)/;
const SLOT_REPLACE_PATTERN = /\/u\/\d+/;
const MESSAGE_ID_PATTERN = /(?:^|[?&])(?:message_id|th)=([^&#]+)/;
const MESSAGE_COUNT_PATTERN = /(\d+)\s+messages?/i;
const SENDER_EMAIL_ANGLE_PATTERN = /<([^>\s]+@[^>\s]+)>/;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  ndash: "\u2013",
  mdash: "\u2014",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201c",
  rdquo: "\u201d",
  hellip: "\u2026",
  copy: "\u00a9",
  reg: "\u00ae",
  trade: "\u2122",
  bull: "\u2022",
  middot: "\u00b7",
  laquo: "\u00ab",
  raquo: "\u00bb",
  euro: "\u20ac",
  pound: "\u00a3",
  yen: "\u00a5",
  cent: "\u00a2",
  times: "\u00d7",
  divide: "\u00f7",
  plusmn: "\u00b1",
  deg: "\u00b0",
  ensp: "\u2002",
  emsp: "\u2003",
  thinsp: "\u2009",
  zwnj: "\u200c",
  zwj: "\u200d",
  shy: "\u00ad",
};

const ENTITY_PATTERN = /&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z][a-zA-Z0-9]*));/g;

function decodeEntities(input: string): string {
  if (input.indexOf("&") === -1) {
    return input;
  }
  return input.replace(
    ENTITY_PATTERN,
    (match, dec?: string, hex?: string, named?: string) => {
      if (dec !== undefined) {
        const code = Number.parseInt(dec, 10);
        if (code > 0 && code <= 0x10ffff) {
          return String.fromCodePoint(code);
        }
        return match;
      }
      if (hex !== undefined) {
        const code = Number.parseInt(hex, 16);
        if (code > 0 && code <= 0x10ffff) {
          return String.fromCodePoint(code);
        }
        return match;
      }
      if (named !== undefined) {
        const mapped =
          NAMED_ENTITIES[named] ?? NAMED_ENTITIES[named.toLowerCase()];
        if (mapped !== undefined) {
          return mapped;
        }
      }
      return match;
    },
  );
}

function escapeAttrValue(value: string): string {
  if (value.indexOf("&") === -1 && value.indexOf('"') === -1) {
    return value;
  }
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

function hasClassToken(classAttr: string | undefined, token: string): boolean {
  if (!classAttr) {
    return false;
  }
  const len = token.length;
  let idx = classAttr.indexOf(token);
  while (idx !== -1) {
    const beforeOk = idx === 0 || classAttr.charCodeAt(idx - 1) <= 32;
    const afterPos = idx + len;
    const afterOk =
      afterPos === classAttr.length || classAttr.charCodeAt(afterPos) <= 32;
    if (beforeOk && afterOk) {
      return true;
    }
    idx = classAttr.indexOf(token, idx + 1);
  }
  return false;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function parseAccountSlot(url: string): number | null {
  const match = SLOT_PATTERN.exec(url);
  if (!match) {
    return null;
  }
  const slot = Number.parseInt(match[1]!, 10);
  return Number.isNaN(slot) ? null : slot;
}

export function rewriteUrlSlot(url: string, slot: number): string {
  return url.replace(SLOT_REPLACE_PATTERN, `/u/${slot}`);
}

export function extractMessageIdFromUrl(url: string): string | null {
  const match = MESSAGE_ID_PATTERN.exec(url);
  if (!match?.[1]) {
    return null;
  }
  const raw = match[1];
  if (raw.indexOf("%") !== -1) {
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return raw;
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

// Fast XML helpers for Gmail's flat Atom feed format.
function extractXmlElementText(
  xml: string,
  tag: string,
  start: number,
  end: number,
): string {
  const openPrefix = `<${tag}`;
  const openLen = openPrefix.length;
  let pos = xml.indexOf(openPrefix, start);

  while (pos !== -1 && pos < end) {
    const afterName = xml.charCodeAt(pos + openLen);
    // Must be '>', '/', or whitespace so <title> doesn't match <titlebar>
    if (
      afterName === 62 || // '>'
      afterName === 47 || // '/'
      afterName <= 32
    ) {
      const gt = xml.indexOf(">", pos + openLen);
      if (gt === -1 || gt >= end) {
        return "";
      }
      if (xml.charCodeAt(gt - 1) === 47) {
        return "";
      }
      const closeTag = `</${tag}>`;
      const closePos = xml.indexOf(closeTag, gt + 1);
      if (closePos === -1 || closePos > end) {
        return "";
      }
      const inner = xml.slice(gt + 1, closePos);
      if (inner.startsWith("<![CDATA[") && inner.endsWith("]]>")) {
        return inner.slice(9, -3);
      }
      return decodeEntities(inner);
    }
    pos = xml.indexOf(openPrefix, pos + openLen);
  }
  return "";
}

function extractXmlElementRange(
  xml: string,
  tag: string,
  start: number,
  end: number,
): [number, number] | null {
  const openPrefix = `<${tag}`;
  const openLen = openPrefix.length;
  let pos = xml.indexOf(openPrefix, start);

  while (pos !== -1 && pos < end) {
    const afterName = xml.charCodeAt(pos + openLen);
    if (afterName === 62 || afterName === 47 || afterName <= 32) {
      const gt = xml.indexOf(">", pos + openLen);
      if (gt === -1 || gt >= end || xml.charCodeAt(gt - 1) === 47) {
        return null;
      }
      const closeTag = `</${tag}>`;
      const closePos = xml.indexOf(closeTag, gt + 1);
      if (closePos === -1 || closePos > end) {
        return null;
      }
      return [gt + 1, closePos];
    }
    pos = xml.indexOf(openPrefix, pos + openLen);
  }
  return null;
}

function extractXmlLinkHref(
  xml: string,
  start: number,
  end: number,
): string | null {
  let pos = xml.indexOf("<link", start);
  while (pos !== -1 && pos < end) {
    const afterName = xml.charCodeAt(pos + 5);
    if (afterName === 62 || afterName === 47 || afterName <= 32) {
      const gt = xml.indexOf(">", pos + 5);
      if (gt === -1 || gt >= end) {
        return null;
      }
      const tagSlice = xml.slice(pos + 5, gt);
      const hrefMatch = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tagSlice);
      if (hrefMatch) {
        return decodeEntities(hrefMatch[1] ?? hrefMatch[2] ?? "");
      }
      pos = xml.indexOf("<link", gt + 1);
      continue;
    }
    pos = xml.indexOf("<link", pos + 5);
  }
  return null;
}

function extractQueryParamFast(url: string, key: string): string | null {
  const needle = `${key}=`;
  let idx = url.indexOf("?");
  if (idx === -1) {
    return null;
  }
  idx = url.indexOf(needle, idx + 1);
  while (idx !== -1) {
    const prev = url.charCodeAt(idx - 1);
    if (prev === 63 || prev === 38) {
      // '?' or '&'
      const valStart = idx + needle.length;
      let valEnd = url.length;
      for (let i = valStart; i < url.length; i++) {
        const ch = url.charCodeAt(i);
        if (ch === 38 || ch === 35) {
          // '&' or '#'
          valEnd = i;
          break;
        }
      }
      const raw = url.slice(valStart, valEnd);
      if (raw.indexOf("%") !== -1) {
        try {
          return decodeURIComponent(raw);
        } catch {
          return raw;
        }
      }
      return raw;
    }
    idx = url.indexOf(needle, idx + needle.length);
  }
  return null;
}

export function extractAtomFeed(xml: string, slot: number): AtomFeedResult {
  const firstEntryIdx = xml.indexOf("<entry");
  const headerEnd = firstEntryIdx === -1 ? xml.length : firstEntryIdx;

  const feedTitle = (
    extractXmlElementText(xml, "title", 0, headerEnd) ||
    extractXmlElementText(xml, "title", 0, xml.length)
  ).trim();
  const modified = (
    extractXmlElementText(xml, "modified", 0, headerEnd) ||
    extractXmlElementText(xml, "modified", 0, xml.length)
  ).trim();
  const fullCountRaw = extractXmlElementText(
    xml,
    "fullcount",
    0,
    headerEnd,
  ).trim();
  const parsedFullCount = Number.parseInt(fullCountRaw, 10);

  if (!feedTitle || !modified) {
    throw new Error(
      "Invalid Gmail Atom feed: missing title or modified timestamp",
    );
  }

  let email = EMAIL_PATTERN.exec(feedTitle)?.[0] ?? "";

  // Collect entry slices in one pass so we can resolve email fallback if needed.
  const entryRanges: Array<[number, number]> = [];
  let scanPos = firstEntryIdx;
  while (scanPos !== -1) {
    const afterName = xml.charCodeAt(scanPos + 6);
    if (afterName === 62 || afterName <= 32) {
      const openEnd = xml.indexOf(">", scanPos + 6);
      if (openEnd === -1) {
        break;
      }
      const closePos = xml.indexOf("</entry>", openEnd + 1);
      if (closePos === -1) {
        break;
      }
      entryRanges.push([openEnd + 1, closePos]);
      scanPos = xml.indexOf("<entry", closePos + 8);
    } else {
      scanPos = xml.indexOf("<entry", scanPos + 6);
    }
  }

  if (!email) {
    for (const [eStart, eEnd] of entryRanges) {
      const href = extractXmlLinkHref(xml, eStart, eEnd);
      if (!href) {
        continue;
      }
      const accountId = extractQueryParamFast(href, "account_id");
      if (accountId && EMAIL_PATTERN.test(accountId)) {
        email = accountId;
        break;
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

  for (const [eStart, eEnd] of entryRanges) {
    const rawHref = extractXmlLinkHref(xml, eStart, eEnd);
    if (!rawHref) {
      continue;
    }
    const rewrittenUrl = rewriteUrlSlot(rawHref, slot);
    const messageId =
      extractMessageIdFromUrl(rewrittenUrl) ??
      extractXmlElementText(xml, "id", eStart, eEnd).trim();
    if (!messageId) {
      continue;
    }

    const title = extractXmlElementText(xml, "title", eStart, eEnd).trim();
    const summary = extractXmlElementText(xml, "summary", eStart, eEnd).trim();
    const entryModified =
      extractXmlElementText(xml, "modified", eStart, eEnd).trim() || modified;

    const authorRange = extractXmlElementRange(xml, "author", eStart, eEnd);
    let authorName = "";
    let authorEmail = "";
    if (authorRange) {
      authorName = extractXmlElementText(
        xml,
        "name",
        authorRange[0],
        authorRange[1],
      ).trim();
      authorEmail = extractXmlElementText(
        xml,
        "email",
        authorRange[0],
        authorRange[1],
      ).trim();
    }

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
  const decoded = decodeEntities(html);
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

// --- Single-pass streaming HTML tokenizer & sanitizer for Gmail print view ---

const VOID_TAGS: ReadonlySet<string> = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const RAWTEXT_TAGS: ReadonlySet<string> = new Set([
  "script",
  "style",
  "title",
  "textarea",
  "xmp",
]);

const DANGEROUS_VOID_TAGS: ReadonlySet<string> = new Set([
  "embed",
  "base",
  "meta",
]);

const DANGEROUS_CONTAINER_TAGS: ReadonlySet<string> = new Set([
  "script",
  "iframe",
  "object",
  "form",
]);

interface ParsedAttr {
  name: string;
  lower: string;
  value: string;
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isTagNameChar(code: number): boolean {
  return (
    (code >= 97 && code <= 122) ||
    (code >= 65 && code <= 90) ||
    (code >= 48 && code <= 57) ||
    code === 45 || // '-'
    code === 58 // ':'
  );
}

function parseStartTagAttrs(
  html: string,
  start: number,
  end: number,
): { attrs: ParsedAttr[]; selfClosing: boolean } {
  const attrs: ParsedAttr[] = [];
  let i = start;
  let selfClosing = false;

  while (i < end) {
    // Skip whitespace
    while (i < end && html.charCodeAt(i) <= 32) {
      i++;
    }
    if (i >= end) {
      break;
    }
    const ch = html.charCodeAt(i);
    if (ch === 47) {
      // '/'
      selfClosing = true;
      i++;
      continue;
    }

    // Parse attribute name
    const nameStart = i;
    while (i < end) {
      const c = html.charCodeAt(i);
      if (c <= 32 || c === 61 || c === 47 || c === 62) {
        break;
      }
      i++;
    }
    if (i === nameStart) {
      i++;
      continue;
    }
    const name = html.slice(nameStart, i);
    const lower = name.toLowerCase();

    // Skip whitespace before '='
    while (i < end && html.charCodeAt(i) <= 32) {
      i++;
    }

    let value = "";
    if (i < end && html.charCodeAt(i) === 61) {
      // '='
      i++;
      while (i < end && html.charCodeAt(i) <= 32) {
        i++;
      }
      if (i < end) {
        const quote = html.charCodeAt(i);
        if (quote === 34 || quote === 39) {
          // '"' or "'"
          i++;
          const valStart = i;
          const closeQuote = html.indexOf(quote === 34 ? '"' : "'", i);
          if (closeQuote !== -1 && closeQuote <= end) {
            value = html.slice(valStart, closeQuote);
            i = closeQuote + 1;
          } else {
            value = html.slice(valStart, end);
            i = end;
          }
        } else {
          const valStart = i;
          while (
            i < end &&
            html.charCodeAt(i) > 32 &&
            html.charCodeAt(i) !== 62
          ) {
            i++;
          }
          value = html.slice(valStart, i);
        }
      }
    }

    attrs.push({ name, lower, value });
  }

  return { attrs, selfClosing };
}

function findTagEnd(html: string, from: number): number {
  const len = html.length;
  let quote = 0;
  for (let i = from; i < len; i++) {
    const c = html.charCodeAt(i);
    if (quote !== 0) {
      if (c === quote) {
        quote = 0;
      }
    } else if (c === 34 || c === 39) {
      quote = c;
    } else if (c === 62) {
      return i;
    }
  }
  return -1;
}

function findRawTextClose(
  html: string,
  lowerHtml: string,
  tag: string,
  from: number,
): [number, number] {
  const closeNeedle = `</${tag}`;
  const needleLen = closeNeedle.length;
  let pos = lowerHtml.indexOf(closeNeedle, from);
  while (pos !== -1) {
    const nextCode = html.charCodeAt(pos + needleLen);
    if (
      pos + needleLen >= html.length ||
      nextCode === 62 ||
      nextCode === 47 ||
      nextCode <= 32
    ) {
      const gt = html.indexOf(">", pos + needleLen);
      return [pos, gt === -1 ? html.length : gt + 1];
    }
    pos = lowerHtml.indexOf(closeNeedle, pos + needleLen);
  }
  return [html.length, html.length];
}

function getAttrValue(
  attrs: ParsedAttr[],
  lowerName: string,
): string | undefined {
  for (let i = 0; i < attrs.length; i++) {
    if (attrs[i]!.lower === lowerName) {
      return decodeEntities(attrs[i]!.value);
    }
  }
  return undefined;
}

function isDangerousUri(decodedValue: string): boolean {
  let scheme = "";
  for (let i = 0; i < decodedValue.length; i++) {
    const code = decodedValue.charCodeAt(i);
    if (code <= 32) {
      continue;
    }
    scheme += decodedValue[i]!.toLowerCase();
    if (scheme.length >= 11) {
      break;
    }
  }
  return scheme.startsWith("javascript:") || scheme.startsWith("vbscript:");
}

function resolveRelativeUrl(
  raw: string,
  baseUrlSlash: string,
  baseOrigin: string,
): string {
  if (raw.charCodeAt(0) === 63) {
    // '?'
    return baseUrlSlash + raw;
  }
  if (raw.charCodeAt(0) === 47 && raw.charCodeAt(1) !== 47) {
    // '/path' (not '//host/path')
    return baseOrigin + raw;
  }
  try {
    return new URL(raw, baseUrlSlash).href;
  } catch {
    return raw;
  }
}

const EMPTY_ATTRS: ParsedAttr[] = [];

export function extractThreadMail(
  html: string,
  meta: {
    accountEmail: string;
    slot: number;
    messageId: string;
    baseUrl?: string;
  },
): ThreadDetail {
  const baseUrl = meta.baseUrl ?? `https://mail.google.com/mail/u/${meta.slot}`;
  const baseUrlSlash = `${baseUrl}/`;
  let baseOrigin = "https://mail.google.com";
  if (meta.baseUrl) {
    try {
      baseOrigin = new URL(baseUrl).origin;
    } catch {
      baseOrigin = "https://mail.google.com";
    }
  }
  const lowerHtml = html.toLowerCase();
  const len = html.length;

  let titleSubject = "";
  let fallbackSubject = "";
  let messageCountFromHeader: number | null = null;
  const styles: string[] = [];
  const messages: ThreadMessage[] = [];

  // Structural state outside/around messages
  let mainContentDivDepth = 0;
  let inSubjectFont = false;
  let capturingSubjectBold = false;
  let subjectBoldParts: string[] = [];
  let capturingCountFont = false;
  let countFontParts: string[] = [];

  // Per-message state
  let inMessage = false;
  let messageTableDepth = 0;
  let senderName = "";
  let senderEmail = "";
  let capturingSenderBold = false;
  let senderBoldParts: string[] = [];
  let lookingForSenderEmail = false;
  let senderCellTextParts: string[] = [];

  let inRightAlignTd = false;
  let capturingTimeFont = false;
  let timeFontParts: string[] = [];
  let rawTime = "";

  let inRecipient = false;
  let recipientTag = "";
  let recipientTagDepth = 0;
  let inRecipientDiv = false;
  let recipientDivDepth = 0;
  let recipientDivStart = -1;
  let to: string[] = [];
  let cc: string[] = [];
  let replyTo: string | undefined;

  // Content div sanitizer/rewriter state
  let inContentDiv = false;
  let contentDivDepth = 0;
  let skipDangerousTag = "";
  let skipDangerousDepth = 0;
  let contentHtmlParts: string[] = [];
  let contentTextParts: string[] = [];
  let attachments: MailAttachment[] = [];
  let activeAttachment: { url: string; textParts: string[] } | null = null;
  let activeAttachmentDepth = 0;

  const finalizeMessage = () => {
    const time = rawTime ? parseGmailPrintDate(rawTime.trim()) : "";
    messages.push({
      senderName: senderName || senderEmail || "Unknown",
      senderEmail,
      time,
      to,
      cc,
      replyTo,
      contentHtml: contentHtmlParts.join("").trim(),
      contentText: contentTextParts.join("").trim(),
      attachments,
    });

    inMessage = false;
    messageTableDepth = 0;
    senderName = "";
    senderEmail = "";
    capturingSenderBold = false;
    senderBoldParts = [];
    lookingForSenderEmail = false;
    senderCellTextParts = [];
    inRightAlignTd = false;
    capturingTimeFont = false;
    timeFontParts = [];
    rawTime = "";
    inRecipient = false;
    recipientTag = "";
    recipientTagDepth = 0;
    inRecipientDiv = false;
    recipientDivDepth = 0;
    recipientDivStart = -1;
    to = [];
    cc = [];
    replyTo = undefined;
    inContentDiv = false;
    contentDivDepth = 0;
    skipDangerousTag = "";
    skipDangerousDepth = 0;
    contentHtmlParts = [];
    contentTextParts = [];
    attachments = [];
    activeAttachment = null;
    activeAttachmentDepth = 0;
  };

  let pos = 0;
  while (pos < len) {
    const lt = html.indexOf("<", pos);
    const textEnd = lt === -1 ? len : lt;

    // Process text node [pos, textEnd)
    if (textEnd > pos) {
      if (inContentDiv) {
        if (skipDangerousDepth === 0) {
          const rawText = html.slice(pos, textEnd);
          contentHtmlParts.push(rawText);
          const decoded = decodeEntities(rawText);
          contentTextParts.push(decoded);
          if (activeAttachment) {
            activeAttachment.textParts.push(decoded);
          }
        }
      } else {
        if (capturingSubjectBold) {
          subjectBoldParts.push(decodeEntities(html.slice(pos, textEnd)));
        }
        if (capturingCountFont) {
          countFontParts.push(decodeEntities(html.slice(pos, textEnd)));
        }
        if (inMessage) {
          if (capturingSenderBold) {
            senderBoldParts.push(decodeEntities(html.slice(pos, textEnd)));
          } else if (lookingForSenderEmail) {
            senderCellTextParts.push(decodeEntities(html.slice(pos, textEnd)));
          }
          if (capturingTimeFont) {
            timeFontParts.push(decodeEntities(html.slice(pos, textEnd)));
          }
        }
      }
    }

    if (lt === -1) {
      break;
    }

    // Comment <!-- ... -->
    if (
      lt + 3 < len &&
      html.charCodeAt(lt + 1) === 33 && // '!'
      html.charCodeAt(lt + 2) === 45 && // '-'
      html.charCodeAt(lt + 3) === 45 // '-'
    ) {
      const commentEnd = html.indexOf("-->", lt + 4);
      pos = commentEnd === -1 ? len : commentEnd + 3;
      continue;
    }

    const nextChar = html.charCodeAt(lt + 1);

    // Declaration / PI: <!...> or <?...>
    if (nextChar === 33 || nextChar === 63) {
      const gt = html.indexOf(">", lt + 2);
      pos = gt === -1 ? len : gt + 1;
      continue;
    }

    // End tag: </tagName>
    if (nextChar === 47) {
      const nameStart = lt + 2;
      let nameEnd = nameStart;
      while (nameEnd < len && isTagNameChar(html.charCodeAt(nameEnd))) {
        nameEnd++;
      }
      const gt = html.indexOf(">", nameEnd);
      const nextPos = gt === -1 ? len : gt + 1;
      const tag = lowerHtml.slice(nameStart, nameEnd);
      pos = nextPos;

      if (!tag) {
        continue;
      }

      if (inContentDiv) {
        if (skipDangerousDepth > 0) {
          if (tag === skipDangerousTag) {
            skipDangerousDepth--;
            if (skipDangerousDepth === 0) {
              skipDangerousTag = "";
            }
          }
          continue;
        }

        if (tag === "div") {
          contentDivDepth--;
          if (contentDivDepth === 0) {
            inContentDiv = false;
            if (activeAttachment) {
              attachments.push({
                fileName:
                  activeAttachment.textParts.join("").trim() ||
                  activeAttachment.url,
                url: activeAttachment.url,
              });
              activeAttachment = null;
              activeAttachmentDepth = 0;
            }
            continue;
          }
        }

        if (tag === "table" && inMessage) {
          messageTableDepth = Math.max(1, messageTableDepth - 1);
        }

        if (tag === "a" && activeAttachment) {
          activeAttachmentDepth--;
          if (activeAttachmentDepth <= 0) {
            attachments.push({
              fileName:
                activeAttachment.textParts.join("").trim() ||
                activeAttachment.url,
              url: activeAttachment.url,
            });
            activeAttachment = null;
            activeAttachmentDepth = 0;
          }
        }

        if (!VOID_TAGS.has(tag) && !DANGEROUS_VOID_TAGS.has(tag)) {
          contentHtmlParts.push(`</${tag}>`);
        }
        continue;
      }

      // Structural end tags outside contentDiv
      if (mainContentDivDepth > 0 && tag === "div" && !inMessage) {
        mainContentDivDepth--;
      }
      if (capturingSubjectBold && tag === "b") {
        capturingSubjectBold = false;
        if (!fallbackSubject) {
          fallbackSubject = subjectBoldParts.join("").trim();
        }
        subjectBoldParts = [];
      }
      if (inSubjectFont && tag === "font") {
        inSubjectFont = false;
      }
      if (capturingCountFont && tag === "font") {
        capturingCountFont = false;
        if (messageCountFromHeader === null) {
          const countMatch = MESSAGE_COUNT_PATTERN.exec(
            countFontParts.join(""),
          );
          if (countMatch?.[1]) {
            messageCountFromHeader = Number.parseInt(countMatch[1], 10);
          }
        }
        countFontParts = [];
      }

      if (inMessage) {
        if (capturingSenderBold && tag === "b") {
          capturingSenderBold = false;
          senderName = senderBoldParts.join("").trim();
          senderBoldParts = [];
          lookingForSenderEmail = true;
          senderCellTextParts = [];
        } else if (lookingForSenderEmail && tag === "td") {
          lookingForSenderEmail = false;
          const cellText = senderCellTextParts.join("");
          const emailMatch = SENDER_EMAIL_ANGLE_PATTERN.exec(cellText);
          if (emailMatch?.[1]) {
            senderEmail = emailMatch[1].trim();
          }
          senderCellTextParts = [];
        }

        if (capturingTimeFont && tag === "font") {
          capturingTimeFont = false;
          if (!rawTime) {
            rawTime = timeFontParts.join("").trim();
          }
          timeFontParts = [];
        }
        if (inRightAlignTd && tag === "td") {
          inRightAlignTd = false;
        }

        if (inRecipient) {
          if (inRecipientDiv && tag === "div") {
            recipientDivDepth--;
            if (recipientDivDepth === 0) {
              inRecipientDiv = false;
              const divHtml = html.slice(recipientDivStart, lt);
              if (divHtml.startsWith("To:")) {
                to.push(...parseAddressField(divHtml.slice(3).trim()));
              } else if (divHtml.startsWith("Cc:")) {
                cc.push(...parseAddressField(divHtml.slice(3).trim()));
              } else if (divHtml.startsWith("Reply-To:")) {
                replyTo = decodeEntities(divHtml.slice(9).trim());
              }
              recipientDivStart = -1;
            }
          }
          if (tag === recipientTag) {
            recipientTagDepth--;
            if (recipientTagDepth === 0) {
              inRecipient = false;
              recipientTag = "";
            }
          }
        }

        if (tag === "table") {
          messageTableDepth--;
          if (messageTableDepth === 0) {
            finalizeMessage();
          }
        }
      }
      continue;
    }

    // Start tag: <tagName ...>
    if (!isAsciiLetter(nextChar)) {
      // Stray '<' treated as literal text
      if (inContentDiv && skipDangerousDepth === 0) {
        contentHtmlParts.push("&lt;");
        contentTextParts.push("<");
        if (activeAttachment) {
          activeAttachment.textParts.push("<");
        }
      }
      pos = lt + 1;
      continue;
    }

    const nameStart = lt + 1;
    let nameEnd = nameStart;
    while (nameEnd < len && isTagNameChar(html.charCodeAt(nameEnd))) {
      nameEnd++;
    }
    const tag = lowerHtml.slice(nameStart, nameEnd);
    const gt = findTagEnd(html, nameEnd);
    if (gt === -1) {
      break;
    }

    const { attrs, selfClosing } =
      nameEnd === gt
        ? { attrs: EMPTY_ATTRS, selfClosing: false }
        : parseStartTagAttrs(html, nameEnd, gt);
    pos = gt + 1;

    // Handle rawtext elements (<script>, <style>, <title>, <textarea>, <xmp>)
    if (RAWTEXT_TAGS.has(tag) && !selfClosing) {
      const [rawEnd, afterClose] = findRawTextClose(html, lowerHtml, tag, pos);
      const rawBody = html.slice(pos, rawEnd);
      pos = afterClose;

      if (tag === "title" && !titleSubject && !inContentDiv) {
        titleSubject = decodeEntities(rawBody).trim();
      } else if (tag === "style") {
        const trimmed = rawBody.trim();
        if (trimmed) {
          styles.push(trimmed);
        }
        if (inContentDiv && skipDangerousDepth === 0) {
          contentHtmlParts.push(`<style>${rawBody}</style>`);
          contentTextParts.push(rawBody);
        }
      } else if (tag === "script") {
        // Always stripped
      } else if (inContentDiv && skipDangerousDepth === 0) {
        // textarea / xmp: serialize safely without dangerous attrs
        let openTag = `<${tag}`;
        for (let i = 0; i < attrs.length; i++) {
          const a = attrs[i]!;
          if (a.lower.startsWith("on")) {
            continue;
          }
          openTag += ` ${a.lower}="${escapeAttrValue(decodeEntities(a.value))}"`;
        }
        contentHtmlParts.push(`${openTag}>${rawBody}</${tag}>`);
        contentTextParts.push(decodeEntities(rawBody));
      }
      continue;
    }

    // Inside contentDiv: sanitize & rewrite in one single pass
    if (inContentDiv) {
      if (skipDangerousDepth > 0) {
        if (tag === skipDangerousTag && !selfClosing) {
          skipDangerousDepth++;
        }
        continue;
      }

      if (DANGEROUS_VOID_TAGS.has(tag)) {
        continue;
      }
      if (DANGEROUS_CONTAINER_TAGS.has(tag)) {
        if (!selfClosing) {
          skipDangerousTag = tag;
          skipDangerousDepth = 1;
        }
        continue;
      }

      if (tag === "div" && !selfClosing) {
        contentDivDepth++;
      } else if (tag === "table" && inMessage && !selfClosing) {
        messageTableDepth++;
      }

      // Single pass over attributes for sanitization, URL resolution, and bg-image lifting
      const isImg = tag === "img";
      const isAnchor = tag === "a";
      let imgWidth: string | undefined;
      let imgHeight: string | undefined;
      let bgAttrVal: string | undefined;
      let styleAttrVal: string | undefined;
      let hasDataEmailBg = false;
      let resolvedAnchorHref: string | null = null;

      if (isImg) {
        for (let i = 0; i < attrs.length; i++) {
          const a = attrs[i]!;
          if (a.lower === "width") {
            imgWidth = a.value;
          } else if (a.lower === "height") {
            imgHeight = a.value;
          }
        }
      }

      const isTrackingPixel = isImg && imgWidth === "1" && imgHeight === "1";

      let outTag = `<${tag}`;
      let emittedTarget = false;
      let emittedRel = false;

      for (let i = 0; i < attrs.length; i++) {
        const attr = attrs[i]!;
        const lower = attr.lower;

        if (lower.startsWith("on")) {
          continue;
        }

        let decodedVal = decodeEntities(attr.value);

        if (lower === "href" || lower === "src") {
          if (isDangerousUri(decodedVal)) {
            continue;
          }
          if (isAnchor && lower === "href" && decodedVal) {
            if (
              !decodedVal.startsWith("http://") &&
              !decodedVal.startsWith("https://") &&
              !decodedVal.startsWith("mailto:")
            ) {
              decodedVal = resolveRelativeUrl(
                decodedVal,
                baseUrlSlash,
                baseOrigin,
              );
            }
            resolvedAnchorHref = decodedVal;
          } else if (
            isImg &&
            lower === "src" &&
            !isTrackingPixel &&
            decodedVal
          ) {
            if (
              !decodedVal.startsWith("http://") &&
              !decodedVal.startsWith("https://") &&
              !decodedVal.startsWith("data:")
            ) {
              decodedVal = resolveRelativeUrl(
                decodedVal,
                baseUrlSlash,
                baseOrigin,
              );
            }
          }
        } else if (lower === "background") {
          bgAttrVal = decodedVal;
        } else if (lower === "style") {
          styleAttrVal = decodedVal;
        } else if (lower === EMAIL_BG_ATTR) {
          hasDataEmailBg = true;
        } else if (isAnchor && lower === "target") {
          emittedTarget = true;
          decodedVal = "_blank";
        } else if (isAnchor && lower === "rel") {
          emittedRel = true;
          decodedVal = "noopener noreferrer";
        }

        outTag += ` ${lower}="${escapeAttrValue(decodedVal)}"`;
      }

      if (resolvedAnchorHref !== null) {
        if (!emittedTarget) {
          outTag += ' target="_blank"';
        }
        if (!emittedRel) {
          outTag += ' rel="noopener noreferrer"';
        }
        if (!selfClosing) {
          if (activeAttachment) {
            activeAttachmentDepth++;
          } else if (ATTACHMENT_EXT_PATTERN.test(resolvedAnchorHref)) {
            activeAttachment = { url: resolvedAnchorHref, textParts: [] };
            activeAttachmentDepth = 1;
          }
        } else if (ATTACHMENT_EXT_PATTERN.test(resolvedAnchorHref)) {
          attachments.push({
            fileName: resolvedAnchorHref,
            url: resolvedAnchorHref,
          });
        }
      } else if (isAnchor && activeAttachment && !selfClosing) {
        activeAttachmentDepth++;
      }

      if (!hasDataEmailBg && hasBackgroundImageAttr(bgAttrVal, styleAttrVal)) {
        outTag += ` ${EMAIL_BG_ATTR}=""`;
      }

      outTag += ">";
      contentHtmlParts.push(outTag);
      continue;
    }

    // Outside contentDiv: track Gmail print view structure
    if (!inMessage) {
      if (tag === "div") {
        if (mainContentDivDepth > 0 && !selfClosing) {
          mainContentDivDepth++;
        } else if (hasClassToken(getAttrValue(attrs, "class"), "maincontent")) {
          mainContentDivDepth = 1;
        }
      } else if (mainContentDivDepth > 0 && tag === "font") {
        const sizeVal = getAttrValue(attrs, "size");
        const colorVal = getAttrValue(attrs, "color");
        if (sizeVal === "+1" && !fallbackSubject) {
          inSubjectFont = true;
        } else if (colorVal === "#777" && messageCountFromHeader === null) {
          capturingCountFont = true;
          countFontParts = [];
        }
      } else if (inSubjectFont && tag === "b" && !fallbackSubject) {
        capturingSubjectBold = true;
        subjectBoldParts = [];
      } else if (
        tag === "table" &&
        hasClassToken(getAttrValue(attrs, "class"), "message")
      ) {
        inMessage = true;
        messageTableDepth = 1;
      }
      continue;
    }

    // Inside table.message (outside contentDiv)
    if (tag === "table" && !selfClosing) {
      messageTableDepth++;
    } else if (
      tag === "div" &&
      !inRecipient &&
      !selfClosing &&
      (getAttrValue(attrs, "style") ?? "")
        .toLowerCase()
        .includes("overflow: hidden")
    ) {
      inContentDiv = true;
      contentDivDepth = 1;
      continue;
    }

    if (inRecipient) {
      if (tag === recipientTag && !selfClosing) {
        recipientTagDepth++;
      }
      if (tag === "div" && !selfClosing) {
        if (!inRecipientDiv) {
          inRecipientDiv = true;
          recipientDivDepth = 1;
          recipientDivStart = pos;
        } else {
          recipientDivDepth++;
        }
      }
      continue;
    }

    if (hasClassToken(getAttrValue(attrs, "class"), "recipient")) {
      inRecipient = true;
      recipientTag = tag;
      recipientTagDepth = 1;
      continue;
    }

    if (!senderName && tag === "b" && !selfClosing) {
      capturingSenderBold = true;
      senderBoldParts = [];
    } else if (
      !rawTime &&
      tag === "td" &&
      getAttrValue(attrs, "align")?.toLowerCase() === "right"
    ) {
      inRightAlignTd = true;
    } else if (
      inRightAlignTd &&
      !rawTime &&
      tag === "font" &&
      getAttrValue(attrs, "size") === "-1"
    ) {
      capturingTimeFont = true;
      timeFontParts = [];
    }
  }

  // Handle unclosed table.message gracefully
  if (inMessage) {
    finalizeMessage();
  }

  let subject = titleSubject || fallbackSubject || "";
  if (subject.startsWith("Gmail - ")) {
    subject = subject.slice("Gmail - ".length).trim();
  }

  const messageCount =
    messageCountFromHeader !== null ? messageCountFromHeader : messages.length;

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
  const lowerHtml = html.toLowerCase();
  let pos = lowerHtml.indexOf("<meta");
  while (pos !== -1) {
    const afterName = html.charCodeAt(pos + 5);
    if (afterName <= 32 || afterName === 47 || afterName === 62) {
      const gt = findTagEnd(html, pos + 5);
      if (gt === -1) {
        return null;
      }
      const { attrs } = parseStartTagAttrs(html, pos + 5, gt);
      const httpEquiv = getAttrValue(attrs, "http-equiv")?.toLowerCase();
      if (httpEquiv === "refresh") {
        const content = getAttrValue(attrs, "content");
        if (!content) {
          return null;
        }
        const urlMatch = content.match(/url\s*=\s*['"]?([^'";]+)['"]?/i);
        if (!urlMatch?.[1]) {
          return null;
        }
        try {
          const resolved = new URL(urlMatch[1].trim(), baseUrl);
          if (resolved.origin !== "https://mail.google.com") {
            return null;
          }
          return resolved.href;
        } catch {
          return null;
        }
      }
      pos = lowerHtml.indexOf("<meta", gt + 1);
    } else {
      pos = lowerHtml.indexOf("<meta", pos + 5);
    }
  }
  return null;
}

export function extractAtFromHtmlFallback(html: string): string | null {
  // Fast scan for <a ... href="...at=...">
  const anchorMatch = html.match(
    /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*at=[^"]*)"|'([^']*at=[^']*)')/i,
  );
  if (anchorMatch) {
    const href = decodeEntities(anchorMatch[1] ?? anchorMatch[2] ?? "");
    const at = extractQueryParamFast(href, "at");
    if (at) {
      return at;
    }
  }

  // Fallback: input or element with name="at" and value="..."
  const lowerHtml = html.toLowerCase();
  let pos = lowerHtml.indexOf('name="at"');
  if (pos === -1) {
    pos = lowerHtml.indexOf("name='at'");
  }
  if (pos !== -1) {
    const lt = html.lastIndexOf("<", pos);
    const gt = lt !== -1 ? findTagEnd(html, lt + 1) : -1;
    if (lt !== -1 && gt !== -1) {
      let nameEnd = lt + 1;
      while (nameEnd < gt && isTagNameChar(html.charCodeAt(nameEnd))) {
        nameEnd++;
      }
      const { attrs } = parseStartTagAttrs(html, nameEnd, gt);
      if (getAttrValue(attrs, "name") === "at") {
        const val = getAttrValue(attrs, "value");
        if (val && val !== "null") {
          return val;
        }
      }
    }
  }
  return null;
}
