import {
  getAttribute,
  type P5Container,
  querySelectorAll,
  setAttribute,
} from "./dom";

export const EMAIL_BG_ATTR = "data-email-bg";

/**
 * Marks elements carrying a background image (legacy `background=` attribute or
 * inline `background`/`background-image: ... url(...)`) so dark-mode Shadow DOM
 * styles can cancel the inversion filter on that element and its subtree.
 */
export function liftBackgroundImages(container: P5Container): number {
  let marked = 0;
  for (const el of querySelectorAll("[background], [style]", container)) {
    const attr = getAttribute(el, "background")?.trim() ?? "";
    const style = getAttribute(el, "style") ?? "";
    const hasImage =
      attr !== "" || /background(-image)?\s*:[^;"']*url\(/i.test(style);
    if (!hasImage) {
      continue;
    }
    setAttribute(el, EMAIL_BG_ATTR, "");
    marked++;
  }
  return marked;
}
