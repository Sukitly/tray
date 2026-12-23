import {
  AlertTriangle,
  BellOff,
  CheckCheck,
  ExternalLink,
  RefreshCw,
  Settings,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MailDetailView } from "@/components/app/MailDetailView";
import { TrayLogo } from "@/components/app/TrayLogo";
import { Button } from "@/components/ui/button";
import {
  fetchThreadDetail,
  getSnapshot,
  markAllAsRead,
  openInGmail,
  openOptionsPage,
  openReauth,
  POPUP_PORT_NAME,
  performMailAction,
  refreshAccounts,
  SNAPSHOT_EVENT_TYPE,
} from "@/lib/messages";
import type {
  AccountState,
  GmailActionKind,
  MailSummary,
  ThreadDetail,
  TraySnapshot,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import { MailRow } from "./components/MailRow";
import {
  buildTriageList,
  formatAccountLabel,
  getFilteredUnreadTotal,
  getUnreadAccounts,
  pickNextMailAfterDispose,
  type TriageMailItem,
} from "./triage";

function formatFriendlyError(
  caught: unknown,
  fallback: string,
  accountEmail?: string,
): string {
  const raw = caught instanceof Error ? caught.message : "";
  if (raw.includes("re-authentication") || raw.includes("/spreauth")) {
    const label = accountEmail ? formatAccountLabel(accountEmail) : "Account";
    return `Gmail requires verification for ${label} before changing mail state.`;
  }
  return raw || fallback;
}

export function PopupApp({
  initialSnapshotPromise,
}: {
  initialSnapshotPromise?: Promise<TraySnapshot | null>;
} = {}) {
  const [snapshot, setSnapshot] = useState<TraySnapshot | null>(null);
  const [filterEmail, setFilterEmail] = useState<string | null>(null);
  const [focusedIndex, setFocusedIndex] = useState<number>(-1);
  // Session-scoped deferred removal: messages read during this popup session
  // stay visible in a muted read style until the popup closes or refreshes.
  const [sessionReadMails, setSessionReadMails] = useState<
    Map<string, MailSummary>
  >(() => new Map());
  const [activeMail, setActiveMail] = useState<MailSummary | null>(null);
  const [detailQueue, setDetailQueue] = useState<MailSummary[]>([]);
  const [detail, setDetail] = useState<ThreadDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const detailCacheRef = useRef<Map<string, ThreadDetail>>(new Map());
  const detailInFlightRef = useRef<
    Map<string, { promise: Promise<ThreadDetail>; prefetch: boolean }>
  >(new Map());
  const detailRequestIdRef = useRef(0);
  const hoverPrefetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const liveSnapshotReceivedRef = useRef(false);

  const showTransientNotice = useCallback((message: string) => {
    setNotice(message);
  }, []);

  const rememberSessionRead = useCallback((mail: MailSummary) => {
    setSessionReadMails((prev) => {
      const next = new Map(prev);
      next.set(mail.key, mail);
      return next;
    });
  }, []);

  const forgetSessionRead = useCallback((key: string) => {
    setSessionReadMails((prev) => {
      if (!prev.has(key)) {
        return prev;
      }
      const next = new Map(prev);
      next.delete(key);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!notice) {
      return;
    }
    const timer = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  // Hydrate immediately from local storage (frame 1, zero SW wake wait), then
  // connect live port and refresh in the background.
  useEffect(() => {
    let active = true;

    if (initialSnapshotPromise) {
      void initialSnapshotPromise.then((cached) => {
        if (active && cached && !liveSnapshotReceivedRef.current) {
          setSnapshot(cached);
        }
      });
    }

    const port = chrome.runtime.connect({ name: POPUP_PORT_NAME });
    const handlePortMessage = (msg: unknown) => {
      if (
        msg &&
        typeof msg === "object" &&
        "type" in msg &&
        (msg as { type: unknown }).type === SNAPSHOT_EVENT_TYPE &&
        "snapshot" in msg
      ) {
        liveSnapshotReceivedRef.current = true;
        setSnapshot((msg as { snapshot: TraySnapshot }).snapshot);
      }
    };
    port.onMessage.addListener(handlePortMessage);

    void getSnapshot()
      .then((initial) => {
        if (active) {
          liveSnapshotReceivedRef.current = true;
          setSnapshot(initial);
        }
        return refreshAccounts(false);
      })
      .then((fresh) => {
        if (active) {
          liveSnapshotReceivedRef.current = true;
          setSnapshot(fresh);
        }
      })
      .catch((err) => {
        if (active) {
          showTransientNotice(
            err instanceof Error ? err.message : "Failed to load tray",
          );
        }
      });

    return () => {
      active = false;
      if (hoverPrefetchTimerRef.current !== null) {
        clearTimeout(hoverPrefetchTimerRef.current);
      }
      port.onMessage.removeListener(handlePortMessage);
      port.disconnect();
    };
  }, [initialSnapshotPromise, showTransientNotice]);

  const accounts = snapshot?.accounts ?? [];
  const unreadAccounts = useMemo(() => getUnreadAccounts(accounts), [accounts]);
  const reauthAccounts = useMemo(
    () => accounts.filter((a) => a.needsReauth),
    [accounts],
  );

  // Accounts that currently have either live unread mail or session-read items.
  const pillAccounts = useMemo(() => {
    const readEmails = new Set<string>();
    for (const mail of sessionReadMails.values()) {
      readEmails.add(mail.accountEmail);
    }
    return accounts.filter(
      (a) => a.unreadCount > 0 || a.mails.length > 0 || readEmails.has(a.email),
    );
  }, [accounts, sessionReadMails]);

  // Reset filter only when the filtered account has neither live unread nor session-read items.
  useEffect(() => {
    if (filterEmail && !pillAccounts.some((acc) => acc.email === filterEmail)) {
      setFilterEmail(null);
    }
  }, [filterEmail, pillAccounts]);

  const triageList = useMemo(
    () => buildTriageList(accounts, filterEmail, sessionReadMails),
    [accounts, filterEmail, sessionReadMails],
  );

  const liveUnreadCount = useMemo(
    () => triageList.filter((m) => !m.isReadInSession).length,
    [triageList],
  );

  const totalFilteredUnread = useMemo(
    () => getFilteredUnreadTotal(accounts, filterEmail),
    [accounts, filterEmail],
  );

  const hiddenCount = useMemo(() => {
    if (!snapshot) {
      return 0;
    }
    return snapshot.knownAccounts.filter(
      (k) => snapshot.settings.accountModes[k.email] === "ignored",
    ).length;
  }, [snapshot]);

  // Keep keyboard focus index within current list bounds.
  useEffect(() => {
    if (focusedIndex >= triageList.length) {
      setFocusedIndex(triageList.length - 1);
    }
  }, [focusedIndex, triageList.length]);

  const reauthEmailSet = useMemo(() => {
    const set = new Set<string>();
    for (const acc of reauthAccounts) {
      set.add(acc.email);
    }
    return set;
  }, [reauthAccounts]);

  const prefetchDetailForMail = useCallback(
    (mail: MailSummary) => {
      if (
        detailCacheRef.current.has(mail.key) ||
        detailInFlightRef.current.has(mail.key) ||
        reauthEmailSet.has(mail.accountEmail)
      ) {
        return;
      }
      const promise = fetchThreadDetail(mail.accountEmail, mail.messageId, {
        prefetch: true,
      }).then((loaded) => {
        detailCacheRef.current.set(mail.key, loaded);
        return loaded;
      });
      const entry = { promise, prefetch: true };
      detailInFlightRef.current.set(mail.key, entry);
      void promise
        .catch(() => {
          // Speculative prefetch errors are intentionally silent.
        })
        .finally(() => {
          if (detailInFlightRef.current.get(mail.key) === entry) {
            detailInFlightRef.current.delete(mail.key);
          }
        });
    },
    [reauthEmailSet],
  );

  const scheduleHoverPrefetch = useCallback(
    (mail: MailSummary) => {
      if (
        detailCacheRef.current.has(mail.key) ||
        detailInFlightRef.current.has(mail.key)
      ) {
        return;
      }
      if (hoverPrefetchTimerRef.current !== null) {
        clearTimeout(hoverPrefetchTimerRef.current);
      }
      hoverPrefetchTimerRef.current = setTimeout(() => {
        hoverPrefetchTimerRef.current = null;
        prefetchDetailForMail(mail);
      }, 40);
    },
    [prefetchDetailForMail],
  );

  // Prefetch the keyboard-focused row so pressing Enter opens instantaneously.
  useEffect(() => {
    if (!activeMail && focusedIndex >= 0) {
      const target = triageList[focusedIndex];
      if (target) {
        prefetchDetailForMail(target);
      }
    }
  }, [activeMail, focusedIndex, prefetchDetailForMail, triageList]);

  const loadDetailForMail = useCallback(async (mail: MailSummary) => {
    const cached = detailCacheRef.current.get(mail.key);
    if (cached) {
      setDetail(cached);
      setDetailLoading(false);
      setDetailError(null);
      return;
    }

    const requestId = ++detailRequestIdRef.current;
    setDetail(null);
    setDetailLoading(true);
    setDetailError(null);
    try {
      let loaded: ThreadDetail;
      const existing = detailInFlightRef.current.get(mail.key);
      if (existing) {
        try {
          loaded = await existing.promise;
        } catch (err) {
          if (!existing.prefetch) {
            throw err;
          }
          loaded = await fetchThreadDetail(mail.accountEmail, mail.messageId);
        }
      } else {
        const promise = fetchThreadDetail(mail.accountEmail, mail.messageId);
        const entry = { promise, prefetch: false };
        detailInFlightRef.current.set(mail.key, entry);
        try {
          loaded = await promise;
        } finally {
          if (detailInFlightRef.current.get(mail.key) === entry) {
            detailInFlightRef.current.delete(mail.key);
          }
        }
      }
      detailCacheRef.current.set(mail.key, loaded);
      if (detailRequestIdRef.current === requestId) {
        setDetail(loaded);
        setDetailLoading(false);
      }
    } catch (caught) {
      if (detailRequestIdRef.current === requestId) {
        setDetailLoading(false);
        setDetailError(
          caught instanceof Error
            ? caught.message
            : "Failed to load message body",
        );
      }
    }
  }, []);

  const openMailPreview = useCallback(
    (
      mail: MailSummary,
      queueSnapshot: MailSummary[],
      alreadyReadInSession: boolean,
    ) => {
      setActiveMail(mail);
      setDetailQueue(queueSnapshot);
      void loadDetailForMail(mail);

      if (alreadyReadInSession) {
        return;
      }

      // Keep message accessible in muted read style during this popup session,
      // while immediately syncing read state to Gmail & toolbar badge.
      rememberSessionRead(mail);
      void performMailAction({
        accountEmail: mail.accountEmail,
        messageId: mail.messageId,
        action: "read",
      })
        .then((next) => setSnapshot(next))
        .catch((caught) => {
          forgetSessionRead(mail.key);
          showTransientNotice(
            formatFriendlyError(
              caught,
              "Could not mark message as read",
              mail.accountEmail,
            ),
          );
        });
    },
    [
      forgetSessionRead,
      loadDetailForMail,
      rememberSessionRead,
      showTransientNotice,
    ],
  );

  const handleSelectMail = useCallback(
    (item: TriageMailItem) => {
      openMailPreview(item, triageList, item.isReadInSession);
    },
    [openMailPreview, triageList],
  );

  const handleMailAction = useCallback(
    async (mail: MailSummary, action: GmailActionKind) => {
      if (
        action === "read" ||
        action === "unread" ||
        action === "archive" ||
        action === "delete" ||
        action === "spam"
      ) {
        forgetSessionRead(mail.key);
      } else if (action === "star" || action === "unstar") {
        setSessionReadMails((prev) => {
          if (!prev.has(mail.key)) {
            return prev;
          }
          const next = new Map(prev);
          next.set(mail.key, { ...mail, starred: action === "star" });
          return next;
        });
      }

      try {
        const next = await performMailAction({
          accountEmail: mail.accountEmail,
          messageId: mail.messageId,
          action,
          mailHint: mail,
        });
        setSnapshot(next);
      } catch (caught) {
        showTransientNotice(
          formatFriendlyError(
            caught,
            "Action failed; state restored",
            mail.accountEmail,
          ),
        );
      }
    },
    [forgetSessionRead, showTransientNotice],
  );

  const activeDetailIndex = useMemo(() => {
    if (!activeMail) {
      return -1;
    }
    return detailQueue.findIndex((m) => m.key === activeMail.key);
  }, [activeMail, detailQueue]);

  // Prefetch adjacent messages in detail view so j/k/e navigation is instant.
  useEffect(() => {
    if (activeDetailIndex === -1) {
      return;
    }
    const nextMail = detailQueue[activeDetailIndex + 1];
    if (nextMail) {
      prefetchDetailForMail(nextMail);
    }
    const prevMail = detailQueue[activeDetailIndex - 1];
    if (prevMail) {
      prefetchDetailForMail(prevMail);
    }
  }, [activeDetailIndex, detailQueue, prefetchDetailForMail]);

  const navigateDetail = useCallback(
    (delta: -1 | 1) => {
      if (activeDetailIndex === -1) {
        return;
      }
      const nextMail = detailQueue[activeDetailIndex + delta];
      if (!nextMail) {
        return;
      }
      openMailPreview(
        nextMail,
        detailQueue,
        sessionReadMails.has(nextMail.key),
      );
    },
    [activeDetailIndex, detailQueue, openMailPreview, sessionReadMails],
  );

  const handleDetailAction = useCallback(
    (action: GmailActionKind) => {
      if (!activeMail) {
        return;
      }
      const targetMail = activeMail;

      // Apply optimistic UI transition immediately (0ms perceived latency)
      // while syncing the write to Gmail in the background.
      if (action === "star" || action === "unstar") {
        const updated = { ...targetMail, starred: action === "star" };
        setActiveMail(updated);
        setSessionReadMails((prev) => {
          if (!prev.has(targetMail.key)) {
            return prev;
          }
          const nextMap = new Map(prev);
          nextMap.set(targetMail.key, updated);
          return nextMap;
        });
      } else if (action === "unread") {
        forgetSessionRead(targetMail.key);
        setActiveMail(null);
        setDetail(null);
      } else {
        // Archive / delete / spam: advance immediately to the next prefetched mail.
        forgetSessionRead(targetMail.key);
        const nextMail = pickNextMailAfterDispose(detailQueue, targetMail.key);
        const remainingQueue = detailQueue.filter(
          (m) => m.key !== targetMail.key,
        );
        if (nextMail) {
          openMailPreview(
            nextMail,
            remainingQueue,
            sessionReadMails.has(nextMail.key),
          );
        } else {
          setActiveMail(null);
          setDetail(null);
          setDetailQueue([]);
        }
      }

      void performMailAction({
        accountEmail: targetMail.accountEmail,
        messageId: targetMail.messageId,
        action,
        mailHint: targetMail,
      })
        .then((next) => {
          setSnapshot(next);
        })
        .catch((caught) => {
          if (action === "star" || action === "unstar") {
            setActiveMail((curr) =>
              curr?.key === targetMail.key ? targetMail : curr,
            );
            setSessionReadMails((prev) => {
              if (!prev.has(targetMail.key)) {
                return prev;
              }
              const nextMap = new Map(prev);
              nextMap.set(targetMail.key, targetMail);
              return nextMap;
            });
          }
          showTransientNotice(
            formatFriendlyError(
              caught,
              "Action failed",
              targetMail.accountEmail,
            ),
          );
        });
    },
    [
      activeMail,
      detailQueue,
      forgetSessionRead,
      openMailPreview,
      sessionReadMails,
      showTransientNotice,
    ],
  );

  const handleOpenMailInGmail = useCallback((target: MailSummary) => {
    void openInGmail(target.accountEmail, target.messageId);
  }, []);

  const handleMarkVisibleRead = useCallback(async () => {
    const targets = filterEmail
      ? unreadAccounts.filter((a) => a.email === filterEmail)
      : unreadAccounts;
    if (targets.length === 0) {
      return;
    }
    setMarkingAll(true);
    try {
      const snapshots = await Promise.all(
        targets.map((account) => markAllAsRead(account.email)),
      );
      setSessionReadMails(new Map());
      const latest = snapshots[snapshots.length - 1];
      if (latest) {
        setSnapshot(latest);
      }
    } catch (caught) {
      showTransientNotice(
        caught instanceof Error ? caught.message : "Mark all as read failed",
      );
    } finally {
      setMarkingAll(false);
    }
  }, [filterEmail, unreadAccounts, showTransientNotice]);

  const handleManualRefresh = useCallback(async () => {
    setSessionReadMails(new Map());
    try {
      const next = await refreshAccounts(true);
      setSnapshot(next);
    } catch (caught) {
      showTransientNotice(
        caught instanceof Error ? caught.message : "Refresh failed",
      );
    }
  }, [showTransientNotice]);

  // Keyboard triage shortcuts for both list view and detail preview.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement
      ) {
        return;
      }

      if (activeMail) {
        if (event.key === "Escape") {
          event.preventDefault();
          setActiveMail(null);
          setDetailError(null);
        } else if (event.key === "e") {
          event.preventDefault();
          void handleDetailAction("archive");
        } else if (event.key === "u") {
          event.preventDefault();
          void handleDetailAction("unread");
        } else if (event.key === "#") {
          event.preventDefault();
          void handleDetailAction("delete");
        } else if (event.key === "s") {
          event.preventDefault();
          void handleDetailAction(activeMail.starred ? "unstar" : "star");
        } else if (event.key === "o") {
          event.preventDefault();
          void openInGmail(activeMail.accountEmail, activeMail.messageId);
        } else if (event.key === "j") {
          event.preventDefault();
          navigateDetail(1);
        } else if (event.key === "k") {
          event.preventDefault();
          navigateDetail(-1);
        }
        return;
      }

      if (triageList.length === 0) {
        return;
      }

      if (event.key === "ArrowDown" || event.key === "j") {
        event.preventDefault();
        setFocusedIndex((prev) =>
          prev < triageList.length - 1 ? prev + 1 : 0,
        );
      } else if (event.key === "ArrowUp" || event.key === "k") {
        event.preventDefault();
        setFocusedIndex((prev) =>
          prev > 0 ? prev - 1 : triageList.length - 1,
        );
      } else if (focusedIndex >= 0 && triageList[focusedIndex]) {
        const target = triageList[focusedIndex]!;
        if (event.key === "Enter") {
          event.preventDefault();
          handleSelectMail(target);
        } else if (event.key === "e") {
          event.preventDefault();
          void handleMailAction(target, "archive");
        } else if (event.key === "r" && !target.isReadInSession) {
          event.preventDefault();
          void handleMailAction(target, "read");
        } else if (event.key === "u" && target.isReadInSession) {
          event.preventDefault();
          void handleMailAction(target, "unread");
        } else if (event.key === "#") {
          event.preventDefault();
          void handleMailAction(target, "delete");
        } else if (event.key === "s") {
          event.preventDefault();
          void handleMailAction(target, target.starred ? "unstar" : "star");
        } else if (event.key === "o") {
          event.preventDefault();
          void openInGmail(target.accountEmail, target.messageId);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeMail,
    focusedIndex,
    handleDetailAction,
    handleMailAction,
    handleSelectMail,
    navigateDetail,
    triageList,
  ]);

  const isSyncing = snapshot?.isSyncing ?? false;
  const showSourceBadge = filterEmail === null && accounts.length > 1;
  const hasMoreBeyondAtom = totalFilteredUnread > liveUnreadCount;
  const renderNow = useMemo(() => new Date(), []);

  if (activeMail) {
    return (
      <div className="flex h-[588px] w-[720px] flex-col overflow-hidden bg-background text-foreground">
        <div className="min-h-0 flex-1 overflow-hidden">
          <MailDetailView
            mail={activeMail}
            detail={detail}
            loading={detailLoading}
            error={detailError}
            busyAction={null}
            hasPrev={activeDetailIndex > 0}
            hasNext={
              activeDetailIndex !== -1 &&
              activeDetailIndex < detailQueue.length - 1
            }
            onBack={() => {
              setActiveMail(null);
              setDetailError(null);
            }}
            onPrev={() => navigateDetail(-1)}
            onNext={() => navigateDetail(1)}
            onRetry={() => {
              detailCacheRef.current.delete(activeMail.key);
              void loadDetailForMail(activeMail);
            }}
            onAction={(action) => {
              void handleDetailAction(action);
            }}
            onOpenInGmail={() => {
              void openInGmail(activeMail.accountEmail, activeMail.messageId);
            }}
          />
        </div>
        {(notice || snapshot?.error) && (
          <div
            role="status"
            className="flex shrink-0 items-center justify-between gap-2 border-t bg-background px-3.5 py-2 text-xs text-destructive"
          >
            <span className="truncate">{notice ?? snapshot?.error}</span>
            {notice && (
              <button
                type="button"
                onClick={() => setNotice(null)}
                className="shrink-0 cursor-pointer text-muted-foreground hover:text-foreground"
              >
                Dismiss
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex max-h-[600px] min-h-[200px] w-[540px] flex-col overflow-hidden bg-background text-foreground">
      {/* Top Header */}
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-border/70 bg-background px-3.5">
        <div className="flex min-w-0 items-center gap-2">
          <TrayLogo className="size-5" />
          <span className="text-[15px] font-semibold tracking-tight">Tray</span>
          {totalFilteredUnread > 0 && (
            <span className="rounded-full bg-foreground px-2 py-0.5 font-mono text-xs leading-none font-semibold text-background tabular-nums">
              {totalFilteredUnread}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {liveUnreadCount > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              title={
                filterEmail
                  ? `Mark all as read (${formatAccountLabel(filterEmail)})`
                  : "Mark all as read"
              }
              aria-label="Mark all as read"
              loading={markingAll}
              onClick={() => {
                void handleMarkVisibleRead();
              }}
            >
              <CheckCheck />
            </Button>
          )}

          {triageList.length > 0 &&
            (accounts.length === 1 ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                title={`Open ${accounts[0]!.email} in Gmail`}
                aria-label="Open in Gmail"
                onClick={() => {
                  void openInGmail(accounts[0]!.email);
                }}
              >
                <ExternalLink />
              </Button>
            ) : accounts.length > 1 ? (
              <OpenGmailMenu accounts={accounts} />
            ) : null)}

          <Button
            type="button"
            variant="ghost"
            size="icon"
            title="Refresh"
            aria-label="Refresh"
            disabled={isSyncing}
            onClick={() => {
              void handleManualRefresh();
            }}
          >
            <RefreshCw className={cn(isSyncing && "animate-spin")} />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            title="Settings"
            aria-label="Settings"
            onClick={() => {
              void openOptionsPage();
            }}
          >
            <Settings />
          </Button>
        </div>
      </header>

      {accounts.length > 1 && pillAccounts.length > 0 && (
        <div
          role="tablist"
          aria-label="Filter by account"
          className="tray-scroll flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-border/60 bg-muted/25 px-3.5 py-2"
        >
          {pillAccounts.length > 1 && (
            <FilterPill
              selected={filterEmail === null}
              label="All"
              count={getFilteredUnreadTotal(accounts, null)}
              onClick={() => {
                setFilterEmail(null);
                setFocusedIndex(-1);
              }}
            />
          )}
          {pillAccounts.map((acc) => (
            <FilterPill
              key={acc.email}
              selected={pillAccounts.length === 1 || filterEmail === acc.email}
              label={formatAccountLabel(acc.email)}
              title={acc.email}
              muted={acc.mode === "muted"}
              count={acc.unreadCount}
              onClick={() => {
                if (pillAccounts.length === 1) {
                  return;
                }
                setFilterEmail((prev) =>
                  prev === acc.email ? null : acc.email,
                );
                setFocusedIndex(-1);
              }}
            />
          ))}
        </div>
      )}

      {/* Verification banner if Gmail asked to confirm an account's write access */}
      {reauthAccounts.length > 0 && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-destructive/20 bg-destructive/10 px-4 py-2 text-[13px] text-destructive"
        >
          <span className="flex min-w-0 items-center gap-1.5 truncate">
            <AlertTriangle className="size-4 shrink-0" />
            <span className="truncate">
              Gmail needs verification for{" "}
              {reauthAccounts
                .map((a) => formatAccountLabel(a.email))
                .join(", ")}
              .
            </span>
          </span>
          <button
            type="button"
            onClick={() => {
              void openReauth(reauthAccounts[0]!.email).then((next) =>
                setSnapshot(next),
              );
            }}
            className="shrink-0 cursor-pointer font-medium underline underline-offset-2"
          >
            Verify
          </button>
        </div>
      )}

      {/* Single Unified Stream OR Clean Inbox Zero Tray */}
      <main className="tray-scroll min-h-0 flex-1 overflow-y-auto">
        {!snapshot ? (
          <div className="divide-y divide-border/50">
            <div className="flex items-start gap-3 px-4 py-3">
              <div className="size-9 animate-pulse rounded-full bg-muted" />
              <div className="grid flex-1 gap-1.5">
                <div className="h-3.5 w-32 animate-pulse rounded bg-muted" />
                <div className="h-3.5 w-56 animate-pulse rounded bg-muted" />
                <div className="h-3 w-4/5 animate-pulse rounded bg-muted" />
              </div>
            </div>
            <div className="flex items-start gap-3 px-4 py-3">
              <div className="size-9 animate-pulse rounded-full bg-muted" />
              <div className="grid flex-1 gap-1.5">
                <div className="h-3.5 w-28 animate-pulse rounded bg-muted" />
                <div className="h-3.5 w-48 animate-pulse rounded bg-muted" />
              </div>
            </div>
          </div>
        ) : accounts.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 px-6 py-10 text-center">
            <div className="flex size-11 items-center justify-center rounded-full bg-muted">
              <TrayLogo className="size-5 text-muted-foreground" />
            </div>
            <div className="grid gap-1">
              <p className="text-sm font-semibold">
                {hiddenCount > 0
                  ? "All signed-in accounts are hidden"
                  : "No signed-in Gmail accounts"}
              </p>
              <p className="text-[13px] text-muted-foreground">
                {hiddenCount > 0
                  ? `${hiddenCount} account${hiddenCount > 1 ? "s are" : " is"} turned off in Settings.`
                  : "Sign in to Gmail in Chrome and refresh to start monitoring."}
              </p>
            </div>
            <div className="mt-1 flex items-center gap-2">
              {hiddenCount > 0 ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    void openOptionsPage();
                  }}
                >
                  <Settings className="size-4" />
                  Open Settings
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    void chrome.tabs.create({
                      url: "https://mail.google.com/",
                    });
                  }}
                >
                  <ExternalLink className="size-4" />
                  Sign in to Gmail
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={isSyncing}
                onClick={() => {
                  void handleManualRefresh();
                }}
              >
                <RefreshCw
                  className={cn("size-4", isSyncing && "animate-spin")}
                />
                Refresh
              </Button>
            </div>
          </div>
        ) : triageList.length === 0 ? (
          /* Clean Inbox Zero State */
          <div className="flex flex-col items-center justify-center gap-4 px-6 py-8 text-center">
            <div className="grid justify-items-center gap-2">
              <div className="flex size-11 items-center justify-center rounded-full bg-muted/80">
                <TrayLogo className="size-5 text-foreground" />
              </div>
              <div className="grid gap-0.5">
                <p className="text-[15px] font-semibold tracking-tight text-foreground">
                  All caught up
                </p>
                <p className="text-[13px] text-muted-foreground">
                  No unread messages across {accounts.length} account
                  {accounts.length > 1 ? "s" : ""}.
                </p>
              </div>
            </div>

            <div className="flex max-w-[440px] flex-wrap items-center justify-center gap-1.5">
              {accounts.map((account) => (
                <button
                  key={account.email}
                  type="button"
                  title={`Open ${account.email} in Gmail`}
                  onClick={() => {
                    void openInGmail(account.email);
                  }}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border/80 bg-background px-3 py-1 text-xs font-medium text-muted-foreground transition-colors hover:border-border hover:bg-muted/60 hover:text-foreground"
                >
                  <span>{formatAccountLabel(account.email)}</span>
                  <ExternalLink className="size-3 opacity-70" />
                </button>
              ))}
            </div>
          </div>
        ) : (
          /* Unified Reverse-Chronological Triage Stream (with session-read deferred removal) */
          <div>
            {triageList.map((mail, index) => (
              <MailRow
                key={mail.key}
                mail={mail}
                isRead={mail.isReadInSession}
                showAccountBadge={showSourceBadge}
                isKeyboardFocused={index === focusedIndex}
                now={renderNow}
                onSelect={handleSelectMail}
                onAction={handleMailAction}
                onOpenInGmail={handleOpenMailInGmail}
                onPrefetch={scheduleHoverPrefetch}
              />
            ))}

            {hasMoreBeyondAtom && (
              <button
                type="button"
                onClick={() => {
                  const targetEmail =
                    filterEmail ?? unreadAccounts[0]?.email ?? "";
                  if (targetEmail) {
                    void openInGmail(targetEmail);
                  }
                }}
                className="flex w-full cursor-pointer items-center justify-center gap-1.5 border-t border-border/60 bg-muted/30 px-4 py-2.5 text-[13px] text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
              >
                Showing latest {liveUnreadCount} of {totalFilteredUnread} unread
                · Open in Gmail
                <ExternalLink className="size-3.5" />
              </button>
            )}
          </div>
        )}
      </main>

      {/* Transient Error / Notice Banner */}
      {(notice || snapshot?.error) && (
        <div
          role="status"
          className="flex shrink-0 items-center justify-between gap-2 border-t bg-muted/40 px-3.5 py-2 text-xs text-destructive"
        >
          <span className="truncate">{notice ?? snapshot?.error}</span>
          {notice && (
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="shrink-0 cursor-pointer text-muted-foreground hover:text-foreground"
            >
              Dismiss
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function OpenGmailMenu({ accounts }: { accounts: AccountState[] }) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handlePointerDown = (event: PointerEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        title="Open Gmail inbox"
        aria-label="Open Gmail inbox"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <ExternalLink />
      </Button>
      {open && (
        <div
          role="menu"
          aria-label="Open in Gmail"
          className="tray-scroll absolute top-full right-0 z-50 mt-1 max-h-[260px] min-w-[230px] overflow-y-auto rounded-lg border bg-background p-1 text-sm text-foreground shadow-md"
        >
          <div className="px-2.5 py-1 text-xs font-medium text-muted-foreground">
            Open in Gmail
          </div>
          {accounts.map((account) => (
            <button
              key={account.email}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                void openInGmail(account.email);
              }}
              className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left outline-none hover:bg-muted focus:bg-muted"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate">{account.email}</span>
                {account.mode === "muted" && (
                  <BellOff className="size-3.5 shrink-0 text-muted-foreground" />
                )}
              </span>
              {account.unreadCount > 0 && (
                <span className="shrink-0 rounded-full bg-secondary px-1.5 py-0.5 font-mono text-xs leading-none font-semibold text-foreground tabular-nums">
                  {account.unreadCount}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function FilterPill({
  selected,
  label,
  title,
  count,
  muted = false,
  onClick,
}: {
  selected: boolean;
  label: string;
  title?: string;
  count: number;
  muted?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="tab"
      title={title ?? label}
      aria-selected={selected}
      onClick={onClick}
      className={cn(
        "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
        selected
          ? "border border-transparent bg-foreground text-background"
          : "border border-border/80 bg-background text-muted-foreground hover:text-foreground",
      )}
    >
      <span className="max-w-[120px] truncate">{label}</span>
      {muted && <BellOff className="size-3 opacity-75" />}
      <span
        className={cn(
          "font-mono text-[11px] tabular-nums",
          selected ? "opacity-80" : "text-muted-foreground",
        )}
      >
        {count}
      </span>
    </button>
  );
}
