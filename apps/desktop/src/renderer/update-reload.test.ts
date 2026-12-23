// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { reloadForUpdate } from "./api.js";
import { registerRefreshDraftSaver } from "./refresh-drafts.js";

afterEach(() => { window.sessionStorage.clear(); vi.restoreAllMocks(); });

it("reloads once per newer Promi, saving drafts first, and never for a matching page", () => {
  const reload = vi.fn();
  vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, reload });
  const flush = vi.fn(), unregister = registerRefreshDraftSaver(flush);
  try {
    expect(reloadForUpdate("gen-2", "gen-2")).toBe(false);
    expect(reloadForUpdate("gen-2", "gen-1")).toBe(true);
    expect(flush).toHaveBeenCalledOnce();
    expect(reload).toHaveBeenCalledOnce();
    // Still stale after that reload: stop and let the page show "Promi was updated".
    expect(reloadForUpdate("gen-2", "gen-1")).toBe(false);
    expect(reloadForUpdate("gen-3", "gen-1")).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  } finally { unregister(); }
});
