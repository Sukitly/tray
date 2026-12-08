import { memo, useEffect, useRef } from "react";

const DARK_MODE_BRIGHTNESS = 1.5;

const BASE_RESET_STYLE = `
  :host {
    display: block;
    width: 100%;
    color: #111;
    background: #fff;
    font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: 14px;
    line-height: 1.55;
    word-break: break-word;
  }
  .tray-mail-body {
    width: 100%;
    max-width: 100%;
    overflow-x: auto;
    box-sizing: border-box;
  }
  img {
    max-width: 100%;
    height: auto;
  }
  pre {
    white-space: pre-wrap;
    overflow-x: auto;
  }
  blockquote {
    margin: 0.5rem 0;
    padding-left: 0.75rem;
    border-left: 2px solid #d4d4d4;
  }
`;

export const DARK_MODE_RULES = `
  :host {
    filter: invert(1) hue-rotate(180deg) brightness(${DARK_MODE_BRIGHTNESS});
    background: transparent;
  }
  img, video {
    filter: brightness(${1 / DARK_MODE_BRIGHTNESS}) invert(1) hue-rotate(180deg);
  }
  [data-email-bg] {
    filter: brightness(${1 / DARK_MODE_BRIGHTNESS}) invert(1) hue-rotate(180deg);
  }
  [data-email-bg] img, [data-email-bg] video {
    filter: none;
  }
  [data-email-bg] [data-email-bg] {
    filter: none;
  }
`;

const DARK_MODE_MEDIA_STYLE = `
  @media (prefers-color-scheme: dark) {
    ${DARK_MODE_RULES}
  }
`;

const MIN_FIT_ZOOM = 0.55;

function buildStyleSheets(rules: string[]): CSSStyleSheet[] {
  const sheets: CSSStyleSheet[] = [];
  for (const css of rules) {
    if (!css.trim()) {
      continue;
    }
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      sheets.push(sheet);
    } catch {
      // Ignore malformed third-party email CSS rules.
    }
  }
  return sheets;
}

export const ShadowMailBody = memo(function ShadowMailBody({
  contentHtml,
  styles,
}: {
  contentHtml: string;
  styles: string[];
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const shadowRef = useRef<ShadowRoot | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) {
      return;
    }
    const shadow = shadowRef.current ?? host.attachShadow({ mode: "open" });
    shadowRef.current = shadow;

    shadow.adoptedStyleSheets = buildStyleSheets([
      BASE_RESET_STYLE,
      ...styles,
      DARK_MODE_MEDIA_STYLE,
    ]);

    let wrapper = shadow.querySelector<HTMLDivElement>(".tray-mail-body");
    if (!wrapper) {
      wrapper = document.createElement("div");
      wrapper.className = "tray-mail-body";
      shadow.appendChild(wrapper);
    }
    wrapper.style.zoom = "";
    wrapper.innerHTML = contentHtml;

    const fitToWidth = () => {
      wrapper.style.zoom = "";
      const available = host.clientWidth;
      const contentWidth = wrapper.scrollWidth;
      if (available > 0 && contentWidth > available + 1) {
        const scale = Math.max(MIN_FIT_ZOOM, available / contentWidth);
        wrapper.style.zoom = String(scale);
      }
    };

    const rafId = requestAnimationFrame(fitToWidth);

    // Re-fit if the host width settles after the popup expands to preview width.
    let lastWidth = host.clientWidth;
    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (host.clientWidth !== lastWidth) {
              lastWidth = host.clientWidth;
              fitToWidth();
            }
          })
        : null;
    resizeObserver?.observe(host);

    // Re-fit after external images finish loading in case they widen fixed tables.
    const images = Array.from(wrapper.querySelectorAll("img"));
    for (const img of images) {
      if (!img.complete) {
        img.addEventListener("load", fitToWidth, { once: true });
      }
    }

    const handleClick = (event: Event) => {
      const target = event.target as HTMLElement | null;
      const anchor = target?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor) {
        return;
      }
      const href = anchor.getAttribute("href");
      if (!href) {
        return;
      }
      if (
        href.startsWith("http://") ||
        href.startsWith("https://") ||
        href.startsWith("mailto:")
      ) {
        event.preventDefault();
        if (typeof chrome !== "undefined" && chrome.tabs?.create) {
          void chrome.tabs.create({ url: href });
        } else {
          window.open(href, "_blank", "noopener,noreferrer");
        }
      }
    };

    shadow.addEventListener("click", handleClick);
    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      for (const img of images) {
        img.removeEventListener("load", fitToWidth);
      }
      shadow.removeEventListener("click", handleClick);
    };
  }, [contentHtml, styles]);

  return <div ref={hostRef} className="w-full min-w-0" />;
});
