// The native mirror: every Arus batch that settles in the ArusSettlement contract is also carried by a native QoreChain
// rollup, `arus-1` on x/rdk (qledger-v1 execution, inbox-based sequencing: the only optimistic mode a new rollup may use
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

export async function nativeState() {
  const r = await rdk.rest.getRollup(ROLLUP);
  const inbox = await rdk.rest.getInbox(ROLLUP);
  const batches = await rdk.rest.listBatches(ROLLUP).catch(() => [] as BatchView[]);
  return { rollup: r, inbox, batches };
}

export const nativeJson = json;
