import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it } from "vitest";
import { ModelCatalogRefresh, modelRefreshSummary } from "./ModelCatalogRefresh.js";

it("offers explicit all-provider and provider-scoped refresh actions", () => {
  const client = new QueryClient();
  try {
    const render = (provider?: { id: string; name: string }) => renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(ModelCatalogRefresh, { provider })));
    expect(render()).toContain('aria-label="Refresh all model lists"');
    expect(render()).toContain("Refresh all");
    expect(render({ id: "anthropic", name: "Anthropic" })).toContain('aria-label="Refresh Anthropic models"');
  } finally { client.clear(); }
});

it("distinguishes refreshed, skipped and failed lists instead of reporting a partial failure as success", () => {
  expect(modelRefreshSummary({ aborted: false, providers: [{ id: "one", name: "One", status: "refreshed" }] })).toBe("Model list refreshed.");
  expect(modelRefreshSummary({ aborted: false, providers: [{ id: "one", name: "One", status: "skipped", message: "Connect first." }] })).toBe("Connect first.");
  expect(modelRefreshSummary({ aborted: false, providers: [
    { id: "one", name: "One", status: "refreshed" },
    { id: "two", name: "Two", status: "failed" },
    { id: "three", name: "Three", status: "skipped" },
  ] })).toContain("1 refreshed, 1 skipped");
  expect(modelRefreshSummary({ aborted: true, providers: [{ id: "one", name: "One", status: "failed", message: "Refresh cancelled; kept the cached list." }] })).toContain("cancelled");
});
