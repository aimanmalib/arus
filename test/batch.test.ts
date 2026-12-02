// The sequencer's batch and the watchtower's check, with real ML-DSA-87 keys and real ML-KEM-1024 sealing (no chain).
import { describe, expect, it } from "vitest";
import { generatePqcKeypair, pqcSign } from "@qorechain/sdk";
import { generateSealKeys, recipientOf } from "@qorechain/qoreseal";
import { bytesToHex, getAddress, hexToBytes, keccak256, type Address, type Hex } from "viem";
import { buildBatch, openLeaf, parseBlob, type Reading, type Tamper } from "../src/core/batch.js";
import { checkBatch, checkRevealed } from "../src/core/check.js";
import { leafHash, readingMessage, type Ctx } from "../src/core/messages.js";
import { pathOf, rootOf, verifyPath } from "../src/core/merkle.js";

const ctx: Ctx = { chainId: 9800, settlement: getAddress("0xbcf7c50dd15f05bd19e1c3a02365562eeedb5ee3") };
const PERIOD = 498911n;
const addr = (n: number) => getAddress(`0x${n.toString(16).padStart(40, "0")}`) as Address;
const meters = [1, 2, 3].map(() => generatePqcKeypair());
const meterAddr = [addr(11), addr(12), addr(13)];
const houseAddr = [addr(21), addr(22), addr(23)];
const houseKeys = [1, 2, 3].map(() => generateSealKeys());
const towerKeys = generateSealKeys();
const outsider = generateSealKeys();

function readings(i: number): Reading[] {
  return [0, 1, 2, 3].map((j) => {
    const slot = PERIOD * 3600n + BigInt(j * 900);
    const wh = 100 + i * 10 + j;
    return { slot, wh, sig: bytesToHex(pqcSign(meters[i].secretKey, hexToBytes(readingMessage(ctx, meterAddr[i], slot, wh)))) };
  });
}

function build(tamper?: Tamper, keep = 4) {
  return buildBatch({
    ctx,
    index: 7n,
    prevHeaderHash: `0x${"ab".repeat(32)}`,
    period: PERIOD,
    houses: [0, 1, 2].map((i) => ({ household: houseAddr[i], meter: meterAddr[i], readings: readings(i).slice(0, i === 0 ? keep : 4), recipient: recipientOf(houseKeys[i]) })),
    watchtower: recipientOf(towerKeys),
    tamper,
  });
}

function check(b: ReturnType<typeof build>, blob: Uint8Array | null = b.blob, over: { totalWh?: bigint } = {}) {
  return checkBatch({
    ctx,
    batch: { index: 7n, stateRoot: b.header.stateRoot, dataHash: b.header.dataHash, period: PERIOD, leafCount: 3, readingCount: b.header.readingCount, totalWh: b.header.totalWh, ...over },
    blob,
    keys: towerKeys,
    periodSeconds: 3600,
    meterKey: async (m: Address) => meters[meterAddr.indexOf(m)]?.publicKey ?? null,
    enrolledMeter: async (h: Address) => meterAddr[houseAddr.indexOf(h)],
  });
}

