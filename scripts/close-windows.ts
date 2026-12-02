// pnpm exec tsx scripts/close-windows.ts: close the sequencer's and the watchtower's EVM windows now (hybrid-signed).
// The server opens a window again only for the transactions it is about to send (src/node/chain.ts ensureWindow).
import { closeEvmWindowMsg } from "@qorechain/sdk";
import { readAccounts, unifiedAccount } from "./lib-accounts.js";
import { broadcastUnified } from "./lib-chain.js";
import { windowStatus } from "./lib-evm.js";

const { mnemonics } = readAccounts();
for (const role of ["sequencer", "watchtower"] as const) {
  const acc = await unifiedAccount(mnemonics[role]);
  const w = await windowStatus(acc);
  if (!w.live) {
    console.log(`${role}: no open window`);
    continue;
  }
  const tx = await broadcastUnified(acc, "hybrid", [closeEvmWindowMsg(acc.cosmos)], { amount: [{ denom: "uqor", amount: "37500" }], gas: "300000" });
  await new Promise((r) => setTimeout(r, 3000));
  console.log(`${role}: closed ${tx}; live now ${(await windowStatus(acc)).live}`);
}
