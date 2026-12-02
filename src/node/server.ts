// The Arus demo server: the page, a read-only state API, the published data, and the one write a visitor may trigger:
// run the next hour (honest, or with a lie the watchtower should catch). It also runs the sequencer's settlement loop
// (finalize after the window, relay withdrawals) and, when configured, an automatic honest hour.
// The watchtower is NOT here: it is its own process (src/node/tower-main.ts) with its own key.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { bytesToHex, formatEther, getAddress, keccak256, type Hex } from "viem";
import { openLeaf, parseBlob, type Tamper } from "../core/batch.js";
import { pqcVerify } from "@qorechain/sdk";
import { hexToBytes } from "viem";
import { readingMessage } from "../core/messages.js";
import { readAccounts, sealKeysOf, type Role } from "../../scripts/lib-accounts.js";
import { publicClient } from "../../scripts/lib-evm.js";
import { ARUS, ctx, meterKey } from "./chain.js";
import { DATA_DIR, journal, loadActors, nativeReceipts, runHour, settleDue, NATIVE_ON, type Actors } from "./sequencer.js";
import { invalidate, pageState, PUBLIC, type RunState } from "./state.js";
import { classicalDrill, type DrillResult } from "./drill.js";
import { Gate } from "./gate.js";

const PORT = Number(process.env.PORT ?? 8080);
const WEB = process.env.ARUS_WEB ?? new URL("../../web", import.meta.url).pathname;
const RUN = ARUS.demo as {
  cooldownSeconds: number;
  autoRunMinutes: number;
  autoRunMinutesLater?: number;
  autoRunLaterFrom?: string;
  autoRunUntil: string;
  minSequencerQor: number;
  minWatchtowerQor: number;
  maxRunsPerDay: number;
};

const { mnemonics } = readAccounts();
const actors: Actors = await loadActors(mnemonics);
const run: RunState = { busy: false };
let runsToday = { day: "", n: 0 };
// A run, the settlement loop and the drill take turns with the sequencer key (src/node/gate.ts).
const gate = new Gate();
let runWaiting = false;
let lastRunAt = Date.now(); // no automatic run right after a restart

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".mp4": "video/mp4",
  ".ico": "image/x-icon",
};

function json(res: ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
}

function serveFile(req: IncomingMessage, res: ServerResponse, file: string, cache: string) {
  const st = statSync(file);
  const type = TYPES[extname(file)] ?? "application/octet-stream";
  const range = req.headers.range && type === "video/mp4" ? /bytes=(\d*)-(\d*)/.exec(req.headers.range) : null;
  if (range) {
    const start = range[1] ? Number(range[1]) : 0;
    const end = range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
    res.writeHead(206, { "content-type": type, "content-range": `bytes ${start}-${end}/${st.size}`, "accept-ranges": "bytes", "content-length": end - start + 1, "cache-control": cache });
    createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { "content-type": type, "content-length": st.size, "cache-control": cache, ...(type === "video/mp4" ? { "accept-ranges": "bytes" } : {}) });
  createReadStream(file).pipe(res);
}

