// What the page shows, read from the chain (the source of truth) and joined with the two journals for the transaction
// hashes. Cached for a few seconds so many viewers do not multiply RPC calls.
import { existsSync, readFileSync } from "node:fs";
import { formatEther, getAddress, type Address } from "viem";
import { replayPeriod } from "../core/solar.js";
import { publicClient } from "../../scripts/lib-evm.js";
import { ARUS, batchOf, CHAIN, FRAUD, NET, PERIOD_SECONDS, read, SETTLEMENT, STATUS, WINDOW_SECONDS } from "./chain.js";
import { journal, nativeJournal } from "./sequencer.js";
import { nativeState, ROLLUP } from "./native.js";

export const PUBLIC = JSON.parse(readFileSync(new URL("../../config/accounts.public.json", import.meta.url), "utf8")) as {
  sequencer: { qor: string; evm: Address };
  watchtower: { qor: string; evm: Address };
  households: { role: string; qor: string; evm: Address; meter: { qor: string; evm: Address } }[];
};

const TOWER_JOURNAL = process.env.ARUS_TOWER_JOURNAL ?? new URL("../../state/tower/watchtower.json", import.meta.url).pathname;
const TOWER_NATIVE = TOWER_JOURNAL.replace(/watchtower\.json$/, "native-watch.json");

function readJson<T>(path: string, fallback: T): T {
  try {
    return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : fallback;
  } catch {
    return fallback;
  }
}

type TowerRow = { index: string; verdict: string; detail: string; tx?: string; ms: number; proof?: string; leafIndex?: number; checkedAt: string; code?: string; vars?: Record<string, string | number> };

function towerEntries(): TowerRow[] {
  try {
    return existsSync(TOWER_JOURNAL) ? JSON.parse(readFileSync(TOWER_JOURNAL, "utf8")) : [];
  } catch {
    return [];
  }
}

export interface RunState {
  busy: boolean;
  kind?: string;
  startedAt?: string;
  error?: string;
  cooldownUntil?: number;
  lastIndex?: string;
}

let cache: { at: number; body: unknown } | null = null;

