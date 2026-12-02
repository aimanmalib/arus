// pnpm tsx scripts/cycle.ts [none|inflate|forge]: one full cycle on the testnet, in one process, for evidence.
// The sequencer settles the next replay hour; the watchtower fetches the published data over HTTP from a local server,
// checks it and attests (or proves the fraud); after the challenge window the batch is finalized and the households
// withdraw. Writes evidence/cycle-<time>.json with every transaction hash.
import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readAccounts, sealKeysOf, unifiedAccount } from "./lib-accounts.js";
import { batchOf, read } from "../src/node/chain.js";
import { DATA_DIR, journal, loadActors, runHour, settleDue } from "../src/node/sequencer.js";
import { watchOnce } from "../src/node/watchtower.js";
import type { Tamper } from "../src/core/batch.js";

const mode = (process.argv[2] ?? "none") as Tamper["kind"];
const tamper: Tamper =
  mode === "inflate"
    ? { kind: "inflate", house: 1, extraWh: 2500 }
    : mode === "forge"
      ? { kind: "forge", house: 0, reading: 2, factor: 3 }
      : mode === "hide"
        ? { kind: "hide", house: 2, extraWh: 1800 }
        : mode === "withhold"
          ? { kind: "withhold", house: 1 }
          : { kind: "none" };

const server = createServer((req, res) => {
  const m = /^\/da\/(0x[0-9a-f]{64})\.json$/.exec(req.url ?? "");
  try {
    if (!m) throw new Error();
    const body = readFileSync(join(DATA_DIR, "da", `${m[1]}.json`));
    res.writeHead(200, { "content-type": "application/json" }).end(body);
  } catch {
    res.writeHead(404).end();
  }
}).listen(8787, "127.0.0.1");

const { mnemonics } = readAccounts();
const actors = await loadActors(mnemonics);
const tower = await unifiedAccount(mnemonics.watchtower);
const t0 = Date.now();
const entry = await runHour(actors, tamper);
console.log(`batch ${entry.index} (period ${entry.period}, ${mode}) submitted: ${entry.submitTx}`);
const checks = await watchOnce(tower, sealKeysOf(mnemonics.watchtower));
for (const c of checks) console.log(`watchtower ${c.index}: ${c.verdict} - ${c.detail} ${c.tx ?? ""}`);
const index = BigInt(entry.index);
const keys = sealKeysOf(mnemonics.watchtower);
let b = await batchOf(index);
// Run both sides until the batch is settled or rejected: the watchtower checks (and challenges), the sequencer answers
// challenges it can, finalizes after the window and relays withdrawals.
for (let k = 0; k < 120 && (b.status === 1 || (b.status === 2 && !journal().find((x) => x.index === entry.index)?.withdrawals)); k++) {
  await new Promise((r) => setTimeout(r, 5000));
  for (const c of await watchOnce(tower, keys)) {
    checks.push(c);
    console.log(`watchtower ${c.index}: ${c.verdict} - ${c.detail} ${c.tx ?? ""}`);
  }
  const done = await settleDue(actors);
  if (done.length) console.log(done.join("\n"));
  b = await batchOf(index);
}
const verified = b.status === 2 ? await read<boolean>("verifyReceipt", [index, b.receiptId]) : false;
const e = journal().find((x) => x.index === entry.index)!;
const out = {
  mode,
  index: entry.index,
  period: entry.period,
  status: ["None", "Pending", "Finalized", "Rejected"][b.status],
  fraud: ["None", "BadTotal", "BadSignature", "Unanswered"][b.fraud],
  attested: b.attested,
  receiptId: b.receiptId,
  receiptVerifiedOnChain: verified,
  submitTx: e.submitTx,
  watchtower: checks.map((c) => ({ verdict: c.verdict, detail: c.detail, tx: c.tx })),
  challenge: e.challenge ?? null,
  finalizeTx: e.finalizeTx,
  withdrawals: e.withdrawals,
  seconds: Math.round((Date.now() - t0) / 1000),
};
mkdirSync("evidence", { recursive: true });
const path = `evidence/cycle-${new Date().toISOString().replace(/[:.]/g, "-")}-${mode}.json`;
writeFileSync(path, JSON.stringify(out, null, 2) + "\n");
console.log(JSON.stringify(out, null, 2));
server.close();
