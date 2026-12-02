// pnpm adversarial [--sample N] [--out file]: hostile calls against the LIVE ArusSettlement contract on diana, each
// one an eth_call (a simulation at the latest block: no key, nothing is sent, nothing is spent). Every attempt names
// the reason the contract must give; the run fails when one is accepted or refused for another reason.
//
// The attempts follow docs/threat-model.md: forged and one-byte-altered ML-DSA-87 signatures, replays (of earlier
// batches, of batches signed for contract v2, of withdrawals), signatures of classical size, callers without a
// post-quantum key, headers over the limits, wrong recipients and amounts, false fraud proofs, forged receipts.
// Real material comes from public transactions (the calldata of batches and withdrawals listed in evidence/).
// Writes the counts per class, the reasons, the block and the commit to the --out file (default
// evidence/adversarial-<date>.json). A smaller --sample runs every hour in CI (.github/workflows/adversarial.yml).
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { decodeFunctionData, getAddress, keccak256, toHex, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ABI, CHAIN, SETTLEMENT } from "../src/node/chain.js";
import { publicClient, revertName } from "./lib-evm.js";

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const SAMPLE = Number(arg("--sample") ?? 0);
const OUT = arg("--out") ?? `evidence/adversarial-${new Date().toISOString().slice(0, 10)}.json`;

// Deterministic randomness per run, so a run can be repeated from its seed.
let seed = Number(arg("--seed") ?? Date.now() % 2 ** 31);
const SEED = seed;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const randBytes = (n: number): Hex => toHex(Uint8Array.from({ length: n }, () => Math.floor(rnd() * 256)));
const randAddr = (): Address => privateKeyToAccount(keccak256(randBytes(32))).address;
const flipByte = (h: Hex, at: number): Hex => {
  const b = Buffer.from(h.slice(2), "hex");
  b[at % b.length] ^= 1 + Math.floor(rnd() * 255);
  return `0x${b.toString("hex")}`;
};

type Attempt = { cls: string; fn: string; args: unknown[]; from: Address; value?: bigint; expect: string[]; view?: boolean };
const CLASSES: Record<string, string> = {
  "forged-signature": "submitBatch with a random 4,627-byte ML-DSA-87 signature, from a caller with no post-quantum key",
  "real-signature-one-byte": "submitBatch with a real ML-DSA-87 signature from an earlier batch, one byte changed, on the next header",
  "replay-batch": "submitBatch replaying an earlier batch's header and signature exactly",
  "replay-from-v2": "submitBatch replaying a header signed for contract v2, aimed at v3's next index (the domain names the contract)",
  "classical-size-signature": "submitBatch with a signature of classical size (64, 65 bytes) or one byte off 4,627",
  "header-over-limits": "submitBatch with no leaves, too many leaves, or more readings than its leaves can hold",
  "period-not-over": "submitBatch for an hour that has not ended",
  "period-taken": "submitBatch for an hour a live batch already settled",
  "broken-link": "submitBatch that does not link to the last header",
  "attest-forged": "attest on a batch that is not pending, or that does not exist, with a forged signature",
  "false-fraud-proof": "proveBadTotal against an honest settled batch",
  "challenge-settled": "challengeLeaf with the bond on a batch that already settled",
  "answer-without-challenge": "answerChallenge or rejectUnanswered where no challenge is open",
  "replay-withdrawal": "withdraw replaying a household's withdrawal exactly",
  "wrong-recipient": "withdraw with the leaf's household changed to another address",
  "inflated-wh": "withdraw with more Wh than the leaf commits",
  "path-one-byte": "withdraw with one byte of the Merkle path changed",
  "leaf-one-byte": "withdraw with one byte of the leaf's readings or envelope hash changed",
  "other-batch": "withdraw a leaf against another finalized batch",
  "rejected-batch": "withdraw from a batch the chain rejected",
  "not-operator": "enrol a household from an address that is not the operator",
  "meter-without-pq-key": "enrol (as the operator, simulated) a meter that has no registered ML-DSA-87 key",
  "claim-nothing": "claim with nothing owed",
  "finalize-again": "finalize a batch that already settled or was rejected, or one that does not exist",
  "forged-receipt": "verifyReceipt with one byte of a real receipt id changed (must return false)",
};

