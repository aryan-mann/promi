import type { Extension } from "@earendil-works/pi-durable";
import type { PromiRuntime } from "./runtime";
/** Actual registration lease, never a source reconstructed from model JSON.
 * Runtime install/uninstall revokes it, including A -> B -> same-object A. */
export function captureDelegationSource(runtime: PromiRuntime, extension: Extension) {
  return runtime.captureHostRegistration(extension.name, extension);
}
