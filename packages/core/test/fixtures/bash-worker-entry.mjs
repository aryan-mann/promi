import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { SandboxManager } from "@anthropic-ai/sandbox-runtime";

// Use the checked-in worker in a separate Node process without building or
// launching the application. Resolve its TS sources as the production build does.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith(".") && specifier.endsWith(".js") && context.parentURL?.startsWith("file:")) {
      const source = new URL(specifier.slice(0, -3) + ".ts", context.parentURL);
      if (existsSync(fileURLToPath(source))) return next(source.href, context);
    }
    return next(specifier, context);
  },
});

// Inspect the real worker's initialization boundary without needing host
// bubblewrap privileges. Only the cwd test supplies sandbox configuration.
SandboxManager.isSupportedPlatform = () => true;
SandboxManager.initialize = async (config) => {
  if (process.cwd() !== config.filesystem.allowWrite[0]) throw new Error("Wrong cwd during sandbox setup");
};
SandboxManager.wrapWithSandbox = async (command) => command;
SandboxManager.reset = async () => {};
await import("../../src/core/bash/worker.ts");
