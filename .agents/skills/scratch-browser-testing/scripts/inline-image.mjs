const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");

export default {
  async run({ page, origin }) {
    console.log("Checking fresh chat and file picker");
    await page.goto(origin);
    await page.getByRole("button", { name: "New chat", exact: true }).click();
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Attach files", exact: true }).click();
    await (await chooser).setFiles({ name: "scratch.png", mimeType: "image/png", buffer: png });

    console.log("Checking inline thumbnail, preview, and draft restoration");
    const thumbnail = page.getByRole("button", { name: "View scratch.png", exact: true });
    await thumbnail.locator("img").waitFor({ state: "visible" });
    await thumbnail.click();
    const preview = page.getByRole("dialog", { name: "scratch.png" });
    await preview.getByRole("img", { name: "scratch.png" }).waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await preview.waitFor({ state: "hidden" });
    await page.reload({ waitUntil: "domcontentloaded" });
    await thumbnail.waitFor({ state: "visible" });
    await page.getByRole("button", { name: "Remove scratch.png", exact: true }).click();
    await thumbnail.waitFor({ state: "hidden" });
  },
};
