import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const fixture = resolve(import.meta.dirname, "fixtures/sandbox-credential-tls.mjs");
const worker = resolve(import.meta.dirname, "../dist/bash-worker.mjs");

// Windows initialization can provision persistent sandbox trust. Never do that here.
it.skipIf(process.platform === "win32")(
  "keeps credential-route headers behind verified TLS and exact host/path scope on the real proxy",
  async () => {
    expect(existsSync(worker), "Build @promi/core before running E2E tests").toBe(true);
    // The sandbox binds a Unix socket below TMPDIR. A nested macOS user temp
    // directory can exceed the kernel's socket path limit before TLS starts.
    const root = mkdtempSync(join(realpathSync("/tmp"), "promi-credential-tls-"));
    const env = {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: root,
      TMPDIR: join(root, "tmp"),
      XDG_CONFIG_HOME: join(root, "config"),
      XDG_CACHE_HOME: join(root, "cache"),
      PROMI_PROFILE_HOME: join(root, "profile"),
      LANG: "C",
    };
    try {
      mkdirSync(env.TMPDIR);
      // Explicit configs avoid reading a user openssl config. No persistent trust changes.
      writeFileSync(join(root, "ca.cnf"), `[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ca\n[dn]\nCN=Promi ephemeral test CA\n[ca]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n`);
      for (const [name, san] of [
        ["valid", "IP:127.0.0.1,DNS:localhost"],
        ["wrong", "DNS:wrong.invalid"],
        ["untrusted", "IP:127.0.0.1,DNS:localhost"],
      ]) {
        writeFileSync(join(root, `${name}.cnf`), `[req]\nprompt=no\ndistinguished_name=dn\n[dn]\nCN=Promi test endpoint\n[leaf]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=${san}\n`);
      }
      const openssl = (...args: string[]) => {
        const result = spawnSync("openssl", args, {
          cwd: root, env, stdio: "ignore", timeout: 10_000, killSignal: "SIGKILL",
        });
        expect(result.status, "System openssl must generate the ephemeral TLS fixtures").toBe(0);
      };
      openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-sha256",
        "-config", "ca.cnf", "-keyout", "ca.key", "-out", "ca.pem");
      for (const name of ["valid", "wrong"]) {
        openssl("req", "-new", "-newkey", "rsa:2048", "-nodes", "-sha256", "-config", `${name}.cnf`,
          "-keyout", `${name}.key`, "-out", `${name}.csr`);
        openssl("x509", "-req", "-in", `${name}.csr`, "-CA", "ca.pem", "-CAkey", "ca.key",
          "-set_serial", name === "valid" ? "2" : "3", "-days", "1", "-sha256",
          "-extfile", `${name}.cnf`, "-extensions", "leaf", "-out", `${name}.pem`);
      }
      openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-sha256",
        "-config", "untrusted.cnf", "-extensions", "leaf", "-keyout", "untrusted.key", "-out", "untrusted.pem");

      // NODE_EXTRA_CA_CERTS is read at Node startup, not when initialize() is called.
      // Whitelist environment: no real credentials, NODE_OPTIONS, parent proxy or TLS bypass.
      const child = spawn(process.execPath, [fixture, root], {
        cwd: root,
        env: { ...env, NODE_EXTRA_CA_CERTS: join(root, "ca.pem") },
        stdio: ["ignore", "pipe", "ignore"],
        detached: true,
      });
      const killGroup = () => {
        if (!child.pid) return;
        try { process.kill(-child.pid, "SIGKILL"); }
        catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
        }
      };
      let output = "";
      child.stdout.on("data", (data: Buffer) => {
        output += data.toString("utf8");
        if (output.length > 16_384) killGroup();
      });
      const timer = setTimeout(killGroup, 45_000);
      try {
        const status = await new Promise<number | null>((resolveExit, reject) => {
          child.once("error", reject);
          child.once("close", resolveExit);
        });
        // The fixture emits only fixed stage names, never raw headers or credentials.
        expect(status, `TLS fixture did not complete: ${output.slice(0, 1000)}`).toBe(0);
        expect(output.trim()).toBe("credential TLS regression passed");
      } finally {
        clearTimeout(timer);
        killGroup(); // Also reap any SDK helper surviving an abnormal fixture exit.
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  130_000,
);
