// The watchtower service: an independent process with its own keys. For every pending batch it downloads the published
// data (over HTTP, as any outsider would), opens every envelope it is a recipient of, re-verifies each meter's
// ML-DSA-87 signature against the key on chain, recomputes every leaf and the state root, and then either attests
// (an ML-DSA-87 signature the contract checks) or proves the fraud on chain inside the challenge window.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pqcSign, type UnifiedAccount } from "@qorechain/sdk";
import type { SealKeyPair } from "@qorechain/qoreseal";
import { bytesToHex, hexToBytes, type Address, type Hex } from "viem";
import { decodeFunctionData, parseAbiItem } from "viem";
import { checkBatch, checkRevealed, type FraudProof, type Verdict } from "../core/check.js";
import { attestMessage, type Leaf } from "../core/messages.js";
import { publicClient } from "../../scripts/lib-evm.js";
import { ABI, batchOf, call, claimOwed, ctx, ensureWindow, meterKey, PERIOD_SECONDS, read, SETTLEMENT } from "./chain.js";
import { allBatches, challengeNative, checkNativeBatch, rdk, ROLLUP } from "./native.js";
import { NET } from "../../scripts/lib-chain.js";

const DATA_DIR = process.env.ARUS_TOWER_DATA ?? new URL("../../state/tower", import.meta.url).pathname;
mkdirSync(DATA_DIR, { recursive: true });
const JOURNAL = join(DATA_DIR, "watchtower.json");
const DA_BASE = process.env.ARUS_DA_BASE ?? "http://127.0.0.1:8787";

export interface TowerEntry {
  index: string;
  checkedAt: string;
  /** sound/fraud/unanswered end the watchtower's work on a batch; challenge waits for the answer; alarm only reports. */
  verdict: "sound" | "fraud" | "alarm" | "challenge" | "unanswered";
  detail: string;
  signaturesChecked?: number;
  tx?: Hex;
  proof?: "BadTotal" | "BadSignature";
  leafIndex?: number;
  /** The finding as a code and numbers (sound: leaves, readings, sigs), for the page's two languages. */
  code?: string;
  vars?: Record<string, string | number>;
  ms: number;
}

/** Touched after every pass; the container health check reads its age. */
export function heartbeat() {
  writeFileSync(join(DATA_DIR, "alive"), new Date().toISOString());
}

export function towerJournal(): TowerEntry[] {
  return existsSync(JOURNAL) ? JSON.parse(readFileSync(JOURNAL, "utf8")) : [];
}

function save(j: TowerEntry[]) {
  writeFileSync(JOURNAL + ".tmp", JSON.stringify(j, null, 2));
  renameSync(JOURNAL + ".tmp", JOURNAL);
}

