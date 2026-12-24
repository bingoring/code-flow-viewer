import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { takePageKey, withPageKey } from "./pageKey";
import { checkServer, LiveConnection, LiveProvider } from "./serverEvents";
import "./app.css";
import "./screens.css";

// R373: before the first request.
takePageKey();

// R183: one EventSource for the tab, shared by every screen, open only while the document is seen. It lives outside React,
// so StrictMode's second run of effects does not open a second one.
const live = new LiveConnection({
  createSource: (url) => new EventSource(withPageKey(url)),
  fetchStatus: () => checkServer(),
  visibility: {
    isVisible: () => document.visibilityState === "visible",
    onChange: (cb) => {
      document.addEventListener("visibilitychange", cb);
      return () => document.removeEventListener("visibilitychange", cb);
    },
  },
  setTimer: (fn, ms) => window.setTimeout(fn, ms),
  clearTimer: (handle) => window.clearTimeout(handle as number),
});
live.start();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <LiveProvider connection={live}>
      <App />
    </LiveProvider>
  </StrictMode>,
);
