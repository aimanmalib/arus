// pnpm accounts: create the accounts file once, then print PUBLIC addresses only.
import { ensureAccountsFile, readAccounts, ROLES, unifiedAccount } from "./lib-accounts.js";

if (ensureAccountsFile()) console.log("created state/accounts.json (mode 600)");
const { mnemonics } = readAccounts();
for (const role of ROLES) {
  const a = await unifiedAccount(mnemonics[role]);
  console.log(`${role.padEnd(10)} ${a.cosmos}  ${a.evm}`);
}
