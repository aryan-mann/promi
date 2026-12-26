import { LoginIdentity, RemoteLogin } from "./components/RemoteLogin.js";
import { ArrowRight, Check, LoaderCircle } from "lucide-react";
import { onPasswordRequired } from "@promi/client";
import type { CoreConnection } from "@promi/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";

import { Button } from "./components/ui/button.js";
import { Input } from "./components/ui/input.js";
import { PASSWORD_REQUIRED_EVENT, api, errorMessage, isPasswordRequiredError } from "./api.js";
import { coreConnectionKey } from "./app-state-query.js";
import { LoginBackground } from "./components/ThemeBackdrop.js";
import { saveDraftsBeforeRefresh } from "./refresh-drafts.js";

type Access = { kind: "checking" } | { kind: "ready" } | { kind: "unlocking" } | { kind: "password"; error?: string } |
  { kind: "unavailable"; error: string };

function coreUnavailable(error: unknown): Access | undefined {
  if (error instanceof Error && error.message.endsWith("core_unavailable")) {
    return { kind: "unavailable", error: "Promi is reconnecting to your workspace. It will open automatically when ready." };
  }
}

/** Keep the product workspace unmounted until the host releases its connection. */
export function PasswordGate({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [access, setAccess] = useState<Access>({ kind: "checking" });
  const [submitting, setSubmitting] = useState(false);
  const passwordField = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const requirePassword = () => {
      try { saveDraftsBeforeRefresh(); } catch { /* Expired access still locks if draft storage is unavailable. */ }
      queryClient.clear();
      setAccess({ kind: "password" });
    };
    const unsubscribe = onPasswordRequired(requirePassword);
    window.addEventListener(PASSWORD_REQUIRED_EVENT, requirePassword);
    return () => {
      unsubscribe();
      window.removeEventListener(PASSWORD_REQUIRED_EVENT, requirePassword);
    };
  }, [queryClient]);

  useEffect(() => {
    let cancelled = false;
    void api().coreConnection().then(
      (connection) => {
        if (cancelled) return;
        queryClient.setQueryData(coreConnectionKey, connection);
        setAccess({ kind: "ready" });
      },
      (error: unknown) => {
        if (cancelled) return;
        setAccess(coreUnavailable(error) ?? (isPasswordRequiredError(error)
          ? { kind: "password" }
          : { kind: "unavailable", error: errorMessage(error) }));
      },
    );
    return () => { cancelled = true; };
  }, [queryClient]);

  useEffect(() => {
    if (access.kind !== "unlocking") return;
    const delay = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 800;
    const timer = window.setTimeout(() => setAccess({ kind: "ready" }), delay);
    return () => window.clearTimeout(timer);
  }, [access.kind]);

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || access.kind !== "password") return;
    const form = event.currentTarget;
    const password = new FormData(form).get("password");
    form.reset();
    if (typeof password !== "string") return;
    setSubmitting(true);
    try {
      const connection: CoreConnection = await api().coreConnection(password);
      queryClient.setQueryData(coreConnectionKey, connection);
      setAccess({ kind: "unlocking" });
    } catch (error) {
      setAccess(coreUnavailable(error) ?? { kind: "password", error: isPasswordRequiredError(error)
        ? "That password didn't work. Try again."
        : errorMessage(error) });
    } finally {
      setSubmitting(false);
      // A wrong password leaves the field empty and focused, ready for the next attempt.
      passwordField.current?.focus();
    }
  }

  async function signedIn() {
    queryClient.setQueryData(coreConnectionKey, await api().coreConnection());
    setAccess({ kind: "unlocking" });
  }
  if (access.kind === "ready") return children;
  const unlocking = access.kind === "unlocking";
  const submitLabel = unlocking ? "Unlocked" : submitting ? "Checking…" : "Sign in";
  const passwordForm = (
    <form className="login-password" onSubmit={(event) => void login(event)}>
      <Input id="promi-password" name="password" type="password" aria-label="Password" placeholder="Password"
        autoComplete="off" data-1p-ignore="true" required autoFocus
        ref={passwordField} readOnly={submitting || unlocking} aria-busy={submitting || undefined} />
      <Button type="submit" size="icon" disabled={submitting || unlocking} aria-label={submitLabel} title={submitLabel}>
        {unlocking ? <Check /> : submitting ? <LoaderCircle className="spin" /> : <ArrowRight />}
      </Button>
      {access.kind === "password" && access.error ? <p role="alert">{access.error}</p> : null}
    </form>
  );
  return (
    <main className="password-gate" data-semantic-id="password-gate">
      <LoginBackground />
      {unlocking ? <UnlockConfetti /> : null}
      <div className="password-gate-card" data-unlocking={unlocking || undefined}>
        <LoginIdentity />
        {access.kind === "checking" ? <p>Connecting…</p> : access.kind === "unavailable" ? (
          <>
            <p role="alert">{access.error}</p>
            <Button type="button" onClick={() => window.location.reload()}>Try again</Button>
          </>
        ) : (
          window.location.protocol === "https:" && !window.promi ? <RemoteLogin onLogin={signedIn} locked={submitting || unlocking}>{passwordForm}</RemoteLogin> : passwordForm
        )}
      </div>
    </main>
  );
}

function UnlockConfetti() {
  return <div className="login-confetti" aria-hidden="true">{Array.from({ length: 28 }, (_, index) => {
    const angle = index * Math.PI * 2 / 28;
    const distance = 100 + index % 5 * 24;
    const style: CSSProperties & Record<"--confetti-x" | "--confetti-y" | "--confetti-turn", string> = {
      "--confetti-x": `${Math.cos(angle) * distance}px`,
      "--confetti-y": `${Math.sin(angle) * distance - 90}px`,
      "--confetti-turn": `${180 + index * 47}deg`,
      animationDelay: `${index % 4 * 25}ms`,
    };
    return <span key={index} style={style} />;
  })}</div>;
}
