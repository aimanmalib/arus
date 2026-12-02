<p align="center"><img src="brand/logo-512.png" width="112" height="112" alt="Arus"></p>

<h1 align="center">Arus</h1>

<p align="center"><a href="https://github.com/aimanmalib/arus/actions/workflows/ci.yml"><img src="https://github.com/aimanmalib/arus/actions/workflows/ci.yml/badge.svg" alt="CI"></a> <a href="https://github.com/aimanmalib/arus/actions/workflows/adversarial.yml"><img src="https://github.com/aimanmalib/arus/actions/workflows/adversarial.yml/badge.svg" alt="Hostile calls against the live contract, hourly"></a> <a href="https://github.com/aimanmalib/arus/blob/main/LICENSE"><img src="https://img.shields.io/badge/licence-Apache--2.0-2f5a8f" alt="Licence: Apache-2.0"></a> <img src="https://img.shields.io/badge/QoreChain-Diana%20testnet-17231c" alt="QoreChain Diana testnet"> <img src="https://img.shields.io/badge/category-Protocol%20Builders-c98200" alt="Category: Protocol Builders"></p>

<p align="center"><b>A post-quantum rollup for smart-meter data.</b> · <i>Rollup pasca-kuantum untuk data meter pintar.</i><br>
<a href="https://arus.sasateguh.com/video/arus.mp4"><b>▶︎ demo video, 121 s</b></a> · <a href="https://arus.sasateguh.com"><b>live demo</b></a> · <a href="#judges-in-2-minutes">judges in 2 minutes</a> · <a href="#on-the-testnet">on the testnet</a> · <a href="docs/threat-model.md">threat model</a> · <a href="#limits">limits</a> · <a href="AI_USAGE.md">AI usage</a> · <a href="#bahasa-melayu">Bahasa Melayu</a><br>
Built in Malaysia by Aiman Malib and Hana</p>

<p align="center"><img src="docs/images/screenshot-desktop.png" width="760" alt="The Arus page: the replay day as a grid of hourly batches for three homes, the buttons to run an honest hour or make the sequencer lie, and the list of batches with their testnet transactions."></p>

