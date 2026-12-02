// node scripts/brand.mjs: logo, README screenshots, the 16:9 cover and the link preview, all from the real page.
import { chromium, webkit, devices } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";

const url = process.env.ARUS_URL ?? "https://arus.sasateguh.com";
const b = await chromium.launch();

// logo from the favicon
{
  const p = await b.newPage({ viewport: { width: 512, height: 512 } });
  await p.setContent(`<body style="margin:0">${readFileSync("web/favicon.svg", "utf8").replace("<svg ", '<svg width="512" height="512" ')}</body>`);
  await p.screenshot({ path: "brand/logo-512.png", omitBackground: true });
}

// desktop screenshot (light), top of the page
const desk = await b.newPage({ viewport: { width: 1440, height: 1000 }, colorScheme: "light" });
await desk.goto(`${url}/?lang=en`, { waitUntil: "networkidle" });
await desk.waitForSelector(".batch");
await desk.waitForTimeout(1200);
await desk.screenshot({ path: "docs/images/screenshot-desktop.png" });
const day = await desk.locator(".day").screenshot({ path: "state/day.png" });
await desk.locator(".batches").scrollIntoViewIfNeeded();
await desk.locator("#batches > li:nth-child(-n+3)").first().screenshot({ path: "state/batch.png" });

// cover 1920x1080 and link preview 1200x630, composed around the real replay-day panel
const dayB64 = Buffer.from(day).toString("base64");
const card = (w, h, scale) => `<!doctype html><html><head><style>
@font-face{font-family:A;src:url(data:font/woff2;base64,${readFileSync("web/fonts/archivo-wdth.woff2").toString("base64")}) format("woff2-variations");font-weight:100 900;font-stretch:62% 125%}
body{margin:0;width:${w}px;height:${h}px;background:#edf1e8;color:#17231c;font-family:A;display:grid;grid-template-columns:${Math.round(w * 0.38)}px 1fr;align-items:center;gap:${Math.round(48 * scale)}px;padding:0 ${Math.round(80 * scale)}px;box-sizing:border-box;overflow:hidden}
h1{font-size:${Math.round(230 * scale)}px;font-stretch:62%;font-weight:800;line-height:.8;margin:0 0 ${Math.round(28 * scale)}px -6px;letter-spacing:-.015em}
p{font-size:${Math.round(38 * scale)}px;line-height:1.25;margin:0 0 ${Math.round(28 * scale)}px;font-stretch:88%;font-weight:600}
ul{list-style:none;padding:0;margin:0;font-size:${Math.round(25 * scale)}px;line-height:1.35}
li{margin:0 0 ${Math.round(12 * scale)}px;padding-left:${Math.round(26 * scale)}px;position:relative}
li:before{content:"";position:absolute;left:0;top:.42em;width:${Math.round(12 * scale)}px;height:${Math.round(12 * scale)}px;border-radius:3px;background:#e9a92a}
li.b:before{background:#2f5a8f} li.g:before{background:#26703f}
img{width:100%;border-radius:${Math.round(22 * scale)}px;box-shadow:0 1px 0 #b7c3ad}
small{display:block;margin-top:${Math.round(26 * scale)}px;font-size:${Math.round(20 * scale)}px;color:#4f5e54}
</style></head><body><div><h1>Arus</h1><p>A post-quantum rollup for smart-meter data</p>
<ul><li>Meters sign every 15-minute reading with ML-DSA-87</li><li class="b">Readings sealed with ML-KEM-1024</li><li class="g">Signed batches, a watchtower that proves lies on chain, settlement receipts</li></ul>
<small>QoreChain testnet, Protocol Builders category</small></div><img src="data:image/png;base64,${dayB64}"></body></html>`;
for (const [name, w, h, s] of [["docs/images/arus-cover.png", 1920, 1080, 1], ["web/og.png", 1200, 630, 0.62]]) {
  const p = await b.newPage({ viewport: { width: w, height: h } });
  await p.setContent(card(w, h, s));
  await p.waitForTimeout(300);
  await p.screenshot({ path: name });
}
await b.close();

// iPhone 13 (WebKit), Malay
const wk = await webkit.launch();
const ph = await (await wk.newContext({ ...devices["iPhone 13"], colorScheme: "light" })).newPage();
await ph.goto(`${url}/?lang=ms`, { waitUntil: "networkidle" });
await ph.waitForSelector(".batch");
await ph.waitForTimeout(1200);
await ph.screenshot({ path: "docs/images/screenshot-mobile-ms.png" });
await wk.close();
console.log("brand images written");
