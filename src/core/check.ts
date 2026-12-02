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
  /** The reason as a code and numbers, so the page can say it in either language. */
  code: "meter" | "count" | "missing" | "slot" | "repeat" | "sum" | "sig";
  vars: Record<string, string | number>;
}

export type Verdict =
  | { kind: "sound"; leaves: number; readings: number; signaturesChecked: number }
  | { kind: "fraud"; proof: FraudProof }
  /** Something the contract cannot judge yet. With `leafIndex`, the watchtower challenges that leaf (the sequencer
   * must reveal its readings on chain); without, it only withholds its attestation. */
  | { kind: "alarm"; why: string; leafIndex?: number };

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
  if (!o.blob) return { kind: "alarm", why: "published data not available", leafIndex: 0 };
  if (keccak256(o.blob) !== batch.dataHash) return { kind: "alarm", why: "published data does not match the data hash", leafIndex: 0 };
  const data = parseBlob(o.blob);
  if (BigInt(data.index) !== batch.index || data.leaves.length !== batch.leafCount) {
    return { kind: "alarm", why: "published data is for another batch" };
  }
  const listed = data.leaves.map((l) => l.leafHash);
  if (rootOf(listed) !== batch.stateRoot) return { kind: "alarm", why: "listed leaves do not make the state root" };

  let signaturesChecked = 0;
  let readings = 0;
  let leavesWh = 0n;
  const perHour = o.periodSeconds / SLOT_SECONDS;
  for (const [i, l] of data.leaves.entries()) {
    if (l.leafIndex !== i || keccak256(l.envelope) !== l.envelopeHash) {
      return { kind: "alarm", why: `leaf ${i}: envelope hash does not match`, leafIndex: i };
    }
    let s: Sealed;
    try {
      s = openLeaf(ctx, batch.index, l.envelope, o.keys);
    } catch {
      return { kind: "alarm", why: `leaf ${i}: the watchtower cannot open the envelope`, leafIndex: i };
    }
    const leaf = leafFromSealed(s, l.envelopeHash);
    if (leafHash(batch.index, leaf) !== l.leafHash) return { kind: "alarm", why: `leaf ${i}: envelope does not match the leaf`, leafIndex: i };
    const r = {
      slots: s.readings.map((x) => BigInt(x.slot)),
      whs: s.readings.map((x) => x.wh),
      sigHashes: s.readings.map((x) => keccak256(x.sig)),
    };
    const hashes = r.slots.map((slot, j) => readingHash(ctx, leaf.meter, slot, r.whs[j], r.sigHashes[j]));
    if (readingsHash(hashes) !== leaf.readingsHash) return { kind: "alarm", why: `leaf ${i}: readings do not match the leaf`, leafIndex: i };
    const path = pathOf(listed, i);

    // What the contract checks in proveBadTotal.
    const enrolled = await o.enrolledMeter(leaf.household);
    const start = batch.period * BigInt(o.periodSeconds);
    const end = start + BigInt(o.periodSeconds);
    let sum = 0n;
    let bad: { why: string; code: FraudProof["code"]; vars: Record<string, string | number> } | null = null;
    const house = i + 1;
    if (enrolled.toLowerCase() !== leaf.meter.toLowerCase()) bad = { why: "the leaf's meter is not the household's enrolled meter", code: "meter", vars: { house } };
    if (!bad && r.slots.length !== leaf.readingCount) bad = { why: "reading count differs", code: "count", vars: { house } };
    // Contract v3: meters sign every slot of the period (0 Wh included), so a leaf with fewer readings left some out.
    if (!bad && r.slots.length !== perHour) bad = { why: `the leaf shows ${r.slots.length} readings of the hour's ${perHour}`, code: "missing", vars: { house, n: r.slots.length, of: perHour } };
    r.slots.forEach((slot, j) => {
      if (bad) return;
      if (slot < start || slot >= end || slot % BigInt(SLOT_SECONDS) !== 0n) bad = { why: `reading ${j} is outside the period`, code: "slot", vars: { house, j } };
      else if (j > 0 && slot <= r.slots[j - 1]) bad = { why: `reading ${j} repeats a slot`, code: "repeat", vars: { house, j } };
      sum += BigInt(r.whs[j]);
    });
    if (!bad && sum !== leaf.wh) {
      bad = { why: `readings add up to ${sum} Wh but the leaf claims ${leaf.wh} Wh`, code: "sum", vars: { house, sum: Number(sum), claimed: Number(leaf.wh) } };
    }
    if (bad) return { kind: "fraud", proof: { kind: "BadTotal", leaf, path, readings: r, ...bad } };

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
            code: "sig",
            vars: { house: i + 1, k, wh: x.wh },
          },
        };
      }
    }
    readings += s.readings.length;
    leavesWh += leaf.wh;
  }
  if (readings !== batch.readingCount) return { kind: "alarm", why: "reading count differs from the header" };
  // A lie the contract does not judge (docs/threat-model.md): a header total that is not the sum of its leaves. Nothing
  // is paid from it; the watchtower withholds its attestation and says why.
  if (leavesWh !== batch.totalWh) return { kind: "alarm", why: `the header claims ${batch.totalWh} Wh but its leaves add up to ${leavesWh} Wh` };
  return { kind: "sound", leaves: data.leaves.length, readings, signaturesChecked };
}

