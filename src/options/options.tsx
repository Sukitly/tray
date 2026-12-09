import { RefreshCw, ShieldCheck } from "lucide-react";
import { ToggleGroup } from "radix-ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "@/components/app/ErrorBoundary";
import { TrayLogo } from "@/components/app/TrayLogo";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  getSnapshot,
  POPUP_PORT_NAME,
  refreshAccounts,
  SNAPSHOT_EVENT_TYPE,
  setAccountMode,
  updateSettings,
} from "@/lib/messages";
import { readCachedSnapshotFromStorage } from "@/lib/storage";
import type { AccountFilterMode, TraySnapshot } from "@/lib/types";
import { cn } from "@/lib/utils";
import "@/styles/app.css";

const cachedSnapshotPromise = readCachedSnapshotFromStorage();

const POLL_INTERVAL_OPTIONS = [
  { value: "0.5", label: "30s" },
  { value: "1", label: "1m" },
  { value: "2", label: "2m" },
  { value: "5", label: "5m" },
];

function SettingsApp() {
  const [snapshot, setSnapshot] = useState<TraySnapshot | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const liveSnapshotReceivedRef = useRef(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const initial = await getSnapshot();
      liveSnapshotReceivedRef.current = true;
      setSnapshot(initial);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Failed to load settings",
      );
    }
  }, []);

  useEffect(() => {
    let active = true;
    void cachedSnapshotPromise.then((cached) => {
      if (active && cached && !liveSnapshotReceivedRef.current) {
        setSnapshot(cached);
      }
    });
    void load();
    const port = chrome.runtime.connect({ name: POPUP_PORT_NAME });
    const onMessage = (msg: unknown) => {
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
    port.onMessage.addListener(onMessage);
    return () => {
      active = false;
      port.onMessage.removeListener(onMessage);
      port.disconnect();
    };
  }, [load]);

  const handleRescan = async () => {
    setScanning(true);
    setError(null);
    try {
      const fresh = await refreshAccounts(true);
      setSnapshot(fresh);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Failed to scan accounts",
      );
    } finally {
      setScanning(false);
    }
  };

  const handleModeChange = async (email: string, mode: AccountFilterMode) => {
    setError(null);
    try {
      const next = await setAccountMode(email, mode);
      setSnapshot(next);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Failed to save account",
      );
    }
  };

  const handleSettingsPatch = async (
    patch: Partial<{
      pollIntervalMinutes: number;
      notificationsEnabled: boolean;
    }>,
  ) => {
    setError(null);
    try {
      const next = await updateSettings(patch);
      setSnapshot(next);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Failed to save settings",
      );
    }
  };

  const knownAccounts = snapshot?.knownAccounts ?? [];
  const accountModes = snapshot?.settings.accountModes ?? {};
  const signedInEmails = new Set(knownAccounts.map((k) => k.email));

  // Preserve saved rules even if an account is temporarily signed out.
  const allEmails = Array.from(
    new Set([
      ...knownAccounts.map((k) => k.email),
      ...Object.keys(accountModes),
    ]),
  );

  const pollValue = String(snapshot?.settings.pollIntervalMinutes ?? 0.5);
  const notificationsEnabled = snapshot?.settings.notificationsEnabled ?? true;

  return (
    <main className="mx-auto grid w-full max-w-2xl gap-8 px-6 py-8 sm:py-12">
      <header className="grid gap-3 border-b pb-5">
        <div className="flex items-center gap-2 text-sm font-semibold tracking-tight">
          <TrayLogo className="size-4.5" />
          <span>Tray</span>
        </div>
        <div className="grid gap-1">
          <h1 className="text-xl font-semibold tracking-tight">Settings</h1>
          <p className="text-sm text-muted-foreground">
            Choose which signed-in Gmail accounts Tray monitors and how updates
            are delivered.
          </p>
        </div>
      </header>

      {error && (
        <p
          role="alert"
          className="rounded-md border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive"
        >
          {error}
        </p>
      )}

      {/* Accounts matrix: two orthogonal switches mapping cleanly to active / muted / ignored */}
      <section className="grid gap-3" aria-labelledby="accounts-heading">
        <div className="flex items-center justify-between gap-2">
          <div className="grid gap-0.5">
            <h2 id="accounts-heading" className="text-sm font-semibold">
              Accounts
            </h2>
            <p className="text-[13px] text-muted-foreground">
              Turn off accounts to hide them and stop background checks.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            loading={scanning}
            onClick={() => {
              void handleRescan();
            }}
          >
            <RefreshCw className="size-3.5" />
            Rescan
          </Button>
        </div>

        {allEmails.length === 0 ? (
          <div className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
            No signed-in Gmail accounts detected. Sign in to Gmail in Chrome and
            click{" "}
            <strong className="font-medium text-foreground">Rescan</strong>.
          </div>
        ) : (
          <div className="overflow-hidden rounded-lg border">
            <div className="grid grid-cols-[1fr_100px_148px] items-center border-b bg-muted/40 px-4 py-2 text-xs font-medium text-muted-foreground">
              <span>Account</span>
              <span className="text-center">Show in Tray</span>
              <span className="text-center">Badge &amp; notifications</span>
            </div>

            <div className="divide-y">
              {allEmails.map((email) => {
                const mode: AccountFilterMode = accountModes[email] ?? "active";
                const isShown = mode !== "ignored";
                const hasNotifications = mode === "active";
                const isSignedIn = signedInEmails.has(email);

                return (
                  <div
                    key={email}
                    className="grid grid-cols-[1fr_100px_148px] items-center px-4 py-3"
                  >
                    <div className="flex min-w-0 items-center gap-2 pr-3">
                      <span
                        className={cn(
                          "truncate text-sm font-medium transition-colors",
                          isShown
                            ? "text-foreground"
                            : "text-muted-foreground line-through decoration-border",
                        )}
                      >
                        {email}
                      </span>
                      {!isSignedIn && (
                        <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                          Signed out
                        </span>
                      )}
                    </div>

                    <div className="flex justify-center">
                      <Switch
                        checked={isShown}
                        aria-label={`Show ${email} in Tray`}
                        onCheckedChange={(checked) => {
                          void handleModeChange(
                            email,
                            checked ? "active" : "ignored",
                          );
                        }}
                      />
                    </div>

                    <div className="flex justify-center">
                      <Switch
                        checked={hasNotifications}
                        disabled={!isShown}
                        aria-label={`Badge and notifications for ${email}`}
                        onCheckedChange={(checked) => {
                          void handleModeChange(
                            email,
                            checked ? "active" : "muted",
                          );
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* Delivery & sync */}
      <section className="grid gap-3" aria-labelledby="sync-heading">
        <div className="grid gap-0.5">
          <h2 id="sync-heading" className="text-sm font-semibold">
            Notifications &amp; sync
          </h2>
        </div>

        <div className="divide-y rounded-lg border">
          <div className="flex items-center justify-between gap-4 px-4 py-3.5">
            <div className="grid gap-0.5">
              <label
                htmlFor="desktop-notifications"
                className="text-sm font-medium text-foreground"
              >
                Desktop notifications
              </label>
              <span className="text-[13px] text-muted-foreground">
                Show desktop notifications with quick actions for new unread
                mail.
              </span>
            </div>
            <Switch
              id="desktop-notifications"
              checked={notificationsEnabled}
              onCheckedChange={(checked) => {
                void handleSettingsPatch({ notificationsEnabled: checked });
              }}
            />
          </div>

          <div className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="grid gap-0.5">
              <span
                id="poll-interval-label"
                className="text-sm font-medium text-foreground"
              >
                Check interval
              </span>
              <span className="text-[13px] text-muted-foreground">
                Fallback cadence alongside live Gmail tab sync.
              </span>
            </div>
            <ToggleGroup.Root
              type="single"
              aria-labelledby="poll-interval-label"
              value={pollValue}
              onValueChange={(next) => {
                if (!next) return;
                void handleSettingsPatch({ pollIntervalMinutes: Number(next) });
              }}
              className="inline-flex shrink-0 rounded-md border bg-muted/50 p-0.5"
            >
              {POLL_INTERVAL_OPTIONS.map((opt) => (
                <ToggleGroup.Item
                  key={opt.value}
                  value={opt.value}
                  className="cursor-pointer rounded px-2.5 py-1 font-mono text-[13px] font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-xs"
                >
                  {opt.label}
                </ToggleGroup.Item>
              ))}
            </ToggleGroup.Root>
          </div>
        </div>
      </section>

      {/* Privacy Notice */}
      <footer className="flex items-start gap-2.5 border-t pt-5 text-[13px] text-muted-foreground">
        <ShieldCheck className="mt-0.5 size-4 shrink-0 text-foreground" />
        <p>
          Tray connects directly to{" "}
          <span className="font-mono text-foreground">mail.google.com</span>{" "}
          using your existing Chrome session. No external servers, no telemetry.
        </p>
      </footer>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <ErrorBoundary>
    <SettingsApp />
  </ErrorBoundary>,
);
