// The native mirror: the commitment of every Arus batch that settles in the ArusSettlement contract is also posted to a
// native QoreChain rollup, `arus-1` on x/rdk (qledger-v1 execution, inbox-based sequencing: the only optimistic mode a new rollup may use
// on diana). The sequencer posts the settled batch's commitment (receipt id, header hash, roots) to the rollup's inbox
// with MsgPostRollupData; once the chain admits it, it submits an x/rdk batch that consumes those posts, anchored with
// its ML-DSA-87 signature so the chain records it in x/multilayer. The watchtower re-executes every native batch from
// the inbox and challenges one that publishes a state the inbox does not produce (MsgChallengeBatch; the chain
// re-executes and upholds the fraud). Built on @qorechain/rdk.
//
// The commitments are not qledger transactions, so executing them changes nothing: an honest batch publishes the
// empty qledger state root. Arus's own state (household Wh, withdrawals) lives in the settlement contract.
import {
  anchorSignBytesForBatch,
  buildQledgerFraudProof,
  buildSettlementReceipt,
  challengeBatchMsg,
  checkQledgerFraud,
  createRdkClient,
  createRdkRegistry,
  EMPTY_INBOX_ACC,
  
  fetchQledgerEntries,
  planQledgerBatch,
  postedDataHash,
  postRollupDataMsg,
  QledgerLedger,
  submitBatchMsg,
  verifySettlementReceipt,
  bytesToHex,
  type BatchView,
} from "@qorechain/rdk";
import { pqcSign, type UnifiedAccount } from "@qorechain/sdk";
import type { Hex } from "viem";
import { broadcastUnified, NET } from "../../scripts/lib-chain.js";
import { ARUS, ctx } from "./chain.js";

export const ROLLUP: string = ARUS.native?.rollupId ?? "arus-1";
export const rdk = createRdkClient({ network: "testnet" });
const REGISTRY = createRdkRegistry();
const ENV = { chainId: NET.chainId, rollupId: ROLLUP };
const POST_FEE = { amount: [{ denom: "uqor", amount: "60000" }], gas: "600000" };
const BATCH_FEE = { amount: [{ denom: "uqor", amount: "250000" }], gas: "2500000" };
const MIN_BOND_UQOR = BigInt(Math.round(Number(ARUS.native?.submitterBondQor ?? 1000) * 1e6));
const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x instanceof Uint8Array ? bytesToHex(x) : x));

/** What one settled Arus batch puts in the native inbox. Fixed key order, so the bytes are reproducible. */
export function commitmentOf(b: { index: number; period: number; headerHash: Hex; stateRoot: Hex; dataHash: Hex; receiptId: Hex }): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({
      arus: "settled-v1",
      chainId: ctx.chainId,
      settlement: ctx.settlement.toLowerCase(),
      index: b.index,
      period: b.period,
      headerHash: b.headerHash,
      stateRoot: b.stateRoot,
      dataHash: b.dataHash,
      receiptId: b.receiptId,
    }),
  );
}

/** Post a settled batch's commitment to the rollup's inbox. Returns the transaction and the SHA-256 the chain keeps. */
export async function postCommitment(seq: UnifiedAccount, payload: Uint8Array): Promise<{ tx: string; sha256: string }> {
  const tx = await broadcastUnified(seq, "hybrid", [postRollupDataMsg({ poster: seq.cosmos, rollupId: ROLLUP, data: payload })], POST_FEE, REGISTRY as never);
  return { tx, sha256: bytesToHex(postedDataHash(payload)) };
}

export interface NativeBatch {
  batchIndex: string;
  tx: string;
  inboxStart: string;
  inboxEnd: string;
  stateRoot: string;
  /** Set only for the fraud drill: the root the batch published instead of the one its inbox produces. */
  lie?: boolean;
}

/**
 * Submit the next native batch when the chain admits one (enough posts waiting and old enough), anchored with the
 * sequencer's ML-DSA-87 signature. `lie` publishes a state root the inbox does not produce: the fraud drill only.
 * Returns null when nothing can be submitted yet.
 */
