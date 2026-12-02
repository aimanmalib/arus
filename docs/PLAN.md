# Arus: plan

Arus is an application rollup for smart-meter data on the QoreChain testnet (`qorechain-diana`). Meters sign every
15-minute reading with ML-DSA-87; a sequencer batches the readings, seals each household's readings with ML-KEM-1024 to
that household and the watchtower, publishes the sealed data and settles a signed batch header in a Solidity contract
that checks the ML-DSA-87 signature on chain. An independent watchtower re-checks every batch and proves fraud on chain.
Households withdraw the exported Wh that a finalized batch proves.

Category: **Protocol Builders**. Team: aimanmalib + Hana (2 students).

## Track requirements → where they live

| Requirement (build.qorechain.io/prizes) | Arus |
|---|---|
| ML-DSA-signed batches | `ArusSettlement.submitBatch`: header signed by the sequencer's registered ML-DSA-87 key, checked with `pqcKeyStatus` + `pqcVerify` precompiles |
| withdrawal | `withdraw`: Merkle proof of a household leaf against a finalized batch root; credits Wh and pays the feed-in credit from the pool; once per leaf |
| verified settlement receipt | `finalize` emits `SettlementReceipt` (receipt id over header hash, roots, times); `receiptOf` reads it; `pnpm verify` rebuilds it from the sealed data and the chain |
| watchtower | separate process: opens every envelope it is a recipient of, re-verifies meter signatures, recomputes roots, attests (ML-DSA-87 signed, checked on chain), proves fraud (`proveBadTotal`, `proveBadSignature`) inside the challenge window, or challenges a leaf whose data is missing (`challengeLeaf`; v2) |
| ML-KEM data protection | each household's readings sealed with `@qorechain/qoreseal` (ML-KEM-1024-only mode) to keys read from the chain's KEM registry; the contract and the public DA hold ciphertext + hashes only |
| threat model | `docs/threat-model.md` |

## Rubric → evidence

- Works as described (25): live page `arus.sasateguh.com` without a wallet; every claim links a diana transaction.
- QoreChain tech (25): pqcVerify + pqcKeyStatus precompiles, x/pqc key registry (ML-DSA-87) and KEM registry (ML-KEM-1024),
  scoped EVM windows for the sequencer and the watchtower, `@qorechain/sdk`, `@qorechain/qoreseal`,
  `@qorechain/evm`. Batch header fields mirror x/rdk `MsgSubmitBatch` (state root, previous header, data hash, counts).
- Post-quantum (20): no classical signature can submit a batch, attest, or move a withdrawal; replay bound to chain id +
  contract + batch index; fraud proof re-runs ML-DSA-87 verification on chain.
- Originality (15): energy-meter rollup; no meter/energy rollup in the category gallery (2 Dec check).
- Clarity (15): README, threat model, bilingual page (EN + BM), video ≤ 3 min.

## House values (applied)

1. Bilingual EN + BM page from day one: text in `src/i18n/*.json`, not in components.
2. Product-grade page: intentional design, tested in Chromium and WebKit iPhone 13.
3. Change without code: tariff, challenge window, households, meters, batch size live in `config/arus.json`; contract
   parameters are constructor arguments recorded in `config/chain.json`.
4. Small modules (contract, sequencer, watchtower, verifier, server), decisions in this file, rollback = previous image.

## Scope cuts, in order, if time runs short (none was needed)

1. Data-availability challenge → threat model only. Built after all: contract v2, leaf challenges.
2. Continuous loop → on-demand "run one hour" button. Both exist: the button, and an honest hour every 45 minutes.
3. Second fraud proof type → keep `proveBadTotal` only. Both exist.
Never cut: signed batches, receipt, withdrawal, watchtower catch, ML-KEM sealing, threat model.

## Not used, and why

x/rdk native rollups need a 10,000 QOR stake on diana (`min_stake_for_rollup`); Arus has a 40 QOR budget, so it settles
in an EVM contract whose header mirrors `MsgSubmitBatch`.
