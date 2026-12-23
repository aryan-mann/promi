// Stable host UI: no application imports, build step, bearer or WebSocket connection.
//
// The page answers three questions in order: what is happening, what should I do, and why. Every
// state that is not mid-operation recommends one action (the big button) and lists the others, so
// there is always something to press. Copy is written for the person using Promi, not for whoever
// built it: no slots, generations, fences or launchers.
const api = "/__supervisor/api";
const element = (id) => document.getElementById(id);
const activePhases = ["installing", "building", "draining", "cancelling", "stopping", "starting", "publishing"];
const phases = {
  installing: "Installing what your changes need", building: "Building your changes", draining: "Waiting for current work to finish",
  cancelling: "Cancelling", stopping: "Restarting Promi", starting: "Starting Promi", publishing: "Almost ready",
};
/** What each action is called here, what it does, and what the confirmation says. */
const actions = {
  rebuild: { label: "Apply local changes", retry: "Try again", detail: "Build the code saved on this computer and switch to it.",
    confirm: "Build the code saved on this computer, then switch Promi to it.\nYour chats and settings are kept. Packages it needs may be downloaded.",
    consequence: "The older backup version is replaced when building starts." },
  restart: { label: "Restart", detail: "Start the current version again, without your newer changes.",
    confirm: "Restart Promi with the version it was running.\nYour chats and settings are kept. Nothing is downloaded." },
  rollback: { label: "Use the previous version", detail: "Go back to the last version that worked.",
    confirm: "Switch Promi back to the previous version.\nYour chats and settings are kept, but changes newer versions made to them are not undone." },
};
const actionCopy = (name) => actions[name] ?? { label: name.replace(/[-_]/g, " ").replace(/^./, (c) => c.toUpperCase()), detail: "", confirm: "" };

let state;
let prepared;
let pending = false;
let checking = false;
let diagnosing = false;
let lastDiagnostics = "";
const dialog = element("confirmation");

function setText(node, text = "") { if (node.textContent !== text) node.textContent = text; }
function show(id, text) { const node = element(id); setText(node, text ?? ""); node.hidden = !text; }
const detailed = new Set(["status", "confirm", "cancel", "interrupt"]);
async function request(path, input) {
  const response = await fetch(`${api}/${path}${detailed.has(path) ? "?details=1" : ""}`, { method: input === undefined ? "GET" : "POST",
    credentials: "same-origin", mode: "same-origin", cache: "no-store", redirect: "error",
    headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(15_000),
    ...(input === undefined ? {} : { body: JSON.stringify(input) }),
  });
  if (response.status === 401) { element("login").hidden = false; throw new Error("Sign in with your Promi password to continue."); }
  if (!response.ok) {
    const body = await response.json().catch(() => undefined);
    throw new Error(typeof body?.error === "string" ? body.error : `That didn't work (${response.status}). Check the status and try again.`);
  }
  return response.json();
}

const failed = (job) => job?.phase === "failed";
const logLines = (job) => job?.logTail ?? job?.logs ?? [];

/**
 * Turn the supervisor's status into what this page says and recommends.
 * tone: ok | busy | warn (Promi works, but something needs attention) | down (Promi is not usable).
 */
