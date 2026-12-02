// The sequencer service: simulated meters sign one period of readings, the sequencer seals them, publishes the data,
// signs the header with its ML-DSA-87 key and settles it. After the challenge window it finalizes the batch and relays
// each household's withdrawal (the demo plays the households: it opens each envelope with that household's key).
import { mkdirSync, readFileSync, writeFileSync, existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import { pqcSign, type UnifiedAccount } from "@qorechain/sdk";
import { resolveRecipient } from "@qorechain/qoreseal/network";
import { bytesToHex, getAddress, hexToBytes, keccak256, type Address, type Hex } from "viem";
import { buildBatch, leafFromSealed, openLeaf, parseBlob, CHAIN_NAME, type Reading, type Tamper } from "../core/batch.js";
import { headerMessage, readingMessage } from "../core/messages.js";
import { pathOf } from "../core/merkle.js";
import { exportedWh, replayPeriod, slotsOf } from "../core/solar.js";
import { sealKeysOf, unifiedAccount } from "../../scripts/lib-accounts.js";
import { ARUS, batchOf, call, ctx, ensureWindow, NET, PERIOD_SECONDS, read, WINDOW_SECONDS } from "./chain.js";

export const DATA_DIR = process.env.ARUS_DATA ?? new URL("../../state/data", import.meta.url).pathname;
mkdirSync(join(DATA_DIR, "da"), { recursive: true });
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
  const sig = bytesToHex(pqcSign(a.sequencer.pqc.secretKey, hexToBytes(headerMessage(ctx, built.header))));
  await ensureWindow(a.sequencer, 8, 1_500_000n);
  // Keep at least two slashes in the bond, so a lie is always worth proving.
  const slash = BigInt(ARUS.contract.slashWei);
  if ((await read<bigint>("bond")) < 2n * slash) await call(a.sequencer, "postBond", [], 150_000n, BigInt(ARUS.contract.bondWei));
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
    if (b.status === 1 && now >= b.submittedAt + BigInt(WINDOW_SECONDS) + 5n) {
      await ensureWindow(a.sequencer, 6, 400_000n);
      e.finalizeTx = (await call(a.sequencer, "finalize", [index], 400_000n)).hash;
      done.push(`finalized ${index}`);
      saveJournal(j);
    }
    const after = b.status === 2 ? b : await batchOf(index);
    if (after.status === 2 && !e.withdrawals) {
      e.withdrawals = await withdrawAll(a, index, e.dataHash);
      done.push(`withdrew ${index}`);
      saveJournal(j);
    }
  }
  return done;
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
    const sealed = openLeaf(ctx, index, l.envelope, sealKeysOf(house.mnemonic));
    const leaf = leafFromSealed(sealed, l.envelopeHash);
    if ((await read<boolean>("withdrawn", [index, leaf.leafIndex])) || leaf.wh === 0n) continue;
    await ensureWindow(a.sequencer, 4, 400_000n);
    const { hash } = await call(a.sequencer, "withdraw", [index, leaf, pathOf(listed, i)], 400_000n);
    out.push({ household: leaf.household, wh: leaf.wh.toString(), tx: hash });
  }
  return out;
}
