import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import {
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const repositoryRoot = resolve(import.meta.dirname, "..");
const artifactName = `promi-${supportedPlatform(process.platform)}-${supportedArchitecture(process.arch)}.tar.gz`;
const artifactPath = join(repositoryRoot, "dist", "package", artifactName);
const checksumPath = `${artifactPath}.sha256`;
let activeChild;
let temporaryRoot;
let cleaned = false;

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    if (activeChild?.exitCode === null && activeChild.signalCode === null) {
      activeChild.kill(signal);
      return;
    }
    cleanup();
    process.exit(signal === "SIGINT" ? 130 : 143);
  });
}
process.once("exit", cleanup);

try {
  await requireSuccess(
    "pnpm",
    ["run", "package"],
    "Packaging Promi failed",
  );

  if (!existsSync(artifactPath) || !existsSync(checksumPath)) {
    throw new Error(`The package build did not produce ${artifactName} and its checksum`);
  }
  const expectedChecksum = readFileSync(checksumPath, "utf8").trim().split(/\s+/)[0];
  const actualChecksum = await sha256(artifactPath);
  if (!expectedChecksum || actualChecksum !== expectedChecksum) {
    throw new Error(`Checksum verification failed for ${artifactName}`);
  }

  temporaryRoot = mkdtempSync(join(tmpdir(), "promi-package-test-"));
  const bundleDirectory = join(temporaryRoot, "promi");
  const profileDirectory = join(temporaryRoot, "profile");
  mkdirSync(profileDirectory, { recursive: true, mode: 0o700 });
  await requireSuccess(
    "tar",
    ["-xzf", artifactPath, "-C", temporaryRoot],
    `Could not extract ${artifactName}`,
  );

  process.stdout.write(
    `\nPackage verified. Starting the extracted Promi bundle.\n\n` +
    `  Bundle:  ${bundleDirectory}\n` +
    `  Profile: ${profileDirectory}\n\n` +
    `Both temporary directories will be removed when Promi exits.\n\n`,
  );

  const result = await run(join(bundleDirectory, "promi"), ["start", ...process.argv.slice(2)], {
    cwd: bundleDirectory,
    env: {
      ...process.env,
      PROMI_PROFILE_HOME: profileDirectory,
      PROMI_LAUNCH_COMMAND: "pnpm package:test",
    },
  });
  if (result.code !== 0 && result.signal === null) {
    throw new Error(`The packaged Promi process exited with code ${String(result.code)}`);
  }
} catch (error) {
  process.stderr.write(
    `package:test: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
} finally {
  cleanup();
}

function requireSuccess(command, arguments_, failureMessage) {
  return run(command, arguments_, { cwd: repositoryRoot, env: process.env }).then((result) => {
    if (result.code === 0) return;
    const reason = result.signal ? `signal ${result.signal}` : `code ${String(result.code)}`;
    throw new Error(`${failureMessage} (${reason})`);
  });
}

function run(command, arguments_, options) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, arguments_, {
      ...options,
      stdio: "inherit",
    });
    activeChild = child;
    let settled = false;
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      if (activeChild === child) activeChild = undefined;
      reject(error);
    });
    child.once("exit", (code, signal) => {
      if (settled) return;
      settled = true;
      if (activeChild === child) activeChild = undefined;
      resolveRun({ code, signal });
    });
  });
}

function cleanup() {
  if (cleaned || !temporaryRoot) return;
  cleaned = true;
  rmSync(temporaryRoot, { recursive: true, force: true });
  process.stdout.write(`\nRemoved temporary package test directory: ${temporaryRoot}\n`);
}

function sha256(path) {
  return new Promise((resolveHash, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.once("error", reject);
    stream.once("end", () => resolveHash(hash.digest("hex")));
  });
}

function supportedPlatform(value) {
  if (value === "darwin" || value === "linux") return value;
  throw new Error(`Promi bundles do not support ${value}`);
}

function supportedArchitecture(value) {
  if (value === "arm64" || value === "x64") return value;
  throw new Error(`Promi bundles do not support ${value}`);
}
