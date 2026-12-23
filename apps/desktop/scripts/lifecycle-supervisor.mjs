import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, lstatSync, readFileSync, writeFileSync, renameSync, openSync, fsyncSync, closeSync, unlinkSync, rmdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { DependencyChangeError, DependencyInstallError, CheckoutError, SlotStateError, openSlots } from "./lifecycle-slots.mjs";
import { claimSupervisor, assertProfileIdle, inspectProfileOwner, ProfileBusyError, launchCore } from "./lifecycle-process.mjs";
import { lifecycleLog } from "./lifecycle-diagnostics.mjs";
import { createLifecycleControl } from "./lifecycle-control.mjs";

import { statusSchema, supervisorStatusSchema, supervisorDiagnosticsSchema, supervisorExitSchema, supervisorHostFailureSchema, prepareSchema, confirmSchema, cancelSchema, interruptSchema, recoverySchema, requiresManualRecovery } from "./lifecycle-wire.mjs";

const ACTIONS = new Set(["restart", "rebuild", "rollback"]);
const TERMINAL = new Set(["succeeded", "failed", "cancelled"]);
const DRAIN_GRACE_MS = 60_000;
const FORCED_STOP_GRACE_MS = 15_000;
export const canCancelLifecycle = (phase) => phase === "installing" || phase === "building" || phase === "draining";
export const compatibleRollback = (current, standby) => Boolean(current && standby && typeof current.compatibilityFingerprint === "string" && current.compatibilityFingerprint.length > 0 && current.compatibilityFingerprint === standby.compatibilityFingerprint);
export const generationMatches = (expected, actual) => typeof expected === "string" && expected.length > 0 && expected === actual;
const lifecycleGenerationMatches = (expected, actual) => expected === null && actual === null || generationMatches(expected, actual);

/** Consume a confirmation only after the host successfully acknowledges its job. */
export class LifecycleConfirmations {
  constructor({ now = Date.now, nonce = () => randomBytes(32).toString("base64url") } = {}) {
    this.now = now;
    this.nonce = nonce;
    this.prepared = null;
    this.receipts = new Map();
  }
  prepare(action, expectedGeneration, generation, interruptAfterGrace) {
    if (!ACTIONS.has(action) || !lifecycleGenerationMatches(expectedGeneration, generation) || generation === null && action !== "rebuild") throw new Error("Stale generation or invalid action; refresh before preparing again");
    const prepared = { action, expectedGeneration, ...(interruptAfterGrace ? { interruptAfterGrace } : {}), confirmation: this.nonce(), expiresAt: new Date(this.now() + 60_000).toISOString() };
    this.prepared = prepared;
    const { expiresAt, ...result } = prepared;
    return result;
  }
  confirm(input, generation, busy, makeJob) {
    const { confirmation, requestId } = confirmSchema.parse(input);
    const prior = this.receipts.get(requestId);
    if (prior) {
      if (prior.confirmation !== confirmation) throw new Error("Request identity was reused with different input");
      return { job: prior.job, duplicate: true };
    }
    const prepared = this.prepared;
    if (!prepared || prepared.confirmation !== confirmation || this.now() >= Date.parse(prepared.expiresAt) || !lifecycleGenerationMatches(prepared.expectedGeneration, generation)) throw new Error("Confirmation expired or generation changed; prepare again");
    if (busy) throw new Error("Another lifecycle operation is still active");
    const job = makeJob(prepared.action, prepared.interruptAfterGrace);
    this.prepared = null;
    this.receipts.set(requestId, { confirmation, job });
    if (this.receipts.size > 64) this.receipts.delete(this.receipts.keys().next().value);
    return { job, duplicate: false };
  }
}

