// pnpm tsx scripts/register.ts: put every Arus account's keys on chain, once. Each step reads first, so a second run
// sends nothing. Order: the sequencer's ML-DSA-87 key (the one transaction the chain takes classically signed), then
// one hybrid-signed transfer that funds every other role, then each role's ML-DSA-87 key, then the ML-KEM-1024 keys
// of the households and the watchtower (the recipients of the sealed readings).
import { mkdirSync, writeFileSync } from "node:fs";
import {
  buildRegisterPqcKeyMsg,
  fetchKemKey,
  fetchPqcStatus,
  KEM_ALGORITHM_ML_KEM_1024,
  msg,
  signProofOfPossession,
  type UnifiedAccount,
} from "@qorechain/sdk";
import { HOUSE_ROLES, readAccounts, ROLES, sealKeysOf, unifiedAccount, type Role } from "./lib-accounts.js";
import { balanceUqor, broadcastUnified, NET } from "./lib-chain.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

/** uqor each role needs for its own transactions (fees are 0.1 QOR each). */
const FUNDING: Partial<Record<Role, bigint>> = {
  watchtower: 6_000_000n,
  meter1: 300_000n,
  meter2: 300_000n,
  meter3: 300_000n,
  house1: 500_000n,
  house2: 500_000n,
  house3: 500_000n,
};

const { mnemonics } = readAccounts();
const acc = {} as Record<Role, UnifiedAccount>;
for (const r of ROLES) acc[r] = await unifiedAccount(mnemonics[r]);
const log: Record<string, string> = {};

async function registerPq(role: Role) {
  const a = acc[role];
  const st = await fetchPqcStatus({ rest: NET.rest, address: a.cosmos });
  if (st.registered) return;
  const pop = signProofOfPossession({ chainId: NET.chainId, account: a.cosmos, keypair: a.pqc });
  const m = buildRegisterPqcKeyMsg(a.cosmos, { pqcKeypair: a.pqc, proofOfPossession: pop });
  log[`${role}MlDsa87`] = await broadcastUnified(a, "classical", [m]);
  console.log(`${role} ML-DSA-87 key: ${log[`${role}MlDsa87`]}`);
}

async function registerKem(role: Role) {
  const a = acc[role];
  const keys = sealKeysOf(mnemonics[role]);
  const k = await fetchKemKey({ rest: NET.rest, address: a.cosmos });
  if (k.found && k.key && hex(k.key.publicKey) === hex(keys.mlkemPublicKey)) return;
  const m = msg.pqc.registerKemKey({ sender: a.cosmos, algorithmId: KEM_ALGORITHM_ML_KEM_1024, publicKey: keys.mlkemPublicKey });
  log[`${role}MlKem1024`] = await broadcastUnified(a, "hybrid", [m]);
  console.log(`${role} ML-KEM-1024 key: ${log[`${role}MlKem1024`]}`);
}

await registerPq("sequencer");
await sleep(7000);

const sends = [];
for (const [role, need] of Object.entries(FUNDING) as [Role, bigint][]) {
  const have = await balanceUqor(acc[role].cosmos);
  if (have < need / 2n) {
    sends.push(msg.bank.send({ fromAddress: acc.sequencer.cosmos, toAddress: acc[role].cosmos, amount: [{ denom: "uqor", amount: String(need - have) }] }));
  }
}
if (sends.length) {
  log.funding = await broadcastUnified(acc.sequencer, "hybrid", sends);
  console.log(`funded ${sends.length} accounts: ${log.funding}`);
  await sleep(8000);
}

for (const role of ROLES) if (role !== "sequencer") await registerPq(role);
await sleep(8000);
for (const role of [...HOUSE_ROLES, "watchtower"] as Role[]) await registerKem(role);

mkdirSync("evidence", { recursive: true });
if (Object.keys(log).length) {
  const path = `evidence/register-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  writeFileSync(path, JSON.stringify(log, null, 2) + "\n");
  console.log(`wrote ${path}`);
}
