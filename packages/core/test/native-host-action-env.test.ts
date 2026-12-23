import { expect, it } from "vitest";
import { NodeExecutionEnv } from "@promi/runtime/node";
import { context } from "@promi/runtime/native";
import { closedHostActionEnvironment } from "../src/core/system/product-tools/host-action-env.js";

// Environment-only reflection contract, not a substitute for genuine host ingress.
it("does not expose the actual Node backend through prototypes or property descriptors", async () => {
  const node = new NodeExecutionEnv({ cwd: "/private/tmp", shellEnv: {} });
  let revoked = false;
  const closed = closedHostActionEnvironment(node, { assertCurrent() { if (revoked) throw new Error("revoked"); } });
  expect(Object.getPrototypeOf(closed)).toBeNull();
  expect(Object.isFrozen(closed)).toBe(true);
  expect(Object.getOwnPropertyDescriptor(closed, "shellEnv")).toBeUndefined();
  expect(Object.getOwnPropertyDescriptor(closed, "activeChildPids")).toBeUndefined();
  const descriptor = Object.getOwnPropertyDescriptor(closed, "readTextFile")!;
  expect(() => descriptor.value("/unused", context.BACKGROUND_CONTEXT)).toThrow("no ambient I/O capability");
  expect(() => closed.exec("unused", undefined, context.BACKGROUND_CONTEXT)).toThrow("no ambient I/O capability");
  expect(Reflect.set(closed, "cwd", "/")).toBe(false);
  revoked = true;
  expect(() => closed.id).toThrow("revoked");
  expect(() => closed.cwd).toThrow("revoked");
  expect(() => closed.readTextFile("/unused", context.BACKGROUND_CONTEXT)).toThrow("revoked");
  await closed.cleanup(context.BACKGROUND_CONTEXT);
});
