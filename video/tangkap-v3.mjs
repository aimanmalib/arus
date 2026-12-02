// node video/tangkap-v3.mjs [hero] [batches] [da] [native] [drill]: the captures for film v3 (2 December 2026), from the
// live page on contract v3. One button is pressed: the classical-key drill (#drill-run), whose five attempts the chain
// and the contract refuse, so it spends nothing. Everything else is read-only: the hero, the batch cards of the honest
// hour and the three lies (already on chain, found by their kind in /api/state), House 2's opened envelope next to the
// published data (a view switch on the page), the drill's result and the native rollup section.
import { chromium } from "@playwright/test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const url = process.env.ARUS_URL ?? "https://arus.sasateguh.com";
const out = new URL("./assets/shots/", import.meta.url).pathname;
const only = process.argv.slice(2);
const want = (k) => !only.length || only.includes(k);
// One log for every run: a run that re-shoots some captures keeps the record of the others.
const logPath = out + "log-v3.json";
const log = existsSync(logPath) ? JSON.parse(readFileSync(logPath, "utf8")) : {};
Object.assign(log, { at: new Date().toISOString(), url });
const b = await chromium.launch();

if (want("hero")) {
  // The top of the page at 1920×1080, cut above the film link (its length is the film's own, which this film changes).
  const p = await b.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 2, colorScheme: "light" });
  await p.goto(`${url}/?lang=en`, { waitUntil: "networkidle" });
  await p.waitForSelector("#strip .cell");
  await p.waitForTimeout(2500);
  const film = await p.locator("p.film").boundingBox();
  const wrap = await p.locator("header .wrap").boundingBox();
  const clip = { x: Math.max(0, Math.floor(wrap.x - 20)), y: 0, width: Math.ceil(wrap.width + 40), height: Math.floor(film.y - 6) };
  await p.screenshot({ path: out + "hero-v3.png", clip });
  log.hero = { clip };
  await p.close();
}

const p = await b.newPage({ viewport: { width: 980, height: 1200 }, deviceScaleFactor: 2, colorScheme: "light" });
await p.goto(`${url}/?lang=en`, { waitUntil: "networkidle" });
await p.waitForSelector(".batch");
await p.waitForTimeout(1500);

if (want("batches")) {
  const st = await (await p.request.get(`${url}/api/state`)).json();
  const byKind = (k, status) => st.batches.filter((x) => (x.tamper ?? "none") === k && x.status === status).map((x) => Number(x.index));
  const honest = Math.min(...byKind("none", "Finalized").filter((i) => (st.batches.find((x) => Number(x.index) === i).withdrawals ?? []).length > 0));
  const lies = { inflate: Math.max(...byKind("inflate", "Rejected")), forge: Math.max(...byKind("forge", "Rejected")), hide: Math.max(...byKind("hide", "Rejected")) };
  const card = (i) => p.locator(".batch", { has: p.locator("h3", { hasText: new RegExp(`^Batch ${i}$`) }) });
  for (const [i, name] of [[honest, "batch-settled-v3.png"], [lies.inflate, "lie-inflate-v3.png"], [lies.forge, "lie-forge-v3.png"], [lies.hide, "lie-hide-v3.png"]]) {
    await card(i).scrollIntoViewIfNeeded();
    await card(i).screenshot({ path: out + name });
  }
  // The honest card down to the watchtower's attestation: the moment "Run the next hour" shows first.
  const c = card(honest);
  await c.scrollIntoViewIfNeeded();
  const box = await c.boundingBox();
  const att = await c.locator("ol.steps > li").nth(1).boundingBox();
  await p.screenshot({ path: out + "batch-attested-v3.png", clip: { x: box.x, y: box.y, width: box.width, height: Math.ceil(att.y + att.height - box.y + 2) } });
  log.batches = { contract: st.contract.address, honest, ...lies };
}

if (want("da")) {
  await p.locator('[data-view="1"]').click();
  await p.locator("#da").scrollIntoViewIfNeeded();
  // Wait for the browser's own signature check (key from the chain's x/pqc registry).
  await p.locator(".pane.own .readings .ok", { hasText: "checked in this browser" }).nth(3).waitFor({ timeout: 60_000 });
  await p.waitForTimeout(800);
  await p.locator("#da").screenshot({ path: out + "da-v3.png" });
  log.da = { batch: await p.locator(".pane.pub h3").first().textContent() };
}

if (want("native")) {
  await p.locator("#native").scrollIntoViewIfNeeded();
  await p.locator("#native-body .native-list li").first().waitFor({ timeout: 60_000 });
  await p.waitForTimeout(800);
  await p.locator("#native").screenshot({ path: out + "native.png" });
  log.native = { rows: await p.locator("#native-body .native-list li").allTextContents() };
}

if (want("drill")) {
  await p.locator("#drill").scrollIntoViewIfNeeded();
  const pressedAt = new Date().toISOString();
  await p.locator("#drill-run").click();
  await p.locator("#drill-list .drill-sum").waitFor({ timeout: 180_000 });
  await p.waitForTimeout(800);
  await p.locator("#drill").screenshot({ path: out + "drill.png" });
  const last = await (await p.request.get(`${url}/api/drill`)).json();
  log.drill = { pressedAt, result: last.last };
}

await b.close();
writeFileSync(logPath, JSON.stringify(log, null, 2) + "\n");
console.log(JSON.stringify({ hero: log.hero, da: log.da, nativeRows: log.native?.rows?.length, drill: log.drill && { at: log.drill.result?.at, allRefused: log.drill.result?.allRefused, tries: log.drill.result?.tries?.length } }));
