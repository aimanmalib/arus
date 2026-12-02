// pnpm exec tsx scripts/native-drill.ts: the native fraud drill, with the Arus watchtower filing the challenge.
// The sequencer submits an x/rdk batch whose state root its inbox does not produce. The watchtower has already rebuilt
// the honest result from the same inbox posts (buildQledgerFraudProof), so it broadcasts MsgChallengeBatch right behind
// the batch, without waiting for a block. The first drill showed why: another account on the network challenged in the
// very next block. The batch pays a higher gas price than the challenge, so a block that holds both runs the batch
// first. The chain re-executes the inbox and decides; the sequencer loses its 1,000 QOR submitter bond, half of it to
// whoever challenged first. Records the batch in the sequencer's native journal (a drill, so the page marks it) and
// writes evidence/native/drill-<time>.json.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { StargateClient } from "@cosmjs/stargate";
import { EthNativeSigner, pqcSign, type UnifiedAccount } from "@qorechain/sdk";
import {
  anchorSignBytesForBatch,
  buildQledgerFraudProof,
  bytesToHex,
  challengeBatchMsg,
  createRdkRegistry,
  fetchQledgerEntries,
  planQledgerBatch,
  postedDataHash,
  QledgerLedger,
  submitBatchMsg,
} from "@qorechain/rdk";
import { readAccounts, unifiedAccount } from "./lib-accounts.js";
import { accountSequence, NET } from "./lib-chain.js";
import { accAt, rdk, ROLLUP } from "../src/node/native.js";

const REGISTRY = createRdkRegistry();
const { mnemonics } = readAccounts();
const seq = await unifiedAccount(mnemonics.sequencer);
const tower = await unifiedAccount(mnemonics.watchtower);
const env = { chainId: NET.chainId, rollupId: ROLLUP };
// The batch outbids the challenge (2 vs 1 uqor per gas), and both outbid the 0.15 the other challenger paid in drill 1.
const SUBMIT_FEE = { amount: [{ denom: "uqor", amount: "2400000" }], gas: "1200000" };
const CHALLENGE_FEE = { amount: [{ denom: "uqor", amount: "1500000" }], gas: "1500000" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Sign hybrid and hand the bytes to the node; returns after CheckTx, without waiting for a block. */
async function sendNow(acc: UnifiedAccount, messages: unknown[], fee: typeof SUBMIT_FEE): Promise<string> {
  const { accountNumber, sequence } = await accountSequence(acc.cosmos);
  const signer = new EthNativeSigner(acc, { signMode: "hybrid", rest: NET.rest, registry: REGISTRY as never });
  const client = await StargateClient.connect(NET.rpc);
  try {
    let hash = "";
    const transport = {
      broadcastTx: async (tx: Uint8Array) => {
        hash = await client.broadcastTxSync(tx);
        return { code: 0, transactionHash: hash, height: 0, events: [], gasUsed: 0n, gasWanted: 0n, msgResponses: [], txIndex: 0 };
      },
    };
    await signer.signAndBroadcast(transport as never, { chainId: NET.chainId, accountNumber, sequence, fee, messages: messages as never[] });
    return hash;
  } finally {
    client.disconnect();
  }
}

/** The committed result of a transaction, polled from the RPC node every 150 ms. */
async function landed(hash: string, ms = 30_000): Promise<{ height: number; code: number; log: string; events: { type: string; attributes: { key: string; value: string }[] }[] } | null> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const r = await fetch(`${NET.rpc}/tx?hash=0x${hash}`).then((x) => x.json()).catch(() => null);
    const res = r?.result;
    if (res?.tx_result) return { height: Number(res.height), code: res.tx_result.code, log: String(res.tx_result.log ?? ""), events: res.tx_result.events ?? [] };
    await sleep(150);
  }
  return null;
}

const attr = (events: { type: string; attributes: { key: string; value: string }[] }[], type: string) => {
  const e = events.find((x) => x.type === type);
  return e ? Object.fromEntries(e.attributes.map((a) => [a.key, a.value])) : null;
};

// 1. The lie, and the honest answer to it, both prepared before anything is sent.
const plan = await planQledgerBatch(rdk.rest, { chainId: NET.chainId, rollupId: ROLLUP, submitter: seq.cosmos, ledger: new QledgerLedger() });
const input = { ...plan.input, stateRoot: postedDataHash(new TextEncoder().encode(`arus fraud drill ${plan.input.batchIndex} ${Date.now()}`)) };
const anchor = pqcSign(seq.pqc.secretKey, anchorSignBytesForBatch({ chainId: NET.chainId, layerId: ROLLUP, batchIndex: input.batchIndex, stateRoot: input.stateRoot, txCount: input.txCount }));
const inbox = await rdk.rest.getInbox(ROLLUP);
const accFrom = await accAt(inbox.consumedSequence);
const entries = await fetchQledgerEntries(rdk.rest, { chainId: NET.chainId, rollupId: ROLLUP, from: inbox.consumedSequence, to: input.inboxEnd, accFrom });
const { proof, honest } = buildQledgerFraudProof(env, new QledgerLedger(), accFrom, entries);
const index = Number(input.batchIndex);
console.log(`batch ${index}: publishes ${bytesToHex(input.stateRoot).slice(0, 16)}…, its inbox gives ${bytesToHex(honest.stateRoot).slice(0, 16)}…`);
const challenge = [challengeBatchMsg({ challenger: tower.cosmos, rollupId: ROLLUP, batchIndex: index, proof })];