function plan(value) {
  const available = value.availableActions ?? [];
  const job = value.job;
  const running = value.applicationState === "running";
  const pick = (...names) => names.find((name) => available.includes(name));
  if (!value.supported) return { tone: "down", pill: "Unavailable", title: "Recovery isn't available here", text: value.reason ?? "This copy of Promi can't be managed from this page." };
  if (activePhases.includes(job?.phase)) {
    return { tone: "busy", pill: "Working", title: value.generation === null ? "Getting Promi ready" : phases[job.phase],
      text: running ? "Promi stays usable while this is prepared." : "Your chats and settings are kept while Promi starts." };
  }
  const summary = job?.summary ?? job?.error;
  if (value.recoveryRequired) {
    return { tone: "down", pill: "Needs attention", title: "Promi stopped partway through starting",
      text: "Build it again from the code on this computer. Your chats and settings are kept.",
      primary: pick("rebuild", "restart"), retry: true, problem: summary ?? "The last start didn't finish, so Promi is waiting for you before trying again." };
  }
  if (value.slotsError) {
    return { tone: "down", pill: "Needs attention", title: "Promi's saved builds couldn't be read",
      text: "Build it again from the code on this computer. Your chats and settings aren't touched.",
      primary: pick("rebuild"), retry: true, problem: value.slotsError };
  }
  if (value.profileOwner && !running) {
    const owner = value.profileOwner;
    const who = owner.runtime?.mode === "development" ? "A development copy of Promi" : owner.runtime?.surface === "electron" ? "The Promi desktop app" : "Another Promi";
    return { tone: "down", pill: "Stopped", title: "Another Promi is using your data",
      text: `${who}${owner.pid ? ` (process ${owner.pid})` : ""} has your chats open. Quit it, then try again.`,
      primary: pick("rebuild", "restart"), retry: true };
  }
  if (failed(job) && running) {
    return { tone: "warn", pill: "Running · changes failed", title: "Your latest changes didn't build",
      text: value.runningPreviousVersion ? (value.fallbackNotice ?? "Promi switched back to the previous version, so nothing is lost. Fix the problem below, then try again.") : "Promi is still running the version before them. Fix the problem below, then try again.",
      primary: pick("rebuild"), retry: true, problem: summary };
  }
  if (failed(job)) {
    return { tone: "down", pill: "Stopped", title: "Promi couldn't start",
      text: value.rollbackAvailable ? "Try again after fixing the problem below, or go back to the version that worked." : "Fix the problem below, then try again. Your chats and settings are kept.",
      primary: pick("rebuild", "rollback", "restart"), retry: true, problem: summary };
  }
  if (!running) {
    return { tone: "down", pill: "Stopped", title: "Promi is stopped",
      text: job?.phase === "cancelled" ? "The update was cancelled. Start Promi again to keep using it." : "Start it again to keep using it. Your chats and settings are kept.",
      primary: pick("restart", "rebuild", "rollback") };
  }
  return { tone: "ok", pill: "Running", title: "Promi is running",
    text: job?.phase === "cancelled" ? "The update was cancelled. Nothing changed." : "Nothing needs fixing. You can apply changes saved on this computer or go back to an earlier version." };
}

function renderSteps(job, firstStart) {
  let labels = ["Wait for current work", "Restart", "Ready"];
  let stage = { draining: 0, cancelling: 0, stopping: 1, starting: 1, publishing: 2 }[job.phase];
  if (job.action === "rebuild") {
    labels = firstStart ? ["Install what's needed", "Build", "Start Promi", "Ready"]
      : ["Install what's needed", "Build", "Wait for current work", "Restart", "Ready"];
    stage = firstStart ? { installing: 0, building: 1, starting: 2, publishing: 3 }[job.phase]
      : { installing: 0, building: 1, draining: 2, cancelling: 2, stopping: 3, starting: 3, publishing: 4 }[job.phase];
  }
  const list = element("steps");
  list.replaceChildren(...labels.map((label, index) => {
    const item = document.createElement("li");
    item.textContent = label;
    if (index < stage) item.dataset.state = "done";
    if (index === stage) item.setAttribute("aria-current", "step");
    return item;
  }));
}

function actionButton(name, view) {
  const copy = actionCopy(name);
  const button = document.createElement("button");
  button.type = "button";
  button.className = "other";
  button.dataset.action = name;
  const text = document.createElement("div");
  const title = document.createElement("strong");
  title.textContent = name === "rebuild" && view.retry ? copy.retry : copy.label;
  text.append(title);
  if (copy.detail) { const detail = document.createElement("span"); detail.textContent = copy.detail; text.append(detail); }
  button.append(text);
  button.disabled = pending || Boolean(prepared);
  button.addEventListener("click", () => choose(name));
  return button;
}

