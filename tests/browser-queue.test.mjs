import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright-core"));
} catch (error) {
  if (error.code !== "MODULE_NOT_FOUND" || process.env.PLAYWRIGHT_MODULE) throw error;
}
const dist = fileURLToPath(new URL("../dist/browser/", import.meta.url));
const origin = "https://toaudio.test";
const pending = `export class Wllama {
  async loadModel() {}
  getNumThreads() { return 4; }
  createChatCompletion(options) {
    window.addEventListener("test-first-token", () => options.onData({
      choices: [{ delta: { content: "{" } }], timings: { predicted_per_second: 3.1 },
    }), { once: true });
    return new Promise(() => {});
  }
}`;

test("deleting a running book releases the device before its first model token", {
  skip: !chromium && "Install playwright-core and build the browser site to run this test",
  timeout: 45000,
}, async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH,
    args: ["--disable-crashpad-for-testing", "--disable-breakpad"],
  });
  try {
    const context = await browser.newContext({ serviceWorkers: "block" });
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      const headers = {
        "Access-Control-Allow-Origin": "*",
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Embedder-Policy": "credentialless",
      };
      if (url.origin === origin) {
        const name = path.basename(url.pathname) || "index.html";
        const body = await readFile(path.join(dist, name));
        const mime = { ".html": "text/html", ".mjs": "text/javascript", ".js": "text/javascript", ".css": "text/css" };
        return route.fulfill({ headers, body, contentType: mime[path.extname(name)] || "application/octet-stream" });
      }
      if (url.pathname.endsWith("/esm/index.js"))
        return route.fulfill({ headers, contentType: "text/javascript", body: pending });
      if (url.pathname.endsWith(".gguf"))
        return route.fulfill({ headers, body: "model fixture" });
      return route.abort();
    });
    const page = await context.newPage();
    const observer = await context.newPage();
    for (const tab of [page, observer]) {
      await tab.goto(origin);
      await tab.locator("#voice option").first().waitFor({ state: "attached" });
    }
    async function add(name) {
      await page.locator("#file").setInputFiles({
        name, mimeType: "text/plain",
        buffer: Buffer.from("The moon rose above the river. The crew watched the water in silence."),
      });
      await page.locator("#make").click();
      return page.locator("article").filter({ has: page.getByRole("heading", { name, exact: true }) });
    }
    const first = await add("First.txt");
    await first.getByText(/Processing prompt · [1-9]\d*s elapsed/).waitFor({ timeout: 12000 });
    assert.doesNotMatch(await first.innerText(), /Bonsai ready/);
    assert.match(await first.innerText(), /Bonsai proofreading|Directing chapter/);
    const activeFrame = page.frames().find(f => f.url().includes("/conversion."));
    await activeFrame.evaluate(() => window.dispatchEvent(new Event("test-first-token")));
    await first.getByText(/Generating response · .*3\.1 tok\/s/).waitFor();
    const next = await add("Second.txt");
    await next.getByText("Queued", { exact: true }).waitFor();
    await next.getByRole("button", { name: "Pause" }).click();
    await next.getByText("Paused", { exact: true }).waitFor({ timeout: 3000 });
    await next.getByRole("button", { name: "Resume" }).click();
    await next.getByText("Queued", { exact: true }).waitFor({ timeout: 3000 });
    const remote = observer.locator("article").filter({ has: observer.getByRole("heading", { name: "First.txt", exact: true }) });
    await remote.getByRole("button", { name: "Delete First.txt" }).click();
    await observer.locator("#confirm-delete").click();
    await first.waitFor({ state: "detached" });
    await next.getByText(/Processing prompt/).waitFor({ timeout: 5000 });
    assert.equal(page.frames().filter(f => f.url().includes("/conversion.")).length, 1);
    await next.getByRole("button", { name: "Pause" }).click();
    await next.getByText("Paused", { exact: true }).waitFor();
    assert.equal(page.frames().length, 1);
    await next.getByRole("button", { name: "Resume" }).click();
    await next.getByText(/Processing prompt/).waitFor({ timeout: 5000 });
    await next.getByRole("button", { name: "Delete Second.txt" }).click();
    await page.locator("#confirm-delete").click();
    const third = await add("Third.txt");
    await third.getByText(/Processing prompt/).waitFor({ timeout: 5000 });
    const holds = await page.evaluate(() => navigator.locks.query());
    assert.equal(holds.held.filter(l => l.name === "toaudio-device").length, 1);
    assert.equal(holds.pending.length, 0);
  } finally {
    await browser.close();
  }
});
