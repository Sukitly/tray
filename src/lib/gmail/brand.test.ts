import { describe, expect, it } from "bun:test";
import { extractSenderBrandDomain, getBrandFaviconUrl } from "./brand";

describe("extractSenderBrandDomain", () => {
  it("extracts registrable brand domains from transactional subdomains", () => {
    expect(extractSenderBrandDomain("no-reply@accounts.google.com")).toBe(
      "google.com",
    );
    expect(extractSenderBrandDomain("updates@email.grok.com")).toBe("grok.com");
    expect(extractSenderBrandDomain("billing@mail.anthropic.com")).toBe(
      "anthropic.com",
    );
    expect(extractSenderBrandDomain("verify@x.com")).toBe("x.com");
    expect(extractSenderBrandDomain("hello@bsky.app")).toBe("bsky.app");
    expect(extractSenderBrandDomain("team@notify.acme.co.uk")).toBe(
      "acme.co.uk",
    );
  });

  it("returns null for personal webmail providers and invalid emails", () => {
    expect(extractSenderBrandDomain("alice@gmail.com")).toBeNull();
    expect(extractSenderBrandDomain("bob@outlook.com")).toBeNull();
    expect(extractSenderBrandDomain("carol@icloud.com")).toBeNull();
    expect(extractSenderBrandDomain("dave@qq.com")).toBeNull();
    expect(extractSenderBrandDomain("")).toBeNull();
    expect(extractSenderBrandDomain(undefined)).toBeNull();
  });

  it("builds Google s2 64px favicon URLs", () => {
    expect(getBrandFaviconUrl("anthropic.com")).toBe(
      "https://www.google.com/s2/favicons?domain=anthropic.com&sz=64",
    );
  });
});
