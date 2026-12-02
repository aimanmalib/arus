// pnpm exec tsx scripts/drill-window-proof.ts: the classical-key drill with a window already open. Opens a window for
// the sequencer the way an action does (3 slots, scoped to the settlement contract, hybrid-signed), then presses the
// live page's drill. The drill must close that window before it measures or tries anything, so attempt 5 (pay into
// the contract with secp256k1 only) meets no window. Writes evidence/classical-drill-window-<time>.json.
import { mkdirSync, writeFileSync } from "node:fs";
import { readAccounts, unifiedAccount } from "./lib-accounts.js";
import { windowStatus } from "./lib-evm.js";
import { ensureWindow } from "../src/node/chain.js";

const BASE = process.env.ARUS_PUBLIC ?? "https://arus.sasateguh.com";
const seq = await unifiedAccount(readAccounts().mnemonics.sequencer);
const big = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));
const opened = await ensureWindow(seq, 3, 400_000n);
const before = big(await windowStatus(seq));
console.log(`window opened ${opened}: live ${before.live}, ${before.remainingTxs} slots`);
const r = await fetch(`${BASE}/api/drill`, { method: "POST" });
const body = (await r.json()) as { ok: boolean; why?: string; last?: { closedWindow?: string; tries: { attempt: string; refused: boolean; chainSaid: string }[]; balanceBefore: string; balanceAfter: string; allRefused: boolean } };
const after = big(await windowStatus(seq));
const out = { at: new Date().toISOString(), windowOpened: opened, windowBeforeDrill: before, drillHttp: r.status, drill: body.last ?? body, windowAfterDrill: after };
mkdirSync("evidence", { recursive: true });
writeFileSync(`evidence/classical-drill-window-${out.at.replace(/[:.]/g, "-")}.json`, JSON.stringify(out, null, 2) + "\n");
console.log(JSON.stringify({ http: r.status, closedWindow: body.last?.closedWindow, allRefused: body.last?.allRefused, attempt5: body.last?.tries?.[4], before: body.last?.balanceBefore, after: body.last?.balanceAfter, windowAfter: { live: after.live, remainingTxs: after.remainingTxs } }, null, 2));
