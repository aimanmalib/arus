// The watchtower's check of one batch, from the published data alone plus its own ML-KEM key and the meters' ML-DSA-87
// keys read from the chain. It returns either "sound" or the first fraud it can prove on chain, with the proof.
// Problems it can see but the contract cannot judge (missing data, an envelope that does not match its leaf) are
// reported as alarms: the watchtower then refuses to attest.
import { pqcVerify } from "@qorechain/sdk";
import type { SealKeyPair } from "@qorechain/qoreseal";
import { hexToBytes, keccak256, type Address, type Hex } from "viem";
import { leafFromSealed, openLeaf, parseBlob, type Sealed } from "./batch.js";
import { leafHash, readingHash, readingMessage, readingsHash, SLOT_SECONDS, type Ctx, type Leaf } from "./messages.js";
import { pathOf, rootOf } from "./merkle.js";

export interface OnChainBatch {
  index: bigint;
  stateRoot: Hex;
  dataHash: Hex;
  period: bigint;
  leafCount: number;
  readingCount: number;
  totalWh: bigint;
}

export interface FraudProof {
  kind: "BadTotal" | "BadSignature";
  leaf: Leaf;
  path: Hex[];
  readings: { slots: bigint[]; whs: number[]; sigHashes: Hex[] };
  /** BadSignature only: which reading, and its full signature. */
  k?: number;
  signature?: Hex;
  why: string;
}

export type Verdict =
  | { kind: "sound"; leaves: number; readings: number; signaturesChecked: number }
  | { kind: "fraud"; proof: FraudProof }
  | { kind: "alarm"; why: string };

export async function checkBatch(o: {
  ctx: Ctx;
  batch: OnChainBatch;
  blob: Uint8Array | null;
  keys: SealKeyPair;
  periodSeconds: number;
  meterKey: (meter: Address) => Promise<Uint8Array | null>;
  enrolledMeter: (household: Address) => Promise<Address>;
}): Promise<Verdict> {
  const { ctx, batch } = o;
  if (!o.blob) return { kind: "alarm", why: "published data not available" };
  if (keccak256(o.blob) !== batch.dataHash) return { kind: "alarm", why: "published data does not match the data hash" };
  const data = parseBlob(o.blob);
  if (BigInt(data.index) !== batch.index || data.leaves.length !== batch.leafCount) {
    return { kind: "alarm", why: "published data is for another batch" };
  }
  const listed = data.leaves.map((l) => l.leafHash);
  if (rootOf(listed) !== batch.stateRoot) return { kind: "alarm", why: "listed leaves do not make the state root" };

  let signaturesChecked = 0;
  let readings = 0;
  for (const [i, l] of data.leaves.entries()) {
    if (l.leafIndex !== i || keccak256(l.envelope) !== l.envelopeHash) {
      return { kind: "alarm", why: `leaf ${i}: envelope hash does not match` };
    }
    let s: Sealed;
    try {
      s = openLeaf(ctx, batch.index, l.envelope, o.keys);
    } catch {
      return { kind: "alarm", why: `leaf ${i}: the watchtower cannot open the envelope` };
    }
    const leaf = leafFromSealed(s, l.envelopeHash);
    if (leafHash(batch.index, leaf) !== l.leafHash) return { kind: "alarm", why: `leaf ${i}: envelope does not match the leaf` };
    const r = {
      slots: s.readings.map((x) => BigInt(x.slot)),
      whs: s.readings.map((x) => x.wh),
      sigHashes: s.readings.map((x) => keccak256(x.sig)),
    };
    const hashes = r.slots.map((slot, j) => readingHash(ctx, leaf.meter, slot, r.whs[j], r.sigHashes[j]));
    if (readingsHash(hashes) !== leaf.readingsHash) return { kind: "alarm", why: `leaf ${i}: readings do not match the leaf` };
    const path = pathOf(listed, i);

    // What the contract checks in proveBadTotal.
    const enrolled = await o.enrolledMeter(leaf.household);
    const start = batch.period * BigInt(o.periodSeconds);
    const end = start + BigInt(o.periodSeconds);
    let sum = 0n;
    let bad: string | null = null;
    if (enrolled.toLowerCase() !== leaf.meter.toLowerCase()) bad = "the leaf's meter is not the household's enrolled meter";
    if (!bad && r.slots.length !== leaf.readingCount) bad = "reading count differs";
    r.slots.forEach((slot, j) => {
      if (bad) return;
      if (slot < start || slot >= end || slot % BigInt(SLOT_SECONDS) !== 0n) bad = `reading ${j} is outside the period`;
      else if (j > 0 && slot <= r.slots[j - 1]) bad = `reading ${j} repeats a slot`;
      sum += BigInt(r.whs[j]);
    });
    if (!bad && sum !== leaf.wh) bad = `readings add up to ${sum} Wh but the leaf claims ${leaf.wh} Wh`;
    if (bad) return { kind: "fraud", proof: { kind: "BadTotal", leaf, path, readings: r, why: bad } };

    // What the contract checks in proveBadSignature: every reading against the meter's registered ML-DSA-87 key.
    const pub = await o.meterKey(leaf.meter);
    for (const [k, x] of s.readings.entries()) {
      const sig = hexToBytes(x.sig);
      const ok = pub !== null && sig.length === 4627 && pqcVerify(pub, hexToBytes(readingMessage(ctx, leaf.meter, BigInt(x.slot), x.wh)), sig);
      signaturesChecked++;
      if (!ok) {
        return {
          kind: "fraud",
          proof: {
            kind: "BadSignature",
            leaf,
            path,
            readings: r,
            k,
            signature: x.sig,
            why: `reading ${k} (${x.wh} Wh) does not carry the meter's ML-DSA-87 signature`,
          },
        };
      }
    }
    readings += s.readings.length;
  }
  if (readings !== batch.readingCount) return { kind: "alarm", why: "reading count differs from the header" };
  return { kind: "sound", leaves: data.leaves.length, readings, signaturesChecked };
}
