import { expect, it } from "vitest";
import { resolveScene, scenes } from "./workspace-theme.js";

it("restores stable theme preferences and falls back to Aurora for unknown or missing scenes", () => {
  for (const scene of scenes) expect(resolveScene(scene.id)).toBe(scene);
  expect(resolveScene(null).id).toBe("aurora");
  expect(resolveScene("dark").id).toBe("aurora");
  expect(resolveScene("https://example.com/art")).toBe(scenes[0]);
});
