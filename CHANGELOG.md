# Changelog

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
