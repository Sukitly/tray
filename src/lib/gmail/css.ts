/**
 * Strips CSS @import rules (e.g. Google Fonts imports commonly placed at the top
 * of HTML email <style> blocks) so email stylesheets never fail to parse or
 * trigger external font fetches blocked by extension CSP.
 */
export function stripCssImports(css: string): string {
  return css.replace(/@import\s+(?:url\([^)]*\)|"[^"]*"|'[^']*')[^;]*;?/gi, "");
}
