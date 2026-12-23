/** ALL UNRUN. Compiled standalone SCRIPT entry regression only, not v2 app acceptance.
 * Requires separately authorized integrated core build; does not build/install anything.
 * Starts only its OWN scratch launcher in a future authorized test run. */
import fs from "node:fs";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer, request } from "node:http";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { targetFixture, TARGET_HOST_PASSWORD, TARGET_SOURCE_PASSWORD, TARGET_DEST_PASSWORD } from "./human-private-target-fixture.js";

function snapshot(root: string): Record<string, string> {
  const result: Record<string, string> = {};
  const visit = (path: string) => {
    const stat = fs.lstatSync(path);
    if (stat.isDirectory()) { for (const name of fs.readdirSync(path)) visit(join(path, name)); }
    else result[path] = `${stat.ino}:${stat.mode}:${stat.nlink}:` + createHash("sha256").update(fs.readFileSync(path)).digest("hex");
  }; visit(root); return result;
}
async function unusedPort() {
  const server = createServer(); await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const address = server.address(); if (!address || typeof address === "string") throw new Error("scratch port missing");
  const port = address.port; await new Promise<void>(done => server.close(() => done())); return port;
}
it.each([false, true])("actual compiled-entry launcher selects requested profile, never eligible default storage (protected=%s)", async includeDefault => {
  const f = await targetFixture();
  const script = fileURLToPath(new URL("../../../apps/desktop/scripts/human-private-stage.mjs", import.meta.url));
  const auditModule = fileURLToPath(new URL("./fixtures/human-private-default-audit.mjs", import.meta.url));
  const config = join(f.base, "host-config.json"), audit = join(f.base, "audit.log"), port = await unusedPort();
  fs.writeFileSync(audit, "", { mode: 0o600 });
  fs.writeFileSync(config, JSON.stringify({ root: f.requested, home: f.home, port, recover: false,
    protectedRoots: includeDefault ? [...f.protectedRoots, f.defaultRoot] : f.protectedRoots }), { mode: 0o600 });
  const before = snapshot(f.defaultRoot);
  const child = spawn(process.execPath, ["--import", auditModule, script, config], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { HOME: f.home, TMPDIR: tmpdir(), VITEST: "true", PROMI_PROFILE_HOME: f.defaultRoot,
      PROMI_TEST_DEFAULT_AUDIT_ROOT: f.defaultRoot, PROMI_TEST_DEFAULT_AUDIT_FILE: audit },
  });
  let out = "", err = "", exited = false;
  const exit = new Promise<number | null>((done, reject) => {
    child.on("error", reject); child.on("close", code => { exited = true; done(code); });
  });
  child.stdout.on("data", chunk => { out += chunk.toString(); });
  try {
    await new Promise<void>((done, reject) => {
      const timer = setTimeout(() => reject(new Error("scratch standalone readiness deadline")), 15_000);
      child.stderr.on("data", chunk => {
        err += chunk.toString();
        if (err.includes(`http://127.0.0.1:${port}/__humanprivate/`)) { clearTimeout(timer); done(); }
      });
      void exit.then(() => { clearTimeout(timer); reject(new Error("scratch standalone entry exited before private link")); }, error => { clearTimeout(timer); reject(error); });
    });
    const origin = `http://127.0.0.1:${port}`, jar = new Map<string, string>();
    let csrf = "";
    async function send(method: string, path: string, value?: unknown) {
      return new Promise<{ status: number; text: string }>((done, reject) => {
        const req = request(origin + path, { method, headers: { Origin: origin, "Content-Type": "application/json",
          "X-Promi-Private-CSRF": csrf, Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") } }, res => {
          expect(res.headers["cache-control"]).toContain("no-store");
          for (const set of res.headers["set-cookie"] ?? []) {
            const pair = set.split(";")[0]!, at = pair.indexOf("="); jar.set(pair.slice(0, at), pair.slice(at + 1));
          }
          const chunks: Buffer[] = []; res.on("data", x => chunks.push(x));
          res.on("end", () => done({ status: res.statusCode!, text: Buffer.concat(chunks).toString() }));
        }); req.on("error", reject); req.end(value === undefined ? undefined : JSON.stringify(value));
      });
    }
    expect((await send("GET", "/__humanprivate/")).status).toBe(200);
    csrf = jar.get("promi-humanprivate-csrf")!;
    expect((await send("POST", "/__humanprivate/login", { password: TARGET_HOST_PASSWORD })).status).toBe(204);
    const reviewed = await send("GET", "/__humanprivate/review"), review = JSON.parse(reviewed.text);
    expect(reviewed.status).toBe(200); expect(review.profile).toBe(f.requested);
    expect(review.source).toBe(join(f.requested, "private-legacy-archive", "profile", "credentials.age.json"));
    expect(Object.keys(review.snapshot).every(path => path.startsWith(f.requested + "/"))).toBe(true);
    expect(Object.keys(review.snapshot).some(path => path.includes("password-verifier"))).toBe(false);
    expect((await send("POST", "/__humanprivate/convert", { action: "convert", review: review.id, consent: review.consent,
      sourcePassword: TARGET_SOURCE_PASSWORD, destinationPassword: TARGET_DEST_PASSWORD })).status).toBe(200);
    expect(await exit).toBe(0);
    expect(fs.existsSync(join(f.requested, "credentials.age.json"))).toBe(true);
    expect(fs.existsSync(join(f.requested, "core.lock"))).toBe(false);
    expect(snapshot(f.defaultRoot)).toEqual(before);
    const records = fs.readFileSync(audit, "utf8").split("\n").filter(Boolean);
    expect(records.filter(line => line.startsWith("profile-io:"))).toEqual([]);
    expect(records).toEqual(includeDefault ? ["canonical-root-metadata:realpathSync"] : []);
    expect(out).toBe("");
    for (const secret of [TARGET_HOST_PASSWORD, TARGET_SOURCE_PASSWORD, TARGET_DEST_PASSWORD]) expect(err).not.toContain(secret);
  } finally {
    if (!exited) { child.kill("SIGTERM"); await exit; } // Own synthetic child only.
    f.dispose();
  }
}, 300_000);
