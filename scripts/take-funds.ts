// One-off: move Arus's share of test QOR from the coordinator's testnet funding account to the sequencer.
// The funding phrase is read from a file outside this repository and is never printed. The funding account already
// holds a registered ML-DSA-87 key, so it sends with a hybrid signature. Pattern from aimanmalib/tirai (Apache-2.0).
import { readFileSync } from "node:fs";
import { deriveUnifiedAccount, fetchPqcStatus } from "@qorechain/sdk";
import { broadcastUnified, balanceUqor, NET } from "./lib-chain.js";
import { readAccounts, unifiedAccount } from "./lib-accounts.js";

const path = process.argv[2];
const qor = BigInt(process.argv[3] ?? "40");
if (!path) throw new Error("usage: take-funds <funding accounts file> [QOR]");
if (qor > 40n) throw new Error("Arus may take at most 40 QOR");
const fund = await deriveUnifiedAccount(JSON.parse(readFileSync(path, "utf8")).mnemonic, 0);
const seq = await unifiedAccount(readAccounts().mnemonics.sequencer);
const st = await fetchPqcStatus({ rest: NET.rest, address: fund.cosmos });
if (!st.registered) throw new Error("the funding account has no ML-DSA-87 key; do not register one from here");
console.log(`funding account balance ${(await balanceUqor(fund.cosmos)) / 1_000_000n} QOR`);
const amount = [{ denom: "uqor", amount: String(qor * 1_000_000n) }];
const msg = { typeUrl: "/cosmos.bank.v1beta1.MsgSend", value: { fromAddress: fund.cosmos, toAddress: seq.cosmos, amount } };
const tx = await broadcastUnified(fund, "hybrid", [msg]);
console.log(`sent ${qor} QOR ${fund.cosmos} -> ${seq.cosmos}: ${tx}`);
await new Promise((r) => setTimeout(r, 8000));
console.log(`sequencer balance ${(await balanceUqor(seq.cosmos)) / 1_000_000n} QOR`);
