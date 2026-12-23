import { describe, expect, it } from 'vitest';
import { planCycle } from '../../../scripts/test-cycle.mjs';

const model = 'packages/core/test/native-models.test.ts';
const settings = 'packages/core/test/native-model-settings.test.ts';
const auth = 'packages/core/test/native-model-auth.test.ts';
const mcp = 'packages/core/test/upstream-mcp.e2e.test.ts';
const quick = 'packages/core/test/lifecycle-gate.test.ts';
const rebuild = 'packages/core/test/lifecycle-supervisor.e2e.test.ts';
const wake = 'packages/core/test/native-scheduled-progress.e2e.test.ts';
const tests = [model, settings, auth, mcp, quick, rebuild, wake];

describe('edit-cycle selection', () => {
  it('covers the runtime catalogue and host consumers, not unrelated recovery', () => {
    expect(planCycle(['packages/runtime/src/models.ts', model], tests)).toEqual({
      broad: false, units: [model, settings, auth], workflows: [],
    });
  });
  it('unions feature areas, directly changed tests and compiled workflow wrappers', () => {
    const plan = planCycle(['packages/core/src/core/models/models.ts', 'packages/core/test/native-connections-oauth.e2e.mjs', quick], tests);
    expect(plan.broad).toBe(false);
    expect(plan.units).toContain(quick);
    expect(plan.units).toContain(auth);
    expect(plan.workflows).toEqual([mcp]);
  });
  it('never treats an unknown change, clean tree or slow-only selection as no work', () => {
    for (const paths of [[], [model, 'pnpm-lock.yaml'], ['packages/protocol/src/index.ts'], [rebuild], [wake]]) {
      expect(planCycle(paths, tests)).toEqual({ broad: true, units: [model, settings, auth, quick], workflows: [mcp] });
    }
  });
});
