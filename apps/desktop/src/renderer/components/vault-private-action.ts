import { canEnterVaultSecrets } from "@promi/client";
import { useCallback, useEffect, useRef, useState } from "react";

/** Local progress only: no mutation variables, errors, or private results in shared caches. */
export function useVaultPrivateAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const running = useRef(false);
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);

  async function run(request: (signal: AbortSignal) => Promise<void>, form?: HTMLFormElement) {
    const controller = lifetime.current;
    if (running.current || !controller || controller.signal.aborted) return;
    if (!canEnterVaultSecrets()) {
      form?.reset();
      setError("Use HTTPS or this device’s local Promi address to enter private details.");
      return;
    }
    running.current = true;
    setBusy(true);
    setError("");
    try {
      await request(controller.signal);
    } catch {
      // Never render arbitrary library/server error text: it may include private material.
      if (!controller.signal.aborted) setError("Could not complete this request. Check the vault state and try again. You can always use your recovery password.");
    } finally {
      form?.reset();
      running.current = false;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return { busy, error, run };
}

/** Uncontrolled fields are intentionally not app drafts, React state, or restorable data. */
export function usePrivateForm() {
  const node = useRef<HTMLFormElement | null>(null);
  const ref = useCallback((form: HTMLFormElement | null) => {
    node.current = form;
    if (!form) return;
    return () => {
      form.reset();
      node.current = null;
    };
  }, []);
  return { ref, get current() { return node.current; } };
}
