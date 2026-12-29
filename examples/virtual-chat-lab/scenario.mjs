import assert from "node:assert/strict";
import { fauxAssistantMessage } from "../../packages/runtime/dist/models.mjs";
import { prepare } from "./host.mjs";
let host;
export default {
  async prepare() {
    host = await prepare();
    return host.close;
  },
  async run({ page, origin, createChat, capture, faux }) {
    let stage = "mount";
    const step = (name) => {
      stage = name;
      console.log("Check:", name);
    };
    const button = (name) => page.getByRole("button", { name, exact: true });
    const sidebar = async () => {
      const toggle = page.getByTestId("toggle-chats");
      if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
      await page.locator(".linked-rows").waitFor();
    };
    const connected = () => page.locator("[data-phase=ready]").waitFor();
    const send = async (text) => {
      await page.locator(".term-viewport .xterm-screen").click();
      await page.keyboard.type(text, { delay: 30 });
      await page.keyboard.press("Enter");
    };
    const rendered = async (phrase) =>
      page.waitForFunction(
        (needle) =>
          document.querySelector(".term-viewport .xterm-rows")?.textContent?.replace(/\s+/g, "").includes(needle),
        phrase.replace(/\s+/g, ""),
        { timeout: 14000 },
      );
    let promiSends = 0;
    page.on("request", (req) => {
      if (req.method() === "POST" && /\/sessions\/[^/]+\/messages/.test(new URL(req.url()).pathname)) promiSends++;
    });
    try {
      await host.install(page, origin);
      const chat = await createChat();
      // This scripted provider is the only source of links in the scratch renderer.
      const ask = async (pane) => {
        const question = `Link the ${pane} pane`;
        const answer = `${pane} is in Chats.`;
        faux.setResponses([context => {
          if (!JSON.stringify(context.messages.at(-1)).includes(question)) return fauxAssistantMessage("No link requested.");
          assert(host.catalog("POST", { kind: "link", pane }));
          return fauxAssistantMessage(answer);
        }]);
        await page.goto(`${origin}/?chat=${chat}`);
        const composer = page.getByTestId("composer-input").first();
        await composer.waitFor();
        const previous = await page.getByText(answer, {exact: true}).count();
        await composer.fill(question);
        await page.getByTestId("composer-send").first().click();
        await page.getByText(answer, {exact: true}).nth(previous).waitFor();
        await sidebar();
        promiSends = 0;
      };
      step("Ask in a normal chat to link Codex");
      await ask("Codex");
      await button("Codex").waitFor();
      await page.waitForFunction(() => document.querySelector(".chat-panel")?.getBoundingClientRect().left >= 400);
      await capture?.("01-link");
      await button("Codex").click();
      step("Open real Codex terminal");
      await connected();
      await rendered("OpenAI Codex");
      assert.equal(host.links().length, 1);
      assert.equal(await page.getByTestId("composer-input").count(), 0);
      step("Type into the terminal itself");
      await send("Check the terminal link");
      await rendered("Link confirmed. Your message reached the Codex pane.");
      await connected();
      assert.deepEqual(host.replies.requests, [true]);
      assert.equal(promiSends, 0);
      assert.equal(host.turn(), 1);
      await sidebar();
      await capture?.("02-codex");
      step("Open an independent echo pane");
      await ask("Echo test");
      await button("Echo test").click();
      await connected();
      await rendered("Ready for input.");
      await send("hello");
      await rendered("Received: hello");
      assert.equal(promiSends, 0);
      step("Return to Codex");
      await sidebar();
      await button("Codex").click();
      await connected();
      await rendered("Link confirmed.");
      step("Rename and pin");
      await button("Linked chat actions").click();
      await page.getByRole("menuitem", { name: "Rename" }).click();
      await page.getByLabel("Chat title", { exact: true }).fill("Codex · workspace");
      await button("Save").click();
      await page.getByText("Codex · workspace", { exact: true }).first().waitFor();
      await button("Linked chat actions").click();
      await page.getByRole("menuitem", { name: "Pin" }).click();
      await page.getByRole("menuitem", { name: "Pin" }).waitFor({ state: "hidden" });
      step("Cold reopen via URL");
      await page.reload();
      await connected();
      await rendered("Link confirmed.");
      assert.equal(host.links()[0].pinned, true);
      step("Phone layout");
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForFunction(() => document.querySelector(".xterm-screen")?.clientWidth < 390);
      await page.waitForFunction(() => [...document.querySelectorAll(".xterm-rows>div")].some(
        el => /^(the )?(Codex )?pane\./.test(el.textContent.trim())));
      assert(host.pane().cols < 60);
      await capture?.("03-mobile");
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.emulateMedia({ colorScheme: "dark" });
      await page.locator("html[data-theme=dark]").waitFor();
      await sidebar();
      await page.waitForFunction(() => document.querySelector(".linked-page")?.getBoundingClientRect().left >= 400);
      await rendered("Your message reached the Codex pane.");
      await capture?.("04-dark");
      step("Archive detaches without stopping Codex");
      await button("Linked chat actions").click();
      await page.getByRole("menuitem", { name: "Archive link" }).click();
      await page.locator(".term-viewport").waitFor({ state: "detached" });
      assert(host.valid([...host.targets.values()][0]));
      step("Restore through chat");
      await ask("Codex");
      await button("Codex · workspace").click();
      await connected();
      await rendered("Link confirmed.");
      assert.equal(host.links().length, 2);
      step("Pane exit disables input");
      await sidebar();
      await button("Echo test").click();
      await connected();
      await rendered("Received: hello");
      await send("finish");
      await page.locator("[data-phase=ended]").waitFor();
      assert.equal(await page.getByTestId("composer-input").count(), 0);
      await capture?.("06-ended");
      assert.deepEqual(host.replies.requests, [true]);
      assert.equal(promiSends, 0);
      assert.equal(host.turn(), 1);
      assert.equal(promiSends, 0);
      step("Open normal chat with no linked view");
      await page.goto(`${origin}/?chat=${chat}`);
      await page.getByTestId("composer-input").first().waitFor();
      assert.equal(await page.locator(".term-viewport").count(), 0);
    } catch (error) {
      console.log(
        "Test viewport",
        host.pane().cols,
        host.pane().rows,
        await page
          .locator(".xterm-rows>div")
          .evaluateAll((els) => els.map((el) => el.textContent.trim().length).filter((n) => n > 0)),
      );
      console.error("Failed check:", stage, error.name);
      throw error;
    }
  },
};
