// The sequencer service: simulated meters sign one period of readings, the sequencer seals them, publishes the data,
// signs the header with its ML-DSA-87 key and settles it. After the challenge window it finalizes the batch and relays
// each household's withdrawal (the demo plays the households: it opens each envelope with that household's key).
import { mkdirSync, readFileSync, writeFileSync, existsSync, renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { pqcSign, type UnifiedAccount } from "@qorechain/sdk";
import { resolveRecipient } from "@qorechain/qoreseal/network";
import { bytesToHex, getAddress, hexToBytes, keccak256, type Address, type Hex } from "viem";
import { buildBatch, leafFromSealed, openLeaf, parseBlob, CHAIN_NAME, type Reading, type Tamper } from "../core/batch.js";
import { headerMessage, readingHash, readingMessage, readingsHash } from "../core/messages.js";
import { pathOf } from "../core/merkle.js";
import { exportedWh, replayPeriod, slotsOf } from "../core/solar.js";
import { sealKeysOf, unifiedAccount } from "../../scripts/lib-accounts.js";
import { ARUS, batchOf, call, claimOwed, ctx, ensureWindow, NET, PERIOD_SECONDS, read } from "./chain.js";
import { commitmentOf, mirrorDue, nativeReceipt, postCommitment, rdk, ROLLUP, type NativeBatch } from "./native.js";

export const DATA_DIR = process.env.ARUS_DATA ?? new URL("../../state/data", import.meta.url).pathname;
mkdirSync(join(DATA_DIR, "da"), { recursive: true });
// The sequencer's own copy of each batch in the clear (leaves, readings, signatures), to answer challenges. Never served.
mkdirSync(join(DATA_DIR, "plain"), { recursive: true, mode: 0o700 });
const JOURNAL = join(DATA_DIR, "sequencer.json");

export interface JournalEntry {
  index: string;
  period: string;
  tamper: Tamper["kind"];
  dataHash: Hex;
  submitTx: Hex;
  submittedAt: string;
  finalizeTx?: Hex;
  withdrawals?: { household: Address; wh: string; tx: Hex }[];
  /** A leaf challenge on this batch: answered (tx) or not answerable (the batch committed readings it cannot show). */
  challenge?: { leafIndex: number; answerTx?: Hex; unanswerable?: boolean };
  /** The settled batch's commitment in the native rollup's inbox (x/rdk MsgPostRollupData). */
  native?: { postTx: string; sha256: string; sequence: number };
  note?: string;
}

export function journal(): JournalEntry[] {
  return existsSync(JOURNAL) ? JSON.parse(readFileSync(JOURNAL, "utf8")) : [];
}

function saveJournal(j: JournalEntry[]) {
  writeFileSync(JOURNAL + ".tmp", JSON.stringify(j, null, 2));
  renameSync(JOURNAL + ".tmp", JOURNAL);
}

export interface Actors {
  sequencer: UnifiedAccount;
  houses: { acc: UnifiedAccount; mnemonic: string }[];
  meters: UnifiedAccount[];
  watchtowerAddress: string;
}

export async function loadActors(mnemonics: Record<string, string>): Promise<Actors> {
  const houses = [];
  const meters = [];
  for (const h of ARUS.households as { role: string; meter: string }[]) {
    houses.push({ acc: await unifiedAccount(mnemonics[h.role]), mnemonic: mnemonics[h.role] });
    meters.push(await unifiedAccount(mnemonics[h.meter]));
  }
  const pub = JSON.parse(readFileSync(new URL("../../config/accounts.public.json", import.meta.url), "utf8"));
  return { sequencer: await unifiedAccount(mnemonics.sequencer), houses, meters, watchtowerAddress: pub.watchtower.qor };
}

/** The first replay period no live batch holds (a rejected batch frees its period). */
export async function nextPeriod(): Promise<bigint> {
  for (let n = 0; n < 24 * 60; n++) {
    const p = replayPeriod(n, ARUS.replay, PERIOD_SECONDS);
    if ((await read<bigint>("periodHolder", [p])) === 0n) return p;
  }
  throw new Error("replay calendar exhausted");
}

/** The simulated meters sign every 15-minute reading of the period. */
export function meterReadings(a: Actors, period: bigint): Reading[][] {
  return (ARUS.households as { kWp: number; baseLoadW: number }[]).map((h, i) =>
    slotsOf(period, PERIOD_SECONDS).map((slot) => {
      const wh = exportedWh(h, i, slot, ARUS.replay.utcOffsetMinutes);
      const msg = hexToBytes(readingMessage(ctx, getAddress(a.meters[i].evm), slot, wh));
      return { slot, wh, sig: bytesToHex(pqcSign(a.meters[i].pqc.secretKey, msg)) };
    }),
  );
}

export async function runHour(a: Actors, tamper: Tamper = { kind: "none" }): Promise<JournalEntry> {
  const period = await nextPeriod();
  const index = await read<bigint>("batchCount");
  const prev = await read<Hex>("lastHeaderHash");
  const readings = meterReadings(a, period);
  const recipient = (address: string) => resolveRecipient({ rest: NET.rest, chainId: CHAIN_NAME, address, mode: "mlkem" });
  const houses = [];
  for (const [i, h] of a.houses.entries()) {
    houses.push({
      household: getAddress(h.acc.evm),
      meter: getAddress(a.meters[i].evm),
      readings: readings[i],
      recipient: await recipient(h.acc.cosmos),
    });
  }
  const built = buildBatch({ ctx, index, prevHeaderHash: prev, period, houses, watchtower: await recipient(a.watchtowerAddress), tamper });
  // Publish the data before the header refers to it.
  writeFileSync(join(DATA_DIR, "da", `${built.header.dataHash}.json`), built.blob);
  writeFileSync(
    join(DATA_DIR, "plain", `${index}.json`),
    JSON.stringify({ leaves: built.leaves, leafHashes: built.leafHashes, sealed: built.sealed }, (_k, v) => (typeof v === "bigint" ? v.toString() : v)),
    { mode: 0o600 },
  );
  const sig = bytesToHex(pqcSign(a.sequencer.pqc.secretKey, hexToBytes(headerMessage(ctx, built.header))));
  // Keep at least two slashes in the bond, so a lie is always worth proving.
  const slash = BigInt(ARUS.contract.slashWei);
  const topUp = (await read<bigint>("bond")) < 2n * slash;
  await ensureWindow(a.sequencer, topUp ? 2 : 1, 1_500_000n, topUp ? BigInt(ARUS.contract.bondWei) : 0n);
  if (topUp) await call(a.sequencer, "postBond", [], 150_000n, BigInt(ARUS.contract.bondWei));
  const { hash } = await call(a.sequencer, "submitBatch", [built.header, sig], 1_500_000n);
  const entry: JournalEntry = {
    index: index.toString(),
    period: period.toString(),
    tamper: tamper.kind,
    dataHash: built.header.dataHash,
    submitTx: hash,
    submittedAt: new Date().toISOString(),
  };
  const j = journal();
  j.push(entry);
  saveJournal(j);
  return entry;
}

/** Finalize every pending batch whose window has closed, then relay each household's withdrawal. */
export async function settleDue(a: Actors): Promise<string[]> {
  const done: string[] = [];
  const j = journal();
  const now = BigInt(Math.floor(Date.now() / 1000));
  for (const e of j) {
    const index = BigInt(e.index);
    const b = await batchOf(index);
    const [, leafIndex, deadline, open] = b.status === 1 ? await read<[Address, number, bigint, boolean]>("challengeOf", [index]) : [null, 0, 0n, false];
    if (open && now <= deadline && !e.challenge) {
      e.challenge = await answer(a, index, leafIndex);
      done.push(`challenge on ${index}: ${e.challenge.answerTx ? "answered" : "cannot answer"}`);
      saveJournal(j);
      continue;
    }
    if (b.status === 1 && !open && now >= b.windowEnd + 5n) {
      await ensureWindow(a.sequencer, 1, 400_000n);
      e.finalizeTx = (await call(a.sequencer, "finalize", [index], 400_000n)).hash;
      done.push(`finalized ${index}`);
      saveJournal(j);
    }
    const after = b.status === 2 ? b : await batchOf(index);
    if (after.status === 2 && !e.native && NATIVE_ON) {
      try {
        const payload = commitmentOf({ index: Number(index), period: Number(after.period), headerHash: after.headerHash, stateRoot: after.stateRoot, dataHash: after.dataHash, receiptId: after.receiptId });
        const posted = await postCommitment(a.sequencer, payload);
        await new Promise((r) => setTimeout(r, 6000));
        const head = (await rdk.rest.getInbox(ROLLUP)).headSequence;
        e.native = { postTx: posted.tx, sha256: posted.sha256, sequence: head };
        done.push(`posted ${index} to ${ROLLUP} #${head}`);
      } catch (err) {
        done.push(`native post of ${index} stopped: ${(err as Error).message.slice(0, 120)}`);
      }
      saveJournal(j);
    }
    if (after.status === 2 && !e.withdrawals) {
      try {
        e.withdrawals = await withdrawAll(a, index, e.dataHash);
        done.push(`withdrew ${index}`);
      } catch (err) {
        done.push(`withdrawals of ${index} stopped: ${(err as Error).message.slice(0, 120)}`);
      }
      saveJournal(j);
    }
  }
  if (NATIVE_ON) {
    try {
      // The fraud drill: an operator drops this file in the data folder; the next native batch publishes a state root its
      // inbox does not produce, and the watchtower should get it rejected. It costs the sequencer its submitter bond.
      const drillFlag = join(DATA_DIR, "native-drill");
      const lie = existsSync(drillFlag);
      // Batch the commitments: one native batch per few posts (or after a while) keeps the fees small.
      const inbox = await rdk.rest.getInbox(ROLLUP);
      const waiting = inbox.headSequence - inbox.consumedSequence;
      const last = nativeJournal().at(-1);
      const stale = !last || Date.now() - Date.parse(last.submittedAt) > Number(ARUS.native?.batchMaxWaitMinutes ?? 120) * 60_000;
      const due = waiting > 0 && (lie || stale || waiting >= Number(ARUS.native?.batchMinPosts ?? 4));
      const nb = due ? await mirrorDue(a.sequencer, { lie }) : null;
      if (nb && lie) unlinkSync(drillFlag);
      if (nb) {
        const list = nativeJournal();
        list.push({ ...nb, submittedAt: new Date().toISOString() });
        saveNative(list);
        done.push(`native batch ${nb.batchIndex} (inbox ${nb.inboxStart}..${nb.inboxEnd}): ${nb.tx}`);
      }
    } catch (err) {
      done.push(`native batch stopped: ${(err as Error).message.slice(0, 160)}`);
    }
  }
  // Contract v3 credits the bond of an answered challenge to the sequencer: take it.
  const claimed = await claimOwed(a.sequencer);
  if (claimed) done.push(`claimed what the contract owed the sequencer: ${claimed}`);
  return done;
}

const NATIVE_FILE = join(DATA_DIR, "native.json");
export const NATIVE_ON = process.env.ARUS_NATIVE !== "0";

export function nativeJournal(): (NativeBatch & { submittedAt: string; receipt?: { verified: boolean; detail?: string } })[] {
  return existsSync(NATIVE_FILE) ? JSON.parse(readFileSync(NATIVE_FILE, "utf8")) : [];
}

function saveNative(list: unknown[]) {
  writeFileSync(NATIVE_FILE + ".tmp", JSON.stringify(list, null, 2));
  renameSync(NATIVE_FILE + ".tmp", NATIVE_FILE);
}

/** Build and verify the native settlement receipt of every mirrored batch that does not have one yet. */
export async function nativeReceipts(): Promise<string[]> {
  const list = nativeJournal();
  const done: string[] = [];
  for (const n of list) {
    if (n.receipt?.verified || n.lie) continue;
    try {
      const { verification } = await nativeReceipt(Number(n.batchIndex));
      const v = verification as unknown as { valid?: boolean; ok?: boolean; reason?: string; errors?: string[] };
      n.receipt = { verified: Boolean(v.valid ?? v.ok), detail: v.reason ?? (v.errors ?? []).join("; ") };
      done.push(`native receipt ${n.batchIndex}: ${n.receipt.verified ? "verified" : n.receipt.detail}`);
    } catch (err) {
      n.receipt = { verified: false, detail: (err as Error).message.slice(0, 160) };
    }
  }
  if (done.length) saveNative(list);
  return done;
}

/** Reveal the challenged leaf's readings and signatures on chain, if this sequencer has readings that match its leaf. */
async function answer(a: Actors, index: bigint, leafIndex: number): Promise<NonNullable<JournalEntry["challenge"]>> {
  const plain = JSON.parse(readFileSync(join(DATA_DIR, "plain", `${index}.json`), "utf8")) as {
    leaves: { leafIndex: number; household: Address; meter: Address; wh: string; readingCount: number; readingsHash: Hex; envelopeHash: Hex }[];
    leafHashes: Hex[];
    sealed: { readings: { slot: string; wh: number; sig: Hex }[] }[];
  };
  const l = plain.leaves[leafIndex];
  const leaf = { ...l, wh: BigInt(l.wh) };
  const rs = plain.sealed[leafIndex].readings;
  const readings = { slots: rs.map((r) => BigInt(r.slot)), whs: rs.map((r) => r.wh), sigHashes: rs.map((r) => keccak256(r.sig)) };
  const hashes = readings.slots.map((slot, j) => readingHash(ctx, leaf.meter, slot, readings.whs[j], readings.sigHashes[j]));
  if (readingsHash(hashes) !== leaf.readingsHash) return { leafIndex, unanswerable: true };
  await ensureWindow(a.sequencer, 1, 2_500_000n);
  const { hash } = await call(a.sequencer, "answerChallenge", [index, leaf, pathOf(plain.leafHashes, leafIndex), readings, rs.map((r) => r.sig)], 2_500_000n);
  return { leafIndex, answerTx: hash };
}

async function withdrawAll(a: Actors, index: bigint, dataHash: Hex) {
  const blob = readFileSync(join(DATA_DIR, "da", `${dataHash}.json`));
  if (keccak256(blob) !== dataHash) throw new Error(`data for batch ${index} does not match its hash`);
  const data = parseBlob(blob);
  const listed = data.leaves.map((l) => l.leafHash);
  const out: { household: Address; wh: string; tx: Hex }[] = [];
  for (const [i, l] of data.leaves.entries()) {
    const house = a.houses.find((h) => getAddress(h.acc.evm) === getAddress(l.household));
    if (!house) continue;
    // The household rebuilds its leaf from its own envelope. When that envelope cannot be opened (the sequencer sealed
    // it to nobody) and the leaf was revealed on chain by an answered challenge, the same leaf is public: use the
    // sequencer's copy of it, which the contract checks against the root anyway.
    let leaf;
    try {
      leaf = leafFromSealed(openLeaf(ctx, index, l.envelope, sealKeysOf(house.mnemonic)), l.envelopeHash);
    } catch {
      const plain = JSON.parse(readFileSync(join(DATA_DIR, "plain", `${index}.json`), "utf8"));
      const p = plain.leaves[i];
      leaf = { ...p, wh: BigInt(p.wh) };
    }
    if ((await read<boolean>("withdrawn", [index, leaf.leafIndex])) || leaf.wh === 0n) continue;
    await ensureWindow(a.sequencer, 1, 400_000n, 0n, listed.length - i);
    const { hash } = await call(a.sequencer, "withdraw", [index, leaf, pathOf(listed, i)], 400_000n);
    out.push({ household: leaf.household, wh: leaf.wh.toString(), tx: hash });
  }
  return out;
}