export async function pageState(run: RunState) {
  if (cache && Date.now() - cache.at < 3000) return { ...(cache.body as object), run, now: Math.floor(Date.now() / 1000) };
  const [count, bond, pool, credited, paid] = await Promise.all([
    read<bigint>("batchCount"),
    read<bigint>("bond"),
    read<bigint>("pool"),
    read<bigint>("totalCreditedWh"),
    read<bigint>("totalPaid"),
  ]);
  const j = journal();
  const tower = towerEntries();
  const from = count > 24n ? count - 24n : 0n;
  const batches = [];
  for (let i = count - 1n; i >= from; i--) {
    const b = await batchOf(i);
    const e = j.find((x) => x.index === i.toString());
    const rows = tower.filter((x) => x.index === i.toString());
    const t = rows.filter((x) => x.verdict !== "alarm" && x.verdict !== "challenge").at(-1) ?? rows.at(-1);
    const asked = rows.find((x) => x.verdict === "challenge");
    const [, cLeaf, cDeadline, cOpen] = b.status === 1 ? await read<[string, number, bigint, boolean]>("challengeOf", [i]) : [null, 0, 0n, false];
    batches.push({
      index: Number(i),
      period: Number(b.period),
      status: STATUS[b.status],
      attested: b.attested,
      fraud: FRAUD[b.fraud],
      prover: b.prover,
      submittedAt: Number(b.submittedAt),
      challengeEnds: Number(b.windowEnd),
      finalizedAt: Number(b.finalizedAt),
      receiptId: b.receiptId,
      headerHash: b.headerHash,
      stateRoot: b.stateRoot,
      dataHash: b.dataHash,
      totalWh: Number(b.totalWh),
      leafCount: b.leafCount,
      readingCount: b.readingCount,
      tamper: e?.tamper ?? null,
      submitTx: e?.submitTx ?? null,
      finalizeTx: e?.finalizeTx ?? null,
      withdrawals: e?.withdrawals ?? [],
      watchtower: t ? { verdict: t.verdict, detail: t.detail, code: t.code ?? null, vars: t.vars ?? null, tx: t.tx ?? null, ms: t.ms, proof: t.proof ?? null, leafIndex: t.leafIndex ?? null } : null,
      challenge: asked
        ? {
            leafIndex: asked.leafIndex ?? 0,
            detail: asked.detail,
            tx: asked.tx ?? null,
            open: cOpen,
            deadline: Number(cDeadline),
            answerTx: e?.challenge?.answerTx ?? null,
            unanswerable: e?.challenge?.unanswerable ?? false,
          }
        : null,
    });
    if (i === 0n) break;
  }
  const households = [];
  for (const [k, h] of PUBLIC.households.entries()) {
    const balance = await publicClient.getBalance({ address: getAddress(h.evm) });
    households.push({
      role: h.role,
      label: ARUS.households[k].label,
      kWp: ARUS.households[k].kWp,
      address: h.qor,
      evm: h.evm,
      meter: h.meter,
      creditedWh: Number(await read<bigint>("creditedWh", [h.evm])),
      balanceQor: formatEther(balance),
    });
  }
  const native = await nativeSummary(j);
  for (const b of batches) (b as Record<string, unknown>).native = native.byArus[b.index] ?? null;
  const body = {
    native: native.view,
    contract: {
      address: SETTLEMENT,
      chainId: NET.evmChainId,
      deployTx: CHAIN.settlement.deployTx,
      deployBlock: CHAIN.settlement.deployBlock,
      challengeWindowSeconds: WINDOW_SECONDS,
      responseSeconds: Number(await read<bigint>("responseSeconds")),
      challengeBondQor: formatEther(await read<bigint>("challengeBond")),
      periodSeconds: PERIOD_SECONDS,
      tariffWeiPerWh: ARUS.contract.tariffWeiPerWh,
      slashQor: formatEther(BigInt(ARUS.contract.slashWei)),
    },
    totals: {
      batches: Number(count),
      finalized: batches.filter((b) => b.status === "Finalized").length,
      rejected: batches.filter((b) => b.status === "Rejected").length,
      bondQor: formatEther(bond),
      poolQor: formatEther(pool),
      creditedWh: Number(credited),
      paidQor: formatEther(paid),
    },
    accounts: { sequencer: PUBLIC.sequencer, watchtower: PUBLIC.watchtower },
    households,
    batches,
    day: dayStrip(batches),
    replay: ARUS.replay,
  };
  cache = { at: Date.now(), body };
  return { ...body, run, now: Math.floor(Date.now() / 1000) };
}

/** The replay day that holds the newest batch: every 15-minute slot of every house, with the batch that holds it. */
function dayStrip(batches: { period: number; status: string; index: number; withdrawals: { household: string; wh: string }[] }[]) {
  const r = ARUS.replay;
  const hours = r.lastHour - r.firstHour + 1;
  const newest = batches[0];
  let dayN = 0;
  if (newest) {
    for (let n = 0; n < hours * 60; n++) {
      if (Number(replayPeriod(n, r, PERIOD_SECONDS)) === newest.period) {
        dayN = Math.floor(n / hours);
        break;
      }
    }
  }
  const periods = Array.from({ length: hours }, (_, h) => replayPeriod(dayN * hours + h, r, PERIOD_SECONDS));
  const byIndex = new Map(batches.map((b) => [b.index, b]));
  const byPeriod = new Map<number, { status: string; index: number }[]>();
  for (const b of batches) byPeriod.set(b.period, [...(byPeriod.get(b.period) ?? []), b]);
  return {
    date: new Date((Number(periods[0]) * PERIOD_SECONDS + r.utcOffsetMinutes * 60) * 1000).toISOString().slice(0, 10),
    hours: periods.map((p, h) => {
      const held = byPeriod.get(Number(p)) ?? [];
      const live = held.find((b) => b.status !== "Rejected");
      return {
        period: Number(p),
        localHour: r.firstHour + h,
        status: live?.status ?? (held.length ? "Rejected" : "Open"),
        index: live?.index ?? held[0]?.index ?? null,
        rejected: held.filter((b) => b.status === "Rejected").map((b) => b.index),
        // Public: an hour total becomes public on chain when the household withdraws it. The 15-minute readings stay
        // sealed; the page asks /api/open for one household's view.
        houses: PUBLIC.households.map((h) => {
          const w = (live ? byIndex.get(live.index)?.withdrawals ?? [] : []).find((x) => x.household.toLowerCase() === h.evm.toLowerCase());
          return w ? Number(w.wh) : null;
        }),
      };
    }),
  };
}

