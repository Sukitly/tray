import { describe, expect, it } from "bun:test";
import { stripCssImports } from "./css";

describe("stripCssImports", () => {
  it("removes @import rules while preserving layout rules in email stylesheets", () => {
    const raw = `
@import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;600&display=swap');
@import "https://example.com/extra.css" screen;
.card { padding: 32px; border-radius: 16px; }
`;
    const cleaned = stripCssImports(raw).trim();
    expect(cleaned).not.toContain("@import");
    expect(cleaned).toBe(".card { padding: 32px; border-radius: 16px; }");
  });
});
