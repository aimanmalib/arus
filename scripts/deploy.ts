// pnpm tsx scripts/deploy.ts: deploy ArusSettlement from the sequencer account (the operator), enrol the households
// with their meters, post the sequencer bond and fund the withdrawal pool. Writes config/chain.json.
// A deploy needs an unscoped window (a scoped window refuses contract creation); everything after it runs in a window
// scoped to the new contract.
import { readFileSync, writeFileSync } from "node:fs";
import { getAddress, type Hex } from "viem";
import { readAccounts, unifiedAccount, type Role } from "./lib-accounts.js";
import { NET } from "./lib-chain.js";
import { artifact, feeCap, openWindow, publicClient, send, walletOf } from "./lib-evm.js";

const cfg = JSON.parse(readFileSync(new URL("../config/arus.json", import.meta.url), "utf8"));
const { mnemonics } = readAccounts();
const seq = await unifiedAccount(mnemonics.sequencer);
const tower = await unifiedAccount(mnemonics.watchtower);
const c = cfg.contract;
const args = [
  getAddress(seq.evm),
  getAddress(tower.evm),
  BigInt(c.challengeWindowSeconds),
  BigInt(c.periodSeconds),
  BigInt(c.tariffWeiPerWh),
  BigInt(c.slashWei),
  BigInt(c.challengeBondWei),
  BigInt(c.responseSeconds),
] as const;

const art = artifact("ArusSettlement");
const log: Record<string, string> = {};
log.deployWindow = await openWindow(seq, { blocks: 200, maxTxs: 1, targets: [], gasPerTx: 6_000_000n });
console.log(`unscoped window for the deploy: ${log.deployWindow}`);
const hash = await walletOf(seq).deployContract({ abi: art.abi, bytecode: art.bytecode, args, gas: 6_000_000n, maxFeePerGas: await feeCap() });
const rc = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
if (rc.status !== "success" || !rc.contractAddress) throw new Error(`deploy failed: ${hash}`);
const address = rc.contractAddress as Hex;
log.deploy = hash;
console.log(`ArusSettlement ${address} block ${rc.blockNumber} tx ${hash}`);

const value = BigInt(c.bondWei) + BigInt(c.poolWei);
log.setupWindow = await openWindow(seq, { blocks: 400, maxTxs: 6, targets: [address], gasPerTx: 400_000n, valueWei: value });
console.log(`window scoped to ArusSettlement: ${log.setupWindow}`);
for (const h of cfg.households as { role: Role; meter: Role }[]) {
  const house = await unifiedAccount(mnemonics[h.role]);
  const meter = await unifiedAccount(mnemonics[h.meter]);
  const r = await send(seq, { address, abi: art.abi, functionName: "enrol", args: [getAddress(house.evm), getAddress(meter.evm)], gas: 400_000n });
  log[`enrol_${h.role}`] = r.hash;
  console.log(`enrolled ${h.role} with ${h.meter}: ${r.hash}`);
}
log.bond = (await send(seq, { address, abi: art.abi, functionName: "postBond", args: [], value: BigInt(c.bondWei), gas: 100_000n })).hash;
log.pool = (await send(seq, { address, abi: art.abi, functionName: "fundPool", args: [], value: BigInt(c.poolWei), gas: 100_000n })).hash;
console.log(`bond ${log.bond}\npool ${log.pool}`);

const path = new URL("../config/chain.json", import.meta.url);
// Keep every earlier deployment as history: its batches stay on chain and in evidence/.
let previous: unknown[] = [];
try {
  const old = JSON.parse(readFileSync(path, "utf8"));
  previous = [...(old.previous ?? []), { settlement: old.settlement, setup: old.setup }];
} catch {}
writeFileSync(
  path,
  JSON.stringify(
    {
      network: { chainId: NET.chainId, evmChainId: NET.evmChainId },
      settlement: { address, deployTx: hash, deployBlock: Number(rc.blockNumber), args: args.map(String), version: 3 },
      setup: log,
      previous,
    },
    null,
    2,
  ) + "\n",
);
console.log("wrote config/chain.json");
