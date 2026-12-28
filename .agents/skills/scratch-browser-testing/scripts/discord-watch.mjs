import assert from "node:assert/strict";

// Presentation fixture only. The real renderer handles the chip, popover and invalidation.
// No Discord source, subscription, Vault key or network account is created.
export default {
  async run({ page, origin, createChat, capture }) {
    const chat = await createChat();
    const path = `/app/sessions/${encodeURIComponent(chat)}/subscriptions`;
    const watch = {
      id: "00000000-0000-4000-8000-000000000001", revision: 1, name: "Discord · #general",
      source: "discord.message", params: { channel: "123456789012345678" }, mode: "live",
      filtered: true, pending: 0, expiresAt: null, retryAt: null, status: "listening",
    };
    let pauses = 0;
    const matches = url => url.origin === origin && url.pathname === path;
    await page.route(url => matches(url) || (url.origin === origin && url.pathname === `${path}/pause`), route => {
      const request = route.request();
      if (matches(new URL(request.url())) && request.method() === "GET") return route.fulfill({ json: [watch] });
      if (new URL(request.url()).pathname !== `${path}/pause` || request.method() !== "POST") return route.abort();
      const proof = request.postDataJSON();
      if (proof?.id !== watch.id || proof.revision !== watch.revision || watch.status !== "listening") {
        return route.fulfill({ status: 409, json: { error: "Watch changed" } });
      }
      pauses++;
      watch.revision++;
      watch.status = "paused";
      return route.fulfill({ status: 204 });
    });
    const chip = page.getByRole("button", { name: "1 watch for this chat", exact: true });
    const panel = page.locator('[data-semantic-id="subscription-watches"]');
    const card = status => panel.locator(`[data-semantic-id="subscription-watch"][data-status="${status}"]`);
    const show = async (name, target) => {
      console.log(`Checking ${name}`);
      await target.waitFor({ state: "visible" });
      await capture?.(name);
    };
    await page.goto(`${origin}/?chat=${encodeURIComponent(chat)}`);
    await show("01-chip", chip);
    assert.equal(await panel.count(), 0);
    await chip.click();
    await show("02-watching", card("listening"));
    await panel.getByRole("button", { name: "Pause Discord · #general", exact: true }).click();
    await show("03-paused", card("paused"));
    assert.equal(pauses, 1);
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden" });

    // Wait for a positive client render before asserting absence on the narrow viewport.
    await page.setViewportSize({ width: 390, height: 844 });
    await show("04-small", chip);
    await chip.click();
    await show("05-small-paused", card("paused"));
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden" });
    watch.expiresAt = Date.now() + 2500;
    watch.revision++;
    await page.reload({ waitUntil: "domcontentloaded" });
    await chip.waitFor({ state: "visible" });
    await chip.waitFor({ state: "detached" });
    assert.equal(await panel.count(), 0);
    await show("06-expired", page.getByTestId("composer-input"));
  },
};
