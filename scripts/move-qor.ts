// pnpm exec tsx scripts/move-qor.ts <from-role> <to-role> <QOR>: a hybrid-signed transfer between two Arus accounts.
import { msg } from "@qorechain/sdk";
import { readAccounts, unifiedAccount, type Role } from "./lib-accounts.js";
import { balanceUqor, broadcastUnified } from "./lib-chain.js";

const [from, to, qor] = process.argv.slice(2) as [Role, Role, string];
const { mnemonics } = readAccounts();
const a = await unifiedAccount(mnemonics[from]);
const b = await unifiedAccount(mnemonics[to]);
const amount = [{ denom: "uqor", amount: String(BigInt(Math.round(Number(qor) * 1e6))) }];
const tx = await broadcastUnified(a, "hybrid", [msg.bank.send({ fromAddress: a.cosmos, toAddress: b.cosmos, amount })]);
console.log(`${qor} QOR ${from} -> ${to}: ${tx}`);
await new Promise((r) => setTimeout(r, 7000));
console.log(`${from} ${(await balanceUqor(a.cosmos)) / 1_000_000n} QOR, ${to} ${(await balanceUqor(b.cosmos)) / 1_000_000n} QOR`);
