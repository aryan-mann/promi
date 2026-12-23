import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const profile = process.env.PROMI_PROFILE_HOME;
if (!profile?.startsWith("/tmp/")) {
  throw new Error("Set PROMI_PROFILE_HOME to a scratch directory under /tmp");
}
const coreEntry = process.env.PROMI_CORE_ENTRY
  ? resolve(process.env.PROMI_CORE_ENTRY)
  : resolve(import.meta.dirname, "../../packages/core/dist/serve.mjs");
const { ChatClient, ChatSession, createWebSocketTransportFactory, fetchCoreStateSection } =
  await import(pathToFileURL(resolve(coreEntry, "../client.mjs")).href);
const core = spawn(process.execPath, [coreEntry], {
  env: { ...process.env, PROMI_OPERATING_ENVIRONMENT: "cli" },
  stdio: ["ignore", "pipe", "inherit"],
});

let client;
try {
  const connection = await readiness(core);
  client = await ChatClient.connect({
    serverId: connection.serverId,
    transport: createWebSocketTransportFactory(connection),
  });
  const bootstrap = await fetchCoreStateSection(connection, "bootstrap");
  const args = process.argv.slice(2);
  const remote =
    args[0] === "--chat"
      ? await ChatSession.create(client)
      : await ChatSession.open(client, bootstrap.state.mainChat.sessionId);
  let printed;
  const unsubscribe = remote.subscribe((state) => {
    const latest = state.transcript.at(-1);
    if (latest?.role !== "assistant" || latest.status === "streaming" || latest.id === printed)
      return;
    printed = latest.id;
    const text = latest.content
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("");
    if (text) process.stdout.write(`${text}\n`);
  });
  try {
    if (args[0] === "--reload") {
      const url = new URL("/app/reload", connection.httpOrigin);
      const result = await fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${connection.token}` },
      });
      process.stdout.write(`${await result.text()}\n`);
    } else {
      const prompts = args[0] === "--chat" ? args.slice(1) : args;
      for (const prompt of prompts) {
        await waitFor(remote, () => remote.phase === "idle");
        const previousId = remote.state.transcript.at(-1)?.id;
        await remote.submit(prompt);
        await waitFor(remote, () => {
          const last = remote.state.transcript.at(-1);
          return remote.phase === "idle" && last?.role === "assistant" && last.id !== previousId;
        });
      }
    }
    if (args.length === 0) {
      const models = await fetchCoreStateSection(connection, "models");
      process.stdout.write(
        `${JSON.stringify({
          sessions: (await client.listSessions()).length,
          providers: models.state.modelProviders.length,
          diagnostics: bootstrap.state.diagnostics,
        })}\n`,
      );
    }
  } finally {
    unsubscribe();
    await remote.dispose();
  }
} finally {
  await client?.dispose();
  core.kill("SIGTERM");
}

function readiness(child) {
  return new Promise((resolveReady, reject) => {
    let buffered = "";
    const timer = setTimeout(() => reject(new Error("Core readiness timed out")), 30_000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffered += chunk;
      const lines = buffered.split("\n");
      buffered = lines.pop() ?? "";
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line);
          if (parsed.type === "promi-core-ready") {
            clearTimeout(timer);
            resolveReady(parsed);
          }
        } catch {
          /* Ignore future non-readiness envelopes. */
        }
      }
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Core exited (${code})`));
    });
  });
}

function waitFor(remote, predicate) {
  if (predicate()) return Promise.resolve();
  return new Promise((resolveWait, reject) => {
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error("Conversation did not settle"));
    }, 60_000);
    const unsubscribe = remote.subscribe(() => {
      if (predicate()) {
        clearTimeout(timer);
        unsubscribe();
        resolveWait();
      }
    });
  });
}