async function fetchBlob(dataHash: Hex): Promise<Uint8Array | null> {
  try {
    const r = await fetch(`${DA_BASE}/da/${dataHash}.json`, { signal: AbortSignal.timeout(15_000) });
    return r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

const FINAL = new Set(["sound", "fraud", "unanswered"]);

/** Check every pending batch not yet handled. Returns the new journal entries. */
export async function watchOnce(tower: UnifiedAccount, keys: SealKeyPair): Promise<TowerEntry[]> {
  const j = towerJournal();
  const count = await read<bigint>("batchCount");
  const fresh: TowerEntry[] = [];
  const now = BigInt(Math.floor(Date.now() / 1000));
  const add = (e: TowerEntry) => {
    j.push(e);
    fresh.push(e);
    save(j);
  };
  for (let i = count > 30n ? count - 30n : 0n; i < count; i++) {
    const mine = j.filter((e) => e.index === i.toString());
    if (mine.some((e) => FINAL.has(e.verdict))) continue;
    const b = await batchOf(i);
    if (b.status !== 1) continue;
    const t0 = Date.now();
    const asked = mine.find((e) => e.verdict === "challenge");
    if (asked) {
      const [, leafIndex, deadline, open] = await read<[Address, number, bigint, boolean]>("challengeOf", [i]);
      if (open && now > deadline) {
        // No answer in time: the batch dies, and the bond plus the reward come back to the watchtower.
        await ensureWindow(tower, 1, 600_000n);
        const tx = (await call(tower, "rejectUnanswered", [i], 600_000n)).hash;
        await claimOwed(tower);
        add({ index: i.toString(), checkedAt: new Date().toISOString(), verdict: "unanswered", detail: `no answer for leaf ${leafIndex} in time`, code: "unanswered", vars: { house: leafIndex + 1 }, leafIndex, tx, ms: Date.now() - t0 });
      } else if (!open) {
        // Answered: judge the leaf from what the sequencer revealed on chain, then prove or attest.
        const revealed = await answerOf(i);
        if (!revealed) continue;
        const proof = await checkRevealed({ ctx, period: b.period, periodSeconds: PERIOD_SECONDS, ...revealed, meterKey, enrolledMeter: (h: Address) => read<Address>("meterOf", [h]) });
        if (proof) add(await prove(tower, i, proof, t0));
        else {
          const tx = b.attested ? undefined : await attest(tower, i, b.headerHash);
          add({ index: i.toString(), checkedAt: new Date().toISOString(), verdict: "sound", detail: `house ${revealed.leaf.leafIndex + 1}'s readings revealed on chain and checked`, code: "revealed", vars: { house: revealed.leaf.leafIndex + 1, sigs: revealed.signatures.length }, tx, ms: Date.now() - t0 });
        }
      }
      continue;
    }
    if (now >= b.windowEnd) continue;
    const verdict: Verdict = await checkBatch({
      ctx,
      batch: { index: i, stateRoot: b.stateRoot, dataHash: b.dataHash, period: b.period, leafCount: b.leafCount, readingCount: b.readingCount, totalWh: b.totalWh },
      blob: await fetchBlob(b.dataHash),
      keys,
      periodSeconds: PERIOD_SECONDS,
      meterKey,
      enrolledMeter: (h: Address) => read<Address>("meterOf", [h]),
    });
    if (verdict.kind === "sound") {
      const tx = b.attested ? undefined : await attest(tower, i, b.headerHash);
      add({
        index: i.toString(),
        checkedAt: new Date().toISOString(),
        verdict: "sound",
        detail: `${verdict.leaves} households, ${verdict.readings} readings, ${verdict.signaturesChecked} ML-DSA-87 signatures verified`,
        signaturesChecked: verdict.signaturesChecked,
        code: "sound",
        vars: { leaves: verdict.leaves, readings: verdict.readings, sigs: verdict.signaturesChecked },
        tx,
        ms: Date.now() - t0,
      });
    } else if (verdict.kind === "fraud") {
      add(await prove(tower, i, verdict.proof, t0));
    } else if (verdict.leafIndex !== undefined && !(await read<boolean>("isChallengeOpen", [i]))) {
      // Something the contract cannot judge without the readings: ask for them, with a bond.
      const bondWei = await read<bigint>("challengeBond");
      await ensureWindow(tower, 1, 400_000n, bondWei);
      const tx = (await call(tower, "challengeLeaf", [i, verdict.leafIndex], 400_000n, bondWei)).hash;
      add({ index: i.toString(), checkedAt: new Date().toISOString(), verdict: "challenge", detail: verdict.why, code: "challenge", vars: { house: verdict.leafIndex + 1 }, leafIndex: verdict.leafIndex, tx, ms: Date.now() - t0 });
    } else if (!mine.some((x) => x.verdict === "alarm" && x.detail === verdict.why)) {
      add({ index: i.toString(), checkedAt: new Date().toISOString(), verdict: "alarm", detail: verdict.why, code: "alarm", ms: Date.now() - t0 });
    }
  }
  return fresh;
}

const NATIVE_FILE = join(DATA_DIR, "native-watch.json");

export interface NativeCheck {
  batchIndex: number;
  /** The block the batch was submitted at. A rejected batch's index is used again by the next batch, so the pair is the key. */
  submittedAt?: number;
  checkedAt: string;
  verdict: "sound" | "fraud";
  publishedRoot: string;
  honestRoot: string;
  tx?: string;
  upheld?: boolean;
  /** Who filed the upheld challenge, when it was not this watchtower (any account may). */
  by?: string;
}

/**
 * The transaction and the challenger of the upheld fraud on native batch `i` submitted at block `from`, read from the
 * chain's events. The first upheld challenge at or after that block: an earlier one belongs to an earlier batch that
 * held the same index.
 */
async function upheldBy(i: number, from: number): Promise<{ tx: string; challenger: string } | null> {
  const q = encodeURIComponent(`rdk_fraud_upheld.rollup_id='${ROLLUP}' AND rdk_fraud_upheld.batch_index='${i}' AND tx.height>=${from}`);
  try {
    const r = await fetch(`${NET.rest}/cosmos/tx/v1beta1/txs?query=${q}&pagination.limit=1&order_by=ORDER_BY_ASC`, { signal: AbortSignal.timeout(15_000) });
    const d = (await r.json()) as { tx_responses?: { txhash: string; events: { type: string; attributes: { key: string; value: string }[] }[] }[] };
    const t = d.tx_responses?.[0];
    if (!t) return null;
    const ev = t.events.find((e) => e.type === "rdk_fraud_upheld");
    return { tx: t.txhash, challenger: ev?.attributes.find((a) => a.key === "challenger")?.value ?? "" };
  } catch {
    return null;
  }
}

export function nativeWatchJournal(): NativeCheck[] {
  return existsSync(NATIVE_FILE) ? JSON.parse(readFileSync(NATIVE_FILE, "utf8")) : [];
}

/**
 * Re-execute every new batch of the native rollup from its inbox and challenge the ones whose published state the
 * inbox does not produce. The chain re-executes the same inputs and decides.
 */
export async function watchNativeOnce(tower: UnifiedAccount): Promise<NativeCheck[]> {
  const j = nativeWatchJournal();
  // A batch is one submission: index and block. A rejected index is used again by the next batch.
  const key = (i: number, h: number | undefined, root: string) => (h ? `${i}@${h}` : `${i}:${root}`);
  const seen = new Set(j.map((x) => key(Number(x.batchIndex), x.submittedAt, x.publishedRoot)));
  const settled = new Set(j.filter((x) => x.verdict === "sound").map((x) => Number(x.batchIndex)));
  const fresh: NativeCheck[] = [];
  let from = 0;
  while (settled.has(from)) from++;
  const batches = await allBatches(from).catch(() => []);
  for (const b of batches) {
    if (seen.has(key(b.batchIndex, b.submittedAt, b.stateRoot)) || seen.has(`${b.batchIndex}:${b.stateRoot}`)) continue;
    if (!["submitted", "challenged", "rejected"].includes(b.status)) continue;
    const { fraud, proof, honestRoot } = await checkNativeBatch(b);
    const entry: NativeCheck = { batchIndex: b.batchIndex, submittedAt: b.submittedAt, checkedAt: new Date().toISOString(), verdict: fraud ? "fraud" : "sound", publishedRoot: b.stateRoot, honestRoot };
    if (b.status === "rejected") {
      // Challenged before this pass saw it (by this watchtower in the same flow as the batch, or by any other account):
      // record the chain's decision and who filed it.
      const u = await upheldBy(b.batchIndex, b.submittedAt);
      entry.upheld = true;
      if (u) {
        entry.tx = u.tx;
        entry.by = u.challenger;
      }
    } else if (fraud) {
      entry.tx = await challengeNative(tower, b.batchIndex, proof);
      await new Promise((r) => setTimeout(r, 7000));
      const after = await rdk.rest.getBatch(ROLLUP, b.batchIndex).catch(() => null);
      entry.upheld = after?.status === "rejected";
    }
    j.push(entry);
    fresh.push(entry);
    writeFileSync(NATIVE_FILE + ".tmp", JSON.stringify(j, null, 2));
    renameSync(NATIVE_FILE + ".tmp", NATIVE_FILE);
  }
  return fresh;
}

async function attest(tower: UnifiedAccount, i: bigint, headerHash: Hex): Promise<Hex> {
  const sig = bytesToHex(pqcSign(tower.pqc.secretKey, hexToBytes(attestMessage(ctx, i, headerHash))));
  await ensureWindow(tower, 1, 1_500_000n);
  return (await call(tower, "attest", [i, sig], 1_500_000n)).hash;
}

async function prove(tower: UnifiedAccount, i: bigint, p: FraudProof, t0: number): Promise<TowerEntry> {
  // Contract v3 checks a signature against the meter key pinned at enrolment: send that key with the proof.
  const meterPub = p.kind === "BadSignature" ? await meterKey(p.leaf.meter) : null;
  await ensureWindow(tower, 1, 3_000_000n);
  const tx =
    p.kind === "BadTotal"
      ? (await call(tower, "proveBadTotal", [i, p.leaf, p.path, p.readings], 3_000_000n)).hash
      : (await call(tower, "proveBadSignature", [i, p.leaf, p.path, p.readings, BigInt(p.k!), p.signature!, meterPub ? bytesToHex(meterPub) : "0x"], 3_000_000n)).hash;
  await claimOwed(tower);
  return { index: i.toString(), checkedAt: new Date().toISOString(), verdict: "fraud", detail: p.why, code: p.code, vars: p.vars, proof: p.kind, leafIndex: p.leaf.leafIndex, tx, ms: Date.now() - t0 };
}

/** The readings and signatures the sequencer revealed for batch `i`, read back from the answerChallenge calldata. */
async function answerOf(i: bigint) {
  const head = await publicClient.getBlockNumber();
  const ev = parseAbiItem("event ChallengeAnswered(uint64 indexed index, uint32 leafIndex, address indexed answerer, uint64 windowEnd)");
  for (let to = head; to + 20_000n > head && to > 0n; to -= 2000n) {
    const logs = await publicClient.getLogs({ address: SETTLEMENT, event: ev, args: { index: i }, fromBlock: to > 2000n ? to - 1999n : 0n, toBlock: to });
    if (!logs.length) continue;
    const tx = await publicClient.getTransaction({ hash: logs[logs.length - 1].transactionHash });
    const { args } = decodeFunctionData({ abi: ABI, data: tx.input }) as unknown as {
      args: [bigint, Leaf, Hex[], { slots: readonly bigint[]; whs: readonly number[]; sigHashes: readonly Hex[] }, readonly Hex[]];
    };
    const [, leaf, path, r, signatures] = args;
    return { leaf, path: [...path], readings: { slots: [...r.slots], whs: [...r.whs], sigHashes: [...r.sigHashes] }, signatures: [...signatures] };
  }
  return null;
}