function render() {
  if (prepared && state && prepared.expectedGeneration !== state.generation) {
    prepared = undefined; dialog.close(); show("request-error", "Promi changed while you were deciding. Choose again.");
  }
  const login = !element("login").hidden;
  const card = element("card");
  element("open-app").hidden = login || state?.applicationState !== "running";
  element("details").hidden = login;
  if (login) {
    card.dataset.tone = "busy";
    show("pill", "Signed out");
    show("state", "Sign in to manage Promi");
    show("description", "Use the same password you use to open Promi.");
    for (const id of ["problem", "actions", "operation", "retry"]) element(id).hidden = true;
    return;
  }
  if (!state) return;
  const view = plan(state);
  const job = state.job;
  const busy = activePhases.includes(job?.phase);
  card.dataset.tone = view.tone;
  show("pill", view.pill);
  show("state", view.title);
  show("description", view.text);

  // What went wrong: the summary in words, the real output underneath.
  const lines = view.problem ? logLines(job) : [];
  element("problem").hidden = !view.problem;
  setText(element("summary"), view.problem ?? "");
  show("log", lines.join("\n"));

  // Always something to press when nothing is running.
  const available = state.availableActions ?? [];
  element("actions").hidden = busy || available.length === 0;
  const primaryButton = element("primary-action");
  primaryButton.hidden = !view.primary;
  if (view.primary) {
    const copy = actionCopy(view.primary);
    primaryButton.replaceChildren(view.primary === "rebuild" && view.retry ? copy.retry : copy.label);
    if (copy.detail) { const small = document.createElement("small"); small.textContent = copy.detail; primaryButton.append(small); }
    primaryButton.dataset.action = view.primary;
    primaryButton.disabled = pending || Boolean(prepared);
  }
  // Rebuilt only when the choices change, so the 2-second refresh never steals hover or focus.
  const others = element("others");
  const key = JSON.stringify([available, view.primary, view.retry, pending, Boolean(prepared)]);
  if (others.dataset.key !== key) {
    others.dataset.key = key;
    others.replaceChildren(...available.filter((name) => name !== view.primary).map((name) => actionButton(name, view)));
  }
  others.hidden = others.childElementCount === 0;
  // A state with no available action is a bug in the host; say so plainly and keep checking.
  if (!busy && available.length === 0 && state.supported) {
    show("request-error", "Nothing can be done from here right now. This page keeps checking; if it stays like this, restart the Promi launcher on this computer.");
  }

  element("operation").hidden = !busy;
  if (busy) {
    renderSteps(job, state.generation === null);
    show("progress", logLines(job).at(-1) ?? phases[job.phase]);
    const remaining = state.drainDeadline ? Math.max(0, Math.ceil((state.drainDeadline - Date.now()) / 1000)) : undefined;
    show("cancel-note", job.phase === "cancelling" ? "Cancelling and cleaning up. Promi stays as it was."
      : job.phase === "draining" && remaining !== undefined ? `Asking active assistants to wrap up. Remaining work will be interrupted in ${remaining}s. You can cancel or stop work now.`
      : job.phase === "draining" ? "Waiting for replies and commands to finish. Cancel to keep things as they are, or stop that work and continue now."
      : ["installing", "building"].includes(job.phase) ? "You can cancel until Promi starts restarting." : "Promi is restarting. This page updates on its own.");
  }
  element("cancel").hidden = !busy || !["installing", "building", "draining"].includes(job.phase);
  element("cancel").disabled = pending;
  element("interrupt").hidden = !busy || job.phase !== "draining";
  element("interrupt").disabled = pending;
}

async function diagnostics() {
  if (diagnosing || !element("details").open) return;
  diagnosing = true;
  try {
    const value = await request("diagnostics");
    const rows = {
      "supervisor-process": value.supervisorPid ? `Running · process ${value.supervisorPid}` : "Unavailable",
      "application-process": value.applicationPid ? `Running · process ${value.applicationPid}` : "Not running",
      "profile-lock": value.profileAvailable ? "Free" : "In use",
      "last-exit": value.lastExit ? `${value.lastExit.signal ?? (value.lastExit.code === null ? "Unknown" : `Exit code ${value.lastExit.code}`)} · ${value.lastExit.at}` : "None recorded",
      "last-host-failure": value.lastHostFailure ? `${value.lastHostFailure.code ?? value.lastHostFailure.origin} · ${value.lastHostFailure.at}` : "None recorded",
    };
    for (const [id, text] of Object.entries(rows)) show(id, text);
    lastDiagnostics = Object.values(rows).join("\n");
    element("diagnostics").hidden = false;
    show("diagnostics-error", "");
  } catch (error) {
    element("diagnostics").hidden = true;
    if (!element("login").hidden) { state = undefined; render(); }
    else show("diagnostics-error", error.message);
  } finally { diagnosing = false; }
}

