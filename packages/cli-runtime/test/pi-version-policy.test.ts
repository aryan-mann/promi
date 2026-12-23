import { describe, expect, it } from "vitest";

import { checkPiVersionPolicy, PI_VERSION, CHORD_VERSION, RUNTIME_VERSION, validatePiVersionPolicy } from "../../../scripts/pi-version-policy.mjs";

describe("coherent Pi/Chord dependency policy", () => {
  it("checks every actual workspace manifest against the selected SDK baseline", async () => {
    await expect(checkPiVersionPolicy()).resolves.toEqual({ version: PI_VERSION, declarations: 12 });
  });

  it("does not silently validate the native runtime against the older core cohort", () => {
    const runtime = (version: string) => [{ path: "packages/runtime/package.json", manifest: {
      dependencies: { "@earendil-works/pi-durable": version, "@earendil-works/chord": version },
    } }];
    expect(validatePiVersionPolicy(runtime(RUNTIME_VERSION)).declarations).toBe(2);
    expect(() => validatePiVersionPolicy(runtime(PI_VERSION))).toThrow(`expected exact ${RUNTIME_VERSION}`);
  });

  it.each(["0.87.1", "^1.0.1", "latest"])("rejects a mixed or unpinned dependency: %s", (version) => {
    expect(() => validatePiVersionPolicy([{ path: "core/package.json", manifest: {
      dependencies: { "@earendil-works/pi-ai": version },
    } }])).toThrow(`expected exact ${PI_VERSION}`);
  });

  it("pins Chord independently and refuses retired transports even at the SDK version", () => {
    expect(validatePiVersionPolicy([{ path: "package.json", manifest: {
      dependencies: { "@earendil-works/chord": CHORD_VERSION },
    } }])).toEqual({ version: PI_VERSION, declarations: 1 });
    for (const name of ["pi-client", "pi-protocol", "pi-server"]) {
      expect(() => validatePiVersionPolicy([{ path: "package.json", manifest: {
        dependencies: { [`@earendil-works/${name}`]: PI_VERSION },
      } }])).toThrow("is retired");
    }
  });

  it("includes tooling/optional Pi packages without imposing the policy on unrelated dependencies", () => {
    expect(validatePiVersionPolicy([{ path: "package.json", manifest: {
      devDependencies: { "@earendil-works/pi-schema": PI_VERSION, vitest: "^4.0.0" },
      optionalDependencies: { "@earendil-works/pi-tui": PI_VERSION },
    } }])).toEqual({ version: PI_VERSION, declarations: 2 });
  });
});
