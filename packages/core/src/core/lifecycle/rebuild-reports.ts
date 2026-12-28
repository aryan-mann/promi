import { randomUUID } from "node:crypto";
import type { LifecycleJob } from "@promi/protocol";
import { startBackgroundPublication } from "@promi/runtime";
import type { NativePromiService } from "../chats/service.js";
import type { SessionStore } from "../chats/session-store.js";
import { rowIdentity } from "../system/product-tools/state.js";
import type { LifecycleGate } from "./gate.js";
import type { supervisorClient } from "./platform-lifecycle.js";

const failureReason: Record<NonNullable<LifecycleJob["failureKind"]>, string> = {
  dependencies: "Couldn’t install the required packages.",
  build: "Couldn’t build the update.",
  checkout: "Couldn’t read the local source.",
  start: "The new build couldn’t start.",
  profile_in_use: "Another instance is using this profile.",
  slots: "Couldn’t prepare the update slot.",
  supervisor_state: "Couldn’t verify the saved update state.",
};

// A generation change alone proves nothing: the supervisor can fall back or start a later job.
// Keep compiler output, job logs and any private diagnostics out of the notification.
function outcomeFor(jobId: string, job: LifecycleJob | null) {
  if (job?.id !== jobId || job.action !== "rebuild") return {
    title: "Rebuild result unavailable", content: "The original rebuild is no longer in the update history. Check the running version before trying again.",
  };
  switch (job.phase) {
    case "succeeded": return { title: "Rebuild complete", content: "The new build is running. If prompted, choose Save and Load to update this page." };
    case "failed": return { title: "Rebuild failed", content: job.failureKind ? failureReason[job.failureKind] : "Check App & updates before trying again." };
    case "cancelled": return { title: "Rebuild cancelled", content: "The rebuild was cancelled. No retry was requested." };
    default: return undefined;
  }
}

/** A receipt authorizes reporting, never replay. Only read status while a rebuild is outstanding.
 * Failure/cancellation can settle on the old core; success normally settles on its replacement. */
export function createRebuildReports(o: {
  store: SessionStore; lifecycle: LifecycleGate; service: Pick<NativePromiService, "hostNote">;
  supervisor: Pick<ReturnType<typeof supervisorClient>, "supported" | "status">; shutdown: AbortSignal;
}) {
  const { store, lifecycle, service, supervisor, shutdown } = o;
  const pending = () => store.chatChangeReceipts().filter(receipt => receipt.rebuildJobId);
  let timer: NodeJS.Timeout | undefined;
  let checking = false;
  let retry = 1000;
  shutdown.addEventListener("abort", () => clearTimeout(timer), { once: true });

  async function check() {
    const receipts = pending();
    if (!receipts.length) return;
    const status = receipts.some(r => !r.outcome) ? await supervisor.status(shutdown) : undefined;
    let failed = false;
    for (const receipt of receipts) {
      if (shutdown.aborted || !lifecycle.accepting) return;
      const result = receipt.outcome ?? (status?.supported && receipt.rebuildJobId && outcomeFor(receipt.rebuildJobId, status.job));
      if (!result) continue;
      try {
        // Freeze the outcome before the idempotent note + review commit. A lost acknowledgement
        // must neither change that outcome nor start a second review on the next boot.
        if (!receipt.outcome) store.finishChatChange(receipt.id, result.title, result.content);
        await lifecycle.fresh(() => service.hostNote(receipt.chatId, result.title, result.content,
          { id: receipt.id, identity: receipt.rowIdentity, wake: true }), "rebuild notification");
        store.forgetChatChange(receipt.id);
      } catch { failed = true; }
    }
    if (failed) throw new Error("Rebuild notification pending");
  }

  function schedule(delay: number) {
    if (timer || checking || shutdown.aborted || !supervisor.supported || !lifecycle.accepting) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (shutdown.aborted || !lifecycle.accepting) return;
      checking = true;
      startBackgroundPublication(check, () => {
        checking = false;
        retry = 1000;
        if (!shutdown.aborted && pending().length) schedule(1500);
      }, () => {
        checking = false;
        schedule(retry);
        retry = Math.min(30_000, retry * 2);
      });
    }, delay);
    timer.unref();
  }
  return {
    track(chatId: string, jobId: string) {
      const row = store.get(chatId);
      if (!row) throw new Error("The requesting chat is unavailable");
      const receiptId = randomUUID();
      store.beginChatChange(receiptId, chatId, rowIdentity(row), "Rebuild", jobId);
      schedule(1500);
      return receiptId;
    },
    resume() { schedule(0); },
  };
}