describe("batch", () => {
  const honest = build();

  it("commits the leaves, the data and the totals", () => {
    expect(honest.header.leafCount).toBe(3);
    expect(honest.header.readingCount).toBe(12);
    expect(honest.header.totalWh).toBe(BigInt(4 * 100 + 6 + 4 * 110 + 6 + 4 * 120 + 6));
    expect(honest.header.dataHash).toBe(keccak256(honest.blob));
    expect(honest.header.stateRoot).toBe(rootOf(honest.leafHashes));
    honest.leaves.forEach((l, i) => expect(verifyPath(leafHash(7n, l), i, pathOf(honest.leafHashes, i), honest.header.stateRoot)).toBe(true));
  });

  it("the published data holds no reading in the clear", () => {
    const text = new TextDecoder().decode(honest.blob);
    for (const i of [0, 1, 2]) for (const r of readings(i)) expect(text.includes(r.sig.slice(2, 200))).toBe(false);
    expect(text.includes('"wh"')).toBe(false);
  });

  it("each household opens its own envelope, the watchtower opens all, an outsider opens none", () => {
    const data = parseBlob(honest.blob);
    for (const [i, l] of data.leaves.entries()) {
      expect(openLeaf(ctx, 7n, l.envelope as Hex, houseKeys[i]).wh).toBe(String(honest.leaves[i].wh));
      expect(openLeaf(ctx, 7n, l.envelope as Hex, towerKeys).household).toBe(houseAddr[i]);
      expect(() => openLeaf(ctx, 7n, l.envelope as Hex, outsider)).toThrow();
      expect(() => openLeaf(ctx, 7n, l.envelope as Hex, houseKeys[(i + 1) % 3])).toThrow();
    }
  });

  it("the watchtower finds an honest batch sound after checking all 12 signatures", async () => {
    expect(await check(honest)).toEqual({ kind: "sound", leaves: 3, readings: 12, signaturesChecked: 12 });
  });

  it("catches an inflated total with a BadTotal proof", async () => {
    const v = await check(build({ kind: "inflate", house: 1, extraWh: 2500 }));
    expect(v.kind).toBe("fraud");
    if (v.kind !== "fraud") return;
    expect(v.proof.kind).toBe("BadTotal");
    expect(v.proof.leaf.leafIndex).toBe(1);
    expect(v.proof.why).toMatch(/add up to 446 Wh but the leaf claims 2946 Wh/);
  });

  it("catches a changed reading with a BadSignature proof on that reading", async () => {
    const v = await check(build({ kind: "forge", house: 0, reading: 2, factor: 3 }));
    expect(v.kind).toBe("fraud");
    if (v.kind !== "fraud") return;
    expect(v.proof.kind).toBe("BadSignature");
    expect(v.proof.k).toBe(2);
    expect(keccak256(v.proof.signature!)).toBe(v.proof.readings.sigHashes[2]);
  });

  it("raises an alarm (no attestation) for missing or altered data", async () => {
    expect(await check(honest, null)).toEqual({ kind: "alarm", why: "published data not available", leafIndex: 0 });
    const altered = new Uint8Array(honest.blob);
    altered[altered.length - 3] ^= 1;
    expect((await check(honest, altered)).kind).toBe("alarm");
  });

  it("proves a leaf that leaves out a reading (v3), and withholds its attestation for a wrong header total", async () => {
    expect(await check(honest, honest.blob, { totalWh: honest.header.totalWh + 1n })).toEqual({ kind: "alarm", why: `the header claims ${honest.header.totalWh + 1n} Wh but its leaves add up to ${honest.header.totalWh} Wh` });
    const short = build(undefined, 3);
    expect(short.header.readingCount).toBe(11);
    const v = await check(short);
    expect(v.kind).toBe("fraud");
    if (v.kind !== "fraud") return;
    expect(v.proof.kind).toBe("BadTotal");
    expect(v.proof.code).toBe("missing");
    expect(v.proof.leaf.leafIndex).toBe(0);
  });

  it("challenges a leaf whose readings do not match it (hide), and one nobody can open (withhold)", async () => {
    const hidden = await check(build({ kind: "hide", house: 2, extraWh: 1800 }));
    expect(hidden).toEqual({ kind: "alarm", why: "leaf 2: readings do not match the leaf", leafIndex: 2 });
    const withheld = await check(build({ kind: "withhold", house: 1 }));
    expect(withheld).toEqual({ kind: "alarm", why: "leaf 1: the watchtower cannot open the envelope", leafIndex: 1 });
  });

  it("judges readings revealed on chain: honest ones pass, a changed one fails its signature", async () => {
    const b = build({ kind: "withhold", house: 1 });
    const leaf = b.leaves[1];
    const rs = readings(1);
    const revealed = { slots: rs.map((r) => r.slot), whs: rs.map((r) => r.wh), sigHashes: rs.map((r) => keccak256(r.sig)) };
    const common = {
      ctx,
      period: PERIOD,
      periodSeconds: 3600,
      leaf,
      path: pathOf(b.leafHashes, 1),
      meterKey: async (m: Address) => meters[meterAddr.indexOf(m)]?.publicKey ?? null,
      enrolledMeter: async (h: Address) => meterAddr[houseAddr.indexOf(h)],
    };
    expect(await checkRevealed({ ...common, readings: revealed, signatures: rs.map((r) => r.sig) })).toBeNull();
    const forged = { ...revealed, whs: [...revealed.whs] };
    forged.whs[3] += 1000;
    const bad = await checkRevealed({ ...common, leaf: { ...leaf, wh: leaf.wh + 1000n }, readings: forged, signatures: rs.map((r) => r.sig) });
    expect(bad?.kind).toBe("BadSignature");
    expect(bad?.k).toBe(3);
  });
});
