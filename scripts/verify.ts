// pnpm verify [index]: check settled batches from public sources only, with no key and no trust in the Arus server
// beyond the bytes it publishes. For each batch:
//   1. the published data hashes to the data hash on chain, and its leaf hashes make the state root on chain
//   2. the header hash on chain is the hash of the header rebuilt from the stored fields and the previous header
//   3. the sequencer's ML-DSA-87 signature, read from the submitBatch transaction's calldata, verifies against the key
//      the sequencer registered on chain (checked here with @qorechain/sdk, and on chain by pqcVerify when it was sent)
//   4. a finalized batch's receipt id is the hash of its fields, and the contract's verifyReceipt agrees
//   5. a rejected batch names its fraud proof and the transaction that proved it
import { evmToQor, fetchPqcStatus } from "@qorechain/sdk";
import { mldsa87 } from "@qorechain/pqc";
import { decodeFunctionData, getAbiItem, hexToBytes, keccak256, parseAbiItem, type Hex } from "viem";
import { headerMessage, receiptId, type Header } from "../src/core/messages.js";
import { rootOf } from "../src/core/merkle.js";
import { parseBlob } from "../src/core/batch.js";
import { ABI, batchOf, CHAIN, ctx, NET, read, SETTLEMENT, STATUS, FRAUD } from "../src/node/chain.js";
import { publicClient } from "./lib-evm.js";

const BASE = process.env.ARUS_PUBLIC ?? "https://arus.sasateguh.com";
const PUB = (await import("../config/accounts.public.json", { with: { type: "json" } })).default;
const only = process.argv[2] !== undefined ? BigInt(process.argv[2]) : null;

async function seqKey(): Promise<Uint8Array> {
  const st = await fetchPqcStatus({ rest: NET.rest, address: evmToQor(PUB.sequencer.evm) });
  const s = String(st.pubkey);
  return new Uint8Array(Buffer.from(s.replace(/^0x/, ""), s.length === 5184 || s.startsWith("0x") ? "hex" : "base64"));
}

/** submitBatch and proof transactions, from the contract's events (scanned in chunks from the deploy block). */
async function events() {
  const head = await publicClient.getBlockNumber();
  const submitted = new Map<bigint, Hex>();
  const rejected = new Map<bigint, Hex>();
  const finalized = new Map<bigint, Hex>();
  const ev = {
    s: parseAbiItem("event BatchSubmitted(uint64 indexed index, bytes32 indexed headerHash, bytes32 stateRoot, bytes32 dataHash, uint64 period, uint64 totalWh, uint32 leafCount, uint32 readingCount, uint64 challengeEnds)"),
    r: parseAbiItem("event BatchRejected(uint64 indexed index, uint8 fraud, uint32 leafIndex, address indexed prover, uint256 reward)"),
    f: parseAbiItem("event SettlementReceipt(uint64 indexed index, bytes32 indexed receiptId, bytes32 headerHash, bytes32 stateRoot, bytes32 dataHash, uint64 period, uint64 submittedAt, uint64 finalizedAt, bool attested)"),
  };
  for (let from = BigInt(CHAIN.settlement.deployBlock); from <= head; from += 5000n) {
    const to = from + 4999n > head ? head : from + 4999n;
    const logs = await publicClient.getLogs({ address: SETTLEMENT, events: [ev.s, ev.r, ev.f], fromBlock: from, toBlock: to });
    for (const l of logs) {
      const i = (l.args as { index: bigint }).index;
      if (l.eventName === "BatchSubmitted") submitted.set(i, l.transactionHash);
      if (l.eventName === "BatchRejected") rejected.set(i, l.transactionHash);
      if (l.eventName === "SettlementReceipt") finalized.set(i, l.transactionHash);
    }
  }
  return { submitted, rejected, finalized };
}

