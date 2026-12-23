import {
  lifecycleCancelRequestSchema,
  lifecycleConfirmRequestSchema,
  lifecycleInterruptRequestSchema,
  lifecyclePrepareRequestSchema,
  lifecyclePrepareResultSchema,
  supervisorStatusSchema,
  type LifecycleCancelRequest,
  type LifecycleConfirmRequest,
  type LifecycleInterruptRequest,
  type LifecyclePrepareRequest,
  type SupervisorStatus,
} from "@promi/protocol";
import { checkPasswordResponse } from "./authentication.js";

// The browser host owns these routes, not the replaceable core connection.
async function lifecycleRequest(path: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
  const timeout = AbortSignal.timeout(15_000);
  const response = await fetch(`/__supervisor/api${path}`, {
    method: body === undefined ? "GET" : "POST",
    credentials: "same-origin",
    mode: "same-origin",
    redirect: "error",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  await checkPasswordResponse(response);
  if (!response.ok) {
    throw new Error(`Lifecycle request failed (${response.status}). Check status before trying again.`);
  }
  return response;
}

export async function fetchLifecycleStatus(signal?: AbortSignal): Promise<SupervisorStatus> {
  return supervisorStatusSchema.parse(await (await lifecycleRequest("/status?details=1", undefined, signal)).json());
}

export async function prepareLifecycle(request: LifecyclePrepareRequest) {
  const input = lifecyclePrepareRequestSchema.parse(request);
  const result = lifecyclePrepareResultSchema.parse(
    await (await lifecycleRequest("/prepare", input)).json(),
  );
  if (result.action !== input.action || result.expectedGeneration !== input.expectedGeneration || result.interruptAfterGrace !== input.interruptAfterGrace) {
    throw new Error("The prepared action changed. Check status and try again.");
  }
  return result;
}

export async function confirmLifecycle(request: LifecycleConfirmRequest) {
  return supervisorStatusSchema.parse(await (await lifecycleRequest(
    "/confirm", lifecycleConfirmRequestSchema.parse(request),
  )).json());
}

export async function cancelLifecycle(request: LifecycleCancelRequest) {
  return supervisorStatusSchema.parse(await (await lifecycleRequest(
    "/cancel", lifecycleCancelRequestSchema.parse(request),
  )).json());
}

export async function interruptLifecycle(request: LifecycleInterruptRequest) {
  return supervisorStatusSchema.parse(await (await lifecycleRequest(
    "/interrupt", lifecycleInterruptRequestSchema.parse(request),
  )).json());
}
