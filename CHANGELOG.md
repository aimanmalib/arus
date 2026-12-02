# Changelog

## 0.3.0 — 2 December 2026 (UTC)

- Native rollup `arus-1` on x/rdk (qledger-v1, inbox-based sequencing): every batch settled in the contract is posted to its
  inbox (`MsgPostRollupData`) and carried by x/rdk batches anchored with the sequencer's ML-DSA-87 signature; the watchtower
  re-executes each native batch and challenges a wrong state root (`MsgChallengeBatch`). Built on `@qorechain/rdk`.
- Classical-key drill on the page: the sequencer's secp256k1 key alone is refused by the chain and the contract.
- QoreScan CBOM (`docs/cbom`) with tests and a CI scan; meter signatures checked again in the browser with
  `@qorechain/pqc`, which `pnpm verify` uses too. Auto-runs continue until 16 December.
- An independent review of contract v2 and its findings in the threat model; fixes on the branch `v3-review-fixes`.
- Vitest 20.

## 0.2.0 — 2 December 2026 (UTC)

- Contract v2 (`0xb3e997ceb3d1317c4d12dbebb1927166b685607e`): leaf challenges. `challengeLeaf` (with a bond) makes the
  sequencer reveal a leaf's readings and signatures on chain through `answerChallenge`, or `rejectUnanswered` rejects
  the batch. Covers data that is withheld or does not match its leaf. v1 stays on chain as history.
- The watchtower challenges on such data and judges revealed readings; the sequencer answers from its own copy; a third
  lie on the page, "Hide one house's readings".
- Foundry 31 unit and fuzz tests and 5 invariants; Vitest 16, including a check that every transaction hash in the
  README is in `evidence/`.

## 0.1.0 — 2 December 2026 (UTC)

- `ArusSettlement.sol`: ML-DSA-87 signed batch headers checked with `pqcKeyStatus` and `pqcVerify`; watchtower
  attestations; fraud proofs for wrong totals and for readings without the meter's signature; settlement receipts;
  withdrawals with a Merkle path; one live batch per hour.
- Foundry unit, fuzz and invariant tests; Vitest with real ML-DSA-87 keys and ML-KEM-1024 sealing; test gate and CI.
- Testnet: eight ML-DSA-87 and four ML-KEM-1024 keys registered, the contract deployed, an honest batch settled, two
  lying batches rejected on chain (`evidence/`).
- Sequencer, simulated meters and the watchtower as separate processes; `pnpm verify` checks every batch from public
  data with no key.
- Demo at arus.sasateguh.com, in English and Bahasa Melayu.
