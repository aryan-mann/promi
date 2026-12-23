import { composerActionResult, checkComposerActionAccess, runComposerAction } from './composer-actions.js';
import type { ComposerActionOutcome } from '@promi/protocol';

/** HTTP orchestration only. The supplied run callback MUST call NativeHostOperations.tool
 * through NativeProductDomain.runHostTool. That path creates a real abandon-on-restart
 * host task + isolated task-owned conversation + ordinary nested ToolTask and policy.
 * Never submit here: insert/replace and send INTENT are separate from human message ingress. */
export async function runNativeComposerWorkflow(options: Parameters<typeof runComposerAction>[0] & {
  sendAllowed(): boolean;
  assertCurrent(): void;
}): Promise<ComposerActionOutcome> {
  options.signal.throwIfAborted(); options.assertCurrent();
  checkComposerActionAccess(options.action, options.request, options.sendAllowed());
  const outcome = await runComposerAction({ ...options, run: async (params, signal) => {
    signal.throwIfAborted(); options.assertCurrent();
    const result = await options.run(params, signal);
    // Transports/workers may finish just after Stop. No late insertion or send intent.
    signal.throwIfAborted(); options.assertCurrent(); return result;
  } });
  options.signal.throwIfAborted(); options.assertCurrent();
  // Revoked while STT was pending means no publication, not an implicit approval renewal.
  checkComposerActionAccess(options.action, options.request, options.sendAllowed());
  return composerActionResult(options.request, outcome);
}
