import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { Button, Image, Images, Progress, Slider, Switch, Tabs } from "./ui.js";

it("resolves only supplied image keys, without a path or srcSet fallback", () => {
  const value = { "/photos/shared.png": "data:image/png;base64,AA==" };
  const render = (path: string) => renderToStaticMarkup(createElement(Images, { value },
    createElement(Image, { path, alt: "Snapshot", ...{ srcSet: "unlisted.png 2x" } })));
  const image = render("/photos/shared.png");
  expect(image).toContain('src="data:image/png;base64,AA=="');
  expect(image).not.toContain("unlisted");
  for (const missing of ["/photos/other.png", "constructor", "https://example.org/pic"]) {
    expect(render(missing)).not.toContain("<img");
    expect(render(missing)).toContain("Snapshot");
  }
});

it("keeps control semantics and the selected panel in the authored content", () => {
  const markup = renderToStaticMarkup(createElement("section", null,
    createElement(Button, null, "Refresh"),
    createElement(Slider, { "aria-label": "Volume", defaultValue: 45 }),
    createElement(Switch, { "aria-label": "Sound", defaultChecked: true }),
    createElement(Progress, { "aria-label": "Progress", value: 35 }),
    createElement(Tabs, { "aria-label": "Details", defaultValue: "b", items: [
      { value: "a", label: "One", content: "Hidden panel" },
      { value: "b", label: "Two", content: "Selected panel" },
    ] }),
  ));
  expect(markup).toContain('type="button"');
  expect(markup).toContain('type="range"');
  expect(markup).toContain('role="switch"');
  expect(markup).toContain('max="100"');
  expect(markup).toContain('role="tablist"');
  expect(markup).toContain("Selected panel");
  expect(markup).not.toContain("Hidden panel");
});
