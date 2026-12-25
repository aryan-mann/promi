import { expect, it } from "vitest";
import { selectedStylesheet } from "./plugin-styles.js";
import { pluginThemeId, resolveScene, scenes } from "./workspace-theme.js";

it("restores stable theme preferences and falls back to Aurora for unknown or missing scenes", () => {
  for (const scene of scenes) expect(resolveScene(scene.id)).toBe(scene);
  expect(resolveScene(null).id).toBe("aurora");
  expect(resolveScene("dark").id).toBe("aurora");
  expect(resolveScene("https://example.com/art")).toBe(scenes[0]);
});

it("selects exactly one enabled stylesheet and keeps plugin names separate from built-ins", () => {
  const styles = [
    { plugin: "canopy", generation: "1234567890123456" },
    { plugin: "dawn", generation: "1234567890123456" },
  ] as const;
  expect(selectedStylesheet(styles, "canopy")).toBeUndefined();
  expect(selectedStylesheet(styles, pluginThemeId("canopy"))).toBe(styles[0]);
  expect(selectedStylesheet(styles, pluginThemeId("dawn"))).toBe(styles[1]);
  expect(selectedStylesheet(styles, pluginThemeId("removed"))).toBeUndefined();
});
