import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const native = resolve(dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-durable"))), "..");
const suites = [
  { files: ["before-commit.native.test.mjs", "model-lifecycle.native.test.mjs"], storage: "jsonl" },
  { files: ["model-lifecycle.native.test.mjs"], storage: "sqlite" },
  { files: ["selected-tool-scope.native.test.mjs"], storage: "sqlite" },
];
for (const suite of suites) {
  const result = spawnSync(process.execPath, ["--test", "--test-concurrency=1", "--test-timeout=20000",
    ...suite.files.map(file => resolve(root, "test/native-contracts", file))], {
    stdio: "inherit", env: { ...process.env, PI_DURABLE_NATIVE_PACKAGE: native, PI_DURABLE_TEST_STORAGE: suite.storage },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
