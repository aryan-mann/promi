import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createHash } from "node:crypto";
import {
  defineDocFamily,
  type Conversation,
  type Harness,
  type SubmissionDraft,
  type Tx,
} from "@earendil-works/pi-durable";

/** Payload identity is stored with native admission, never in a second queue. */
function receipts(kind: string) {
  return defineDocFamily<{ fingerprint?: string }, null>({
    family: true, kind, version: 1, scope: "conversation",
    history: "latest", fork: "initial", initial: () => ({}), checkpointWhen: () => true,
  });
}
// Preserve both v1 addresses: changing a document name loses the old intent binding.
const Receipts = { runtime: receipts("promi.admission"), product: receipts("promi.product-admission") };

/** Canonical JSON makes retries independent of object member order and rejects non-JSON values. */
export function canonical(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype) {
    return "{" + Object.keys(value).sort().map((key) =>
      JSON.stringify(key) + ":" + canonical(Reflect.get(value, key))).join(",") + "}";
  }
  throw new Error("Admission must contain only JSON values");
}

type Admission = {
  kind: keyof typeof Receipts;
  authorize(tx: Tx): Promise<void>;
  /** Document effects in the same commit, never external work. */
  onFirstAdmission?(tx: Tx): Promise<void>;
  beforeCommit?(): void;
};

/** Pi owns submission identity. The host binds it to the exact payload, including on retries. */
export async function admit(engine: Harness, conversation: Conversation, draft: SubmissionDraft & { requestId: string },
  policy: Admission) {
  const encoded = canonical(draft);
  const detached: SubmissionDraft & { requestId: string } = JSON.parse(encoded);
  const { requestId } = detached;
  if (!requestId.trim() || requestId.length > 200 || (policy.kind === "runtime" && requestId.startsWith("promi:"))) {
    throw new Error("Invalid or reserved request identity");
  }
  const fingerprint = createHash("sha256").update(encoded).digest("hex");
  const { id, admitted } = await conversation.commit(async tx => {
    await policy.authorize(tx);
    const receipt = await tx.doc(Receipts[policy.kind], conversation.id, requestId, null);
    const result = await submitOnce(tx, conversation, detached, receipt, fingerprint);
    if (result.admitted) await policy.onFirstAdmission?.(tx);
    else policy.beforeCommit?.(); // Read-only transactions skip the writer hook.
    return result;
  }, context, policy.beforeCommit ? { beforeCommit: policy.beforeCommit } : undefined);
  const submission = await engine.submission(id, context);
  if (!submission) throw new Error("Committed admission is missing");
  engine.resume();
  return { submission, admitted };
}

/** For owners with an existing Pi transaction and a domain-specific v1 intent
 * (e.g. a notification receipt excludes its delivery timestamp). */
export async function submitOnce(tx: Tx, conversation: Conversation, draft: SubmissionDraft & { requestId: string },
  receipt: { fingerprint?: string }, fingerprint: string) {
  if (receipt.fingerprint !== undefined && receipt.fingerprint !== fingerprint) {
    throw new Error("Request identity already belongs to another intent");
  }
  const prior = await tx.submissionByRequest(conversation.id, draft.requestId);
  if ((prior !== undefined) !== (receipt.fingerprint !== undefined)) {
    throw new Error("Submission and intent receipt disagree; refusing to replay");
  }
  if (prior) return { id: prior.id, admitted: false };
  const id = await conversation.submit(tx, draft);
  receipt.fingerprint = fingerprint;
  return { id, admitted: true };
}
