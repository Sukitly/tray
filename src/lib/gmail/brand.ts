const PERSONAL_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "yahoo.com",
  "yahoo.co.jp",
  "ymail.com",
  "proton.me",
  "protonmail.com",
  "pm.me",
  "qq.com",
  "foxmail.com",
  "163.com",
  "126.com",
  "sina.com",
  "sohu.com",
  "yeah.net",
  "fastmail.com",
  "hey.com",
  "aol.com",
  "zoho.com",
  "gmx.com",
  "mail.com",
]);

const TWO_PART_TLDS: ReadonlySet<string> = new Set([
  "co.uk",
  "org.uk",
  "ac.uk",
  "co.jp",
  "ne.jp",
  "or.jp",
  "com.cn",
  "net.cn",
  "org.cn",
  "com.hk",
  "com.tw",
  "com.au",
  "com.sg",
  "com.br",
  "co.kr",
  "co.in",
  "co.nz",
]);

/**
 * Extracts a registrable brand domain from a sender email address, stripping
 * transactional subdomains (e.g. mail.anthropic.com -> anthropic.com) and
 * returning null for personal webmail providers.
 */
export function extractSenderBrandDomain(email?: string): string | null {
  if (!email) {
    return null;
  }
  const atIndex = email.lastIndexOf("@");
  if (atIndex === -1 || atIndex === email.length - 1) {
    return null;
  }
  const host = email
    .slice(atIndex + 1)
    .trim()
    .toLowerCase()
    .replace(/\.+$/, "");

  if (!host?.includes(".") || /[^a-z0-9.-]/.test(host)) {
    return null;
  }

  const parts = host.split(".").filter(Boolean);
  if (parts.length < 2) {
    return null;
  }

  const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
  const registrable =
    TWO_PART_TLDS.has(lastTwo) && parts.length >= 3
      ? `${parts[parts.length - 3]}.${lastTwo}`
      : lastTwo;

  if (PERSONAL_EMAIL_DOMAINS.has(registrable)) {
    return null;
  }
  return registrable;
}

export function getBrandFaviconUrl(domain: string): string {
  return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64`;
}
