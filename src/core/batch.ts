// The sequencer's batch: meter readings in, a signed-ready header and the published data out.
// Each household's readings (with the meters' ML-DSA-87 signatures) are sealed with ML-KEM-1024 to that household and
// the watchtower, so the public data holds ciphertext and hashes only. The leaf commits the household, its meter, the
// Wh, a hash of the readings and a hash of the envelope; the header commits the Merkle root of the leaves.
import { generateSealKeys, open, recipientOf, seal, type SealKeyPair, type SealRecipient } from "@qorechain/qoreseal";
import { bytesToHex, hexToBytes, keccak256, toBytes, type Address, type Hex } from "viem";
import {
  leafHash,
  readingHash,
  readingsHash,
  type Ctx,
  type Header,
  type Leaf,
} from "./messages.js";
import { rootOf } from "./merkle.js";

export const CHAIN_NAME = "qorechain-diana";

export interface Reading {
  slot: bigint;
  wh: number;
  /** The meter's ML-DSA-87 signature over readingMessage(slot, wh), 4627 bytes. */
  sig: Hex;
}

export interface HouseBatchInput {
  household: Address;
  meter: Address;
  readings: Reading[];
  recipient: SealRecipient;
}

/** What one household (and the watchtower) finds inside its envelope. */
export interface Sealed {
  format: "arus-household/1";
  index: string;
  period: string;
  leafIndex: number;
  household: Address;
  meter: Address;
  wh: string;
  readingsHash: Hex;
  readings: { slot: string; wh: number; sig: Hex }[];
}

/** The published data (DA blob). `dataHash` in the header is keccak256 of its exact bytes. */
export interface DataBlob {
  format: "arus-da/1";
  chainId: number;
  settlement: Address;
  index: string;
  period: string;
  leaves: { leafIndex: number; household: Address; leafHash: Hex; envelope: Hex; envelopeHash: Hex }[];
}

export type Tamper =
  | { kind: "none" }
  /** Add Wh to one household's leaf that no reading backs (provable with proveBadTotal). */
  | { kind: "inflate"; house: number; extraWh: number }
  /** Change one reading's Wh and keep the meter's old signature (provable with proveBadSignature). */
  | { kind: "forge"; house: number; reading: number; factor: number }
  /** Commit a readings hash for one house that its readings do not have: data nobody can show (challengeLeaf). */
  | { kind: "hide"; house: number; extraWh: number }
  /** Seal one house's honest readings to a key nobody holds: the data is unreadable, but the sequencer can still show
   * the readings on chain when challenged. */
  | { kind: "withhold"; house: number };

export interface BuiltBatch {
  header: Header;
  leaves: Leaf[];
  leafHashes: Hex[];
  blob: Uint8Array;
  sealed: Sealed[];
}

export function purposeOf(ctx: Ctx, index: bigint): string {
  return `arus:${ctx.settlement.toLowerCase()}:${index}`;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

export function buildBatch(o: {
  ctx: Ctx;
  index: bigint;
  prevHeaderHash: Hex;
  period: bigint;
  houses: HouseBatchInput[];
  watchtower: SealRecipient;
  tamper?: Tamper;
}): BuiltBatch {
  const tamper = o.tamper ?? { kind: "none" };
  const leaves: Leaf[] = [];
  const sealed: Sealed[] = [];
  const blobLeaves: DataBlob["leaves"] = [];
  let totalWh = 0n;
  let readingCount = 0;
  o.houses.forEach((h, i) => {
    const readings = h.readings.map((r) => ({ ...r }));
    if (tamper.kind === "forge" && tamper.house === i) {
      const r = readings[tamper.reading];
      r.wh = Math.max(r.wh + 1, Math.round(r.wh * tamper.factor));
    }
    const hashes = readings.map((r) => readingHash(o.ctx, h.meter, r.slot, r.wh, keccak256(r.sig)));
    let rh = readingsHash(hashes);
    let wh = readings.reduce((s, r) => s + BigInt(r.wh), 0n);
    if (tamper.kind === "inflate" && tamper.house === i) wh += BigInt(tamper.extraWh);
    if (tamper.kind === "hide" && tamper.house === i) {
      // The lie: more Wh, under a readings hash that no set of signed readings produces.
      wh += BigInt(tamper.extraWh);
      rh = keccak256(toBytes(`no readings behind this leaf ${o.index} ${i}`));
    }
    const body: Sealed = {
      format: "arus-household/1",
      index: o.index.toString(),
      period: o.period.toString(),
      leafIndex: i,
      household: h.household,
      meter: h.meter,
      wh: wh.toString(),
      readingsHash: rh,
      readings: readings.map((r) => ({ slot: r.slot.toString(), wh: r.wh, sig: r.sig })),
    };
    const nobody = tamper.kind === "withhold" && tamper.house === i;
    const envelope = seal({
      chainId: CHAIN_NAME,
      purpose: purposeOf(o.ctx, o.index),
      recipients: nobody ? [recipientOf(generateSealKeys())] : [h.recipient, o.watchtower],
      plaintext: enc.encode(JSON.stringify(body)),
      mode: "mlkem",
    });
    const envelopeHash = keccak256(envelope);
    const leaf: Leaf = {
      leafIndex: i,
      household: h.household,
      meter: h.meter,
      wh,
      readingCount: readings.length,
      readingsHash: rh,
      envelopeHash,
    };
    leaves.push(leaf);
    sealed.push(body);
    blobLeaves.push({
      leafIndex: i,
      household: h.household,
      leafHash: leafHash(o.index, leaf),
      envelope: bytesToHex(envelope),
      envelopeHash,
    });
    totalWh += wh;
    readingCount += readings.length;
  });
  const leafHashes = blobLeaves.map((l) => l.leafHash);
  const data: DataBlob = {
    format: "arus-da/1",
    chainId: o.ctx.chainId,
    settlement: o.ctx.settlement,
    index: o.index.toString(),
    period: o.period.toString(),
    leaves: blobLeaves,
  };
  const blob = enc.encode(JSON.stringify(data));
  const header: Header = {
    index: o.index,
    prevHeaderHash: o.prevHeaderHash,
    stateRoot: rootOf(leafHashes),
    dataHash: keccak256(blob),
    period: o.period,
    totalWh,
    leafCount: leaves.length,
    readingCount,
  };
  return { header, leaves, leafHashes, blob, sealed };
}

export function parseBlob(blob: Uint8Array): DataBlob {
  const d = JSON.parse(dec.decode(blob)) as DataBlob;
  if (d.format !== "arus-da/1") throw new Error("not an Arus data blob");
  return d;
}

/** Open one leaf's envelope with a recipient's keys (household or watchtower). */
export function openLeaf(ctx: Ctx, index: bigint, envelopeHex: Hex, keys: SealKeyPair): Sealed {
  const plaintext = open({ chainId: CHAIN_NAME, purpose: purposeOf(ctx, index), envelope: hexToBytes(envelopeHex), keys });
  return JSON.parse(dec.decode(plaintext)) as Sealed;
}

/** The leaf a household proves in a withdrawal, rebuilt from its opened envelope. */
export function leafFromSealed(s: Sealed, envelopeHash: Hex): Leaf {
  return {
    leafIndex: s.leafIndex,
    household: s.household,
    meter: s.meter,
    wh: BigInt(s.wh),
    readingCount: s.readings.length,
    readingsHash: s.readingsHash,
    envelopeHash,
  };
}

export const utf8 = (s: string) => toBytes(s);
