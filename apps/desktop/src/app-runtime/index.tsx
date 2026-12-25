/// <reference types="vite/client" />
import * as clsx from "clsx";
import * as React from "react";
import * as dom from "react-dom";
import { createRoot } from "react-dom/client";
import * as jsx from "react/jsx-runtime";

import { createToolBridge } from "./bridge.js";
import css from "./theme.css?inline";
import * as components from "./ui.js";

const { Images, ...ui } = components;

type Args = Record<string, unknown>;
type Options = { args: Args; images: Record<string, string>; tools: string[] };
type Load = (require: (id: string) => unknown) => React.ComponentType<{ args: Args }>;

type Extras = {
  "@tanstack/react-query"?: typeof import("@tanstack/react-query");
  "motion/react"?: typeof import("motion/react");
  zod?: typeof import("zod");
};

declare global {
  interface Window {
    __promiApp?: { React: typeof React; dom: typeof dom; jsx: typeof jsx; install(entries: Record<string, unknown>): void };
    __promiMount?: (load: Load, options: Options) => void;
  }
}

class AppBoundary extends React.Component<React.PropsWithChildren, { message?: string }> {
  override state: { message?: string } = {};

  static getDerivedStateFromError(error: unknown) {
    return { message: String(error) || "Cannot display this app" };
  }

  override render() {
    return this.state.message ? <p role="alert">{this.state.message}</p> : this.props.children;
  }
}

// Only expose the entry point inside an opaque frame, never in the host window.
if (window.parent !== window && window.origin === "null") {
  const extras: Extras & Record<string, unknown> = {};
  window.__promiApp = { React, dom, jsx, install(entries) {
    for (const [id, entry] of Object.entries(entries)) {
      extras[id] = entry;
      if (id.startsWith("@promi/ui/")) Object.assign(ui, entry);
    }
  } };
  window.__promiMount = (load, { args, images, tools }) => {
    delete window.__promiMount;
    delete window.__promiApp;
    extras.zod?.config({ jitless: true });
    const container = document.getElementById("root");
    if (!container) throw new Error("Missing app root");
    const style = document.createElement("style");
    style.textContent = css;
    document.head.append(style);
    const root = createRoot(container);
    const bridge = createToolBridge(window.parent, tools);
    if (tools.length) {
      window.addEventListener("click", bridge.activate, true);
      window.addEventListener("message", event => {
        if (event.isTrusted && bridge.connect(event)) event.stopImmediatePropagation();
      }, true);
    }
    const modules = new Map<string, unknown>([
      ["react", React], ["react/jsx-runtime", jsx], ["@promi/ui", ui], ["@promi/runtime", bridge.runtime],
      ["react-dom", dom], ["clsx", clsx], ...Object.entries(extras),
    ]);
    try {
      const App = load(id => {
        if (!modules.has(id)) throw new Error(`Unavailable app module: ${id}`);
        return modules.get(id);
      });
      if (!App) throw new Error("Export a default React component");
      let view = <App args={args} />;
      const motion = extras["motion/react"];
      if (motion) view = <motion.MotionConfig reducedMotion="user">{view}</motion.MotionConfig>;
      const query = extras["@tanstack/react-query"];
      if (query) {
        // The host's QueryClient is never shared. A cache lives for this mount
        // only; reconnect/focus must never replay a request for tool access.
        const client = new query.QueryClient({ defaultOptions: {
          queries: { retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false },
          mutations: { retry: false },
        } });
        view = <query.QueryClientProvider client={client}>{view}</query.QueryClientProvider>;
      }
      root.render(<AppBoundary><Images value={images}>{view}</Images></AppBoundary>);
    } catch (error) {
      root.render(<p role="alert">{String(error)}</p>);
    }
  };
}
