export const EMAIL_BG_ATTR = "data-email-bg";

const BACKGROUND_IMAGE_URL_PATTERN = /background(-image)?\s*:[^;"']*url\(/i;

/**
 * Returns true when an element carries a legacy `background=` image attribute
 * or an inline `background` / `background-image: ... url(...)` rule so
 * dark-mode styles can cancel the inversion filter on that element and its subtree.
 */
export function hasBackgroundImageAttr(
  backgroundAttr: string | null | undefined,
  styleAttr: string | null | undefined,
): boolean {
  if (backgroundAttr && backgroundAttr.trim() !== "") {
    return true;
  }
  return Boolean(styleAttr && BACKGROUND_IMAGE_URL_PATTERN.test(styleAttr));
}
