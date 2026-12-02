// pnpm exec tsx scripts/native-evidence.ts: every transaction of the native rollup, read from the chain's events, into
// evidence/native/chain.json; config/native.json (the creation and the first post) is rewritten from the same reads.
// Nothing here is typed by hand: each row is a transaction the chain indexed under one of the module's events.
import { writeFileSync } from "node:fs";
import { NET } from "./lib-chain.js";
import { ROLLUP } from "../src/node/native.js";

type Ev = { type: string; attributes: { key: string; value: string }[] };
type TxR = { txhash: string; height: string; timestamp: string; code: number; events: Ev[] };

const KINDS: Record<string, string> = {
  rdk_sequencing_set: "create",
  rdk_submitter_bonded: "bond",
  rdk_data_posted: "post",
  rdk_inbox_consumed: "batch",
  rdk_fraud_upheld: "fraud upheld",
  rdk_inbox_rolled_back: "inbox rolled back",
};

async function search(event: string): Promise<TxR[]> {
  const out: TxR[] = [];
  for (let page = 1; page < 50; page++) {
    const q = encodeURIComponent(`${event}.rollup_id='${ROLLUP}'`);
    const r = await fetch(`${NET.rest}/cosmos/tx/v1beta1/txs?query=${q}&pagination.limit=100&page=${page}&order_by=ORDER_BY_ASC`);
    if (!r.ok) break;
    const d = (await r.json()) as { tx_responses?: TxR[]; total?: string };
    const got = d.tx_responses ?? [];
    out.push(...got);
    if (got.length < 100) break;
  }
  return out;
}

const rows: { kind: string; tx: string; height: number; time: string; code: number; event: Record<string, string> }[] = [];
for (const [event, kind] of Object.entries(KINDS)) {
  for (const t of await search(event)) {
    for (const e of t.events.filter((x) => x.type === event)) {
      const a = Object.fromEntries(e.attributes.filter((x) => x.key !== "msg_index").map((x) => [x.key, x.value]));
      if (a.rollup_id && a.rollup_id !== ROLLUP) continue;
      rows.push({ kind, tx: t.txhash, height: Number(t.height), time: t.timestamp, code: t.code, event: a });
    }
  }
}
rows.sort((a, b) => a.height - b.height || a.kind.localeCompare(b.kind));
const create = rows.find((r) => r.kind === "create");
const firstPost = rows.find((r) => r.kind === "post");
writeFileSync(
  "evidence/native/chain.json",
  JSON.stringify({ rollupId: ROLLUP, readAt: new Date().toISOString(), source: `${NET.rest}/cosmos/tx/v1beta1/txs?query=<event>.rollup_id='${ROLLUP}'`, transactions: rows }, null, 2) + "\n",
);
if (create) {
  writeFileSync(
    "config/native.json",
    JSON.stringify(
      { $comment: "The native rollup on x/rdk that mirrors Arus. Written by scripts/native-evidence.ts from the chain's events.", rollupId: ROLLUP, createRollup: create.tx, createdHeight: create.height, firstPost: firstPost?.tx ?? null },
      null,
      2,
    ) + "\n",
  );
}
const count = (k: string) => rows.filter((r) => r.kind === k).length;
console.log(`${rows.length} rows: ${Object.values(KINDS).map((k) => `${count(k)} ${k}`).join(", ")}`);