export async function mirrorDue(seq: UnifiedAccount, opts: { lie?: boolean } = {}): Promise<NativeBatch | null> {
  // Without the submitter bond the chain refuses the batch after charging its fee: wait for a bond instead.
  const bond = await rdk.rest.getSubmitterBond(ROLLUP, seq.cosmos).catch(() => null);
  if (!bond || BigInt(bond.amount ?? "0") < MIN_BOND_UQOR) return null;
  let plan;
  try {
    plan = await planQledgerBatch(rdk.rest, { chainId: NET.chainId, rollupId: ROLLUP, submitter: seq.cosmos, ledger: new QledgerLedger() });
  } catch {
    return null;
  }
  const input = { ...plan.input };
  if (opts.lie) {
    // The drill's lie: a ledger state that the posted entries never produce.
    input.stateRoot = postedDataHash(new TextEncoder().encode(`arus fraud drill ${input.batchIndex}`));
  }
  const anchor = pqcSign(
    seq.pqc.secretKey,
    anchorSignBytesForBatch({ chainId: NET.chainId, layerId: ROLLUP, batchIndex: input.batchIndex, stateRoot: input.stateRoot, txCount: input.txCount }),
  );
  const msg = submitBatchMsg({ sequencer: seq.cosmos, ...input, anchorSignature: anchor });
  const tx = await broadcastUnified(seq, "hybrid", [msg], BATCH_FEE, REGISTRY as never);
  const start = input.inboxEnd - BigInt(plan.entries.length) + 1n;
  return { batchIndex: input.batchIndex.toString(), tx, inboxStart: start.toString(), inboxEnd: input.inboxEnd.toString(), stateRoot: bytesToHex(input.stateRoot), ...(opts.lie ? { lie: true } : {}) };
}

/** The inbox accumulator after post `sequence` (the empty accumulator at 0). */
export async function accAt(sequence: number): Promise<Uint8Array | string> {
  if (sequence <= 0) return EMPTY_INBOX_ACC;
  return (await rdk.rest.getPostedData(ROLLUP, sequence)).inboxAcc;
}

/**
 * The watchtower's check of one native batch: rebuild its inputs from the inbox, re-execute them from the parent state
 * (empty: the commitments are not ledger transactions) and compare with what the batch published.
 */
export async function checkNativeBatch(b: BatchView): Promise<{ fraud: boolean; proof: Uint8Array; honestRoot: string }> {
  // A batch's inboxStart is the sequence already consumed before it: it takes the posts after it, up to inboxEnd.
  const accFrom = await accAt(b.inboxStart);
  const entries = await fetchQledgerEntries(rdk.rest, { chainId: NET.chainId, rollupId: ROLLUP, from: b.inboxStart, to: b.inboxEnd, accFrom });
  const { proof, honest } = buildQledgerFraudProof(ENV, new QledgerLedger(), accFrom, entries);
  const fraud = checkQledgerFraud(
    ENV,
    { inboxStart: b.inboxStart, inboxEnd: b.inboxEnd, dataHash: b.dataHash, prevStateRoot: b.prevStateRoot, stateRoot: b.stateRoot, withdrawalsRoot: b.withdrawalsRoot },
    proof,
  );
  return { fraud, proof, honestRoot: bytesToHex(honest.stateRoot) };
}

/** File the fraud proof; the chain re-executes the batch and, when the proof holds, rejects it and slashes the bond. */
export async function challengeNative(tower: UnifiedAccount, batchIndex: number, proof: Uint8Array): Promise<string> {
  const msg = challengeBatchMsg({ challenger: tower.cosmos, rollupId: ROLLUP, batchIndex, proof });
  return broadcastUnified(tower, "hybrid", [msg], { amount: [{ denom: "uqor", amount: "600000" }], gas: "6000000" }, REGISTRY as never);
}

/** The portable settlement receipt of a native batch (anchored under ML-DSA-87), and its verification. */
export async function nativeReceipt(batchIndex: number) {
  const receipt = await buildSettlementReceipt(rdk, ROLLUP, batchIndex);
  const verification = await verifySettlementReceipt(receipt, { client: rdk });
  return { receipt, verification };
}

/**
 * Every batch from `from` on, in index order. The chain's list query leaves out rejected batches, so the gaps it leaves
 * and the indices after the last listed one are read one by one until the chain has none.
 */
