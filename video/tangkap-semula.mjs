// node video/tangkap-semula.mjs: photograph again, at a narrower width and twice the pixel density, the batches that
// video/tangkap.mjs created (from assets/shots/log.json), so their text stays readable in a 1080p frame. Presses nothing.
import { chromium } from "@playwright/test";
import { readFileSync } from "node:fs";

const url = process.env.ARUS_URL ?? "https://arus.sasateguh.com";
const out = new URL("./assets/shots/", import.meta.url).pathname;
const log = JSON.parse(readFileSync(out + "log.json", "utf8"));
const [honest, lie1, lie2, lie3] = [log.honest, log.presses[1].batch, log.presses[2].batch, log.presses[3].batch];
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 980, height: 1200 }, deviceScaleFactor: 2, colorScheme: "light" });
await p.goto(`${url}/?lang=en`, { waitUntil: "networkidle" });
await p.waitForSelector(".batch");
await p.waitForTimeout(1500);
for (const [i, name] of [[honest, "batch-settled.png"], [lie1, "lie-inflate.png"], [lie2, "lie-forge.png"], [lie3, "lie-hide.png"]]) {
  const card = p.locator(".batch", { has: p.locator("h3", { hasText: new RegExp(`^Batch ${i}$`) }) });
  await card.scrollIntoViewIfNeeded();
  await card.screenshot({ path: out + name });
}
await p.locator('[data-view="1"]').click();
await p.waitForTimeout(4000);
await p.locator("#da").scrollIntoViewIfNeeded();
await p.waitForTimeout(1000);
await p.locator("#da").screenshot({ path: out + "da.png" });
await b.close();
console.log("reshot", honest, lie1, lie2, lie3);
