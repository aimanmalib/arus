// The watchtower process: its own key file (only the watchtower's words), its own data folder, and the published data
// fetched over HTTP like any outsider. Checks every pending batch every few seconds.
import { readAccounts, sealKeysOf, unifiedAccount } from "../../scripts/lib-accounts.js";
import { heartbeat, watchOnce } from "./watchtower.js";

const words = readAccounts(process.env.ARUS_TOWER_ACCOUNTS ?? process.env.ARUS_ACCOUNTS).mnemonics.watchtower;
const tower = await unifiedAccount(words);
const keys = sealKeysOf(words);
console.log(`watchtower ${tower.cosmos} watching`);
let busy = false;
setInterval(async () => {
  if (busy) return;
  busy = true;
  try {
    for (const e of await watchOnce(tower, keys)) console.log(`batch ${e.index}: ${e.verdict} ${e.detail} ${e.tx ?? ""}`);
    heartbeat();
  } catch (e) {
    console.error("watch:", (e as Error).message);
  } finally {
    busy = false;
  }
}, Number(process.env.ARUS_TOWER_EVERY_MS ?? 4000));
