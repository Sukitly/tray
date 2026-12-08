import {
  Archive,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ExternalLink,
  Mail,
  OctagonAlert,
  Paperclip,
  RefreshCw,
  Star,
  Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { SenderAvatar } from "@/components/app/SenderAvatar";
import { ShadowMailBody } from "@/components/app/ShadowMailBody";
import { Button } from "@/components/ui/button";
import { formatDetailDateTime } from "@/lib/gmail/date";
import type { GmailActionKind, MailSummary, ThreadDetail } from "@/lib/types";
import { cn } from "@/lib/utils";
import { formatAccountLabel } from "@/popup/triage";

interface MailDetailViewProps {
  mail: MailSummary;
  detail: ThreadDetail | null;
  loading: boolean;
  error: string | null;
  busyAction: GmailActionKind | null;
  hasPrev: boolean;
  hasNext: boolean;
  onBack: () => void;
  onPrev: () => void;
  onNext: () => void;
  onRetry: () => void;
  onAction: (action: GmailActionKind) => void;
  onOpenInGmail: () => void;
}

export function MailDetailView({
  mail,
  detail,
  loading,
  error,
  busyAction,
  hasPrev,
  hasNext,
  onBack,
  onPrev,
  onNext,
  onRetry,
  onAction,
  onOpenInGmail,
}: MailDetailViewProps) {
  const [expandedSet, setExpandedSet] = useState<Set<number>>(new Set());

  // Expand the latest message by default whenever a new thread loads.
  useEffect(() => {
    if (!detail || detail.messages.length === 0) {
      setExpandedSet(new Set());
      return;
    }
    setExpandedSet(new Set([detail.messages.length - 1]));
  }, [detail]);

  const toggleMessage = (index: number) => {
    setExpandedSet((prev) => {
      const next = new Set(prev);
      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      return next;
    });
  };

  const subject = detail?.subject || mail.title;
  const isStarred = Boolean(mail.starred);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {/* Top Action Toolbar */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-background px-2.5">
        <div className="flex items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            title="Back to tray (Esc)"
            aria-label="Back to tray"
            onClick={onBack}
          >
            <ArrowLeft />
          </Button>

          <div className="mx-1 h-4 w-px bg-border" />

          <Button
            type="button"
            variant="ghost"
            size="icon"
            title="Archive (e)"
            aria-label="Archive"
            loading={busyAction === "archive"}
            disabled={busyAction !== null}
            onClick={() => onAction("archive")}
          >
            <Archive />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            title="Report spam"
            aria-label="Report spam"
            loading={busyAction === "spam"}
            disabled={busyAction !== null}
            onClick={() => onAction("spam")}
          >
            <OctagonAlert />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            title="Delete (#)"
            aria-label="Delete"
            loading={busyAction === "delete"}
            disabled={busyAction !== null}
            onClick={() => onAction("delete")}
          >
            <Trash2 />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            title="Mark as unread (u)"
            aria-label="Mark as unread"
            loading={busyAction === "unread"}
            disabled={busyAction !== null}
            onClick={() => onAction("unread")}
          >
            <Mail />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            title={isStarred ? "Remove star (s)" : "Star (s)"}
            aria-label={isStarred ? "Remove star" : "Star"}
            loading={busyAction === "star" || busyAction === "unstar"}
            disabled={busyAction !== null}
            onClick={() => onAction(isStarred ? "unstar" : "star")}
          >
            <Star
              className={cn(isStarred && "fill-foreground text-foreground")}
            />
          </Button>
        </div>

        <div className="flex min-w-0 items-center gap-0.5">
          {(hasPrev || hasNext) && (
            <>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                title="Previous unread (k)"
                aria-label="Previous unread"
                disabled={!hasPrev}
                onClick={onPrev}
              >
                <ChevronUp />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                title="Next unread (j)"
                aria-label="Next unread"
                disabled={!hasNext}
                onClick={onNext}
              >
                <ChevronDown />
              </Button>
              <div className="mx-1 h-4 w-px bg-border" />
            </>
          )}
          <span
            title={mail.accountEmail}
            className="max-w-[130px] truncate rounded-md bg-muted px-2 py-1 text-xs font-medium text-muted-foreground"
          >
            {formatAccountLabel(mail.accountEmail)}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            title="Open in Gmail (o)"
            aria-label="Open in Gmail"
            onClick={onOpenInGmail}
          >
            <ExternalLink />
          </Button>
        </div>
      </header>

      {/* Scrollable Thread Content */}
      <div className="tray-scroll min-h-0 flex-1 overflow-y-auto bg-background">
        <div className="flex flex-col">
          {/* Subject Header */}
          <div className="flex items-start justify-between gap-2 px-4 pt-4 pb-3">
            <h1 className="min-w-0 text-[16px] leading-snug font-semibold tracking-tight text-foreground">
              <button
                type="button"
                title="Open in Gmail"
                onClick={onOpenInGmail}
                className="cursor-pointer text-left underline-offset-4 outline-none hover:underline focus-visible:underline"
              >
                {subject}
              </button>
            </h1>
            {detail && detail.messageCount > 1 && (
              <span className="mt-0.5 shrink-0 rounded-full bg-secondary px-2 py-0.5 font-mono text-xs font-medium text-secondary-foreground">
                {detail.messageCount}
              </span>
            )}
          </div>

          {loading && !detail && (
            <div className="grid gap-3 border-t border-border/50 px-4 py-4">
              <div className="flex items-center gap-3">
                <div className="size-9 animate-pulse rounded-full bg-muted" />
                <div className="grid flex-1 gap-1.5">
                  <div className="h-3.5 w-36 animate-pulse rounded bg-muted" />
                  <div className="h-3 w-52 animate-pulse rounded bg-muted" />
                </div>
              </div>
              <div className="grid gap-2 pt-2">
                <div className="h-3.5 w-full animate-pulse rounded bg-muted" />
                <div className="h-3.5 w-5/6 animate-pulse rounded bg-muted" />
                <div className="h-3.5 w-2/3 animate-pulse rounded bg-muted" />
              </div>
            </div>
          )}

          {error && !detail && (
            <div className="grid gap-3 border-t border-border/50 px-4 py-5">
              <p className="text-sm text-destructive">{error}</p>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={onRetry}
                >
                  <RefreshCw className="size-3.5" />
                  Retry
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={onOpenInGmail}
                >
                  <ExternalLink className="size-3.5" />
                  Open in Gmail
                </Button>
              </div>
            </div>
          )}

          {detail && detail.messages.length === 0 && (
            <div className="grid gap-3 border-t border-border/50 px-4 py-5 text-sm text-muted-foreground">
              <p>
                {mail.summary || "No previewable content for this message."}
              </p>
              <div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={onOpenInGmail}
                >
                  <ExternalLink className="size-3.5" />
                  Open in Gmail
                </Button>
              </div>
            </div>
          )}

          {detail?.messages.map((message, index) => {
            const isExpanded = expandedSet.has(index);
            const isOnlyMessage = detail.messages.length === 1;

            return (
              <article
                key={`${message.senderEmail}-${message.time}-${index}`}
                className="shrink-0 border-t border-border/55"
              >
                <button
                  type="button"
                  disabled={isOnlyMessage}
                  onClick={() => toggleMessage(index)}
                  className={cn(
                    "flex w-full items-start gap-3 px-4 py-3 text-left transition-colors",
                    !isOnlyMessage && "cursor-pointer hover:bg-muted/40",
                  )}
                >
                  <SenderAvatar
                    name={message.senderName || message.senderEmail}
                    email={message.senderEmail}
                    seed={message.senderName || message.senderEmail}
                    size="md"
                    className="mt-0.5"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        {!isOnlyMessage &&
                          (isExpanded ? (
                            <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
                          ) : (
                            <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                          ))}
                        <span className="truncate text-sm font-semibold text-foreground">
                          {message.senderName}
                        </span>
                      </div>
                      {message.time && (
                        <time
                          dateTime={message.time}
                          className="shrink-0 text-xs font-medium text-muted-foreground tabular-nums"
                        >
                          {formatDetailDateTime(message.time)}
                        </time>
                      )}
                    </div>

                    {isExpanded ? (
                      <div className="mt-0.5 grid gap-0.5 text-xs text-muted-foreground">
                        {message.senderEmail && (
                          <p className="truncate">{message.senderEmail}</p>
                        )}
                        {message.to.length > 0 && (
                          <p className="truncate">
                            To: {message.to.join(", ")}
                          </p>
                        )}
                        {message.cc.length > 0 && (
                          <p className="truncate">
                            Cc: {message.cc.join(", ")}
                          </p>
                        )}
                      </div>
                    ) : (
                      <p className="mt-0.5 truncate text-[13px] text-muted-foreground">
                        {message.contentText || "(No preview)"}
                      </p>
                    )}
                  </div>
                </button>

                {isExpanded && (
                  <div className="px-2 pt-1 pb-5">
                    <ShadowMailBody
                      contentHtml={message.contentHtml}
                      styles={detail.styles}
                    />
                    {message.attachments.length > 0 && (
                      <div className="mt-4 flex flex-wrap gap-1.5 border-t border-border/50 pt-3">
                        {message.attachments.map((att) => (
                          <a
                            key={att.url}
                            href={att.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(event) => {
                              event.preventDefault();
                              if (
                                typeof chrome !== "undefined" &&
                                chrome.tabs?.create
                              ) {
                                void chrome.tabs.create({ url: att.url });
                              }
                            }}
                            className="inline-flex max-w-[220px] items-center gap-1.5 rounded-lg border bg-muted/45 px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-muted"
                          >
                            <Paperclip className="size-3.5 shrink-0 text-muted-foreground" />
                            <span className="truncate">{att.fileName}</span>
                          </a>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      </div>
    </div>
  );
}
