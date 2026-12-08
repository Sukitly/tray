import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "@/components/app/ErrorBoundary";
import { PopupApp } from "./PopupApp";
import "./popup.css";

createRoot(document.getElementById("root")!).render(
  <ErrorBoundary>
    <PopupApp />
  </ErrorBoundary>,
);