A smart meter reports how much power a home used or exported every 15 minutes. Detailed meter data shows when a home is
empty, when people sleep and when they eat ([Molina-Markham et al., "Private memoirs of a smart meter", BuildSys '10](https://dl.acm.org/doi/10.1145/1878431.1878446)).
A utility still needs the totals, to pay for the solar a household exports. Putting every reading on a chain is too much
data and gives the privacy away; keeping it all in the utility's database means trusting one party with both.

Arus is an application rollup for that data on the QoreChain testnet:

| Track requirement | In Arus |
|---|---|
| ML-DSA-signed batches | Each hourly batch header is signed with the sequencer's ML-DSA-87 key. `ArusSettlement.submitBatch` checks it on chain with the `pqcVerify` precompile against the key in the chain's registry (`pqcKeyStatus`). |
| ML-KEM data protection | Each household's readings, with the meter's ML-DSA-87 signatures, are sealed with ML-KEM-1024 (QoreSeal) to that household and the watchtower, using the keys they registered in the chain's KEM registry. The published data is ciphertext and hashes. |
| Watchtower | A separate process with its own key opens every envelope, re-verifies every meter signature and recomputes every leaf and the root. It attests with an ML-DSA-87 signature the contract checks, or sends a fraud proof the contract judges itself. When data is missing or does not match its leaf, it challenges the leaf with a bond: the sequencer must reveal the readings on chain in time, or the batch is rejected. |
| Verified settlement receipt | After the challenge window, `finalize` emits a `SettlementReceipt` whose id anyone can recompute; `verifyReceipt` checks it on chain, and `pnpm verify` rebuilds every receipt from public data with no key. |
| Withdrawal | A household proves its leaf in a finalized batch with a Merkle path; `withdraw` credits the Wh and pays the feed-in credit from the pool. Anyone may send it; the money goes to the household in the leaf. |
| Threat model | [`docs/threat-model.md`](docs/threat-model.md) |

**898 hostile calls against the live contract, 0 accepted** ([`evidence/adversarial-2026-12-02.json`](evidence/adversarial-2026-12-02.json),
[`scripts/adversarial.ts`](scripts/adversarial.ts)): forged and one-byte-altered ML-DSA-87 signatures, replays of earlier
batches, of headers signed for contract v2 and of withdrawals, signatures of classical size, callers and meters without a
post-quantum key, headers over the limits, wrong recipients and amounts, false fraud proofs and forged receipts, in 25
classes. Each is an `eth_call` simulation at one block (no key, nothing sent), and each was refused with the reason the
threat model expects. A random 60 of them run again [every hour in CI](https://github.com/aimanmalib/arus/actions/workflows/adversarial.yml)
until 16 December (UTC); the job fails if one is accepted.

## Judges in 2 minutes

No wallet. Open **<https://arus.sasateguh.com>**.

1. Press **Run the next hour**. Three simulated meters sign 12 readings, the sequencer seals them and settles the batch.
   Within seconds the batch shows the watchtower's attestation; after the 120-second window it shows the settlement
   receipt and a withdrawal for each house that exported power that hour. Every step links its transaction on the
   explorer.
2. Press **Add 2,500 Wh to a house** or **Triple one meter reading**. The sequencer signs a lying batch, and the
   watchtower proves the lie on chain: a wrong total, or a meter signature that `pqcVerify` rejects inside the contract.
   The batch is rejected, the sequencer's bond pays the watchtower and the withdrawal pool half each, and the next
   honest run re-settles the hour.
   **Hide one house's readings** commits a leaf no signed readings can back: the watchtower challenges it, the
   sequencer cannot answer within 60 seconds, and the batch is rejected.
3. Switch the replay day to **House 2 opens its data**. The cells turn into that home's 15-minute readings, opened with
   House 2's ML-KEM key; the other homes stay sealed. Below, the published data for the same batch is ciphertext, and
   each reading's ML-DSA-87 signature is checked again in your browser, against the meter's key read from the chain.
4. Press **Try it with the stolen key**: five attempts with the sequencer's secp256k1 key alone, each refused by the
   chain or the contract in its own words. Further down, **The native rollup (x/rdk)** lists the `arus-1` batches that
   carry the settled hours, and the two lying batches the chain rejected.

To check both layers without trusting the page: `pnpm install && pnpm verify` (no key needed).

## How it works

```
meter ──ML-DSA-87 signed reading (every 15 min)──▶ sequencer
                                                     │ seal each household's readings: ML-KEM-1024 to {household, watchtower}
                                                     │ leaf per household = (household, meter, Wh, readings hash, envelope hash)
                                                     │ header = (index, previous header, Merkle root, data hash, hour, counts)
                                                     ├──▶ published data  /da/<data hash>.json   (ciphertext and hashes)
                                                     └──▶ ArusSettlement.submitBatch(header, ML-DSA-87 signature)
                                                                 │ pqcKeyStatus + pqcVerify on chain
watchtower ◀── published data, envelopes it can open ───────────┘
   │ re-verify every meter signature against the meter's registered key, recompute leaves and root
   ├── sound ──▶ attest(index, ML-DSA-87 signature)                 (checked on chain)
   ├── lie   ──▶ proveBadTotal / proveBadSignature                  (judged on chain, pqcVerify for the meter)
   └── data missing or not matching ──▶ challengeLeaf (bond) ──▶ sequencer answerChallenge: readings revealed on chain
                                                                 └─ no answer in time ──▶ rejectUnanswered
after the challenge window: finalize ──▶ SettlementReceipt ──▶ withdraw(leaf, Merkle path) per household
```

- **Contract:** [`contracts/src/ArusSettlement.sol`](contracts/src/ArusSettlement.sol), version 3. No owner, no pause, no upgrade.
  Version 3 carries the fixes from an independent review of version 2: payouts are credited and claimed, a leaf is
  revealed at most once, every 15-minute slot of the hour must carry a reading, meter keys are pinned at enrolment, and
  half of each slash goes to the withdrawal pool.
  The operator only enrols each household with its meter, and a meter must already hold a registered ML-DSA-87 key with
  a proof of possession.
- **Sequencer and simulated meters:** [`src/core/batch.ts`](src/core/batch.ts), [`src/node/sequencer.ts`](src/node/sequencer.ts),
  [`src/core/solar.ts`](src/core/solar.ts). The meters replay past days in Kuala Lumpur, hour by hour: 1 December 2026 first, then a day earlier each time a day
  is full, so every hour they settle is already over.
- **Watchtower:** [`src/core/check.ts`](src/core/check.ts), [`src/node/watchtower.ts`](src/node/watchtower.ts). It runs as
  its own container with only its own key, and downloads the published data from the public URL.
- **Signed bytes:** [`src/core/messages.ts`](src/core/messages.ts) mirrors the contract's `headerMessage`,
  `readingMessage`, `attestMessage`, `leafHash` and receipt id. Every message starts with a domain tag, the chain id and
  the contract address.
- **Values that change without code:** [`config/arus.json`](config/arus.json) (households, replay day, demo limits,
  contract parameters for a new deployment).

QoreChain features used: the `pqcVerify` (0x…0a01) and `pqcKeyStatus` (0x…0a02) precompiles; the x/pqc ML-DSA-87 key
registry with proof of possession; the x/pqc ML-KEM-1024 KEM registry; EVM authorisation windows (`MsgOpenEVMWindow`,
hybrid-signed, scoped to the settlement contract and sized to each action; `MsgCloseEVMWindow`); hybrid native-lane
transactions; the native rollup module x/rdk (`MsgCreateRollup`, `MsgBondRollupSubmitter`, `MsgPostRollupData`,
`MsgSubmitBatch` with an ML-DSA-87 anchor, `MsgChallengeBatch`; see [the native rollup](#the-native-rollup-on-xrdk)).
Kits in `package.json`: `@qorechain/sdk`, `@qorechain/evm`, `@qorechain/qoreseal`, `@qorechain/rdk` and `@qorechain/pqc`
(ML-DSA-87 checks in `pnpm verify` and in the browser) are imported by the code; `@qorechain/qorescan` runs as the
command that writes the [CBOM](docs/cbom/README.md) (`scripts/cbom.sh`).

## The native rollup on x/rdk

The sequencer posts the commitment of every Arus batch that settles in the contract to the inbox of **`arus-1`**, a
rollup registered in QoreChain's own rollup module, and submits x/rdk batches that consume those posts
([`src/node/native.ts`](src/node/native.ts), built on `@qorechain/rdk`). Every native transaction is listed in
[`evidence/native/chain.json`](evidence/native/chain.json), which [`scripts/native-evidence.ts`](scripts/native-evidence.ts)
reads from the chain's events.

- Created with `MsgCreateRollup`
  ([`677A9E99…40D8`](https://explore.qore.network/tx/677A9E995BF17CCC67C07FD20EE2B824E76B05B0D2FC0F1DDAD38C1281DD40D8?network=testnet)):
  optimistic settlement, qledger-v1 execution and inbox-based sequencing (the only optimistic mode a new rollup may use on
  diana), 10,000 QOR stake (9,900 in escrow), plus 1,000 QOR for its x/multilayer layer.
- After a batch settles in the contract, the sequencer posts its commitment (index, header hash, state root, data hash,
  receipt id) with `MsgPostRollupData`. The first post:
  [`A0687040…B20D`](https://explore.qore.network/tx/A0687040BD9B8D38593F69FB20D25AB3A47FD752399A5D0E07D83EA00996B20D?network=testnet).
- x/rdk batches consume those posts (`planQledgerBatch`), each anchored with the sequencer's ML-DSA-87 signature
  (`anchorSignBytesForBatch`), so the chain records the anchor in x/multilayer and a portable settlement receipt can be
  built and verified (`buildSettlementReceipt`, `verifySettlementReceipt`). Submitting one takes a 1,000 QOR submitter
  bond; without it the sequencer keeps posting and waits. Batch 0
  ([`D8B161C3…BC05`](https://explore.qore.network/tx/D8B161C37053CB57986F1DC81D834C7C297F7EA8326B2D74F39A7A2AD56ABC05?network=testnet))
  carries Arus batches 2, 1, 6, 8, 9 and 10 (inbox posts 1 to 6); its receipt verifies against chain state on every
  check (layer binding, state root, anchor on chain, creator authority, ML-DSA-87 signature, chain binding).
- The watchtower re-executes every native batch from the inbox (`buildQledgerFraudProof`, `checkQledgerFraud`) and
  files `MsgChallengeBatch` against one whose state root the inbox does not produce; the chain re-executes the inbox and
  decides.
- Two fraud drills, each a batch whose state root its inbox does not produce. The chain upheld both
  (`rdk_fraud_upheld`), slashed the sequencer's 1,000 QOR bond (half to the challenger, half burned) and rolled the
  inbox back:

  | Drill (2 Dec, UTC) | Lying batch | Upheld challenge | Challenger |
  |---|---|---|---|
  | 1, 15:47 | [`429E691D…BCDE`](https://explore.qore.network/tx/429E691D495EA4361E91B3FCD631D916F4AD9A9B14B88D1A457F3316D6B9BCDE?network=testnet) | [`84C7A04F…DEE8`](https://explore.qore.network/tx/84C7A04F6C69F66310F715158B21A4D042BB0FD4E0527152F1669717A9E7DEE8?network=testnet), next block | another account on the network, `qor1ratyegj6…u79vw` |
  | 2, 16:06 | [`88124BC2…AB81`](https://explore.qore.network/tx/88124BC24B86F75F5F2B98E0BB928D99C1B27308340F0086A8FD906C2427AB81?network=testnet) | [`C8161BAD…93DB`](https://explore.qore.network/tx/C8161BAD8E3E89813B210DA49FC9DDAA5198A0B1FDE046DCB32D28CDB3D993DB?network=testnet), next block | the Arus watchtower |

  Any account may challenge, and on diana one does so for the reward within a block. For the second drill
  ([`scripts/native-drill.ts`](scripts/native-drill.ts),
  [`evidence/native/drill-2026-12-02T16-06-51-937Z.json`](evidence/native/drill-2026-12-02T16-06-51-937Z.json)) the
  watchtower built its proof from the same inbox before the batch was sent and broadcast the challenge right behind it.
  x/rdk gives a rejected batch's index to the next batch, so the page and `pnpm verify` name rejected batches by their
  transactions. The sequencer bonded again after each drill
  ([`15928242…5485`](https://explore.qore.network/tx/15928242D6DAD537967D52426C380407B666CBFEA2FF221D9E84BD1BCC095485?network=testnet),
  [`0FE49087…978B`](https://explore.qore.network/tx/0FE490876BF3BB52F735893C4806E004795878567C5515598D645407F6C3978B?network=testnet)).
- The commitments are not ledger transactions, so an honest native batch publishes the empty qledger state root:
  household Wh and withdrawals live in the settlement contract, and the native rollup anchors their receipts.

## Steal the sequencer's classical key

A quantum computer would recover the sequencer's secp256k1 key first. The page's drill hands that key to an attacker and
tries five things live ([`src/node/drill.ts`](src/node/drill.ts); a run is in
[`evidence/classical-drill-2026-12-02T16-20-25-742Z.json`](evidence/classical-drill-2026-12-02T16-20-25-742Z.json)):

| Attempt with the secp256k1 key alone | What the chain or the contract said |
|---|---|
| Move QOR on the native lane | refused: the account "has a registered PQC key and must include the hybrid signature extension" |
| Open an unscoped EVM window | refused, same rule |
| Send QOR on the EVM lane to another address | refused: the account "has no open EVM authorisation window; open one with MsgOpenEVMWindow, signed on the Cosmos lane with the account's post-quantum key" |
| Settle a forged batch (simulated as the sequencer) | the contract reverts `BadSignature`: no ML-DSA-87 signature |
| Pay into ArusSettlement, the one contract its windows allow | refused: no open EVM authorisation window |

The sequencer's balance is the same before and after. The drill never shares a moment with a demo run or the settlement
loop (one gate on the sequencer key, [`src/node/gate.ts`](src/node/gate.ts)), and it closes a window an earlier action left
open before it measures or tries anything: with a window opened on purpose, it closed it and all five attempts were still
refused ([`evidence/classical-drill-window-2026-12-02T18-03-47-036Z.json`](evidence/classical-drill-window-2026-12-02T18-03-47-036Z.json),
[`evidence/drill-gate-2026-12-02.json`](evidence/drill-gate-2026-12-02.json)). An EVM transaction carries only a secp256k1 signature, so the
sequencer and the watchtower open a window (hybrid-signed `MsgOpenEVMWindow`) only for the transactions they are about
to send: that many, to the settlement contract only, with a budget for their gas and value, for 300 blocks
([`config/arus.json`](config/arus.json) `window`; [`src/node/chain.ts`](src/node/chain.ts) `ensureWindow`). Between
actions none is open. While one is open, a thief holding the key could race the sequencer for its unused slots, into
the settlement contract and within that budget; submitting, attesting and proving still need ML-DSA-87.

## On the testnet

Chain `qorechain-diana`, EVM chain id 9800. Explorer links use <https://explore.qore.network>.

| What | Address or transaction |
|---|---|
| ArusSettlement v3 | [`0x9bf6bc44571a701032e4e1e487510fc63b618a18`](https://explore.qore.network/address/0x9bf6bc44571a701032e4e1e487510fc63b618a18?network=testnet), deployed in [`0x637f2d89…5188`](https://explore.qore.network/tx/0x637f2d899f2c454d01dd9bc538f5e976e013af44b6dd6eba1605537c4e715188?network=testnet); the live page settles here |
| ArusSettlement v2 (history) | [`0xb3e997ceb3d1317c4d12dbebb1927166b685607e`](https://explore.qore.network/address/0xb3e997ceb3d1317c4d12dbebb1927166b685607e?network=testnet), deployed in [`0x5232278c…7337`](https://explore.qore.network/tx/0x5232278c1491de1974d223ef3c2deaa2346f4497f0f94c27ec5f3b3156947337?network=testnet) |
| ArusSettlement v1 (history) | [`0xbcf7c50dd15f05bd19e1c3a02365562eeedb5ee3`](https://explore.qore.network/address/0xbcf7c50dd15f05bd19e1c3a02365562eeedb5ee3?network=testnet), deployed in [`0x68290b83…a0a2`](https://explore.qore.network/tx/0x68290b837bcfdc4da8376ab1fbe96348db90ddf1890f53ce1d61b22ec549a0a2?network=testnet); v2 adds leaf challenges |
| Sequencer (operator) | [`qor1k3cujl6j5fgtsn8hefrxyutk08e6x95q0q4t7x`](https://explore.qore.network/address/qor1k3cujl6j5fgtsn8hefrxyutk08e6x95q0q4t7x?network=testnet) |
| Watchtower | [`qor1d44vx252d7xavekyk2zlg9yqd6ua5gc3v5x73p`](https://explore.qore.network/address/qor1d44vx252d7xavekyk2zlg9yqd6ua5gc3v5x73p?network=testnet) |
| Households | `qor1wdtajutg58x7cjydpayk6zzmx77ujm3emmsyx7`, `qor1xp06xy94z89g0eu96llrk8deqsg39meak2q2rc`, `qor10ufk7slede8dya528fsn37rmrjy8ay6mwhmpmp` |
| Meters | `qor1mw5htuthl585ljcvyqeg3sfxy3j8dykwz4z72s`, `qor18qur5ahczwjku024j92gm9zqvrg5gqhfhztgeh`, `qor1ftdzgg2pwr5egelucwuv6zs4r5yp0fvk5fd898` |

Keys on chain ([`evidence/register-2026-12-02T13-01-47-457Z.json`](evidence/register-2026-12-02T13-01-47-457Z.json)): eight
ML-DSA-87 keys with proof of possession (sequencer `F22D89BA…C1C7`, watchtower `6240E642…2886`, three meters, three
households) and four ML-KEM-1024 keys (households `AADEEB5C…9783`, `964B250D…1159`, `1E2BF282…1D30`, watchtower
`2EF48164…48BA`). The chain's key registry names ML-DSA-87 by its earlier name, `dilithium5`. The explorer marks an
EVM transaction as carrying no post-quantum signature, which is true of the transaction itself: it is admitted only
inside a window that the account opened with a hybrid ML-DSA-87 signature.

Runs on v3, the live contract ([`evidence/journal-v3.json`](evidence/journal-v3.json),
[`evidence/verify-v3.txt`](evidence/verify-v3.txt)), sent from the live page between 17:00 and 17:11 UTC on 2 December:

| Batch | What happened | Transactions |
|---|---|---|
| 0 | honest: 12 meter signatures checked, attested, settled, a withdrawal for each house that exported power | submit [`0xdae76ee9…4d83`](https://explore.qore.network/tx/0xdae76ee9c5a2bdd2f9cd89d37883282a314c93c94fe20566e07d9ca9629d4d83?network=testnet), attest [`0xede89613…735b`](https://explore.qore.network/tx/0xede8961351609954a0c77ea971453cef947362567adc623b5e185cdb4edc735b?network=testnet), receipt [`0x2d6c79f9…8ec6`](https://explore.qore.network/tx/0x2d6c79f93b0416dde96929354ebad738c01c53ed9cece2a8c3a23fbdb8498ec6?network=testnet), withdraw [`0x367bf237…5a32`](https://explore.qore.network/tx/0x367bf237c3b576f277b5938593a9da6860a45faf1c2e371a5c242752e3e95a32?network=testnet) |
| 1 | 2,500 Wh added to a house: rejected by `proveBadTotal`; the watchtower claims half the slash, half goes to the pool | submit [`0x9f812b79…202b`](https://explore.qore.network/tx/0x9f812b79d4964a1c97c9cfa96fd960e1612d450ad10d38a2e63c1655fd11202b?network=testnet), proof [`0x9a114d83…1c2a`](https://explore.qore.network/tx/0x9a114d835d7776d4529a73b8ebbc3a040684c61e52a91f8b0b87fa9d75591c2a?network=testnet) |
| 2 | one reading tripled under its old signature: rejected by `proveBadSignature`, checked against the meter key pinned at enrolment | submit [`0x76a49b93…c647`](https://explore.qore.network/tx/0x76a49b9399ed0d7919d263950bbac9a868f6409413e14df6990435546d39c647?network=testnet), proof [`0xe29fc4a4…1d62`](https://explore.qore.network/tx/0xe29fc4a4b7d3a27e586675e673b7069e38582189d3de3272f74487eb12b21d62?network=testnet) |
| 3 | a leaf commits readings nobody can show: challenged, no answer in 60 s, rejected; the challenger claims its bond and reward | submit [`0x834beb82…0217`](https://explore.qore.network/tx/0x834beb820b192a84713f76e9b48e5f7e1af8756d9e60e9d36901b81a9fdc0217?network=testnet), challenge [`0x4ba9bc29…db9d`](https://explore.qore.network/tx/0x4ba9bc29329896e74ab99dfd2280b7dc0088493dda1384f05e624cd1497ddb9d?network=testnet), rejected [`0xf813d9ec…a814`](https://explore.qore.network/tx/0xf813d9ec432eb1af6ea60708b3674cdd40715c03b3ecee70706e40806877a814?network=testnet) |
| 4 | honest: 12 meter signatures checked, attested, settled, a withdrawal for each house that exported power | submit [`0xfd7fdba4…04b8`](https://explore.qore.network/tx/0xfd7fdba4e2de14d6b840d04992850e2b5e85969968fc978ac4da294b09bd04b8?network=testnet), attest [`0xf9774bfa…9cf0`](https://explore.qore.network/tx/0xf9774bfa390ef07a8e3cf867544d678fe0b0520d53ae453deec98ae6deca9cf0?network=testnet), receipt [`0x8f159f6d…3bf9`](https://explore.qore.network/tx/0x8f159f6d9316d1c9bcf2e32aee7e51dada9ed1b0ef048a441fed1acfee483bf9?network=testnet), withdraw [`0xbfe060c1…d448`](https://explore.qore.network/tx/0xbfe060c1ab9e62505b4762c1de3c197a3812117cb8cba25d5de86dffaac9d448?network=testnet) |

Runs on v2, now history ([`evidence/journal-v2.json`](evidence/journal-v2.json), [`evidence/verify-v2.txt`](evidence/verify-v2.txt)).
Batches 2 to 5 were sent from the live page by the film's capture script; 0 and 1 by `scripts/cycle.ts`.

| Batch | What happened | Transactions |
|---|---|---|
| 2 | honest: 12 meter signatures checked, attested, settled, three withdrawals | submit [`0x0c8b6645…ff57`](https://explore.qore.network/tx/0x0c8b66455fd91947f0b1be8527a838748438f9d5d5a0717bdd5cf0fa168aff57?network=testnet), attest [`0x1e303361…ded2`](https://explore.qore.network/tx/0x1e3033617857c7f038222bf39fd7202dc4cbbad599e5d011d4312f1703b8ded2?network=testnet), receipt [`0xea5f8812…2f0f`](https://explore.qore.network/tx/0xea5f8812f9f2402459a5fbbbe72aa80810b4b97af51354f34fa91147eb5e2f0f?network=testnet), withdraw [`0xda9c81df…21fb`](https://explore.qore.network/tx/0xda9c81df62c603eca8b92c21a29abfb54320f9f84fe2ee4872daf41b461b21fb?network=testnet) |
| 3 | 2,500 Wh added to House 2: rejected by `proveBadTotal` | submit [`0xc61c8ced…5d65`](https://explore.qore.network/tx/0xc61c8ced4a91c48e1f593e71792d5b734cfb9380e9b2898592c22d786e515d65?network=testnet), proof [`0x38fefd60…ccef`](https://explore.qore.network/tx/0x38fefd60e0af8916b806816f020b3cb3bd0090bf68698e2920f3c35525c1ccef?network=testnet) |
| 4 | one of House 1's readings tripled under its old signature: rejected by `proveBadSignature`, `pqcVerify` on chain | submit [`0x6ad6c0ff…869b`](https://explore.qore.network/tx/0x6ad6c0ff6e824ed7001e4f0176874e04954c7e66418d9a847228bc4a3190869b?network=testnet), proof [`0xeb7cffcb…f7cc`](https://explore.qore.network/tx/0xeb7cffcbc15803e41e0ffdf9adf2288540153ccb1980fa67828c8f5fdf54f7cc?network=testnet) |
| 5 | House 3's leaf commits readings nobody can show: challenged, no answer in 60 s, rejected | submit [`0x76ceabba…83a0`](https://explore.qore.network/tx/0x76ceabbaf7beab82735a1ea3bbd1da5fca8e38249ca69bf1b299127a789683a0?network=testnet), challenge [`0xdb5eeac8…8cb4`](https://explore.qore.network/tx/0xdb5eeac8a11ac3860d3f2dd6b7a70271b8b05bbc7d2be2b0bb1a1ee5e3658cb4?network=testnet), rejected [`0x7095828d…6b7f`](https://explore.qore.network/tx/0x7095828ddcba94437857f9649b36015d44ad9c8c9caebcf507f9d33d13516b7f?network=testnet) |
| 1 | House 2's envelope sealed to nobody: challenged; the sequencer revealed honest readings on chain; checked, attested, settled | challenge [`0x93f6bafd…d6fb`](https://explore.qore.network/tx/0x93f6bafdfe6d490381b6953d135e5cd6c4d445c25181ba7f5e929514418ad6fb?network=testnet), answer [`0x3ce1566e…9804`](https://explore.qore.network/tx/0x3ce1566e09021ed25f685cd931324860ed76f8a154b5b2ada4c7793b04d19804?network=testnet), attest [`0x7175b618…df57`](https://explore.qore.network/tx/0x7175b6189b1c638b56ac3d712ee3e6edf38f6ecf86629d84a12f7cfc03b5df57?network=testnet), receipt [`0xc2d71e86…ad77`](https://explore.qore.network/tx/0xc2d71e869b492f1f0962928659ebc1d66651153ee43dca69627d4a0ee494ad77?network=testnet) |

On v1 ([`evidence/v1/`](evidence/v1/)): batch 0 settled with a receipt (finalize
[`0x05822b8a…09e2`](https://explore.qore.network/tx/0x05822b8ad4973c83beeb9c782e9062fdc9b43418c89e0c9861f27d056ece09e2?network=testnet)),
batch 1 rejected by `proveBadTotal`
([`0x81e5ba47…69f0`](https://explore.qore.network/tx/0x81e5ba47f0675fb7d62cc0c7c1adf63f9c1f749eb997786b64fdb2db259b69f0?network=testnet))
and batch 2 by `proveBadSignature`
([`0x004aa5dd…34ca`](https://explore.qore.network/tx/0x004aa5dd55ee6b0372de5396d5cefeb1e0002ffb6abf2d27181734b2159734ca?network=testnet)).

The live page keeps settling hours; `pnpm verify` re-checks all of them.

## Run it yourself

Node 22, pnpm, Foundry.

```sh
pnpm install
(cd contracts && forge test)        # unit, fuzz and invariant tests
pnpm test                           # sealing, Merkle tree, meters, the watchtower's check
pnpm verify                         # check the deployed contract from public data, no key
```

With your own testnet accounts: `pnpm accounts` (writes `state/accounts.json`, mode 600, never printed), fund the
sequencer, then `pnpm exec tsx scripts/register.ts`, `pnpm exec tsx scripts/deploy.ts` and
`pnpm exec tsx scripts/cycle.ts none|inflate|forge|hide|withhold`.
`deploy/` runs the page and the watchtower as two containers.

## Tests

- Foundry: 34 unit and fuzz tests and 5 invariants (256 runs × 64 calls) in `contracts/test/`: the contract always
  holds exactly the bond, the pool, the open challenge bonds and what it owes; paid QOR is credited Wh times the
  tariff; a rejected batch never pays; a leaf nobody can show never settles once challenged; a leaf missing a reading
  is provable; a challenger that refuses QOR cannot block a rejection; a meter key rotated after enrolment cannot fake
  a forgery. A stand-in for the two precompiles lets the
  tests run off chain; the real ones run on the testnet (`evidence/`).
- Vitest: 23 tests in `test/`, with real ML-DSA-87 keys and real ML-KEM-1024 sealing: an outsider and the other
  households cannot open an envelope; the watchtower finds an honest batch sound, proves each lie the contract can judge
  (a leaf missing a reading included), raises an alarm for a wrong header total, and judges readings revealed on chain; every transaction hash in this README is
  in `evidence/`; the QoreScan CBOM finds ML-DSA-87 at both precompiles and every account's keys; a run, the
  settlement loop and the classical-key drill never hold the sequencer key at once.
- `pnpm verify` against the testnet, and Playwright in Chromium and WebKit (iPhone 13) against the live page.

## Limits

- A challenged leaf's readings become public on chain when the sequencer answers: that is the price of settling a
  dispute without trusting anyone (batch 1 above, House 2). See the [threat model](docs/threat-model.md).
- Envelopes are sealed to the household and the watchtower: the watchtower reads every reading too.
- Meters and households are simulated. The demo server holds the three households' ML-KEM keys so the page can show
  what one of them sees; a real household keeps its own key.
- The contract proves a wrong leaf total, a leaf missing a reading, a reading the meter never signed, and a leaf
  nobody can show. It does not judge the header's total Wh, which pays nothing: when the leaves do not add up to it,
  the watchtower withholds its attestation and raises an alarm.
- The challenge window is 120 seconds so the demo moves; a real rollup waits days.
- Hourly totals become public when a household withdraws; a longer period makes them coarser.
- No forced inclusion, one sequencer, one watchtower, no external audit.
- The native rollup carries commitments, not the household ledger: its qledger state stays empty, and household Wh
  and withdrawals are settled by the contract. Its fraud proof checks that state, so it catches a batch that lies about
  the inbox, not one about meter data (the contract layer does that).
- Each native fraud drill cost the sequencer its 1,000 QOR submitter bond; the testnet funds behind it come from the
  fest's QOR.
- An independent review of contract v2 found five issues, two of them high (a challenger that cannot receive QOR, and
  self-answered challenges). Contract v3, live since 16:55 UTC on 2 December, fixes all five; they are listed in the
  [threat model](docs/threat-model.md). Versions 1 and 2 stay on chain as history.

## AI disclosure

We built Arus with AI coding agents (Claude Code), and [AI_USAGE.md](AI_USAGE.md) says what they wrote and what we
decided.

## Built during the fest

Every commit in this repository was made on 2 December 2026 (UTC), during Build Before Q-Day, the QoreChain developer
fest. Some code is reused from our other
fest entries and is credited below.

## Credits

- QoreChain kits: `@qorechain/sdk`, `@qorechain/evm`, `@qorechain/qoreseal`, `@qorechain/rdk`, `@qorechain/pqc`,
  `@qorechain/qorescan` (Apache-2.0). The
  native-lane and EVM window helpers follow `workshop-3/02-cross-vm` in
  [qorechain/build-before-qday](https://github.com/qorechain/build-before-qday) (Apache-2.0).
- Our earlier fest entries, all Apache-2.0: the precompile key-status decoding and the test stand-in come from
  [aimanmalib/ikrar](https://github.com/aimanmalib/ikrar) (after [aimanmalib/sisir](https://github.com/aimanmalib/sisir));
  the account and window scripts follow [aimanmalib/tirai](https://github.com/aimanmalib/tirai).
- Libraries: viem, @scure/bip39, @scure/base, cosmjs, forge-std, Vitest, Playwright. The QoreChain kits use
  @noble/post-quantum for ML-DSA-87 and ML-KEM-1024.
- Font: Archivo by Omnibus-Type, SIL Open Font License 1.1, through Fontsource.
- Smart meter privacy research: Molina-Markham, Shenoy, Fu, Cecchet and Irwin, BuildSys '10.

## Licence

Apache-2.0, see [LICENSE](LICENSE).

## Work with Sasa Teguh

Aiman runs [Sasa Teguh](https://sasateguh.com), a studio in Malaysia that builds websites found on Google and in AI answers, and sets up systems like this one for businesses.

[Book a call](https://sasateguh.com/book) · hello@sasateguh.com · [More from Sasa Teguh](https://github.com/sasateguh)

## Bahasa Melayu

Meter pintar melapor penggunaan atau eksport elektrik setiap 15 minit, dan data meter yang terperinci menunjukkan bila
rumah kosong, bila penghuni tidur dan makan. Arus ialah rollup aplikasi untuk data itu di testnet QoreChain: setiap
bacaan ditandatangani meter dengan ML-DSA-87 dan disegel dengan ML-KEM-1024 kepada isi rumah itu dan watchtower;
kepala batch sejam ditandatangani sequencer dengan ML-DSA-87 dan disahkan di rantai dengan prakompil `pqcVerify`;
watchtower bebas memeriksa setiap batch dan membuktikan batch yang menipu di rantai (atau mencabar daun yang datanya
tiada); selepas tempoh cabaran, kontrak mengeluarkan resit penyelesaian dan isi rumah mengeluarkan Wh yang terbukti
dengan laluan Merkle. Komitmen setiap batch yang selesai turut dihantar ke inbox rollup asli `arus-1` dalam modul x/rdk
QoreChain; dalam latihan penipuan kedua, watchtower Arus mencabar batch yang menipu dalam blok seterusnya dan rantai
mengesahkan penipuan itu.

**Juri dalam 2 minit:** buka <https://arus.sasateguh.com> tanpa dompet. Tekan **Jalankan jam seterusnya** (atestasi
watchtower dalam beberapa saat, resit dan pengeluaran selepas 120 saat), kemudian salah satu butang yang menyuruh
sequencer menipu (batch ditolak di rantai), dan **Cuba dengan kunci yang dicuri** (rantai dan kontrak menolak
kelima-lima percubaan dengan kunci secp256k1 sahaja). Untuk
menyemak tanpa mempercayai laman: `pnpm install && pnpm verify`. **898 panggilan bermusuh terhadap kontrak hidup, 0 diterima**
(simulasi `eth_call` tanpa kunci, 25 kelas; 60 daripadanya diulang setiap jam dalam CI hingga 16 Disember UTC):
[`evidence/adversarial-2026-12-02.json`](evidence/adversarial-2026-12-02.json). Filem demo 121 saat: <https://arus.sasateguh.com/video/arus.mp4>.
Laman ini dalam Bahasa Melayu dan Inggeris.
