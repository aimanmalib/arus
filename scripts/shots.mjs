// node scripts/shots.mjs [url] [outdir]: desktop (Chromium) and iPhone 13 (WebKit) screenshots, EN and BM.
import { chromium, webkit, devices } from "@playwright/test";
const url = process.argv[2] ?? "http://127.0.0.1:8787/";
const out = process.argv[3] ?? "state/shots";
const runs = [
  { name: "desktop", browser: chromium, ctx: { viewport: { width: 1360, height: 900 }, deviceScaleFactor: 1 } },
  { name: "iphone13", browser: webkit, ctx: { ...devices["iPhone 13"] } },
];
for (const r of runs) {
  const b = await r.browser.launch();
  for (const lang of ["en", "ms"]) {
    const p = await (await b.newContext(r.ctx)).newPage();
    const errors = [];
    p.on("pageerror", (e) => errors.push(String(e)));
    p.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await p.goto(`${url}?lang=${lang}`, { waitUntil: "networkidle", timeout: 60000 });
    await p.waitForSelector(".batch", { timeout: 60000 });
    await p.waitForTimeout(1500);
    await p.screenshot({ path: `${out}/${r.name}-${lang}.png`, fullPage: true });
    const overflow = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    console.log(r.name, lang, "overflow", overflow, "errors", errors.length ? errors : "none");
  }
  await b.close();
}