/**
 * Judge one leaf from readings revealed on chain (an answered challenge): the same checks as above, so the watchtower
 * can prove a lie found in what the sequencer revealed. Returns null when the leaf is sound.
 */
export async function checkRevealed(o: {
  ctx: Ctx;
  period: bigint;
  periodSeconds: number;
  leaf: Leaf;
  path: Hex[];
  readings: { slots: bigint[]; whs: number[]; sigHashes: Hex[] };
  signatures: Hex[];
  meterKey: (meter: Address) => Promise<Uint8Array | null>;
  enrolledMeter: (household: Address) => Promise<Address>;
}): Promise<FraudProof | null> {
  const { leaf, readings: r } = o;
  const house = leaf.leafIndex + 1;
  const enrolled = await o.enrolledMeter(leaf.household);
  const start = o.period * BigInt(o.periodSeconds);
  const end = start + BigInt(o.periodSeconds);
  const base = { leaf, path: o.path, readings: r };
  if (enrolled.toLowerCase() !== leaf.meter.toLowerCase()) return { kind: "BadTotal", ...base, why: "the leaf's meter is not the household's enrolled meter", code: "meter", vars: { house } };
  if (r.slots.length !== leaf.readingCount) return { kind: "BadTotal", ...base, why: "reading count differs", code: "count", vars: { house } };
  const perHour = o.periodSeconds / SLOT_SECONDS;
  if (r.slots.length !== perHour) {
    return { kind: "BadTotal", ...base, why: `the leaf shows ${r.slots.length} readings of the hour's ${perHour}`, code: "missing", vars: { house, n: r.slots.length, of: perHour } };
  }
  let sum = 0n;
  for (const [j, slot] of r.slots.entries()) {
    if (slot < start || slot >= end || slot % BigInt(SLOT_SECONDS) !== 0n) return { kind: "BadTotal", ...base, why: `reading ${j} is outside the period`, code: "slot", vars: { house, j } };
    if (j > 0 && slot <= r.slots[j - 1]) return { kind: "BadTotal", ...base, why: `reading ${j} repeats a slot`, code: "repeat", vars: { house, j } };
    sum += BigInt(r.whs[j]);
  }
  if (sum !== leaf.wh) {
    return { kind: "BadTotal", ...base, why: `readings add up to ${sum} Wh but the leaf claims ${leaf.wh} Wh`, code: "sum", vars: { house, sum: Number(sum), claimed: Number(leaf.wh) } };
  }
  const pub = await o.meterKey(leaf.meter);
  for (const [k, sigHex] of o.signatures.entries()) {
    const sig = hexToBytes(sigHex);
    const ok = pub !== null && sig.length === 4627 && pqcVerify(pub, hexToBytes(readingMessage(o.ctx, leaf.meter, r.slots[k], r.whs[k])), sig);
    if (!ok) {
      return { kind: "BadSignature", ...base, k, signature: sigHex, why: `reading ${k} (${r.whs[k]} Wh) does not carry the meter's ML-DSA-87 signature`, code: "sig", vars: { house, k, wh: r.whs[k] } };
    }
  }
  return null;
}
