import type { LifecycleGate } from "./gate.js";

// Extension entry points are separately bundled. This typed process-local slot is installed by
// the composition root before any extension loads; it never contains the host authentication key.
declare global { var promiLifecycleGate: LifecycleGate | undefined; }
export function publishLifecycleGate(gate: LifecycleGate): void { globalThis.promiLifecycleGate = gate; }
export function lifecycleGate(): LifecycleGate | undefined { return globalThis.promiLifecycleGate; }
