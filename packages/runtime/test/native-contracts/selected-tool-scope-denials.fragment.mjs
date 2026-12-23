// Cases registered by the main suite with its actual native boundary fixture.
export function selectedScopeDenialContracts(test, assert, fixture) {
test('selected native beforeTool denial is honored, not the archived extension chain', async t => {
  const f = await fixture(t); f.blockSelected();
  const finished = await f.finish(await f.start('probe'));
  assert.equal(finished.result.isError, true);
  assert.equal(f.observations.length, 0);
  assert.ok(f.selectedHooks > 0); assert.equal(f.oldHooks, 0);
});

test('restricted marker and caller targetConversationId cannot grant missing host boundary', async t => {
  const f = await fixture(t); f.disableBoundary();
  const finished = await f.finish(await f.start('probe', { targetConversationId: f.selected, restricted: 1 }));
  // Preserve the established native initial-denial protocol: completed TASK, fixed ERROR receipt.
  // No value, control, private diagnostic, normal hook or environment may be accepted.
  assert.equal(finished.record.state.outcome.status, 'completed');
  assert.deepEqual(finished.result, {
    taskId: finished.record.id, isError: true,
    diagnostics: [{ severity: 'error', code: 'machine_failed', message: 'Restricted check failed' }],
  });
  assert.equal(f.observations.length, 0);
  assert.equal(f.prepares, 0);
  assert.equal(f.envIds.length, 0);
  assert.equal(f.oldHooks, 0); assert.equal(f.selectedHooks, 0);
});
}