async function refresh() {
  if (checking) return;
  checking = true;
  try {
    const wasUnavailable = !state;
    state = await request("status");
    element("login").hidden = true;
    if (wasUnavailable) show("request-error", "");
    element("retry").hidden = true;
    render();
    if (element("details").open) await diagnostics();
  } catch (error) {
    state = undefined;
    render();
    if (element("login").hidden) {
      element("card").dataset.tone = "down";
      show("pill", "Unreachable");
      show("state", "Can't reach Promi's recovery");
      show("description", "The launcher on this computer may have stopped. Start it again there; this page reconnects on its own.");
      for (const id of ["problem", "actions", "operation"]) element(id).hidden = true;
      show("request-error", error.message);
    }
    element("retry").hidden = !element("login").hidden;
  } finally { checking = false; }
}

async function mutate(work) {
  if (pending) return;
  pending = true;
  show("request-error", "");
  render();
  try { await work(); } catch (error) { show("request-error", error.message); }
  finally { pending = false; await refresh(); render(); }
}

function choose(action) {
  void mutate(async () => {
    const generation = state.generation;
    const interruptAfterGrace = state.boundedDrainAvailable ? true : undefined;
    const value = await request("prepare", { action, expectedGeneration: generation, interruptAfterGrace });
    if (value.action !== action || value.expectedGeneration !== generation || value.interruptAfterGrace !== interruptAfterGrace || state?.generation !== generation) throw new Error("Promi changed while you were deciding. Choose again.");
    prepared = { ...value, requestId: crypto.randomUUID() };
    const copy = actionCopy(action);
    const retry = action === "rebuild" && plan(state).retry;
    show("confirmation-title", `${retry ? copy.retry : copy.label}?`);
    show("confirmation-copy", `${copy.confirm}\n${interruptAfterGrace ? "Promi asks active assistants to wrap up and interrupts remaining work after 60 seconds." : "Promi waits for active work to finish."}`);
    show("confirmation-consequence", copy.consequence);
    setText(element("confirm"), retry ? copy.retry : copy.label);
    dialog.showModal();
  });
}

element("primary-action").addEventListener("click", (event) => { const action = event.currentTarget.dataset.action; if (action) choose(action); });
element("confirm").addEventListener("click", () => mutate(async () => {
  const value = prepared;
  if (!value) return;
  prepared = undefined;
  dialog.close();
  await request("confirm", { confirmation: value.confirmation, requestId: value.requestId }); // Never retry an uncertain mutation.
}));
element("dismiss").addEventListener("click", () => dialog.close());
dialog.addEventListener("close", () => { prepared = undefined; render(); });
element("cancel").addEventListener("click", () => mutate(async () => { await request("cancel", { jobId: state.job.id }); }));
element("interrupt").addEventListener("click", () => {
  const jobId = state?.job?.id;
  if (!jobId || !window.confirm("Stop all active work now? Replies being written, running commands and background tasks stop in every chat. Everything said so far is kept.")) return;
  void mutate(async () => { await request("interrupt", { jobId }); });
});
element("copy").addEventListener("click", async () => {
  const text = [element("state").textContent, element("summary").textContent, element("log").textContent, lastDiagnostics].filter(Boolean).join("\n\n");
  try { await navigator.clipboard.writeText(text); setText(element("copy"), "Copied"); }
  catch { setText(element("copy"), "Couldn't copy"); }
  setTimeout(() => setText(element("copy"), "Copy details"), 1600);
});
element("retry").addEventListener("click", refresh);
element("login").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = element("login").querySelector("button");
  if (button.disabled) return;
  button.disabled = true;
  try {
    const response = await fetch("/__promi/login", { method: "POST", credentials: "same-origin", mode: "same-origin", redirect: "error", cache: "no-store",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: element("password").value }), signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error("That password didn't work. Try again.");
    element("login").hidden = true;
    show("request-error", "");
    await refresh();
  } catch (error) { show("request-error", error.message); }
  finally { element("password").value = ""; button.disabled = false; if (!element("login").hidden) element("password").focus(); }
});
element("details").addEventListener("toggle", () => { if (element("details").open) void diagnostics(); });
await refresh();
setInterval(() => { if (!document.hidden && element("login").hidden) void refresh(); }, 2_000);
document.addEventListener("visibilitychange", () => { if (!document.hidden && element("login").hidden) void refresh(); });
