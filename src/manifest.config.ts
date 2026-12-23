import { defineManifest } from "@crxjs/vite-plugin";
import { OPTIONS_PAGE, POPUP_PAGE } from "./lib/extension/paths.ts";

export default defineManifest({
  manifest_version: 3,
  name: "Tray",
  description:
    "Fast, minimalist multi-account Gmail notifier and quick mail preview. Zero OAuth, zero external servers, open source.",
  minimum_chrome_version: "127",
  version: "0.1.1",
  permissions: [
    "storage",
    "cookies",
    "alarms",
    "notifications",
    "webRequest",
    "scripting",
  ],
  host_permissions: ["https://mail.google.com/*"],
  background: {
    service_worker: "src/background.ts",
    type: "module",
  },
  icons: {
    16: "icons/tray-16.png",
    32: "icons/tray-32.png",
    48: "icons/tray-48.png",
    128: "icons/tray-128.png",
  },
  action: {
    default_popup: POPUP_PAGE,
    default_title: "Tray",
    default_icon: {
      16: "icons/tray-16.png",
      32: "icons/tray-32.png",
    },
  },
  options_ui: {
    page: OPTIONS_PAGE,
    open_in_tab: true,
  },
});
