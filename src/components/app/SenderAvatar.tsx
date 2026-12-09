import { memo, useCallback, useRef, useState } from "react";
import {
  extractSenderBrandDomain,
  getBrandFaviconUrl,
} from "@/lib/gmail/brand";
import { cn } from "@/lib/utils";

const AVATAR_TONES = [
  "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200",
  "bg-blue-50 text-blue-700 dark:bg-blue-950/70 dark:text-blue-300",
  "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300",
  "bg-amber-50 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300",
  "bg-violet-50 text-violet-700 dark:bg-violet-950/70 dark:text-violet-300",
  "bg-rose-50 text-rose-700 dark:bg-rose-950/70 dark:text-rose-300",
  "bg-sky-50 text-sky-700 dark:bg-sky-950/70 dark:text-sky-300",
  "bg-teal-50 text-teal-700 dark:bg-teal-950/70 dark:text-teal-300",
] as const;

// Cache favicon outcomes across views in this popup session so cached images
// render instantaneously without re-flickering or missing onLoad events.
const loadedBrandDomains = new Set<string>();
const failedBrandDomains = new Set<string>();

function hashSeed(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i++) {
    hash = (hash * 31 + input.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

function extractInitial(label: string): string {
  const cleaned = label.replace(/^["'\s]+/, "").trim();
  if (!cleaned) {
    return "?";
  }
  return cleaned[0]!.toUpperCase();
}

function getInitialImgState(
  domain: string | null,
): "idle" | "loaded" | "failed" {
  if (!domain || failedBrandDomains.has(domain)) {
    return "failed";
  }
  if (loadedBrandDomains.has(domain)) {
    return "loaded";
  }
  return "idle";
}

export const SenderAvatar = memo(function SenderAvatar({
  name,
  email,
  seed,
  size = "md",
  className,
}: {
  name: string;
  email?: string;
  seed?: string;
  size?: "sm" | "md";
  className?: string;
}) {
  const domain = extractSenderBrandDomain(email);
  const prevDomainRef = useRef(domain);
  const [imgState, setImgState] = useState<"idle" | "loaded" | "failed">(() =>
    getInitialImgState(domain),
  );

  // Synchronously reset state only when domain actually changes across renders
  // (never clobbering an already-loaded cached image on initial mount).
  if (prevDomainRef.current !== domain) {
    prevDomainRef.current = domain;
    setImgState(getInitialImgState(domain));
  }

  const handleImgOutcome = useCallback(
    (img: HTMLImageElement, targetDomain: string) => {
      // Google s2 returns a 16x16 generic globe when a domain has no real favicon.
      if (img.naturalWidth < 24 || img.naturalHeight < 24) {
        failedBrandDomains.add(targetDomain);
        setImgState("failed");
        return;
      }
      loadedBrandDomains.add(targetDomain);
      setImgState("loaded");
    },
    [],
  );

  const imgRefCallback = useCallback(
    (node: HTMLImageElement | null) => {
      if (!node || !domain) {
        return;
      }
      if (node.complete && node.naturalWidth > 0) {
        handleImgOutcome(node, domain);
      }
    },
    [domain, handleImgOutcome],
  );

  const tone =
    AVATAR_TONES[hashSeed((seed || name).toLowerCase()) % AVATAR_TONES.length]!;
  const sizeClass = size === "sm" ? "size-7 text-xs" : "size-9 text-sm";

  if (domain && imgState !== "failed") {
    return (
      <span
        aria-hidden="true"
        className={cn(
          "relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full select-none",
          sizeClass,
          imgState === "loaded"
            ? "border border-border/70 bg-white dark:bg-white/95"
            : tone,
          className,
        )}
      >
        {imgState !== "loaded" && (
          <span className="font-semibold">{extractInitial(name)}</span>
        )}
        <img
          ref={imgRefCallback}
          key={domain}
          src={getBrandFaviconUrl(domain)}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onLoad={(event) => handleImgOutcome(event.currentTarget, domain)}
          onError={() => {
            failedBrandDomains.add(domain);
            setImgState("failed");
          }}
          className={cn(
            "object-contain transition-opacity duration-150",
            size === "sm" ? "size-4" : "size-5",
            imgState === "loaded" ? "opacity-100" : "absolute opacity-0",
          )}
        />
      </span>
    );
  }

  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-full font-semibold select-none",
        sizeClass,
        tone,
        className,
      )}
    >
      {extractInitial(name)}
    </span>
  );
});
