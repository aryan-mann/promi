import { useQuery } from "@tanstack/react-query";
import { Check, Fingerprint, KeyRound } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { z } from "zod";
import { Button } from "./ui/button.js";
import { Input } from "./ui/input.js";
import { LoginBackground } from "./ThemeBackdrop.js";

async function exchange(body: object) {
  const response = await fetch("/__promi/passkeys", {
    method: "POST", headers: { "Content-Type": "application/json" },
    cache: "no-store", mode: "same-origin", credentials: "same-origin", redirect: "error",
    body: JSON.stringify(body), signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new Error("Passkey request denied");
  const data: unknown = await response.json();
  return data;
}

const status = z.object({ registered: z.boolean(), password: z.boolean(), pairing: z.boolean() });
const ceremony = z.object({ id: z.uuid(), options: z.record(z.string(), z.unknown()) });
const creation = z.object({ challenge: z.string(), rp: z.object({ name: z.string() }).passthrough(),
  user: z.object({ id: z.string(), name: z.string(), displayName: z.string() }),
  pubKeyCredParams: z.array(z.object({ alg: z.number(), type: z.literal("public-key") })),
}).passthrough();
function supported() {
  return !!window.PublicKeyCredential && typeof PublicKeyCredential.parseRequestOptionsFromJSON === "function"
    && typeof PublicKeyCredential.parseCreationOptionsFromJSON === "function" && typeof PublicKeyCredential.prototype.toJSON === "function";
}

function useLoginStatus() {
  return useQuery({ queryKey: ["remote-login"], retry: false, staleTime: 0,
    queryFn: async () => status.parse(await exchange({ action: "status" })) });
}

async function register(input: { secret?: string } | { launch: string }, onConfirm?: () => void) {
  const { options, id } = ceremony.parse(await exchange({ action: "register", ...input }));
  const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(creation.parse(options));
  const credential = await navigator.credentials.create({ publicKey });
  if (!(credential instanceof PublicKeyCredential)) throw new Error();
  onConfirm?.();
  const result = await exchange({ action: "finish", id, credential: credential.toJSON() });
  z.object({ registered: z.literal(true) }).parse(result);
}

/** The Mac initiates enrollment. Leave an existing browser session untouched. */
export function BrowserEnrollment({ launch }: { launch: string }) {
  const [step, setStep] = useState<"ready" | "creating" | "confirm" | "saved" | "failed">("ready");
  async function start() {
    setStep("creating");
    try {
      await register({ launch }, () => setStep("confirm"));
      setStep("saved");
    } catch { setStep("failed"); }
  }
  return <main className="password-gate">
    <LoginBackground />
    <div className="password-gate-card">
      <h1>Promi</h1>
      <div className="remote-login">
        <p className="break-all">{location.host}</p>
        {!supported() ? <p role="alert">Use a browser with passkey support. Start again from the Mac app.</p>
          : step === "ready" ? <>
            <p>Save a passkey in 1Password or your preferred password manager. Then approve it in Promi on your Mac.</p>
            <Button onClick={() => void start()}><KeyRound />Create passkey</Button>
          </> : step === "failed" ? <p role="alert">Passkey setup didn’t finish. Start again from Sign-in &amp; remote access on your Mac.</p>
          : step === "saved" ? <>
            <p role="status">Passkey saved. You can use it to sign in to this Promi from your other devices.</p>
            <Button onClick={() => location.replace("/")}><Check />Open Promi</Button>
          </> : <p role="status">{step === "creating" ? "Choose where to save your passkey…" : "Approve the new passkey in the Promi app on your Mac."}</p>}
      </div>
    </div>
  </main>;
}

function RegisterForm({ desktop, onSaved }: { desktop: boolean; onSaved(): void }) {
  const secret = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function submit() {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const pending = register({ secret: secret.current?.value });
      if (secret.current) secret.current.value = "";
      await pending;
      onSaved();
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }
  return <form autoComplete="off" className="grid gap-3" onSubmit={e => { e.preventDefault(); void submit(); }}>
    <label htmlFor="registration-secret">{desktop ? "One-time setup code" : "Server password"}</label>
    <Input ref={secret} type={desktop ? "text" : "password"} id="registration-secret" required
      maxLength={desktop ? 32 : 1024} autoComplete="off" spellCheck={false} disabled={busy} />
    <p>{desktop ? "On your Mac, choose Create on another device under Sign-in & remote access."
      : "Confirm your server password once to save a passkey."}</p>
    <Button type="submit" disabled={busy}><KeyRound />Create passkey</Button>
    {failed ? <p role="alert">{desktop ? "Try again with a new code from your Mac." : "Check your server password and try again."}</p> : null}
  </form>;
}

export function WebSignInSettings() {
  const auth = useLoginStatus();
  const [saved, setSaved] = useState(false);
  if (auth.isPending) return <p role="status">Checking sign-in options…</p>;
  if (!auth.data) return <p>Sign-in is managed by the server running this Promi.</p>;
  return <section className="remote-card py-5 grid gap-3">
    <strong>{location.host}</strong>
    <p>{saved ? "Passkey saved." : auth.data.registered ? "Passkey sign-in is set up for this address." : "No passkey is registered for this address."}</p>
    {auth.data.pairing ? <p>Manage access in the Promi Mac app under Sign-in &amp; remote access.</p> : null}
    {supported() && !saved ? <details><summary className="cursor-pointer mb-3">Add a passkey</summary>
      <RegisterForm desktop={auth.data.pairing} onSaved={() => { setSaved(true); void auth.refetch(); }} />
    </details> : null}
  </section>;
}

export function RemoteLogin({ children, onLogin }: { children: ReactNode; onLogin(): Promise<void> }) {
  const auth = useLoginStatus();
  const [page, setPage] = useState<"login" | "register" | "password" | "setup">();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  if (auth.isPending) return <p role="status">Checking sign-in options…</p>;
  if (!auth.data) return <>{children}</>;
  const { pairing, registered, password } = auth.data;
  if (!supported()) return password ? <>{children}</> :
    <p role="alert">Use a browser with passkey support, or enable a fallback password on your Mac.</p>;
  const mode = page ?? (registered ? "login" : !pairing ? "register" : password ? "password" : "setup");
  function change(next: "login" | "register" | "password") {
    setPage(next);
    setMessage("");
  }
  async function signIn() {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      const { options, id } = ceremony.parse(await exchange({ action: "login" }));
      const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(z.object({ challenge: z.string() }).passthrough().parse(options));
      const credential = await navigator.credentials.get({ publicKey });
      if (!(credential instanceof PublicKeyCredential)) throw new Error();
      const result = await exchange({ action: "finish", id, credential: credential.toJSON() });
      z.object({ ok: z.literal(true) }).parse(result);
      await onLogin();
    } catch { setMessage("Sign-in didn’t finish. Try again or check the address."); }
    finally { setBusy(false); }
  }
  return <div className="remote-login">
    <p className="break-all">{location.host}</p>
    {mode === "password" ? children : mode === "register" ? (
      <RegisterForm desktop={pairing} onSaved={() => { void auth.refetch(); setPage("login"); setMessage("Passkey saved. Sign in to continue."); }} />
    ) : mode === "setup" ? <p>No passkey yet for this address. In the Promi Mac app, open Sign-in &amp; remote access and choose Create passkey.</p>
      : <Button disabled={busy} onClick={() => void signIn()}><Fingerprint />Sign in with a passkey</Button>}
    {message ? <p role="status">{message}</p> : null}
    {mode !== "login" && registered ? <Button variant="ghost" disabled={busy} onClick={() => change("login")}>Use a passkey</Button> : null}
    {mode !== "register" ? <Button variant="ghost" disabled={busy} onClick={() => change("register")}>{pairing ? "I have a setup code" : "Add a passkey"}</Button> : null}
    {mode !== "password" && password ? <Button variant="ghost" disabled={busy} onClick={() => change("password")}>Use password instead</Button> : null}
  </div>;
}