const journal = (f: string) => JSON.parse(readFileSync(f, "utf8")) as { batches: { index: string | number; status: string; submitTx: Hex; receiptId?: Hex; withdrawals?: { tx: Hex }[] }[] };
// The batches recorded in evidence/, plus the ones the live page has settled since (when the page answers).
const v3 = journal("evidence/journal-v3.json");
try {
  const live = (await (await fetch("https://arus.sasateguh.com/api/state", { signal: AbortSignal.timeout(15_000) })).json()) as typeof v3 & { contract?: { address?: string } };
  if (String(live.contract?.address ?? "").toLowerCase() === String(CHAIN.settlement.address).toLowerCase()) {
    const known = new Set(v3.batches.map((b) => String(b.index)));
    for (const b of live.batches) if (!known.has(String(b.index)) && b.submitTx) v3.batches.push(b);
  }
} catch {
  // the page is down: the recorded batches are enough
}
const v2 = journal("evidence/journal-v2.json");
const decode = async (hash: Hex) => decodeFunctionData({ abi: ABI, data: (await publicClient.getTransaction({ hash })).input });

const block = await publicClient.getBlockNumber();
const now = BigInt(Math.floor(Date.now() / 1000));
// Every read and every call at the same block: a batch the live page submits meanwhile cannot change the expected reason.
const at = <T>(functionName: string, args: unknown[] = []) =>
  publicClient.readContract({ address: SETTLEMENT, abi: ABI, functionName: functionName as never, args: args as never, blockNumber: block }) as Promise<T>;
const batchCount = await at<bigint>("batchCount");
const lastHeaderHash = await at<Hex>("lastHeaderHash");
const operator = getAddress(await at<Address>("operator"));
const sequencer = getAddress(await at<Address>("sequencer"));
const challengeBond = await at<bigint>("challengeBond");
// A free hour long past: nobody holds it, so only the signature can refuse the header.
let free = 490_000n;
while ((await at<bigint>("periodHolder", [free])) !== 0n) free++;

type Header = { index: bigint; prevHeaderHash: Hex; stateRoot: Hex; dataHash: Hex; period: bigint; totalWh: bigint; leafCount: number; readingCount: number };
type Leaf = { household: Address; meter: Address; wh: bigint; readingCount: number; readingsHash: Hex; envelopeHash: Hex; leafIndex: number };
const real: { h: Header; sig: Hex }[] = [];
for (const b of v3.batches) {
  const d = await decode(b.submitTx);
  if (d.functionName === "submitBatch") real.push({ h: d.args![0] as Header, sig: d.args![1] as Hex });
}
const fromV2: { h: Header; sig: Hex }[] = [];
for (const b of v2.batches) {
  const d = await decode(b.submitTx);
  if (d.functionName === "submitBatch") fromV2.push({ h: d.args![0] as Header, sig: d.args![1] as Hex });
}
const withdrawals: { index: bigint; leaf: Leaf; path: Hex[] }[] = [];
for (const b of v3.batches) {
  for (const w of b.withdrawals ?? []) {
    const d = await decode(w.tx);
    if (d.functionName === "withdraw") withdrawals.push({ index: d.args![0] as bigint, leaf: d.args![1] as Leaf, path: [...(d.args![2] as Hex[])] });
  }
}
const finalized = v3.batches.filter((b) => b.status === "Finalized").map((b) => BigInt(b.index));
const rejected = v3.batches.filter((b) => b.status === "Rejected").map((b) => BigInt(b.index));
const next = (h: Header, over: Partial<Header> = {}): Header => ({ ...h, index: batchCount, prevHeaderHash: lastHeaderHash, period: free, ...over });
const base = real[0].h;
const sub = (cls: string, h: Header, sig: Hex, expect: string[], from = randAddr()): Attempt => ({ cls, fn: "submitBatch", args: [h, sig], from, expect });

