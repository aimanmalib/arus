// pnpm tsx scripts/export-evidence.ts [version]: save the live page's public view of every batch (status, watchtower
// verdicts, transactions) to evidence/journal-v<version>.json (default: the version in config/chain.json). Reads only
// the public API; holds no key.
import { readFileSync, writeFileSync } from "node:fs";

const base = process.env.ARUS_PUBLIC ?? "https://arus.sasateguh.com";
const s = await (await fetch(`${base}/api/state`)).json();
const out = {
  exportedAt: new Date().toISOString(),
  contract: s.contract,
  totals: s.totals,
  batches: s.batches.map((b: Record<string, unknown>) => ({
    index: b.index,
    period: b.period,
    status: b.status,
    fraud: b.fraud,
    tamper: b.tamper,
    attested: b.attested,
    receiptId: b.receiptId,
    submitTx: b.submitTx,
    watchtower: b.watchtower,
    challenge: b.challenge,
    finalizeTx: b.finalizeTx,
    withdrawals: b.withdrawals,
  })),
};
const version = process.argv[2] ?? JSON.parse(readFileSync("config/chain.json", "utf8")).settlement.version;
writeFileSync(`evidence/journal-v${version}.json`, JSON.stringify(out, null, 2) + "\n");
console.log(`evidence/journal-v${version}.json: ${out.batches.length} batches`);
console.log(`exported ${out.batches.length} batches`);