const key = await seqKey();
const ev = await events();
const count = await read<bigint>("batchCount");
let failures = 0;
let prev: Hex = `0x${"00".repeat(32)}`;
for (let i = 0n; i < count; i++) {
  const b = await batchOf(i);
  const lines: string[] = [];
  const check = (ok: boolean, what: string) => {
    lines.push(`  ${ok ? "ok  " : "FAIL"} ${what}`);
    if (!ok) failures++;
  };
  if (only === null || only === i) {
    const r = await fetch(`${BASE}/da/${b.dataHash}.json`);
    const blob = r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
    check(!!blob && keccak256(blob) === b.dataHash, `published data hashes to the data hash ${b.dataHash.slice(0, 12)}…`);
    if (blob) check(rootOf(parseBlob(blob).leaves.map((l) => l.leafHash)) === b.stateRoot, "its leaf hashes make the state root");
    const header: Header = { index: i, prevHeaderHash: prev, stateRoot: b.stateRoot, dataHash: b.dataHash, period: b.period, totalWh: b.totalWh, leafCount: b.leafCount, readingCount: b.readingCount };
    const message = headerMessage(ctx, header);
    check(keccak256(message) === b.headerHash, "header hash = hash of the rebuilt header (links to the previous batch)");
    const txh = ev.submitted.get(i);
    if (txh) {
      const tx = await publicClient.getTransaction({ hash: txh });
      const { args } = decodeFunctionData({ abi: [getAbiItem({ abi: ABI, name: "submitBatch" })] as never, data: tx.input });
      const sig = (args as [unknown, Hex])[1];
      check(mldsa87.verify(key, hexToBytes(message), hexToBytes(sig)), `sequencer's ML-DSA-87 signature in ${txh.slice(0, 12)}… verifies against its registered key (@qorechain/pqc)`);
    } else check(false, "submitBatch transaction found in the contract's events");
    if (b.status === 2) {
      const id = receiptId(ctx, { index: i, headerHash: b.headerHash, stateRoot: b.stateRoot, dataHash: b.dataHash, period: b.period, submittedAt: b.submittedAt, finalizedAt: b.finalizedAt, attested: b.attested });
      check(id === b.receiptId, `receipt id ${id.slice(0, 12)}… recomputed from its fields`);
      check(await read<boolean>("verifyReceipt", [i, b.receiptId]), "verifyReceipt on chain");
    }
    if (b.status === 3) lines.push(`  note rejected (${FRAUD[b.fraud]}) in ${ev.rejected.get(i) ?? "?"}`);
    console.log(`batch ${i} ${STATUS[b.status]}${b.attested ? ", attested by the watchtower" : ""}`);
    for (const l of lines) console.log(l);
  }
  prev = b.headerHash;
}
// ---- the native layer: rollup arus-1 on x/rdk
if (only === null) {
  try {
    const { rdk, ROLLUP, checkNativeBatch, nativeReceipt, accAt, allBatches, fraudHistory } = await import("../src/node/native.js");
    const { fetchQledgerEntries } = await import("@qorechain/rdk");
    const rollup = await rdk.rest.getRollup(ROLLUP);
    console.log(`native rollup ${ROLLUP}: ${rollup.status}, ${rollup.settlementMode}, ${rollup.executionVm}, ${rollup.sequencing} sequencing, escrow ${Number(rollup.escrowBalance) / 1e6} QOR`);
    const batches = await allBatches();
    for (const nb of batches) {
      const lines: string[] = [];
      const check = (ok: boolean, what: string) => {
        lines.push(`  ${ok ? "ok  " : "FAIL"} ${what}`);
        if (!ok) failures++;
      };
      const { fraud, honestRoot } = await checkNativeBatch(nb);
      if (nb.status === "rejected") {
        check(fraud, `re-executing its inbox gives ${honestRoot.slice(0, 12)}…, not the published ${nb.stateRoot.slice(0, 12)}…: rejected for fraud`);
      } else {
        check(!fraud, `re-executing inbox posts ${nb.inboxStart + 1}..${nb.inboxEnd} gives the published state root`);
        try {
          const { verification } = await nativeReceipt(nb.batchIndex);
          const v = verification as unknown as { valid?: boolean; ok?: boolean };
          check(Boolean(v.valid ?? v.ok), "settlement receipt: anchored under the creator's ML-DSA-87 key, verified against chain state");
        } catch (e) {
          check(false, `settlement receipt: ${(e as Error).message.slice(0, 100)}`);
        }
        // Each consumed post commits to an Arus batch: its receipt must verify in the settlement contract.
        const accFrom = await accAt(nb.inboxStart);
        const entries = await fetchQledgerEntries(rdk.rest, { chainId: NET.chainId, rollupId: ROLLUP, from: nb.inboxStart, to: nb.inboxEnd, accFrom });
        for (const e of entries) {
          try {
            const c = JSON.parse(new TextDecoder().decode(e.payload));
            if (c.arus !== "settled-v1") continue;
            // A commitment names the settlement contract its batch settled in: this one or an earlier Arus deployment.
            const named = String(c.settlement).toLowerCase();
            const known = [SETTLEMENT, ...(CHAIN.previous ?? []).map((x: { settlement: { address: string } }) => x.settlement.address)].map((a) => a.toLowerCase());
            const version = named === SETTLEMENT.toLowerCase() ? `v${CHAIN.settlement.version ?? ""}` : `v${(CHAIN.previous ?? []).find((x: { settlement: { address: string; version?: number } }) => x.settlement.address.toLowerCase() === named)?.settlement.version ?? "?"}`;
            const ok =
              known.includes(named) &&
              ((await publicClient.readContract({ address: named as Hex, abi: ABI, functionName: "verifyReceipt", args: [BigInt(c.index), c.receiptId] })) as boolean);
            check(ok, `inbox commitment of Arus batch ${c.index} (contract ${version}): its receipt ${String(c.receiptId).slice(0, 12)}… verifies in that settlement contract`);
          } catch {
            // not an Arus commitment
          }
        }
      }
      console.log(`native batch ${nb.batchIndex} ${nb.status} (inbox posts ${nb.inboxStart + 1}..${nb.inboxEnd})`);
      for (const l of lines) console.log(l);
    }
    // Rejected batches, named by their transactions: the chain gives a rejected batch's index to the next batch.
    for (const h of await fraudHistory()) {
      const who = h.challenger === PUB.watchtower.qor ? "the Arus watchtower" : `another account (${h.challenger})`;
      console.log(`rejected native batch (index ${h.batchIndex}, submitted in ${h.submitTx}): fraud upheld in ${h.challengeTx}, challenged by ${who}, ${h.slashed} slashed`);
    }
  } catch (e) {
    console.log(`FAIL native layer not read: ${(e as Error).message.slice(0, 120)}`);
    failures++;
  }
}
console.log(failures ? `${failures} check(s) failed` : "every check passed");
process.exit(failures ? 1 : 0);