export async function allBatches(from = 0): Promise<BatchView[]> {
  const listed = await rdk.rest.listBatches(ROLLUP, { startIndex: from }).catch(() => [] as BatchView[]);
  const byIndex = new Map(listed.map((b) => [Number(b.batchIndex), b]));
  const last = listed.length ? Math.max(...byIndex.keys()) : from - 1;
  const out: BatchView[] = [];
  for (let i = from; ; i++) {
    const b = byIndex.get(i) ?? (await rdk.rest.getBatch(ROLLUP, i).catch(() => null));
    if (b) out.push(b);
    else if (i > last) break;
  }
  return out;
}

type TxR = { txhash: string; height: string; timestamp: string; events: { type: string; attributes: { key: string; value: string }[] }[] };

async function txsWhere(query: string, order: "ORDER_BY_ASC" | "ORDER_BY_DESC", limit: number): Promise<TxR[]> {
  const r = await fetch(`${NET.rest}/cosmos/tx/v1beta1/txs?query=${encodeURIComponent(query)}&pagination.limit=${limit}&order_by=${order}`, { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`tx search ${r.status}`);
  return ((await r.json()) as { tx_responses?: TxR[] }).tx_responses ?? [];
}

const attrsOf = (t: TxR, type: string) => Object.fromEntries((t.events.find((e) => e.type === type)?.attributes ?? []).map((a) => [a.key, a.value]));

export interface RejectedBatch {
  batchIndex: number;
  submitter: string;
  submitTx: string | null;
  submitHeight: number | null;
  inboxStart: number | null;
  inboxEnd: number | null;
  challengeTx: string;
  height: number;
  time: string;
  challenger: string;
  slashed: string;
}

let fraudMemo: { at: number; rows: RejectedBatch[] } | null = null;

/**
 * Every batch the chain rejected for fraud, read from its events: the upheld challenge, and the submission it undid
 * (the last batch with that index before it). The chain gives a rejected batch's index to the next batch, so a
 * rejected batch is named by its transactions, not by its index. Read at most once a minute.
 */
export async function fraudHistory(): Promise<RejectedBatch[]> {
  if (fraudMemo && Date.now() - fraudMemo.at < 60_000) return fraudMemo.rows;
  const rows: RejectedBatch[] = [];
  for (const t of await txsWhere(`rdk_fraud_upheld.rollup_id='${ROLLUP}'`, "ORDER_BY_ASC", 100)) {
    const known = fraudMemo?.rows.find((r) => r.challengeTx === t.txhash);
    if (known) {
      rows.push(known);
      continue;
    }
    const a = attrsOf(t, "rdk_fraud_upheld");
    const sub = (await txsWhere(`rdk_inbox_consumed.rollup_id='${ROLLUP}' AND rdk_inbox_consumed.batch_index='${a.batch_index}' AND tx.height<=${t.height}`, "ORDER_BY_DESC", 1))[0];
    const c = sub ? attrsOf(sub, "rdk_inbox_consumed") : {};
    rows.push({
      batchIndex: Number(a.batch_index),
      submitter: a.submitter ?? "",
      submitTx: sub?.txhash ?? null,
      submitHeight: sub ? Number(sub.height) : null,
      inboxStart: c.inbox_start !== undefined ? Number(c.inbox_start) : null,
      inboxEnd: c.inbox_end !== undefined ? Number(c.inbox_end) : null,
      challengeTx: t.txhash,
      height: Number(t.height),
      time: t.timestamp,
      challenger: a.challenger ?? "",
      slashed: a.slashed ?? "",
    });
  }
  fraudMemo = { at: Date.now(), rows };
  return rows;
}

export async function nativeState() {
  const r = await rdk.rest.getRollup(ROLLUP);
  const inbox = await rdk.rest.getInbox(ROLLUP);
  const batches = await allBatches();
  const history = await fraudHistory().catch(() => [] as RejectedBatch[]);
  const bond = await rdk.rest.getSubmitterBond(ROLLUP, r.creator).catch(() => null);
  return { rollup: r, inbox, batches, history, bondUqor: bond ? String(bond.amount ?? "0") : "0" };
}

export const nativeJson = json;
