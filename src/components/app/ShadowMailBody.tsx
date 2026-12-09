import { memo, useEffect, useMemo, useRef } from "react";
import { stripCssImports } from "@/lib/gmail/css";

const DARK_MODE_BRIGHTNESS = 1.5;
const MIN_FIT_SCALE = 0.55;

const FRAME_BASE_STYLE = `
  html, body {
    margin: 0;
    padding: 0;
    background: #fff;
    color: #111;
    font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: 14px;
    line-height: 1.55;
    -webkit-text-size-adjust: 100%;
  }
  #tray-mail-root {
    display: flow-root;
    width: 100%;
    box-sizing: border-box;
  }
  pre {
    white-space: pre-wrap;
    overflow-x: auto;
  }
`;

export const DARK_MODE_RULES = `
  html {
    filter: invert(1) hue-rotate(180deg) brightness(${DARK_MODE_BRIGHTNESS});
    background: transparent;
  }
  body {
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

function escapeClosingStyleTag(css: string): string {
  return css.replace(/<\/style/gi, "<\\/style");
}

function buildEmailSrcDoc(contentHtml: string, styles: string[]): string {
  const emailStyleTags = styles
    .map((css) => stripCssImports(css).trim())
    .filter(Boolean)
    .map((css) => `<style>${escapeClosingStyleTag(css)}</style>`)
    .join("\n");

  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <base target="_blank" />
    <style>${FRAME_BASE_STYLE}</style>
    ${emailStyleTags}
    <style>${DARK_MODE_MEDIA_STYLE}</style>
  </head>
  <body><div id="tray-mail-root">${contentHtml}</div></body>
</html>`;
}

export const ShadowMailBody = memo(function ShadowMailBody({
  contentHtml,
  styles,
}: {
  contentHtml: string;
  styles: string[];
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const srcDoc = useMemo(
    () => buildEmailSrcDoc(contentHtml, styles),
    [contentHtml, styles],
  );

  useEffect(() => {
    const container = containerRef.current;
    const iframe = iframeRef.current;
    if (!container || !iframe || !srcDoc) {
      return;
    }

    let rootObserver: ResizeObserver | null = null;
    let docCleanup: (() => void) | null = null;
    let boundDoc: Document | null = null;
    let rafId = 0;
    let probeRafId = 0;
    let disposed = false;

    // Imperative, rAF-batched sizing directly on DOM nodes avoids React
    // re-renders and layout thrashing; #tray-mail-root (flow-root) reports true
    // content height independently of the iframe's own height.
    const applyLayout = () => {
      rafId = 0;
      const doc = iframe.contentDocument;
      const root = doc?.getElementById("tray-mail-root");
      if (!doc || !root) {
        return;
      }
      const availableWidth = container.clientWidth;
      if (availableWidth <= 0) {
        return;
      }

      const contentWidth = Math.max(availableWidth, root.scrollWidth);
      const needsScale = contentWidth > availableWidth + 1;
      const scale = needsScale
        ? Math.max(MIN_FIT_SCALE, availableWidth / contentWidth)
        : 1;

      const targetWidth = needsScale ? `${contentWidth}px` : "100%";
      if (iframe.style.width !== targetWidth) {
        iframe.style.width = targetWidth;
      }
      const targetTransform = needsScale ? `scale(${scale})` : "";
      if (iframe.style.transform !== targetTransform) {
        iframe.style.transform = targetTransform;
      }

      const contentHeight = Math.max(60, Math.ceil(root.offsetHeight));
      const targetFrameHeight = `${contentHeight}px`;
      if (iframe.style.height !== targetFrameHeight) {
        iframe.style.height = targetFrameHeight;
      }
      const targetContainerHeight = `${Math.ceil(contentHeight * scale)}px`;
      if (container.style.height !== targetContainerHeight) {
        container.style.height = targetContainerHeight;
      }
    };

    const scheduleLayout = () => {
      if (rafId !== 0) {
        return;
      }
      rafId = requestAnimationFrame(applyLayout);
    };

    const bindFrameDocument = (): boolean => {
      const doc = iframe.contentDocument;
      const root = doc?.getElementById("tray-mail-root");
      if (!doc || !root) {
        return false;
      }
      if (boundDoc === doc) {
        scheduleLayout();
        return true;
      }

      docCleanup?.();
      docCleanup = null;
      rootObserver?.disconnect();
      rootObserver = null;
      boundDoc = doc;

      const handleClick = (event: MouseEvent) => {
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

      doc.addEventListener("click", handleClick);

      if (typeof ResizeObserver !== "undefined") {
        rootObserver = new ResizeObserver(scheduleLayout);
        rootObserver.observe(root);
      }

      docCleanup = () => {
        doc.removeEventListener("click", handleClick);
      };

      applyLayout();
      return true;
    };

    // Bind as soon as #tray-mail-root is parsed instead of waiting for iframe
    // "load" (which blocks until every remote image/tracking pixel finishes).
    let probeAttempts = 0;
    const probeUntilBound = () => {
      probeRafId = 0;
      if (disposed) {
        return;
      }
      if (bindFrameDocument()) {
        return;
      }
      if (++probeAttempts < 60) {
        probeRafId = requestAnimationFrame(probeUntilBound);
      }
    };

    const containerObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(scheduleLayout)
        : null;
    containerObserver?.observe(container);

    const handleLoad = () => {
      bindFrameDocument();
      scheduleLayout();
    };

    iframe.addEventListener("load", handleLoad);
    probeUntilBound();

    return () => {
      disposed = true;
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
      }
      if (probeRafId !== 0) {
        cancelAnimationFrame(probeRafId);
      }
      iframe.removeEventListener("load", handleLoad);
      containerObserver?.disconnect();
      rootObserver?.disconnect();
      docCleanup?.();
    };
  }, [srcDoc]);

  return (
    <div
      ref={containerRef}
      style={{ height: "160px" }}
      className="relative w-full min-w-0 overflow-hidden"
    >
      <iframe
        ref={iframeRef}
        title="Email message body"
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        srcDoc={srcDoc}
        scrolling="no"
        style={{
          width: "100%",
          height: "160px",
          transformOrigin: "top left",
        }}
        className="block border-0 bg-transparent"
      />
    </div>
  );
});
