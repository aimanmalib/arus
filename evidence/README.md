# Evidence

Everything here was written by a script run against the QoreChain testnet (`qorechain-diana`); no hash is typed by hand.

- `register-*.json`: the eight ML-DSA-87 and four ML-KEM-1024 key registrations (`scripts/register.ts`).
- `v1/`: the first contract, `0xbcf7c50dd15f05bd19e1c3a02365562eeedb5ee3`: an honest batch with its receipt and
  withdrawals, a batch with an inflated total and a batch with a forged reading, both rejected on chain
  (`scripts/cycle.ts`), and a `pnpm verify` run over its batches.
- The current contract, `0xb3e997ceb3d1317c4d12dbebb1927166b685607e` (v2, adds leaf challenges):
  `cycle-*-hide.json` (a leaf whose readings nobody can show, rejected after an unanswered challenge),
  `journal-v2.json` (every batch the live page settled or rejected, with its transactions, exported from the page's
  public API by `scripts/export-evidence.ts`) and `verify-v2.txt` (`pnpm verify` over every v2 batch, no key).
- Contract v3, `0x9bf6bc44571a701032e4e1e487510fc63b618a18` (the fixes from the review of v2; the live page settles
  here): `journal-v3.json` (exported by `scripts/export-evidence.ts`) and `verify-v3.txt` (`pnpm verify`, no key). Its
  deployment, enrolments, bond and pool are in `config/chain.json`.
- `classical-drill-*.json`: the classical-key drill (`scripts/classical-drill.ts`, `src/node/drill.ts`): the
  sequencer's secp256k1 key alone against the chain and the contract. The 15:33 run has four attempts; the 16:20 run
  has five, after EVM windows were sized to each action.
- `classical-drill-window-*.json` and `drill-gate-2026-12-02.json`: the drill pressed on the live page with a sequencer
  window opened on purpose first (`scripts/drill-window-proof.ts`): it closed the window, then all five attempts were
  refused and the balance did not move; and the drill pressed during a demo run, answered 429 busy.
- `adversarial-2026-12-02.json`: 898 hostile calls against the live contract v3 (`scripts/adversarial.ts`), each an
  `eth_call` simulation at block 11162428 from a caller with no key: the counts per class, the reasons the contract gave,
  the commit and the seed. Every one was refused with the expected reason. CI runs a random 60 every hour: GitHub's
  schedule (`.github/workflows/adversarial.yml`), and a host cron (`scripts/hostile-backup.sh`) that starts the same
  workflow when no run has started for 65 minutes, since GitHub can delay or drop scheduled runs (its first slot, 19:23
  UTC on 2 December, never ran).
- `native/chain.json`: every transaction of the native rollup `arus-1` (creation, submitter bonds, inbox posts, batches,
  upheld challenges, inbox roll-backs), read from the chain's events by `scripts/native-evidence.ts`.
- `native/create-*.json`: the output of `scripts/rdk-create.ts` (the rollup and the submitter bond, read back).
- `native/drill-*.json`: the second native fraud drill (`scripts/native-drill.ts`): the lying batch, the Arus
  watchtower's challenge in the next block, and the `rdk_fraud_upheld` event that credits it.