const A: Attempt[] = [];
for (let k = 0; k < 100; k++) A.push(sub("forged-signature", next(base), randBytes(4627), ["BadSignature"]));
for (let k = 0; k < 100; k++) {
  const r = real[k % real.length];
  A.push(sub("real-signature-one-byte", next(r.h), flipByte(r.sig, Math.floor(rnd() * 4627)), ["BadSignature"]));
}
for (const r of real) A.push(sub("replay-batch", r.h, r.sig, ["BadIndex"]));
for (const r of fromV2) A.push(sub("replay-from-v2", next(r.h), r.sig, ["BadSignature"]));
for (const n of [0, 32, 64, 65, 65, 64, 4626, 4628, 33, 72]) A.push(sub("classical-size-signature", next(base), randBytes(n), ["BadSignatureLength"]));
for (const over of [{ leafCount: 0 }, { leafCount: 257 }, { leafCount: 4_000_000 }, { readingCount: 0 }, { leafCount: 1, readingCount: 97 }, { leafCount: 3, readingCount: 289 }]) {
  for (let k = 0; k < 3; k++) A.push(sub("header-over-limits", next(base, over), randBytes(4627), ["BadHeader"]));
}
for (let k = 0; k < 10; k++) A.push(sub("period-not-over", next(base, { period: now / 3600n + BigInt(k) }), randBytes(4627), ["PeriodNotOver"]));
for (const r of real.filter((_, i) => v3.batches[i].status === "Finalized")) A.push(sub("period-taken", next(r.h, { period: r.h.period }), randBytes(4627), ["PeriodTaken"]));
for (let k = 0; k < 10; k++) A.push(sub("broken-link", next(base, { prevHeaderHash: randBytes(32) }), randBytes(4627), ["BadLink"]));
for (const i of [...finalized, ...rejected, batchCount, batchCount + 7n]) {
  A.push({ cls: "attest-forged", fn: "attest", args: [i, randBytes(4627)], from: randAddr(), expect: ["WrongStatus", "UnknownBatch"] });
}
const fakeReadings = { slots: [0n, 900n, 1800n, 2700n], whs: [1, 2, 3, 4], sigHashes: [randBytes(32), randBytes(32), randBytes(32), randBytes(32)] };
for (const w of withdrawals) {
  A.push({ cls: "false-fraud-proof", fn: "proveBadTotal", args: [w.index, w.leaf, w.path, fakeReadings], from: randAddr(), expect: ["WrongStatus"] });
}
for (const i of [...finalized, ...rejected]) {
  for (const k of [0, 1, 2]) A.push({ cls: "challenge-settled", fn: "challengeLeaf", args: [i, k], from: sequencer, value: challengeBond, expect: ["WrongStatus"] });
}
for (const w of withdrawals) {
  A.push({ cls: "answer-without-challenge", fn: "answerChallenge", args: [w.index, w.leaf, w.path, fakeReadings, [randBytes(4627), randBytes(4627), randBytes(4627), randBytes(4627)]], from: randAddr(), expect: ["WrongStatus", "NoChallenge"] });
  A.push({ cls: "answer-without-challenge", fn: "rejectUnanswered", args: [w.index], from: randAddr(), expect: ["WrongStatus", "NoChallenge"] });
}
for (const w of withdrawals) {
  A.push({ cls: "replay-withdrawal", fn: "withdraw", args: [w.index, w.leaf, w.path], from: randAddr(), expect: ["AlreadyWithdrawn"] });
  for (let k = 0; k < 3; k++) A.push({ cls: "wrong-recipient", fn: "withdraw", args: [w.index, { ...w.leaf, household: randAddr() }, w.path], from: randAddr(), expect: ["NotInBatch"] });
  for (const d of [1n, 1000n, 2n ** 40n]) A.push({ cls: "inflated-wh", fn: "withdraw", args: [w.index, { ...w.leaf, wh: w.leaf.wh + d }, w.path], from: randAddr(), expect: ["NotInBatch"] });
  for (let k = 0; k < 4; k++) {
    const p = [...w.path];
    const j = Math.floor(rnd() * p.length);
    p[j] = flipByte(p[j], Math.floor(rnd() * 32));
    A.push({ cls: "path-one-byte", fn: "withdraw", args: [w.index, w.leaf, p], from: randAddr(), expect: ["NotInBatch"] });
  }
  A.push({ cls: "leaf-one-byte", fn: "withdraw", args: [w.index, { ...w.leaf, readingsHash: flipByte(w.leaf.readingsHash, Math.floor(rnd() * 32)) }, w.path], from: randAddr(), expect: ["NotInBatch"] });
  A.push({ cls: "leaf-one-byte", fn: "withdraw", args: [w.index, { ...w.leaf, envelopeHash: flipByte(w.leaf.envelopeHash, Math.floor(rnd() * 32)) }, w.path], from: randAddr(), expect: ["NotInBatch"] });
  for (const other of finalized.filter((i) => i !== w.index)) A.push({ cls: "other-batch", fn: "withdraw", args: [other, w.leaf, w.path], from: randAddr(), expect: ["NotInBatch"] });
  for (const r of rejected) A.push({ cls: "rejected-batch", fn: "withdraw", args: [r, w.leaf, w.path], from: randAddr(), expect: ["WrongStatus"] });
}
for (let k = 0; k < 25; k++) A.push({ cls: "not-operator", fn: "enrol", args: [randAddr(), randAddr()], from: randAddr(), expect: ["NotOperator"] });
for (let k = 0; k < 25; k++) A.push({ cls: "meter-without-pq-key", fn: "enrol", args: [randAddr(), randAddr()], from: operator, expect: ["NotQuantumReady"] });
for (let k = 0; k < 25; k++) A.push({ cls: "claim-nothing", fn: "claim", args: [], from: randAddr(), expect: ["NothingOwed"] });
for (const i of [...finalized, ...rejected, batchCount, batchCount + 1n, 2n ** 63n]) A.push({ cls: "finalize-again", fn: "finalize", args: [i], from: randAddr(), expect: ["WrongStatus", "UnknownBatch"] });
for (const b of v3.batches.filter((x) => x.status === "Finalized" && x.receiptId)) {
  for (let k = 0; k < 6; k++) A.push({ cls: "forged-receipt", fn: "verifyReceipt", args: [BigInt(b.index), flipByte(b.receiptId!, Math.floor(rnd() * 32))], from: randAddr(), expect: ["false"], view: true });
}