async function startRun(kind: Tamper["kind"]): Promise<{ ok: boolean; why?: string }> {
  const now = Date.now();
  const today = new Date().toISOString().slice(0, 10);
  if (runsToday.day !== today) runsToday = { day: today, n: 0 };
  if (run.busy || drill.busy || drill.waiting || gate.heldBy === "drill") return { ok: false, why: "busy" };
  if (now < (run.cooldownUntil ?? 0) * 1000) return { ok: false, why: "cooldown" };
  if (runsToday.n >= RUN.maxRunsPerDay) return { ok: false, why: "daily-limit" };
  const bal = Number(formatEther(await publicClient.getBalance({ address: getAddress(actors.sequencer.evm) })));
  const tower = Number(formatEther(await publicClient.getBalance({ address: getAddress(PUBLIC.watchtower.evm) })));
  if (bal < RUN.minSequencerQor || tower < RUN.minWatchtowerQor) return { ok: false, why: "budget" };
  // The sequencer key is shared with the settlement loop and the drill: take turns. A settlement pass lasts seconds, so
  // wait for it (no new pass starts meanwhile); a drill or another run means busy.
  let mine = false;
  runWaiting = true;
  try {
    for (const end = Date.now() + 20_000; !(mine = gate.take("run")) && Date.now() < end && gate.heldBy === "settle"; ) {
      await new Promise((r) => setTimeout(r, 250));
    }
  } finally {
    runWaiting = false;
  }
  if (!mine) return { ok: false, why: "busy" };
  runsToday.n++;
  Object.assign(run, { busy: true, kind, startedAt: new Date().toISOString(), error: undefined });
  const tamper: Tamper =
    kind === "inflate"
      ? { kind, house: 1, extraWh: 2500 }
      : kind === "forge"
        ? { kind, house: 0, reading: 2, factor: 3 }
        : kind === "hide"
          ? { kind, house: 2, extraWh: 1800 }
          : { kind: "none" };
  runHour(actors, tamper)
    .then((e) => {
      run.lastIndex = e.index;
    })
    .catch((e: unknown) => {
      run.error = String((e as Error)?.message ?? e).slice(0, 200);
      console.error("run failed:", e);
    })
    .finally(() => {
      run.busy = false;
      gate.release("run");
      lastRunAt = Date.now();
      run.cooldownUntil = Math.floor(Date.now() / 1000) + RUN.cooldownSeconds;
      invalidate();
    });
  return { ok: true };
}

/** What one household sees when it opens its envelope (the demo server plays the households). */
const openCache = new Map<string, unknown>();
async function householdView(index: number, house: number, full = false) {
  const key = `${index}:${house}:${full ? 1 : 0}`;
  if (openCache.has(key)) return openCache.get(key);
  const e = journal().find((x) => x.index === String(index));
  const h = PUBLIC.households[house];
  if (!e || !h) return null;
  const blob = readFileSync(join(DATA_DIR, "da", `${e.dataHash}.json`));
  if (keccak256(blob) !== e.dataHash) return null;
  const leaf = parseBlob(blob).leaves.find((l) => l.household.toLowerCase() === h.evm.toLowerCase());
  if (!leaf) return null;
  let s;
  try {
    s = openLeaf(ctx, BigInt(index), leaf.envelope as Hex, sealKeysOf(mnemonics[h.role as Role]));
  } catch {
    // Sealed to nobody (the "withhold" lie): the household cannot read it either.
    const view = { index, house, unreadable: true, envelopeBytes: (leaf.envelope.length - 2) / 2, envelopeHash: leaf.envelopeHash, readings: [] };
    openCache.set(key, view);
    return view;
  }
  const pub = await meterKey(getAddress(s.meter));
  const view = {
    index,
    house,
    envelopeBytes: (leaf.envelope.length - 2) / 2,
    envelopeHash: leaf.envelopeHash,
    meter: s.meter,
    wh: Number(s.wh),
    // With `full`, everything a browser needs to check each meter signature itself: the meter's ML-DSA-87 key as the
    // chain holds it, the exact signed bytes and the full signature.
    ...(full && pub ? { meterKey: bytesToHex(pub) } : {}),
    readings: s.readings.map((r) => ({
      slot: Number(r.slot),
      wh: r.wh,
      sigBytes: (r.sig.length - 2) / 2,
      sigStart: r.sig.slice(0, 18),
      verified: pub !== null && pqcVerify(pub, hexToBytes(readingMessage(ctx, getAddress(s.meter), BigInt(r.slot), r.wh)), hexToBytes(r.sig as Hex)),
      ...(full ? { message: readingMessage(ctx, getAddress(s.meter), BigInt(r.slot), r.wh), sig: r.sig } : {}),
    })),
  };
  openCache.set(key, view);
  return view;
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://x");
    const p = url.pathname;
    if (p === "/healthz") return json(res, 200, { ok: true });
    if (p === "/api/state" && req.method === "GET") return json(res, 200, await pageState(run));
    if (p === "/api/run" && req.method === "POST") {
      const kind = (url.searchParams.get("kind") ?? "none") as Tamper["kind"];
      if (!["none", "inflate", "forge", "hide"].includes(kind)) return json(res, 400, { ok: false, why: "kind" });
      const r = await startRun(kind);
      return json(res, r.ok ? 202 : 429, r);
    }
    if (p === "/api/drill" && req.method === "POST") {
      // One at a time, at most once a minute, and never while a run or the settlement loop is using the sequencer key:
      // their EVM windows would let the stolen key send, and their fees would show up in the drill's balance.
      if (Date.now() - drill.at < 60_000) return json(res, 429, { ok: false, why: "cooldown", last: drill.last });
      if (run.busy || drill.busy || drill.waiting) return json(res, 429, { ok: false, why: "busy", last: drill.last });
      // The settlement loop holds the key for a few seconds every 15 s: wait for it (the loop starts no new pass while the
      // drill waits). A run holds it much longer: refuse at once.
      drill.waiting = true;
      let mine = false;
      try {
        for (const end = Date.now() + 30_000; !(mine = gate.take("drill")) && Date.now() < end && !run.busy && gate.heldBy !== "run"; ) {
          await new Promise((r) => setTimeout(r, 250));
        }
      } finally {
        drill.waiting = false;
      }
      if (!mine) return json(res, 429, { ok: false, why: "busy", last: drill.last });
      drill.busy = true;
      try {
        drill.last = await classicalDrill(actors.sequencer);
        drill.at = Date.now();
      } finally {
        drill.busy = false;
        gate.release("drill");
      }
      return json(res, 200, { ok: true, last: drill.last });
    }
    if (p === "/api/drill" && req.method === "GET") return json(res, 200, { ok: true, last: drill.last });
    if (p === "/api/open" && req.method === "GET") {
      const v = await householdView(Number(url.searchParams.get("index")), Number(url.searchParams.get("house")), url.searchParams.get("full") === "1");
      return v ? json(res, 200, v) : json(res, 404, { ok: false });
    }
    const da = /^\/da\/(0x[0-9a-f]{64})\.json$/.exec(p);
    if (da) {
      const f = join(DATA_DIR, "da", `${da[1]}.json`);
      if (!existsSync(f)) return json(res, 404, { ok: false });
      // Content-addressed: the name is the hash, so it never changes. no-transform keeps the bytes exact.
      return serveFile(req, res, f, "public, max-age=31536000, immutable, no-transform");
    }
    if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { ok: false });
    const rel = normalize(p === "/" ? "/index.html" : p).replace(/^(\.\.[/\\])+/, "");
    const f = join(WEB, rel);
    if (!f.startsWith(WEB) || !existsSync(f) || !statSync(f).isFile()) {
      res.writeHead(404, { "content-type": "text/plain" }).end("not found");
      return;
    }
    const cache = extname(f) === ".html" ? "no-cache, no-transform" : extname(f) === ".mp4" ? "public, max-age=3600" : "public, max-age=300, no-transform";
    return serveFile(req, res, f, cache);
  } catch (e) {
    console.error(e);
    json(res, 500, { ok: false });
  }
});

