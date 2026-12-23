import type { Link } from "@earendil-works/chord";
import { createWebSocketTransportFactory } from "@promi/client";
import type { CoreConnection } from "@promi/protocol";

// Derive from the supported Link contract; do not import a private frame module.
type WireFrame = Parameters<Parameters<Link["receive"]>[0]>[0];
type CallFrame = Extract<WireFrame, { t: "call" }>;

/** Observe the production authenticated JSON transport; never replace its parser or state reducer. */
export function instrumentChatTransport(connection: CoreConnection) {
  const frames: WireFrame[] = [];
  const bytes: number[] = [];
  const calls = new Map<string, CallFrame>();
  let rewrite: { member: string; apply: (frame: CallFrame) => CallFrame } | undefined;
  const open = createWebSocketTransportFactory(connection, WebSocket, (profile) => bytes.push(profile.bytes));
  return {
    frames,
    bytes,
    lastCall(member: string): CallFrame {
      const frame = calls.get(member);
      if (!frame) throw new Error(`No actual ${member} call crossed the authenticated transport`);
      return frame;
    },
    rewriteNextCall(member: string, apply: (frame: CallFrame) => CallFrame): void {
      if (rewrite) throw new Error("A frame rewrite is already pending");
      rewrite = { member, apply };
    },
    async transport(): Promise<Link> {
      const link = await open();
      return {
        get closed() { return link.closed; },
        send(frame) {
          if (frame.t === "call") {
            calls.set(frame.member, frame);
            if (rewrite?.member === frame.member) {
              const pending = rewrite;
              rewrite = undefined;
              return link.send(pending.apply(frame));
            }
          }
          return link.send(frame);
        },
        receive(handler) {
          link.receive((frame) => { frames.push(frame); handler(frame); });
        },
        onClose: (handler) => link.onClose(handler),
        close: (reason) => link.close(reason),
      };
    },
  };
}
