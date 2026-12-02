// pnpm exec tsx scripts/classical-drill.ts: run the classical-key drill (src/node/drill.ts) against the live sequencer
// account and write evidence/classical-drill-<time>.json.
import { mkdirSync, writeFileSync } from "node:fs";
import { readAccounts, unifiedAccount } from "./lib-accounts.js";
import { classicalDrill } from "../src/node/drill.js";

const out = await classicalDrill(await unifiedAccount(readAccounts().mnemonics.sequencer));
mkdirSync("evidence", { recursive: true });
const path = `evidence/classical-drill-${out.at.replace(/[:.]/g, "-")}.json`;
writeFileSync(path, JSON.stringify(out, null, 2) + "\n");
console.log(JSON.stringify(out, null, 2));
