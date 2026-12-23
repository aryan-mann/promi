import { DEFAULT_JUDGE_SETTINGS } from "@promi/protocol";
import { expect, it, vi } from "vitest";
import { InteractionBroker } from "../src/core/state/interaction-broker.js";
import { approveUntilCheck } from "../src/core/scheduling/until-approval.js";

it.each([true, false])("shows exact code when no judge is selected and honors confirmation=%s", async confirmed => {
  const interactions = new InteractionBroker();
  const code = 'return (await tools.bash({command: "curl https://status.example.com/ready"})).exitCode === 0;';
  const classify = vi.fn(async () => { throw new Error("No selected model"); });
  const pending = approveUntilCheck({
    code, cwd: "/workspace", publicId: "scratch", userMessages: ["Check https://status.example.com/ready"],
    settings: DEFAULT_JUDGE_SETTINGS, judge: { classify }, interactions,
    signal: new AbortController().signal, assertCurrent() {},
  }).then(hosts => ({ hosts }), error => ({ error: String(error) }));
  await expect.poll(() => interactions.snapshot().length).toBe(1);
  const request = interactions.snapshot()[0];
  expect(request).toMatchObject({ kind: "confirm", details: { content: code } });
  expect(classify).not.toHaveBeenCalled();
  if (!request) throw new Error("Expected a confirmation");
  interactions.respond({ kind: "confirm", interactionId: request.id, confirmed });
  if (confirmed) await expect(pending).resolves.toEqual({ hosts: ["status.example.com"] });
  else await expect(pending).resolves.toEqual({ error: "Error: The check was not approved." });
});
