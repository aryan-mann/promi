import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";

// @ts-expect-error The launcher module has no declaration file.
import * as start from "../../scripts/start-options.mjs";

const { DEFAULT_PORT, applyStartOptions, parsePort, parseStartOptions, resolveStartOptions, startCommandLabel, tailscaleReady } = start;

function terminal(answers: string[]) {
  const input = new PassThrough();
  const output = { text: "", isTTY: true, write(value: string) { this.text += value; return true; } };
  // Feed one answer each time a question is printed, like a person typing.
  const write = output.write.bind(output);
  output.write = (value: string) => {
    write(value);
    if (/(\[[Yy]\/[Nn]\]|\]:) $/.test(value)) queueMicrotask(() => input.write(`${answers.shift() ?? ""}\n`));
    return true;
  };
  return { input, output };
}

describe("promi start options", () => {
  it("parses flags and refuses unknown or conflicting ones", () => {
    expect(parseStartOptions([])).toEqual({ tailscale: undefined, port: undefined, newPassword: false, yes: false });
    expect(parseStartOptions(["--tailscale", "--port", "8080", "--new-password", "-y"]))
      .toEqual({ tailscale: true, port: 8080, newPassword: true, yes: true });
    expect(parseStartOptions(["--local", "--port=4000"])).toMatchObject({ tailscale: false, port: 4000 });
    expect(() => parseStartOptions(["--tailscale", "--local"])).toThrow("not both");
    expect(() => parseStartOptions(["--port"])).toThrow("--port needs a whole number");
    expect(() => parseStartOptions(["--port", "70000"])).toThrow("got 70000");
    expect(() => parseStartOptions(["--open"])).toThrow("Unknown option: --open");
    for (const bad of ["0", "-1", "1.5", "abc", "", "123456"]) expect(parsePort(bad)).toBeUndefined();
    expect(parsePort(" 1337 ")).toBe(1337);
  });

  it("keeps scripts predictable: without a terminal only flags and environment apply", async () => {
    const ready = () => { throw new Error("should not probe Tailscale"); };
    expect(await resolveStartOptions(parseStartOptions([]), { interactive: false, env: {}, isTailscaleReady: ready }))
      .toEqual({ tailscale: false, port: DEFAULT_PORT, newPassword: false });
    expect(await resolveStartOptions(parseStartOptions(["--tailscale"]), { interactive: false, env: { PROMI_TAILSCALE_PORT: "9443" }, isTailscaleReady: ready }))
      .toEqual({ tailscale: true, port: 9443, newPassword: false });
  });

  it("--yes takes the defaults, using Tailscale when it is ready", async () => {
    const options = parseStartOptions(["--yes"]);
    expect(await resolveStartOptions(options, { interactive: true, env: {}, isTailscaleReady: () => true, hasPassword: true }))
      .toEqual({ tailscale: true, port: DEFAULT_PORT, newPassword: false });
    expect(await resolveStartOptions(options, { interactive: false, env: {}, isTailscaleReady: () => false }))
      .toEqual({ tailscale: false, port: DEFAULT_PORT, newPassword: false });
  });

  it("asks in a terminal about whatever the flags left open", async () => {
    const accept = terminal(["", "", ""]);
    expect(await resolveStartOptions(parseStartOptions([]), { ...accept, interactive: true, env: {}, hasPassword: true, isTailscaleReady: () => true }))
      .toEqual({ tailscale: true, port: DEFAULT_PORT, newPassword: false });
    expect(accept.output.text).toContain("Use Tailscale? [Y/n]");
    expect(accept.output.text).toContain("Port [1337]:");
    expect(accept.output.text).toContain("Set a new password? [y/N]");

    const custom = terminal(["n", "abc", "8080", "y"]);
    expect(await resolveStartOptions(parseStartOptions([]), { ...custom, interactive: true, env: {}, hasPassword: true, isTailscaleReady: () => true }))
      .toEqual({ tailscale: false, port: 8080, newPassword: true });
    expect(custom.output.text).toContain("Enter a whole number from 1 to 65535.");

    const notReady = terminal(["", ""]);
    expect(await resolveStartOptions(parseStartOptions([]), { ...notReady, interactive: true, env: {}, hasPassword: false, isTailscaleReady: () => false }))
      .toEqual({ tailscale: false, port: DEFAULT_PORT, newPassword: false });
    expect(notReady.output.text).toContain("Use Tailscale? [y/N]");
    expect(notReady.output.text).not.toContain("new password");

    const flagged = terminal([]);
    expect(await resolveStartOptions(parseStartOptions(["--local", "--port", "5000", "--new-password"]), { ...flagged, interactive: true, env: {}, hasPassword: true, isTailscaleReady: () => true }))
      .toEqual({ tailscale: false, port: 5000, newPassword: true });
    expect(flagged.output.text).toBe("");
  });

  it("applies the port to the variable the launcher reads and labels the launch", () => {
    const env: Record<string, string> = {};
    applyStartOptions({ tailscale: true, port: 8443 }, env);
    applyStartOptions({ tailscale: false, port: 3000 }, env);
    expect(env).toEqual({ PROMI_TAILSCALE_PORT: "8443", PROMI_PORT: "3000" });
    expect(startCommandLabel("start:bg", { tailscale: true, port: DEFAULT_PORT })).toBe("promi start:bg --tailscale");
    expect(startCommandLabel("start", { tailscale: false, port: 3000 })).toBe("promi start --local --port 3000");
  });

  it("treats Tailscale as ready only when it is running and signed in", () => {
    const run = (stdout: string, status = 0) => () => ({ status, stdout });
    expect(tailscaleReady({}, run(JSON.stringify({ BackendState: "Running" })))).toBe(true);
    expect(tailscaleReady({}, run(JSON.stringify({ BackendState: "NeedsLogin" })))).toBe(false);
    expect(tailscaleReady({}, run("not json"))).toBe(false);
    expect(tailscaleReady({}, run("", 1))).toBe(false);
    expect(tailscaleReady({}, () => ({ error: Object.assign(new Error("not found"), { code: "ENOENT" }) }))).toBe(false);
    // Older clients reject --peers=false; the full status still answers.
    const calls: string[][] = [];
    const older = (_binary: string, args: string[]) => {
      calls.push(args);
      return args.includes("--peers=false") ? { status: 2, stdout: "" } : { status: 0, stdout: JSON.stringify({ BackendState: "Running" }) };
    };
    expect(tailscaleReady({}, older)).toBe(true);
    expect(calls).toEqual([["status", "--json", "--peers=false"], ["status", "--json"]]);
  });
});
