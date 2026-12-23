import type { PluginPageOpened } from "@promi/protocol";

type PageDecision = "once" | "remember" | undefined;
export interface OpenPluginPage {
  page: PluginPageOpened;
  signal: AbortSignal;
  close(): void;
}

/** One approved view owns its grant and tool requests, including an open that resolves after close. */
export function createPluginPageLifetime(options: {
  open(decision: PageDecision): Promise<PluginPageOpened>;
  close(page: PluginPageOpened): Promise<void>;
}) {
  let disposed = false;
  let generation = 0;
  let current: { page: PluginPageOpened; controller: AbortController } | undefined;
  const close = (page: PluginPageOpened): void => { void options.close(page).catch(() => undefined); };
  const release = (): void => {
    generation += 1;
    const previous = current;
    current = undefined;
    if (!previous) return;
    previous.controller.abort();
    close(previous.page);
  };
  return {
    async open(decision: PageDecision): Promise<OpenPluginPage> {
      if (disposed) throw new Error("This page was closed");
      release();
      if (disposed) throw new Error("This page was closed");
      const opening = generation;
      // Do not abort acquisition: a successful late response supplies the grant we must close.
      const page = await options.open(decision);
      if (disposed || opening !== generation) {
        close(page);
        throw new Error("This page was closed or replaced");
      }
      current = { page, controller: new AbortController() };
      return {
        page,
        signal: current.controller.signal,
        close: () => { if (current?.page === page) release(); },
      };
    },
    release,
    dispose(): void {
      disposed = true;
      release();
    },
  };
}
