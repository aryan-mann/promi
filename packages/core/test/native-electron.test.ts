import { describe, expect, it } from "vitest";
import { parseNativeElectronCallback } from "../src/features/desktop/electron.js";

const token = "SYNTHETIC_".repeat(5);
describe("private native desktop launch input (pure validation, not integration)", () => {
  it("permits only an exact loopback invoke endpoint and paired host token", () => {
    expect(parseNativeElectronCallback(undefined, undefined)).toBeUndefined();
    expect(parseNativeElectronCallback("http://127.0.0.1:32123/invoke", token)).toEqual({ url: "http://127.0.0.1:32123/invoke", token });
    for (const url of ["http://localhost:32123/invoke", "http://[::1]:32123/invoke", "https://127.0.0.1:32123/invoke", "http://127.0.0.1:65536/invoke", "http://127.0.0.1:32123/other", "http://127.0.0.1:32123/invoke?token=secret", "http://user@127.0.0.1:32123/invoke", "http://127.0.0.1:32123/invoke#fragment", "http://127.1:32123/invoke", "http://127.0.0.1:0/invoke"]) {
      expect(() => parseNativeElectronCallback(url, token)).toThrow("Invalid private Electron callback configuration");
    }
    expect(() => parseNativeElectronCallback(undefined, token)).toThrow();
    expect(() => parseNativeElectronCallback("http://127.0.0.1:32123/invoke", undefined)).toThrow();
    expect(() => parseNativeElectronCallback("http://127.0.0.1:32123/invoke", "secret\r\nHeader: injected")).toThrow();
  });
});
