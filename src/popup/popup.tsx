import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "@/components/app/ErrorBoundary";
import { readCachedSnapshotFromStorage } from "@/lib/storage";
import { PopupApp } from "./PopupApp";
import "./popup.css";

// Begin reading persisted snapshot before React mounts so frame 1 paints
// cached mail without waiting for MV3 service worker wake + IPC round-trip.
const cachedSnapshotPromise = readCachedSnapshotFromStorage();

createRoot(document.getElementById("root")!).render(
  <ErrorBoundary>
    <PopupApp initialSnapshotPromise={cachedSnapshotPromise} />
  </ErrorBoundary>,
);
