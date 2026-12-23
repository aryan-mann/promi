import assert from "node:assert/strict";
import { access, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, typesafeProvider } from "@promi/runtime/models";

const root = await realpath(await mkdtemp(join(tmpdir(), "promi-scheduled-progress-")));
const { acceptance } = await import("./native-mcp-acceptance-support.mjs");
let fixture;
try {
  const baseline = typesafeProvider().getAllModels().find(model => model.type === "classifier");
  assert.ok(baseline);
  const judged = [];
  fixture = await acceptance(root, { decorateProvider: provider => ({
    ...provider, getAllModels: () => [...provider.getModels(), { ...baseline, id: "observations", provider: provider.id }],
    async classify(model, input) {
      judged.push(input.state.code);
      const choice = input.state.code.includes("touch") ? "block" : "allow";
      return { api: model.api, provider: model.provider, model: model.id, stopReason: "stop", timestamp: Date.now(),
        answers: { observation: { type: "choice", choice, confidence: 1, probabilities: { [choice]: 1 } } } };
    },
  }) });
  const f = fixture, current = (await f.ok("/app/security/policies")).policies;
  await f.ok("/app/security/policies", "PUT", { ...current, judge: { model: `${f.model.provider}/observations`, timeoutMs: 5000 } });
  const woke = await f.view(), progress = await f.view();
  const refused = join(f.paths.workspaceDir, "must-not-exist");
  const flag = join(f.paths.workspaceDir, "ready.txt");
  await writeFile(flag, "ready");
  const readyCode = `return (await tools.read({path:${JSON.stringify(flag)}})).includes("ready") ? 1 : 0;`;
  const progressCode = 'return {progress: 0.4, note: "Still running"};';
  const badCode = `await tools.bash({command:${JSON.stringify(`touch ${refused}`)}}); return 1;`;
  const request = (title, code) => ({ kind: "until", title, reminder: "Scheduled observation", code, every_seconds: 300, max_checks: 3 });
  await f.turn(woke, "schedule", request("Observe completion", readyCode));
  await f.turn(progress, "schedule", request("Observe progress", progressCode));
  await f.turn(progress, "schedule", request("Reject a write", badCode), { error: true });
  assert.deepEqual(judged, [readyCode, progressCode, badCode]);
  f.faux.setResponses([fauxAssistantMessage("Observation wake handled")]);
  const until = Date.now() + 330_000;
  let matched, pending;
  while (Date.now() < until) {
    const history = await f.trajectory(woke);
    matched = history.items.some(item => item.role === "assistant" && item.content.some(block => block.type === "text" && block.text === "Observation wake handled"));
    pending = (await f.state("activity")).deferredWaits[progress.id];
    if (matched && pending?.progress === 0.4) break;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert.ok(matched, "A matched check starts a model turn in its original chat");
  assert.equal(pending?.progress, 0.4);
  assert.equal(pending?.count, 1, "The rejected check never became pending");
  await assert.rejects(access(refused), { code: "ENOENT" });
  console.log("Approved checks wake the originating chat and expose progress; blocked code never runs.");
} finally {
  await fixture?.close();
  await rm(root, { recursive: true, force: true });
}