export function invalidate() {
  cache = null;
}

/** The native rollup's state, and for each Arus batch the inbox post and x/rdk batch that carry it. */
async function nativeSummary(j: ReturnType<typeof journal>) {
  const mirrored = nativeJournal();
  const checks = readJson<{ batchIndex: number; submittedAt?: number; verdict: string; tx?: string; upheld?: boolean; by?: string; publishedRoot: string; honestRoot: string }[]>(TOWER_NATIVE, []);
  const byArus: Record<number, unknown> = {};
  try {
    const { rollup, inbox, batches, history, bondUqor } = await nativeState();
    // A rejected batch's index goes to the next batch, so the chain's batch list holds the live ones and the rejected
    // ones come from the chain's events (fraudHistory), each named by its transactions.
    const live = batches.filter((b) => b.status !== "rejected");
    const status = new Map(live.map((b) => [b.batchIndex, b.status]));
    const mine = (b: { batchIndex: number; stateRoot: string }) => mirrored.find((n) => Number(n.batchIndex) === b.batchIndex && n.stateRoot === b.stateRoot);
    for (const e of j) {
      if (!e.native) continue;
      const nb = mirrored.find((n) => !n.lie && Number(n.inboxStart) <= e.native!.sequence && e.native!.sequence <= Number(n.inboxEnd) && status.has(Number(n.batchIndex)));
      byArus[Number(e.index)] = {
        postTx: e.native.postTx,
        sequence: e.native.sequence,
        batchIndex: nb ? Number(nb.batchIndex) : null,
        batchTx: nb?.tx ?? null,
        status: nb ? status.get(Number(nb.batchIndex)) ?? "submitted" : null,
        receiptVerified: nb?.receipt?.verified ?? false,
      };
    }
    const create = readJson<Record<string, string>>(new URL("../../config/native.json", import.meta.url).pathname, {});
    const rows = [
      ...live.map((b) => {
        const m = mine(b);
        const c = checks.find((x) => x.batchIndex === b.batchIndex && (x.submittedAt ? x.submittedAt === b.submittedAt : x.publishedRoot === b.stateRoot));
        return {
          batchIndex: b.batchIndex,
          height: b.submittedAt,
          status: b.status,
          postFrom: b.inboxStart + 1,
          postTo: b.inboxEnd,
          tx: m?.tx ?? null,
          lie: false,
          receiptVerified: m?.receipt?.verified ?? false,
          check: c ? { verdict: c.verdict, tx: c.tx ?? null, upheld: c.upheld ?? null, by: c.by ?? null } : null,
        };
      }),
      ...history.map((h) => ({
        batchIndex: h.batchIndex,
        height: h.submitHeight ?? h.height,
        status: "rejected",
        postFrom: h.inboxStart !== null ? h.inboxStart + 1 : null,
        postTo: h.inboxEnd,
        tx: h.submitTx,
        // Only the Arus sequencer submits to arus-1, and it publishes a wrong root only in a drill.
        lie: h.submitter === PUBLIC.sequencer.qor,
        // x/rdk gave this index to a later batch.
        reused: live.some((b) => b.batchIndex === h.batchIndex) || history.some((o) => o.batchIndex === h.batchIndex && o.height > h.height),
        receiptVerified: false,
        check: { verdict: "fraud", tx: h.challengeTx, upheld: true, by: h.challenger },
      })),
    ].sort((a, b) => b.height - a.height);
    return {
      byArus,
      view: {
        rollupId: ROLLUP,
        status: rollup.status,
        settlementMode: rollup.settlementMode,
        executionVm: rollup.executionVm,
        sequencing: rollup.sequencing,
        proofSystem: rollup.proofSystem ?? "fraud",
        escrowQor: Number(rollup.escrowBalance) / 1e6,
        challengeWindowSec: rollup.challengeWindowSec ?? null,
        createTx: create.createRollup ?? null,
        inboxHead: inbox.headSequence,
        inboxConsumed: inbox.consumedSequence,
        bondQor: Number(bondUqor) / 1e6,
        minBondQor: Number(ARUS.native?.submitterBondQor ?? 1000),
        batches: rows.slice(0, 12),
      },
    };
  } catch {
    return { byArus, view: null };
  }
}
