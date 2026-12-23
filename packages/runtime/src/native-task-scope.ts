import { AsyncLocalStorage } from "node:async_hooks";
import type { HarnessOptions } from "@earendil-works/pi-durable";

type Telemetry = NonNullable<HarnessOptions["telemetry"]>;
type Span = Parameters<Parameters<Telemetry["startSpan"]>[1]>[0];
const taskScope = new AsyncLocalStorage<true>();
const noop: Span = {
  async startSpan(_options, callback) { return callback(noop); },
  addLink() {}, addEvent() {}, setAttributes() {}, setStatus() {},
};

/** Pi wraps the entire native phase in this host callback, including hooks,
 * permission checks, nested tools and independent host-admitted ToolTasks. */
export function nativeTaskTelemetry(parent: Telemetry = noop): Telemetry {
  const propagation = parent.propagation;
  return {
    metrics: parent.metrics,
    propagation: propagation && {
      inject: context => propagation.inject(context),
      extract: carrier => nativeTaskTelemetry(propagation.extract(carrier)),
    },
    startSpan(options, callback) {
      return parent.startSpan(options, span => options.name === "pi.durable.phase"
        ? taskScope.run(true, () => callback(span))
        : callback(span));
    },
  };
}

export function assertOutsideNativeTask(operation: string): void {
  if (taskScope.getStore()) {
    throw new Error(`${operation} cannot wait for chats to become idle from inside a native task. Read the current state or queue the work in the background.`);
  }
}

/** Host-owned dispatch. Returning void keeps the publication promise out of
 * the task, while the host reports the result after it settles. */
export function startBackgroundPublication<T>(
  work: () => Promise<T>,
  completed: (result: T) => void,
  failed: (error: unknown) => void,
): void {
  taskScope.exit(() => {
    void Promise.resolve().then(work).then(completed).catch(failed);
  });
}
