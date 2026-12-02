// pnpm exec tsx scripts/rdk-create.ts: register Arus's native rollup on x/rdk (qledger-v1, based sequencing, the only
// optimistic mode a new rollup may use on diana) and bond the sequencer as its batch submitter. Reads first, so a second
// run sends nothing. Messages from @qorechain/rdk; signed hybrid (ML-DSA-87 + secp256k1) by the sequencer.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { bondRollupSubmitterMsg, createRdkClient, createRdkRegistry, createRollupMsg, isRestNotFound, qorToUqor, rollupModeErrors } from "@qorechain/rdk";
import { readAccounts, unifiedAccount } from "./lib-accounts.js";
import { broadcastUnified } from "./lib-chain.js";

const cfg = JSON.parse(readFileSync(new URL("../config/arus.json", import.meta.url), "utf8")).native;
const seq = await unifiedAccount(readAccounts().mnemonics.sequencer);
const rdk = createRdkClient({ network: "testnet" });
const FEE = { amount: [{ denom: "uqor", amount: "400000" }], gas: "3000000" };
const log: Record<string, string> = {};
const errors = rollupModeErrors({ settlement: "optimistic", sequencing: "based", executionVm: "qledger-v1", proofSystem: "fraud" } as never);
if (errors.length) throw new Error(errors.join("; "));

let exists = true;
try {
  await rdk.rest.getRollup(cfg.rollupId);
} catch (e) {
  if (!isRestNotFound(e)) throw e;
  exists = false;
}
if (!exists) {
  const msg = createRollupMsg({
    creator: seq.cosmos,
    rollupId: cfg.rollupId,
    profile: cfg.profile,
    vmType: cfg.vmType,
    stakeAmount: qorToUqor(String(cfg.stakeQor)),
    executionVm: "qledger-v1",
    sequencing: "based",
  });
  log.createRollup = await broadcastUnified(seq, "hybrid", [msg], FEE, createRdkRegistry() as never);
  console.log(`created ${cfg.rollupId}: ${log.createRollup}`);
  await new Promise((r) => setTimeout(r, 8000));
}
const bond = await rdk.rest.getSubmitterBond(cfg.rollupId, seq.cosmos).catch(() => null);
if (!bond || BigInt(bond.amount ?? "0") < BigInt(qorToUqor(String(cfg.submitterBondQor)))) {
  const msg = bondRollupSubmitterMsg({ submitter: seq.cosmos, rollupId: cfg.rollupId, amount: qorToUqor(String(cfg.submitterBondQor)) });
  log.bondSubmitter = await broadcastUnified(seq, "hybrid", [msg], FEE, createRdkRegistry() as never);
  console.log(`bonded ${cfg.submitterBondQor} QOR: ${log.bondSubmitter}`);
  await new Promise((r) => setTimeout(r, 8000));
}
const r = await rdk.rest.getRollup(cfg.rollupId);
console.log(JSON.stringify({ status: r.status, settlementMode: r.settlementMode, executionVm: r.executionVm, sequencing: r.sequencing, escrowBalance: r.escrowBalance, challengeWindowSec: r.challengeWindowSec, layerId: r.layerId }));
console.log(JSON.stringify(await rdk.rest.getSubmitterBond(cfg.rollupId, seq.cosmos), (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
if (Object.keys(log).length) {
  mkdirSync("evidence/native", { recursive: true });
  writeFileSync(`evidence/native/create-${new Date().toISOString().replace(/[:.]/g, "-")}.json`, JSON.stringify(log, null, 2) + "\n");
}
