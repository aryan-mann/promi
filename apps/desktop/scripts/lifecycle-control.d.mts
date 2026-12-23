import type { LifecycleSupervisor } from "./lifecycle-supervisor.mjs";

export function createLifecycleControl(supervisor: LifecycleSupervisor, key: string): Promise<{
  origin: string;
  close(): Promise<void>;
}>;
