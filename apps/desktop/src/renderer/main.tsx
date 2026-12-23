import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { createAppHistory } from "./app-history.js";
import { createAppRouter } from "./app-router.js";
import { initializePwa } from "./pwa.js";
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
initializePwa();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: Number.POSITIVE_INFINITY,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

const router = createAppRouter(createAppHistory());

const container = document.getElementById("root");
if (!container) throw new Error("Renderer root element is missing");

createRoot(container).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <PasswordGate><RouterProvider router={router} /></PasswordGate>
    </QueryClientProvider>
  </StrictMode>,
);