function privateDirectory(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077)) throw new Error("Lifecycle directory must be a private real directory");
}
function persist(path, value) {
  const temporary = `${path}.tmp`;
  // Directory is launcher-private; refuse symlinks instead of following them.
  for (const file of [path, temporary]) {
    try { if (!lstatSync(file).isFile() || lstatSync(file).isSymbolicLink()) throw new Error("Invalid lifecycle status file"); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  writeFileSync(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  const fd = openSync(temporary, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temporary, path);
  const directory = openSync(dirname(path), "r");
  try { fsyncSync(directory); } finally { closeSync(directory); }
}

/** No database copies or restores. A live/unverifiable profile lock always blocks a new child. */
export async function createLifecycleSupervisor({ root, profileRoot, repositoryRoot, onState = () => {}, openApplicationSlots = openSlots, spawnApplication = launchCore, drainGraceMs = DRAIN_GRACE_MS }) {
  privateDirectory(root);
  const ownership = claimSupervisor(join(root, "owner.lock"));
  let slots;
  const statusFile = join(root, "status.json");
  const recoveryFile = join(root, "recovery-required.json");
  const repairFence = join(root, "recovery-repair");
  let current = null;
  let standby = null;
  let child;
  let serving = false;
  let control;
  const key = randomBytes(32).toString("base64url");
  let job = null;
  let operation;
  let aborter;
  let interruptRequested = false;
  let drainDeadline;
  // undefined: the running core's capability probe failed and is retried before relying on it.
  let boundedDrainAvailable;
  let capabilityProbe;
  let shutdown;
  let fatal = false;
  let recoveryNote;
  let statusWritable = true;
  let slotsError;
  let jobLog = lifecycleLog(key);
  const confirmations = new LifecycleConfirmations();
  const timestamp = () => new Date().toISOString();
  const readDiagnostic = (file, schema) => {
    try {
      const path = join(root, file);
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) return null;
      return schema.parse(JSON.parse(readFileSync(path, "utf8")));
    } catch { return null; }
  };
  let lastExit = readDiagnostic("last-application-exit.json", supervisorExitSchema);
  const recordCrash = (error, origin) => {
    // Observe fatal exceptions without suppressing them or persisting arbitrary diagnostics.
    const code = typeof error?.code === "string" && /^[A-Z0-9_]{1,64}$/.test(error.code) ? error.code : null;
    try { persist(join(root, "last-host-failure.json"), { at: timestamp(), pid: process.pid, phase: job?.phase ?? null, origin, code }); }
    catch { /* A failed disk must not change Node's fatal-exception behavior. */ }
  };
  const snapshot = (detailed = true, selectedJob = job) => {
    let visible = selectedJob && structuredClone(selectedJob);
    if (visible && !detailed) {
      const { summary: _summary, logTail: _tail, failureKind: _kind, fallbackGeneration: _fallback, ...legacy } = visible;
      visible = legacy;
    }
    return statusSchema.parse({ supported: true, generation: current?.id ?? null,
      rollbackAvailable: !fatal && !slotsError && compatibleRollback(current, standby), job: visible });
  };
  const blockedProfile = () => child ? null : inspectProfileOwner(profileRoot);
  const profileAvailable = () => {
    if (child) return true;
    try { assertProfileIdle(profileRoot); return true; } catch { return false; }
  };
  const needsExplicitRecovery = () => fatal || !!slotsError || !statusWritable;
  const availableActions = () => {
    if (operation || shutdown) return [];
    if (needsExplicitRecovery() || !profileAvailable()) return ["rebuild"];
    return [ ...(current ? ["restart"] : []), "rebuild", ...(compatibleRollback(current, standby) ? ["rollback"] : []) ];
  };
  const inspect = ({ detailed = true } = {}) => {
    if (boundedDrainAvailable === undefined && serving) void probeGracefulInterrupt();
    const runningPreviousVersion = Boolean(serving && current && job?.fallbackGeneration === current.id);
    return supervisorStatusSchema.parse({ ...snapshot(detailed),
      applicationState: serving && child?.connection ? "running" : operation ? "starting" : "stopped",
      availableActions: availableActions(), recoveryRequired: fatal,
      ...(detailed ? { profileOwner: blockedProfile(), slotsError, runningPreviousVersion, ...(boundedDrainAvailable ? { boundedDrainAvailable: true } : {}), ...(job?.phase === "draining" && drainDeadline ? { drainDeadline } : {}) } : {}),
      ...(detailed && runningPreviousVersion ? { fallbackNotice: job.failureKind === "start"
        ? "Running the previous version. The new version could not start."
        : "Running the previous version. Your changes didn’t build." } : {}),
    });
  };
  const requireRecovery = () => {
    fatal = true;
    persist(recoveryFile, { recoveryRequired: true });
  };
  const syncRoot = () => {
    const directory = openSync(root, "r");
    try { fsyncSync(directory); } finally { closeSync(directory); }
  };
  const pendingRepair = () => {
    try { return lstatSync(repairFence); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  };
  const clearRecovery = () => {
    const repair = pendingRepair();
    if (repair?.isDirectory()) {
      try { rmdirSync(repairFence); }
      catch (error) { if (error.code !== "ENOTEMPTY") throw error; setAside(repairFence); }
    } else if (repair) setAside(repairFence);
    try { unlinkSync(recoveryFile); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    syncRoot();
    fatal = false;
  };
  const save = () => {
    if (!statusWritable) throw new Error("Saved supervisor state requires manual inspection");
    const state = snapshot();
    try {
      persist(statusFile, state);
      onState({ ...snapshot(false), supervisorPid: process.pid, applicationPid: child?.pid ?? null });
    }
    catch (error) {
      statusWritable = false;
      try { requireRecovery(); } catch { /* In-memory fence still applies. */ }
      throw error;
    }
  };
  const log = (message) => {
    if (!job) return;
    const safe = jobLog.sanitize(message);
    jobLog.push(safe);
    job.logs.push(safe);
    job.logs = job.logs.slice(-60);
    job.updatedAt = timestamp();
    save();
  };
  const phase = (next) => {
    // Write ahead of any candidate spawn; only proven success clears this private fence.
    if (next === "starting" || next === "publishing") requireRecovery();
    // Stopping closes client connections; they must not reconnect to the core being stopped.
    if (next === "stopping") serving = false;
    job.phase = next; job.updatedAt = timestamp(); save();
  };
  function describeFailure(error, stage) {
    const detail = jobLog.sanitize(error?.message ?? error);
    if (error instanceof ProfileBusyError) return ["profile_in_use", detail];
    if (error instanceof SlotStateError) return ["slots", slotsError ?? "The saved build could not be read or prepared. Build again to recover."];
    if (error instanceof DependencyInstallError) return ["dependencies", "Dependencies could not be installed from the lockfile."];
    if (error instanceof DependencyChangeError || error instanceof CheckoutError) return ["checkout", `Local source could not be captured. ${detail}`.trim()];
    if (stage === "build") return ["build", `Local changes did not build.${jobLog.firstCompilerLine() ? ` ${jobLog.firstCompilerLine()}` : ""}`];
    if (stage === "activation") return ["start", serving
      ? "Promi is still running, but startup could not be confirmed. Build again to finish recovery."
      : "Promi stopped during startup. Build again from local source."];
    if (stage === "storage") return ["supervisor_state", "Saved supervisor state could not be read or written. Try building again."];
    return ["start", "Promi could not start or stay running. Try again from the recovery page."];
  }
  function fail(error, stage, fallback = false) {
    if (!job) job = makeJob("restart");
    jobLog.finish();
    const [kind, summary] = describeFailure(error, stage);
    jobLog.push(error?.message ?? error);
    if (error?.cause instanceof Error) jobLog.push(error.cause.message);
    job.failureKind = kind;
    job.summary = summary.slice(0, 1500);
    job.error = job.summary;
    job.logTail = jobLog.tail();
    if (fallback && current) job.fallbackGeneration = current.id;
    job.phase = "failed"; job.updatedAt = timestamp();
    try { save(); }
    catch { /* The recovery page can still report this job if its status cannot be saved. */ }
  }
  const retainAfterActivationFailure = error => {
    fatal = true;
    serving = Boolean(child?.connection);
    try { requireRecovery(); } catch { /* Preserve the in-memory fence. */ }
    fail(error, "activation");
  };
  function makeJob(action) {
    const now = timestamp();
    return { id: randomUUID(), action, phase: action === "rebuild" ? "installing" : "draining", createdAt: now, updatedAt: now, logs: [] };
  }
  function setJob(action) {
    job = makeJob(action);
    jobLog = lifecycleLog(key);
  }
  function readPrivate(path, schema, maxSize) {
    try {
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxSize) throw new Error("Invalid private lifecycle file");
      return schema.parse(JSON.parse(readFileSync(path, "utf8")));
    } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  function setAside(path) {
    try { renameSync(path, `${path}.recovery-${randomUUID()}`); }
    catch (error) { if (error.code === "ENOENT") return; throw error; }
    const directory = openSync(dirname(path), "r");
    try { fsyncSync(directory); } finally { closeSync(directory); }
  }
  function repairStatus() {
    // Keep an independent durable fence while replacing malformed metadata.
    // An interruption between quarantine and writing the usual marker remains fenced.
    try { mkdirSync(repairFence, { mode: 0o700 }); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
    syncRoot();
    for (const [file, schema, limit] of [[statusFile, statusSchema, 262144], [recoveryFile, recoverySchema, 4096]]) {
      try { readPrivate(file, schema, limit); }
      catch { setAside(file); }
      // The failed atomic write may have left an untrusted fixed staging name.
      setAside(`${file}.tmp`);
    }
    statusWritable = true;
    // Preserve the fence under a valid marker before selecting build artifacts.
    requireRecovery();
    save();
  }
  try {
    const previous = readPrivate(statusFile, statusSchema, 262144);
    const marker = readPrivate(recoveryFile, recoverySchema, 4096);
    if (requiresManualRecovery(previous, marker) || pendingRepair()) {
      requireRecovery();
      const prior = previous?.job;
      setJob(prior?.action ?? "rebuild");
      jobLog = lifecycleLog(key, prior?.logTail ?? prior?.logs);
      if (prior?.error) jobLog.push(prior.error);
      fail("Previous startup may have changed the profile. Build and start from local source to retry.", "storage");
      job.summary = "Previous startup may have changed the profile. Build and start from local source to retry.";
      job.error = job.summary;
      if (prior?.summary || prior?.error) job.error += ` ${jobLog.sanitize(prior.summary ?? prior.error)}`;
    } else if (previous?.job && !TERMINAL.has(previous.job.phase)) {
      setJob(previous.job.action);
      job.id = previous.job.id;
      recoveryNote = `Recovered interrupted maintenance ${job.id} as failed. No request was replayed.`;
      log(recoveryNote);
      fail(recoveryNote, "storage");
    }
    save();
  } catch {
    fatal = true;
    statusWritable = false;
    setJob("rebuild");
    fail("Saved supervisor state could not be read.", "storage");
    try { requireRecovery(); } catch { /* Preserve inspectability when storage is unavailable. */ }
  }

  async function loadSlots(repair) {
    if (slots && !slotsError) return;
    if (slots) { await slots.close(); slots = undefined; }
    const path = join(root, "slots");
    async function read(repairStandby) {
      const expectedCurrent = child && current ? { id: current.id, slot: current.slot } : undefined;
      const manager = await openApplicationSlots(path, repositoryRoot, { repairStandby, expectedCurrent });
      try {
        const active = await manager.current(), backup = await manager.standby();
        if (child && active?.id !== current?.id) throw new Error("The saved build no longer refers to the running application");
        slots = manager;
        current = active;
        standby = backup;
        slotsError = undefined;
      } catch (error) { await manager.close(); throw error; }
    }
    try { await read(repair); }
    catch (error) {
      slotsError = "Saved build metadata is unreadable. A confirmed rebuild can set it aside.";
      if (!repair || child) throw new SlotStateError(slotsError, error);
      try {
        setAside(path);
        current = standby = null;
        await read(false);
        log("Set aside unreadable build files. Saved chats and settings are preserved.");
      } catch (failure) { throw new SlotStateError(slotsError, failure); }
    }
  }

  async function buildCandidate(signal) {
    return slots.buildCandidate({ signal, onPhase(next) {
      phase(next);
      log(next === "installing" ? "Installing locked dependencies in the inactive build."
        : "Compiling local changes with the candidate’s installed dependencies.");
    }, onLog(message, stream) { jobLog.write(message, stream); } });
  }

  async function checkCandidate(descriptor, signal) {
    // Test the real compiled core before closing production admission. The check
    // uses an empty isolated profile, not a copy or restoration of production data.
    // Canonical path: macOS tmpdir sits behind the /var -> /private/var symlink, which the
    // native profile path check (rightly) refuses.
    const scratch = await realpath(await mkdtemp(join(tmpdir(), "promi-candidate-check-")));
    const probe = spawnApplication(descriptor.coreEntry, resolve(dirname(descriptor.coreEntry), "../../.."), {
      key, lifecycleUrl: control.origin, profileRoot: scratch, isolatedProfile: true,
      onLog: chunk => jobLog.write(chunk, "probe"), onCredential: value => jobLog.secret(value),
      cacheDirectory: resolve(dirname(descriptor.coreEntry), "../../../..", "loader-cache"),
    });
    const cancel = () => { void probe.stop(); };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      if (signal.aborted) cancel();
      await probe.ready;
      await probe.health();
      const state = await probe.drain();
      if (!state.paused) throw new Error("Candidate did not start with admission paused");
      signal.throwIfAborted();
    } finally {
      signal.removeEventListener("abort", cancel);
      await probe.stop();
      assertProfileIdle(scratch);
      await rm(scratch, { recursive: true, force: true });
    }
  }

  async function start(descriptor) {
    if (child) throw new Error("Previous application has not exited");
    assertProfileIdle(profileRoot);
    const launched = spawnApplication(descriptor.coreEntry, resolve(dirname(descriptor.coreEntry), "../../.."), {
      key, lifecycleUrl: control.origin, profileRoot,
      cacheDirectory: resolve(dirname(descriptor.coreEntry), "../../../..", "loader-cache"),
      onLog: chunk => jobLog.write(chunk, "core"), onCredential: value => jobLog.secret(value),
      onExit: (exit) => {
        if (child !== launched) return;
        lastExit = supervisorExitSchema.parse({ ...exit, pid: launched.pid ?? null, at: timestamp() });
        try { persist(join(root, "last-application-exit.json"), lastExit); }
        catch { process.stderr.write("[lifecycle] Application exit diagnostics could not be persisted.\n"); }
        child = undefined;
        serving = false;
        if (!shutdown && !operation) {
          const lastLog = jobLog;
          setJob("restart");
          jobLog = lastLog;
          jobLog.push(`Application exited (${exit.code ?? exit.signal ?? "unknown cause"}).`);
          fail("Application exited after startup.", "start");
        }
      },
    });
    child = launched;
    save();
    // A failed readiness check does NOT clear child. stop() must observe exit first.
    await launched.ready;
    await launched.health();
    boundedDrainAvailable = undefined;
    await probeGracefulInterrupt();
    if (child !== launched || !launched.connection) throw new Error("Application exited during readiness checks");
  }
  /** Read-only capability check. A failed probe stays unknown instead of disabling interruption for the core's lifetime. */
  function probeGracefulInterrupt() {
    if (boundedDrainAvailable !== undefined) return Promise.resolve(boundedDrainAvailable);
    const probing = child;
    if (!probing) return Promise.resolve(false);
    if (capabilityProbe?.child !== probing) {
      const pending = probing.drain(undefined, { inspect: true }).then(
        (state) => { if (child === probing) boundedDrainAvailable = state?.gracefulInterrupt === true; },
        () => {},
      ).finally(() => { if (capabilityProbe?.pending === pending) capabilityProbe = undefined; });
      capabilityProbe = { child: probing, pending };
    }
    return capabilityProbe.pending.then(() => child === probing && boundedDrainAvailable === true);
  }
  async function stop(force = false, { closing = false } = {}) {
    const stopping = child;
    if (!stopping) return;
    serving = false;
    const report = () => {
      phase("stopping");
      log(force ? `Waiting up to ${FORCED_STOP_GRACE_MS / 1000} seconds for Promi to stop before ending it.`
        : "Waiting for application exit. A hung shutdown is not force-killed.");
    };
    // A replacement requires the write-ahead status. A deliberate host close
    // must still reap its owned child if reporting fails; retain the recovery fence.
    if (!closing) report();
    else if (statusWritable) { try { report(); } catch { /* save fences a failed write */ } }
    await stopping.stop(force ? { forceAfterMs: FORCED_STOP_GRACE_MS } : undefined);
    if (child === stopping) child = undefined;
    assertProfileIdle(profileRoot);
  }
  async function drain(signal, bounded) {
    phase("draining");
    if (!child) throw new Error("Application exited before it could drain.");
    let blockerSignature;
    const reportBlockers = (activity) => {
      if (activity.active === 0) return;
      const blockers = activity.blockers ?? [];
      const signature = blockers.length > 0
        ? blockers.map((blocker) => `${blocker.label}:${blocker.active}`).join("|")
        : `active:${activity.active}`;
      if (signature === blockerSignature) return;
      blockerSignature = signature;
      if (blockers.length === 0) {
        log(`Waiting for ${activity.active} active ${activity.active === 1 ? "operation" : "operations"} to finish.`);
        return;
      }
      const details = blockers.map((blocker) => {
        const ageMinutes = Math.max(1, Math.ceil(blocker.oldestMs / 60_000));
        return `${blocker.active} ${blocker.label} (${ageMinutes}m)`;
      }).join(", ");
      log(`Waiting for active work to finish: ${details}.`);
    };
    if (bounded && !(await probeGracefulInterrupt())) throw new Error("This running build cannot safely interrupt work on a deadline. Update it first without automatic interruption.");
    const deadline = bounded ? performance.now() + drainGraceMs : Infinity;
    drainDeadline = bounded ? Date.now() + drainGraceMs : undefined;
    let activity = await child.drain(true, bounded ? { notice: true } : undefined);
    reportBlockers(activity);
    while (activity.active !== 0 && !interruptRequested) {
      signal.throwIfAborted();
      if (performance.now() >= deadline) break;
      await delay(Math.min(1000, deadline - performance.now()), undefined, { signal });
      if (performance.now() >= deadline) break;
      activity = await child.drain();
      if (!activity.paused) throw new Error("Application lost its drain pause");
      reportBlockers(activity);
    }
    signal.throwIfAborted();
    // Admission stays paused, so nothing new starts; shutdown aborts what is still running.
    // An unbounded "Stop work now" also marks interrupted runs when the core supports it;
    // only a core that cannot is stopped without that record.
    if (activity.active !== 0 && (bounded || await probeGracefulInterrupt())) {
      // Stop only after the existing core has durably marked interrupted runs.
      // Failure is not authorization to kill a core whose work might replay.
      phase("stopping"); // Cancellation is no longer offered once interrupting can take effect.
      await child.drain(true, { interrupt: job.id });
      signal.throwIfAborted();
      log(interruptRequested ? "Stopping active work now, as requested." : "The one-minute wait ended. Stopping remaining work.");
      interruptRequested = true;
    } else if (activity.active !== 0) log("Stopping active work now, as requested.");
  }
  async function activate(target, { publish = false, finish = () => phase("succeeded"), setStage }) {
    setStage("start");
    phase("starting");
    await start(target);
    if (publish) {
      phase("publishing");
      setStage("publishing");
      await slots.publish(target);
    }
    current = target;
    standby = await slots.standby();
    if (!child?.connection) throw new Error("Application exited before publication completed");
    setStage("activating");
    await child.drain(false);
    finish();
    clearRecovery();
    save();
    serving = true;
  }

  async function execute(action, signal, { repair = false, initial = false, bounded = false } = {}) {
    const priorFence = fatal;
    let old, target;
    let stage = "storage";
    let stopped = false;
    let drainRequested = false;
    const setStage = next => { stage = next; };
    try {
      // Retry may be confirmed while someone else holds the profile. Recheck
      // before touching any saved build or recovery metadata.
      if (!child) assertProfileIdle(profileRoot);
      if (repair && !statusWritable) repairStatus();
      try { await loadSlots(repair); }
      catch (error) {
        if (!repair || !child || !(error instanceof SlotStateError)) throw error;
        // Repair a valid current pointer in place when possible. Set aside the
        // entire tree only after the owned child has stopped using its files.
        drainRequested = true;
        await drain(signal, bounded);
        phase("stopping");
        await stop(interruptRequested);
        await loadSlots(true);
      }
      old = current;
      if (initial && action !== "rebuild") action = old ? "restart" : "rebuild";
      job.action = action;
      signal.throwIfAborted();
      if (action === "restart") target = await slots.current();
      else if (action === "rebuild") {
        stage = "build";
        phase("installing");
        standby = null;
        log("Building from local source. Saved chats and settings are preserved.");
        target = await buildCandidate(signal);
        log("Checking the compiled candidate with an isolated empty profile.");
        try { await checkCandidate(target, signal); }
        catch (error) { stage = "start"; throw error; }
      } else {
        await slots.current();
        target = await slots.standby();
        if (!compatibleRollback(current, target)) throw new Error("Rollback compatibility is not proven");
      }
      signal.throwIfAborted();
      if (!target) throw new Error("No build is available");
      if (child) { drainRequested = true; await drain(signal, bounded); }
      else assertProfileIdle(profileRoot);
      signal.throwIfAborted();
      phase("stopping");
      stopped = true;
      await stop(interruptRequested);
      await activate(target, { publish: target.id !== old?.id, setStage });
    } catch (error) {
      if (error instanceof SlotStateError) slotsError ??= "Saved build metadata is unreadable. A confirmed rebuild can set it aside.";
      if (stage === "activating") { retainAfterActivationFailure(error); return; }
      if (!statusWritable) stage = "storage";
      if (!stopped && drainRequested && child) {
        try { await child.drain(false); serving = Boolean(child?.connection); }
        catch (pauseError) {
          if (child && !shutdown) { retainAfterActivationFailure(pauseError); return; }
        }
      }
      if (!stopped && action === "rebuild" && slots && target && stage !== "storage") {
        try { await slots.discardCandidate(); standby = await slots.standby(); }
        catch (cleanup) { slotsError ??= "The failed build could not be cleared. Build again to recover."; jobLog.push(cleanup.message); }
      }
      if (stopped && child) await stop();
      if (signal.aborted && !stopped && (shutdown || child || !old || priorFence)) { phase("cancelled"); return; }
      const failedBuild = !stopped && action === "rebuild" && !["storage", "publishing"].includes(stage) && !(error instanceof ProfileBusyError);
      // Failed build/probe has not touched the production profile. Once a
      // replacement has opened it, only the existing compatibility proof can
      // authorize fallback. Never downgrade across a pre-existing fence.
      const compatibleStartFailure = stopped && stage === "start" && old && target && compatibleRollback(old, target);
      if (!child && old && !priorFence && !slotsError && !shutdown && (failedBuild || compatibleStartFailure)) {
        const failedStage = stage;
        try {
          await activate(old, { setStage, finish: () => {
            if (signal.aborted) phase("cancelled");
            else fail(error, failedStage, true);
          } });
          return;
        } catch (fallbackError) {
          if (stage === "activating") { retainAfterActivationFailure(fallbackError); return; }
          if (child) await stop();
          jobLog.push(fallbackError.message);
          fail(fallbackError, "start");
          return;
        }
      }
      if (signal.aborted && !stopped) { phase("cancelled"); return; }
      fail(error, stage, failedBuild && serving && !!child);
    }
  }
  const run = (work) => {
    operation = Promise.resolve().then(work).catch(error => {
      fatal = true;
      try { requireRecovery(); } catch { /* Preserve fail-closed in memory. */ }
      fail(error, "storage");
    }).finally(() => { operation = undefined; });
    return operation;
  };
  const privateConfirmations = new LifecycleConfirmations();
  const supervisor = {
    status: () => snapshot(false),
    inspect,
    diagnostics: () => {
      const profileOwner = inspectProfileOwner(profileRoot);
      return supervisorDiagnosticsSchema.parse({ supervisorPid: process.pid, applicationPid: child?.pid ?? null,
        profileAvailable: !profileOwner, profileOwner, lastExit, lastHostFailure: readDiagnostic("last-host-failure.json", supervisorHostFailureSchema),
      });
    },
    connection: () => serving ? child?.connection : undefined,
    active: () => current,
    retained: () => [current, standby].filter(Boolean),
    async initialize({ rebuild = false } = {}) {
      if (operation || shutdown || child) throw new Error("Lifecycle is busy");
      if (!rebuild && needsExplicitRecovery()) return;
      setJob(rebuild ? "rebuild" : "restart");
      if (recoveryNote) job.logs.push(recoveryNote);
      aborter = new AbortController();
      await run(() => execute(job.action, aborter.signal, { repair: rebuild, initial: true }));
    },
    prepare(input, { privateControl = false } = {}) {
      const { action, expectedGeneration, interruptAfterGrace } = prepareSchema.parse(input);
      if (interruptAfterGrace && !boundedDrainAvailable) throw new Error("The running build does not support bounded interruption");
      if (!availableActions().includes(action) || privateControl && (needsExplicitRecovery() || !profileAvailable())) throw new Error("Application lifecycle is unavailable or busy");
      return (privateControl ? privateConfirmations : confirmations).prepare(action, expectedGeneration, current?.id ?? null, interruptAfterGrace);
    },
    confirm(input, { privateControl = false } = {}) {
      const repair = !privateControl;
      let bounded = false;
      const result = (privateControl ? privateConfirmations : confirmations).confirm(input, current?.id ?? null, Boolean(operation || shutdown), (action, interruptAfterGrace) => {
        bounded = interruptAfterGrace === true;
        if (!availableActions().includes(action) || privateControl && (needsExplicitRecovery() || !profileAvailable())) throw new Error("Application lifecycle state changed");
        setJob(action);
        if (statusWritable && profileAvailable()) {
          try { save(); }
          catch (error) { if (!repair || action !== "rebuild") throw error; }
        }
        return job;
      });
      if (!result.duplicate) {
        aborter = new AbortController();
        interruptRequested = false;
        drainDeadline = undefined;
        run(() => execute(job.action, aborter.signal, { repair: repair && job.action === "rebuild", bounded }));
      }
      return snapshot(!privateControl, result.job);
    },
    cancel(input) {
      const { jobId } = cancelSchema.parse(input);
      if (job?.id !== jobId || !operation || !canCancelLifecycle(job.phase)) throw new Error("Only installation, building or draining can be cancelled; interruption is unsupported");
      aborter.abort();
      phase("cancelling");
      return snapshot();
    },
    interrupt(input) {
      const { jobId } = interruptSchema.parse(input);
      if (job?.id !== jobId || !operation || job.phase !== "draining") throw new Error("Active work can only be stopped while a replacement is waiting for it");
      interruptRequested = true;
      return snapshot();
    },
    close() { return shutdown ??= Promise.resolve().then(async () => {
      try {
        await control.close();
        if (operation && canCancelLifecycle(job?.phase)) aborter.abort();
        await operation;
        const completedJob = job && TERMINAL.has(job.phase) ? structuredClone(job) : null;
        if (child) await stop(false, { closing: true });
        // A deliberate host shutdown is not an interrupted maintenance request.
        if (completedJob && statusWritable) {
          job = completedJob;
          try { save(); } catch { /* Shutdown still releases ownership; the recovery fence remains. */ }
        }
      } finally {
        try { await slots?.close(); }
        finally {
          process.off("uncaughtExceptionMonitor", recordCrash);
          ownership.release();
        }
      }
    }); },
  };
  try { control = await createLifecycleControl(supervisor, key); }
  catch (error) { ownership.release(); throw error; }
  process.on("uncaughtExceptionMonitor", recordCrash);
  return supervisor;
}
