// node video/tangkap.mjs: the film's captures, from the live site. It presses the real buttons (testnet transactions):
// one honest hour, then each of the three lies, and photographs each batch once the watchtower has acted on it.
// assets/shots/log.json records what each press returned and which batch each picture shows.
import { chromium } from "@playwright/test";
import { writeFileSync } from "node:fs";

const url = process.env.ARUS_URL ?? "https://arus.sasateguh.com";
const out = new URL("./assets/shots/", import.meta.url).pathname;
const log = { at: new Date().toISOString(), presses: [] };
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1920, height: 1080 }, colorScheme: "light" });
await p.goto(`${url}/?lang=en`, { waitUntil: "networkidle" });
await p.waitForSelector(".batch");
await p.waitForTimeout(1500);
await p.screenshot({ path: out + "hero.png" });
await p.locator(".day").screenshot({ path: out + "day-public.png" });

const state = () => p.evaluate(async () => (await (await fetch("/api/state", { cache: "no-store" })).json()));
async function ready() {
  for (;;) {
    const s = await state();
    if (!s.run.busy && (s.run.cooldownUntil ?? 0) <= s.now) return;
    await p.waitForTimeout(3000);
  }
}
async function press(kind, until) {
  await ready();
  const before = (await state()).batches[0].index;
  await p.reload({ waitUntil: "networkidle" });
  await p.locator(`[data-run=${kind}]`).click();
  log.presses.push({ kind, at: new Date().toISOString() });
  for (;;) {
    await p.waitForTimeout(3000);
    const s = await state();
    const top = s.batches[0];
    if (top.index > before && until(top)) {
      log.presses.at(-1).batch = top.index;
      log.presses.at(-1).status = top.status;
      log.presses.at(-1).watchtower = top.watchtower;
      return top.index;
    }
  }
}
async function shootBatch(index, name) {
  await p.reload({ waitUntil: "networkidle" });
  await p.waitForTimeout(1200);
  const card = p.locator(".batch", { has: p.locator("h3", { hasText: new RegExp(`^Batch ${index}$`) }) });
  await card.scrollIntoViewIfNeeded();
  await card.screenshot({ path: out + name });
}

const honest = await press("none", (t) => t.watchtower && t.watchtower.tx);
await shootBatch(honest, "batch-attested.png");
const lie1 = await press("inflate", (t) => t.status === "Rejected");
await shootBatch(lie1, "lie-inflate.png");
const lie2 = await press("forge", (t) => t.status === "Rejected");
await shootBatch(lie2, "lie-forge.png");
const lie3 = await press("hide", (t) => t.status === "Rejected");
await shootBatch(lie3, "lie-hide.png");
// the honest batch: wait for its receipt and withdrawals
for (;;) {
  const s = await state();
  const h = s.batches.find((x) => x.index === honest);
  if (h.status === "Finalized" && h.withdrawals.length) break;
  await p.waitForTimeout(4000);
}
await shootBatch(honest, "batch-settled.png");
log.honest = honest;

await p.locator('[data-view="1"]').click();
await p.waitForTimeout(4000);
await p.locator(".day").screenshot({ path: out + "day-house2.png" });
await p.locator("#da").scrollIntoViewIfNeeded();
await p.waitForTimeout(1500);
await p.locator("#da").screenshot({ path: out + "da.png" });
await p.locator('[data-view="-1"]').click();
await p.goto(`${url}/?lang=en`, { waitUntil: "networkidle" });
await p.waitForTimeout(1500);
await p.screenshot({ path: out + "hero-after.png" });
writeFileSync(out + "log.json", JSON.stringify(log, null, 2) + "\n");
await b.close();
console.log(JSON.stringify(log));