// 2. Batch, then challenge, back to back.
const t0 = Date.now();
const submitTx = await sendNow(seq, [submitBatchMsg({ sequencer: seq.cosmos, ...input, anchorSignature: anchor })], SUBMIT_FEE);
console.log(`submit ${submitTx} (+${Date.now() - t0} ms)`);
const tries: { tx?: string; at: number; error?: string }[] = [];
let challengeTx = "";
try {
  challengeTx = await sendNow(tower, challenge, CHALLENGE_FEE);
  tries.push({ tx: challengeTx, at: Date.now() - t0 });
} catch (e) {
  // A node that checks the batch already at CheckTx refuses it until the batch is in a block: send the moment it is.
  tries.push({ at: Date.now() - t0, error: (e as Error).message.slice(0, 200) });
  await landed(submitTx);
  challengeTx = await sendNow(tower, challenge, CHALLENGE_FEE);
  tries.push({ tx: challengeTx, at: Date.now() - t0 });
}
console.log(`challenge ${challengeTx} (+${tries[tries.length - 1].at} ms)`);

// 3. Mark the drill in the sequencer's native journal, so the page shows the batch as a drill with its transaction.
const journalPath = join(process.env.ARUS_DATA ?? `${process.env.HOME}/.local/share/arus/data`, "native.json");
if (existsSync(journalPath)) {
  const list = JSON.parse(readFileSync(journalPath, "utf8")) as { batchIndex: string }[];
  if (!list.some((b) => (b as { tx?: string }).tx === submitTx)) {
    const start = input.inboxEnd - BigInt(plan.entries.length) + 1n;
    list.push({ batchIndex: String(index), tx: submitTx, inboxStart: start.toString(), inboxEnd: input.inboxEnd.toString(), stateRoot: bytesToHex(input.stateRoot), lie: true, submittedAt: new Date(t0).toISOString() } as never);
    writeFileSync(journalPath + ".drill.tmp", JSON.stringify(list, null, 2));
    renameSync(journalPath + ".drill.tmp", journalPath);
  }
}

// 4. What the chain decided.
const sub = await landed(submitTx);
let ch = await landed(challengeTx);
if (ch && ch.code !== 0) {
  // Ran before the batch (or failed): try once more, while the batch may still be open.
  const again = await rdk.rest.getBatch(ROLLUP, index).catch(() => null);
  if (again?.status === "submitted") {
    challengeTx = await sendNow(tower, challenge, CHALLENGE_FEE);
    tries.push({ tx: challengeTx, at: Date.now() - t0 });
    ch = await landed(challengeTx);
  }
}
const upheld = ch ? attr(ch.events, "rdk_fraud_upheld") : null;
await sleep(2000);
const batch = await rdk.rest.getBatch(ROLLUP, index).catch(() => null);
// Who the chain credits with the fraud proof, whichever transaction it was.
// The chain gives a rejected batch's index to the next batch: only an upheld challenge at or after this submission counts.
const q = encodeURIComponent(`rdk_fraud_upheld.rollup_id='${ROLLUP}' AND rdk_fraud_upheld.batch_index='${index}' AND tx.height>=${sub?.height ?? 0}`);
const credited = await fetch(`${NET.rest}/cosmos/tx/v1beta1/txs?query=${q}&pagination.limit=1&order_by=ORDER_BY_ASC`).then((r) => r.json()).catch(() => null);
const won = credited?.tx_responses?.[0];
const out = {
  at: new Date(t0).toISOString(),
  rollupId: ROLLUP,
  batchIndex: index,
  publishedRoot: bytesToHex(input.stateRoot),
  honestRoot: bytesToHex(honest.stateRoot),
  inboxPosts: `${Number(inbox.consumedSequence) + 1}..${input.inboxEnd}`,
  submit: { tx: submitTx, height: sub?.height ?? null, code: sub?.code ?? null, gasPrice: "2 uqor" },
  challenge: { tx: challengeTx, height: ch?.height ?? null, code: ch?.code ?? null, log: ch && ch.code ? ch.log.slice(0, 300) : undefined, challenger: tower.cosmos, gasPrice: "1 uqor", tries },
  fraudUpheld: upheld,
  creditedTo: won ? { tx: won.txhash, height: Number(won.height), challenger: attr(won.events, "rdk_fraud_upheld")?.challenger ?? null } : null,
  arusWatchtowerFirst: Boolean(won && attr(won.events, "rdk_fraud_upheld")?.challenger === tower.cosmos),
  batchStatus: batch?.status ?? null,
};
mkdirSync("evidence/native", { recursive: true });
writeFileSync(`evidence/native/drill-${out.at.replace(/[:.]/g, "-")}.json`, JSON.stringify(out, null, 2) + "\n");
console.log(JSON.stringify(out, null, 2));
