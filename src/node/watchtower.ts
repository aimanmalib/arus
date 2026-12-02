// The watchtower service: an independent process with its own keys. For every pending batch it downloads the published
// data (over HTTP, as any outsider would), opens every envelope it is a recipient of, re-verifies each meter's
// ML-DSA-87 signature against the key on chain, recomputes every leaf and the state root, and then either attests
// (an ML-DSA-87 signature the contract checks) or proves the fraud on chain inside the challenge window.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pqcSign, type UnifiedAccount } from "@qorechain/sdk";
import type { SealKeyPair } from "@qorechain/qoreseal";
import { bytesToHex, hexToBytes, type Address, type Hex } from "viem";
import { checkBatch, type Verdict } from "../core/check.js";
import { attestMessage } from "../core/messages.js";
import { batchOf, call, ctx, ensureWindow, meterKey, PERIOD_SECONDS, read, WINDOW_SECONDS } from "./chain.js";

const DATA_DIR = process.env.ARUS_TOWER_DATA ?? new URL("../../state/tower", import.meta.url).pathname;
mkdirSync(DATA_DIR, { recursive: true });
const JOURNAL = join(DATA_DIR, "watchtower.json");
const DA_BASE = process.env.ARUS_DA_BASE ?? "http://127.0.0.1:8787";

export interface TowerEntry {
  index: string;
  checkedAt: string;
  verdict: "sound" | "fraud" | "alarm";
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

/** Check every pending batch not yet handled. Returns the new journal entries. */
export async function watchOnce(tower: UnifiedAccount, keys: SealKeyPair): Promise<TowerEntry[]> {
  const j = towerJournal();
  const handled = new Set(j.filter((e) => e.verdict !== "alarm").map((e) => e.index));
  const count = await read<bigint>("batchCount");
  const fresh: TowerEntry[] = [];
  const now = BigInt(Math.floor(Date.now() / 1000));
  for (let i = count > 30n ? count - 30n : 0n; i < count; i++) {
    if (handled.has(i.toString())) continue;
    const b = await batchOf(i);
    if (b.status !== 1 || now >= b.submittedAt + BigInt(WINDOW_SECONDS)) continue;
    const t0 = Date.now();
    const verdict: Verdict = await checkBatch({
      ctx,
      batch: { index: i, stateRoot: b.stateRoot, dataHash: b.dataHash, period: b.period, leafCount: b.leafCount, readingCount: b.readingCount, totalWh: b.totalWh },
      blob: await fetchBlob(b.dataHash),
      keys,
      periodSeconds: PERIOD_SECONDS,
      meterKey,
      enrolledMeter: (h: Address) => read<Address>("meterOf", [h]),
    });
    const entry: TowerEntry = { index: i.toString(), checkedAt: new Date().toISOString(), verdict: verdict.kind, detail: "", ms: 0 };
    if (verdict.kind === "sound") {
      entry.detail = `${verdict.leaves} households, ${verdict.readings} readings, ${verdict.signaturesChecked} ML-DSA-87 signatures verified`;
      entry.signaturesChecked = verdict.signaturesChecked;
      entry.code = "sound";
      entry.vars = { leaves: verdict.leaves, readings: verdict.readings, sigs: verdict.signaturesChecked };
      if (!b.attested) {
        const sig = bytesToHex(pqcSign(tower.pqc.secretKey, hexToBytes(attestMessage(ctx, i, b.headerHash))));
        await ensureWindow(tower, 4, 1_500_000n);
        entry.tx = (await call(tower, "attest", [i, sig], 1_500_000n)).hash;
      }
    } else if (verdict.kind === "fraud") {
      const p = verdict.proof;
      entry.detail = p.why;
      entry.code = p.code;
      entry.vars = p.vars;
      entry.proof = p.kind;
      entry.leafIndex = p.leaf.leafIndex;
      await ensureWindow(tower, 4, 3_000_000n);
      entry.tx =
        p.kind === "BadTotal"
          ? (await call(tower, "proveBadTotal", [i, p.leaf, p.path, p.readings], 3_000_000n)).hash
          : (await call(tower, "proveBadSignature", [i, p.leaf, p.path, p.readings, BigInt(p.k!), p.signature!], 3_000_000n)).hash;
    } else {
      entry.detail = verdict.why;
      entry.code = "alarm";
      if (j.some((x) => x.index === entry.index && x.verdict === "alarm" && x.detail === entry.detail)) continue;
    }
    entry.ms = Date.now() - t0;
    j.push(entry);
    fresh.push(entry);
    save(j);
  }
  return fresh;
}
