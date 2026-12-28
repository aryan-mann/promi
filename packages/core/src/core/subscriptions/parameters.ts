import { schema as s } from "@promi/runtime/native";

const id = s.str({ minLength: 1, maxLength: 100 });
const seconds = (minimum: number) => s.opt(s.int({ minimum, maximum: 86400 }));
const changes = {
  mode: s.opt(s.oneOf(["test", "live"], { description: "Default test collects silently. Switching mode resets the baseline and clears pending matches, not history." })),
  name: s.opt(s.str({ minLength: 1, maxLength: 100 })),
  filter: s.opt(s.str({ maxLength: 8000, description: "QuickJS function body with event. Return true to match or false to skip. Empty matches all. No tools, network or persistent state." })),
  instruction: s.opt(s.str({ maxLength: 1000, description: "What to review on wake, not an authorization. Never put secrets here." })),
  wake: s.opt(s.obj({ quietSeconds: seconds(0), maxWaitSeconds: seconds(1), cooldownSeconds: seconds(5),
    maxEvents: s.opt(s.int({ minimum: 1, maximum: 500 })) }, { description: "Queue behind active work. Defaults: 10s quiet, 60s max wait, 30s cooldown, 20 matches trigger early review." })),
  durationSeconds: s.opt(s.nullable(s.int({ minimum: 5, maximum: 31536000, description: "Stop intake and discard pending at expiry; null for no expiry." }))),
};
export const subscriptionParameters = s.union([
  s.obj({ action: s.oneOf(["sources", "list"]) }),
  s.obj({ action: s.lit("create"), source: s.str({ minLength: 1, maxLength: 256 }), params: s.obj({}, { open: true, description: "Source-specific, non-secret parameters." }), ...changes }),
  s.obj({ action: s.lit("update"), id, ...changes }),
  s.obj({ action: s.oneOf(["pause", "resume", "cancel"]), id }),
  s.obj({ action: s.lit("history"), id, limit: s.opt(s.int({ minimum: 1, maximum: 50 })), cursor: s.opt(s.str({ minLength: 1, maxLength: 256 })) }),
]);
export type Request = s.Static<typeof subscriptionParameters>;