server.listen(PORT, process.env.HOST ?? "127.0.0.1", () => console.log(`arus on :${PORT}`));

// Settlement loop: finalize after the window, then relay withdrawals.
let settling = false;
const drill: { busy: boolean; waiting: boolean; at: number; last: DrillResult | null } = { busy: false, waiting: false, at: 0, last: null };
let settlePass = 0;
setInterval(async () => {
  if (settling || run.busy || runWaiting || drill.waiting || !gate.take("settle")) return;
  settling = true;
  try {
    const done = [...(await settleDue(actors)), ...(NATIVE_ON && ++settlePass % 4 === 0 ? await nativeReceipts() : [])];
    if (done.length) {
      console.log(done.join("; "));
      invalidate();
    }
  } catch (e) {
    console.error("settle:", (e as Error).message);
  } finally {
    settling = false;
    gate.release("settle");
  }
}, 15_000);

// An honest hour now and then keeps the page alive between visitors (config/arus.json demo.autoRunMinutes).
if (RUN.autoRunMinutes > 0) {
  setInterval(async () => {
    if (Date.now() > Date.parse(RUN.autoRunUntil)) return;
    const later = RUN.autoRunLaterFrom && Date.now() > Date.parse(RUN.autoRunLaterFrom);
    const every = later && RUN.autoRunMinutesLater ? RUN.autoRunMinutesLater : RUN.autoRunMinutes;
    if (Date.now() - lastRunAt < every * 60_000) return;
    const r = await startRun("none");
    if (r.ok) console.log("auto run started");
  }, 60_000);
}
