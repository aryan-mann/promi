import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { createAppHistory } from "./app-history.js";
import { createAppRouter } from "./app-router.js";
import { initializePwa } from "./pwa.js";
import { BrowserEnrollment } from "./components/RemoteLogin.js";
import { WorkspacePalette } from "./components/ThemeBackdrop.js";
import { PasswordGate } from "./PasswordGate.js";
import "./styles.css";
import { applyTheme, initialTheme } from "./theme.js";

if (
  navigator.userAgent.includes("Electron/") &&
  navigator.userAgent.includes("Macintosh")
) {
  document.documentElement.dataset.electronTitlebar = "true";
}
applyTheme(initialTheme());
// A browser opened by the Mac app can already be signed in. Consume the
// single-use launch reference before PWA or router startup touches history.
const enrollment = location.protocol === "https:" && window.top === window
  ? /^#promi-create-passkey=([a-f0-9-]{36})$/.exec(location.hash)?.[1] : undefined;
if (enrollment) history.replaceState(null, "", location.pathname);
else initializePwa();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: Number.POSITIVE_INFINITY,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

const router = enrollment ? undefined : createAppRouter(createAppHistory());

const container = document.getElementById("root");
if (!container) throw new Error("Renderer root element is missing");

createRoot(container).render(
  <StrictMode>
    <WorkspacePalette />
    <QueryClientProvider client={queryClient}>
      {router ? <PasswordGate><RouterProvider router={router} /></PasswordGate>
        : enrollment ? <BrowserEnrollment launch={enrollment} /> : null}
    </QueryClientProvider>
  </StrictMode>,
);