// A smaller random set for the hourly CI run.
let run = A;
if (SAMPLE > 0 && SAMPLE < A.length) {
  run = [...A].sort(() => rnd() - 0.5).slice(0, SAMPLE);
}

const results: { cls: string; fn: string; got: string; ok: boolean; accepted: boolean }[] = [];
async function one(a: Attempt) {
  let got: string;
  let accepted = false;
  try {
    if (a.view) {
      const v = await publicClient.readContract({ address: SETTLEMENT, abi: ABI, functionName: a.fn as never, args: a.args as never, blockNumber: block });
      got = String(v);
      accepted = v === true;
    } else {
      await publicClient.simulateContract({ address: SETTLEMENT, abi: ABI, functionName: a.fn as never, args: a.args as never, account: a.from, value: a.value, blockNumber: block } as never);
      got = "ACCEPTED";
      accepted = true;
    }
  } catch (e) {
    got = revertName(e);
  }
  results.push({ cls: a.cls, fn: a.fn, got, ok: !accepted && a.expect.includes(got), accepted });
}
const queue = [...run];
await Promise.all(Array.from({ length: 8 }, async () => {
  for (let a = queue.shift(); a; a = queue.shift()) await one(a);
}));

const classes: Record<string, { what: string; attempts: number; rejectedAsExpected: number; accepted: number; reasons: Record<string, number> }> = {};
for (const r of results) {
  const c = (classes[r.cls] ??= { what: CLASSES[r.cls], attempts: 0, rejectedAsExpected: 0, accepted: 0, reasons: {} });
  c.attempts++;
  if (r.ok) c.rejectedAsExpected++;
  if (r.accepted) c.accepted++;
  c.reasons[r.got] = (c.reasons[r.got] ?? 0) + 1;
}
let sha = process.env.GITHUB_SHA ?? "";
try {
  sha ||= execSync("git rev-parse HEAD", { encoding: "utf8" }).trim();
} catch {}
const accepted = results.filter((r) => r.accepted).length;
const unexpected = results.filter((r) => !r.ok && !r.accepted);
const out = {
  what: "Hostile calls against the live ArusSettlement contract, each an eth_call simulation at one block: no key, nothing sent.",
  at: new Date().toISOString(),
  network: CHAIN.network,
  contract: SETTLEMENT,
  version: CHAIN.settlement.version,
  block: block.toString(),
  commit: sha,
  seed: SEED,
  total: results.length,
  rejectedAsExpected: results.filter((r) => r.ok).length,
  accepted,
  unexpected: unexpected.length,
  classes,
  unexpectedSamples: unexpected.slice(0, 10),
};
writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n");
console.log(`${out.total} hostile calls at block ${block}: ${out.rejectedAsExpected} refused for the expected reason, ${accepted} accepted, ${unexpected.length} refused for another reason -> ${OUT}`);
for (const [k, c] of Object.entries(classes)) console.log(`  ${k.padEnd(26)} ${String(c.attempts).padStart(4)}  ${JSON.stringify(c.reasons)}`);
process.exit(accepted || unexpected.length ? 1 : 0);
