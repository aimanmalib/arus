// pnpm accounts: create the accounts file once, then print PUBLIC addresses only and write config/accounts.public.json.
import { readFileSync, writeFileSync } from "node:fs";
import { ensureAccountsFile, readAccounts, ROLES, unifiedAccount } from "./lib-accounts.js";

if (ensureAccountsFile()) console.log("created state/accounts.json (mode 600)");
const { mnemonics } = readAccounts();
const pub: Record<string, { qor: string; evm: string }> = {};
for (const role of ROLES) {
  const a = await unifiedAccount(mnemonics[role]);
  pub[role] = { qor: a.cosmos, evm: a.evm };
  console.log(`${role.padEnd(10)} ${a.cosmos}  ${a.evm}`);
}
const cfg = JSON.parse(readFileSync(new URL("../config/arus.json", import.meta.url), "utf8"));
const out = {
  sequencer: pub.sequencer,
  watchtower: pub.watchtower,
  households: (cfg.households as { role: string; meter: string }[]).map((h) => ({ role: h.role, ...pub[h.role], meter: pub[h.meter] })),
};
writeFileSync(new URL("../config/accounts.public.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
console.log("wrote config/accounts.public.json");
