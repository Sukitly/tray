import {
  Archive,
  ExternalLink,
  Mail,
  MailOpen,
  OctagonAlert,
  Star,
  Trash2,
} from "lucide-react";
import { memo } from "react";
import { SenderAvatar } from "@/components/app/SenderAvatar";
import { formatCompactMailTime } from "@/lib/gmail/date";
import type { GmailActionKind, MailSummary } from "@/lib/types";
import { cn } from "@/lib/utils";
import { formatAccountLabel, type TriageMailItem } from "../triage";

interface MailRowProps {
  mail: TriageMailItem;
  isRead?: boolean;
  showAccountBadge: boolean;
  isKeyboardFocused?: boolean;
  now?: Date;
  onSelect: (mail: TriageMailItem) => void;
  onAction: (mail: MailSummary, action: GmailActionKind) => void;
  onOpenInGmail: (mail: MailSummary) => void;
  onPrefetch?: (mail: MailSummary) => void;
}

export const MailRow = memo(function MailRow({
  mail,
  isRead = false,
  showAccountBadge,
  isKeyboardFocused = false,
  now,
  onSelect,
  onAction,
  onOpenInGmail,
  onPrefetch,
}: MailRowProps) {
  const timeLabel = formatCompactMailTime(mail.modified, now);
  const isStarred = Boolean(mail.starred);

  return (
    <div
      data-mail-key={mail.key}
      data-read={isRead || undefined}
      onPointerEnter={onPrefetch ? () => onPrefetch(mail) : undefined}
      className={cn(
        "group relative border-b border-border/55 transition-colors last:border-b-0",
        isRead && "bg-muted/20",
        isKeyboardFocused && "bg-muted/65",
      )}
    >
      <button
        type="button"
        onClick={() => onSelect(mail)}
        onFocus={onPrefetch ? () => onPrefetch(mail) : undefined}
        className="flex w-full cursor-pointer items-start gap-3 px-4 py-3 text-left transition-colors outline-none hover:bg-muted/45 focus-visible:bg-muted/60"
      >
        <SenderAvatar
          name={mail.author.name}
          email={mail.author.email}
          seed={mail.author.name}
          size="md"
          className={cn("mt-0.5 transition-opacity", isRead && "opacity-60")}
        />

        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              {isStarred && (
                <Star className="size-3.5 shrink-0 fill-foreground text-foreground" />
              )}
              <span
                className={cn(
                  "truncate text-sm",
                  isRead
                    ? "font-normal text-muted-foreground"
                    : "font-semibold text-foreground",
                )}
              >
                {mail.author.name}
              </span>
              {showAccountBadge && (
                <span
                  title={mail.accountEmail}
                  className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] leading-none font-medium text-muted-foreground"
                >
                  {formatAccountLabel(mail.accountEmail)}
                </span>
              )}
            </div>
            <time
              dateTime={mail.modified}
              className="shrink-0 text-xs font-medium text-muted-foreground tabular-nums group-hover:invisible group-focus-within:invisible"
            >
              {timeLabel}
            </time>
          </div>

          <p
            className={cn(
              "mt-0.5 truncate text-[13.5px] leading-snug",
              isRead
                ? "font-normal text-muted-foreground"
                : "font-medium text-foreground/90",
            )}
          >
            {mail.title}
          </p>

          {mail.summary && (
            <p
              className={cn(
                "mt-0.5 line-clamp-2 text-[13px] leading-[1.45]",
                isRead ? "text-muted-foreground/75" : "text-muted-foreground",
              )}
            >
              {mail.summary}
            </p>
          )}
        </div>
      </button>

      {/* Hover quick actions pill */}
      <div
        role="toolbar"
        aria-label="Message actions"
        className="pointer-events-none absolute top-0.5 right-3 flex items-center gap-0.5 rounded-lg border border-border/80 bg-background/95 p-0.5 opacity-0 shadow-sm backdrop-blur-xs transition-opacity group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100"
      >
        <ActionIconButton
          label="Archive (e)"
          onClick={() => onAction(mail, "archive")}
        >
          <Archive className="size-4" />
        </ActionIconButton>
        {isRead ? (
          <ActionIconButton
            label="Mark as unread (u)"
            onClick={() => onAction(mail, "unread")}
          >
            <Mail className="size-4" />
          </ActionIconButton>
        ) : (
          <ActionIconButton
            label="Mark as read (r)"
            onClick={() => onAction(mail, "read")}
          >
            <MailOpen className="size-4" />
          </ActionIconButton>
        )}
        <ActionIconButton
          label="Delete (#)"
          onClick={() => onAction(mail, "delete")}
        >
          <Trash2 className="size-4" />
        </ActionIconButton>
        <ActionIconButton
          label="Report spam"
          onClick={() => onAction(mail, "spam")}
        >
          <OctagonAlert className="size-4" />
        </ActionIconButton>
        <ActionIconButton
          label={isStarred ? "Remove star" : "Star (s)"}
          onClick={() => onAction(mail, isStarred ? "unstar" : "star")}
        >
          <Star className={cn("size-4", isStarred && "fill-current")} />
        </ActionIconButton>
        <ActionIconButton
          label="Open in Gmail (o)"
          onClick={() => onOpenInGmail(mail)}
        >
          <ExternalLink className="size-4" />
        </ActionIconButton>
      </div>
    </div>
  );
});

function ActionIconButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      className="flex size-8 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 [&_svg]:size-[18px]"
    >
      {children}
    </button>
  );
}
