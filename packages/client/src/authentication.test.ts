import { afterEach, expect, it, vi } from "vitest";
import { checkPasswordResponse, onPasswordRequired, PasswordRequiredError } from "./authentication.js";
import { coreFetch } from "./index.js";
import { fetchLifecycleStatus } from "./lifecycle.js";

afterEach(() => vi.unstubAllGlobals());

it("reports expired host authentication for core and lifecycle requests without replaying either request", async () => {
  const required = vi.fn();
  const unsubscribe = onPasswordRequired(required);
  const request = vi.fn(async () => Response.json({ error: "password_required" }, { status: 401 }));
  vi.stubGlobal("fetch", request);
  try {
    await expect(coreFetch("http://localhost/app/config", { method: "PATCH" })).rejects.toBeInstanceOf(PasswordRequiredError);
    await expect(fetchLifecycleStatus()).rejects.toBeInstanceOf(PasswordRequiredError);
    expect(required).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenCalledTimes(2);
  } finally { unsubscribe(); }
});

it("does not mistake provider or Tailnet access failures for an expired password session", async () => {
  const required = vi.fn();
  const unsubscribe = onPasswordRequired(required);
  try {
    for (const error of ["invalid_api_key", "tailscale_identity_required"]) {
      const response = Response.json({ error }, { status: 401 });
      await checkPasswordResponse(response);
      expect(await response.json()).toEqual({ error });
    }
    expect(required).not.toHaveBeenCalled();
  } finally { unsubscribe(); }
});
