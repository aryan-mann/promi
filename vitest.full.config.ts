import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";
import unit from "./vitest.config.js";

// The five-minute scheduler observation, private rebuilds and retention stress
// case have independent scratch roots. Start them first even on a cold CI cache.
const slow = /\/(?:native-scheduled-progress\.e2e|lifecycle-supervisor\.e2e|native-until-retention-retry)\.test\.ts$/;
class LongFirst extends BaseSequencer {
  override async sort(files: TestSpecification[]) {
    const ordered = await super.sort(files);
    return ordered.sort((a, b) => Number(slow.test(b.moduleId)) - Number(slow.test(a.moduleId)));
  }
}

// All workflows are inside the existing *.test.ts globs. A single pool avoids
// paying for two independent sets of workers or building the core twice.
export default defineConfig({
  ...unit,
  test: {
    ...unit.test,
    exclude: [],
    // The supervisor builds and installer fixtures spawn their own process trees.
    // Bound file concurrency so cold installs don't starve unrelated timed checks.
    maxWorkers: Math.max(1, Math.min(5, availableParallelism() - 1)),
    sequence: { sequencer: LongFirst },
  },
});
