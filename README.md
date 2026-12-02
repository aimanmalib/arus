<p align="center"><img src="brand/logo-512.png" width="112" height="112" alt="Arus"></p>

<h1 align="center">Arus</h1>

<p align="center"><a href="https://github.com/aimanmalib/arus/actions/workflows/ci.yml"><img src="https://github.com/aimanmalib/arus/actions/workflows/ci.yml/badge.svg" alt="CI"></a> <a href="https://github.com/aimanmalib/arus/blob/main/LICENSE"><img src="https://img.shields.io/badge/licence-Apache--2.0-2f5a8f" alt="Licence: Apache-2.0"></a> <img src="https://img.shields.io/badge/QoreChain-Diana%20testnet-17231c" alt="QoreChain Diana testnet"> <img src="https://img.shields.io/badge/category-Protocol%20Builders-c98200" alt="Category: Protocol Builders"></p>

<p align="center"><b>A post-quantum rollup for smart-meter data.</b> · <i>Rollup pasca-kuantum untuk data meter pintar.</i><br>
<a href="https://arus.sasateguh.com"><b>live demo</b></a> · <a href="https://arus.sasateguh.com/video/arus.mp4">demo video</a> · <a href="#try-it-in-two-minutes">try it</a> · <a href="#on-the-testnet">on the testnet</a> · <a href="docs/threat-model.md">threat model</a> · <a href="#limits">limits</a> · <a href="AI_USAGE.md">AI usage</a> · <a href="#bahasa-melayu">Bahasa Melayu</a><br>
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
| Watchtower | A separate process with its own key opens every envelope, re-verifies every meter signature and recomputes every leaf and the root. It attests with an ML-DSA-87 signature the contract checks, or sends a fraud proof the contract judges itself. |
| Verified settlement receipt | After the challenge window, `finalize` emits a `SettlementReceipt` whose id anyone can recompute; `verifyReceipt` checks it on chain, and `pnpm verify` rebuilds every receipt from public data with no key. |
| Withdrawal | A household proves its leaf in a finalized batch with a Merkle path; `withdraw` credits the Wh and pays the feed-in credit from the pool. Anyone may send it; the money goes to the household in the leaf. |
| Threat model | [`docs/threat-model.md`](docs/threat-model.md) |

## Try it in two minutes

No wallet. Open **<https://arus.sasateguh.com>**.

1. Press **Run the next hour**. Three simulated meters sign 12 readings, the sequencer seals them and settles the batch.
   Within seconds the batch shows the watchtower's attestation; after the 120-second window it shows the settlement
   receipt and three withdrawals. Every step links its transaction on the explorer.
2. Press **Add 2,500 Wh to a house** or **Triple one meter reading**. The sequencer signs a lying batch, and the
   watchtower proves the lie on chain: a wrong total, or a meter signature that `pqcVerify` rejects inside the contract.
   The batch is rejected, the watchtower is paid from the sequencer's bond, and the next honest run re-settles the hour.
3. Switch the replay day to **House 2 opens its data**. The cells turn into that home's 15-minute readings, opened with
   House 2's ML-KEM key; the other homes stay sealed. Below, the published data for the same batch is ciphertext.

To check the chain without trusting the page: `pnpm install && pnpm verify` (no key needed).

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
   └── lie   ──▶ proveBadTotal / proveBadSignature                  (judged on chain, pqcVerify for the meter)
after the challenge window: finalize ──▶ SettlementReceipt ──▶ withdraw(leaf, Merkle path) per household
```

- **Contract:** [`contracts/src/ArusSettlement.sol`](contracts/src/ArusSettlement.sol). No owner, no pause, no upgrade.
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
hybrid-signed, scoped to the settlement contract); hybrid native-lane transactions. Kits in `package.json`:
`@qorechain/sdk`, `@qorechain/evm`, `@qorechain/qoreseal`, `@qorechain/qoresign`.

## On the testnet

Chain `qorechain-diana`, EVM chain id 9800. Explorer links use <https://explore.qore.network>.

| What | Address or transaction |
|---|---|
| ArusSettlement | [`0xbcf7c50dd15f05bd19e1c3a02365562eeedb5ee3`](https://explore.qore.network/address/0xbcf7c50dd15f05bd19e1c3a02365562eeedb5ee3?network=testnet), deployed in [`0x68290b83…a0a2`](https://explore.qore.network/tx/0x68290b837bcfdc4da8376ab1fbe96348db90ddf1890f53ce1d61b22ec549a0a2?network=testnet) |
| Sequencer (operator) | [`qor1k3cujl6j5fgtsn8hefrxyutk08e6x95q0q4t7x`](https://explore.qore.network/address/qor1k3cujl6j5fgtsn8hefrxyutk08e6x95q0q4t7x?network=testnet) |
| Watchtower | [`qor1d44vx252d7xavekyk2zlg9yqd6ua5gc3v5x73p`](https://explore.qore.network/address/qor1d44vx252d7xavekyk2zlg9yqd6ua5gc3v5x73p?network=testnet) |
| Households | `qor1wdtajutg58x7cjydpayk6zzmx77ujm3emmsyx7`, `qor1xp06xy94z89g0eu96llrk8deqsg39meak2q2rc`, `qor10ufk7slede8dya528fsn37rmrjy8ay6mwhmpmp` |
| Meters | `qor1mw5htuthl585ljcvyqeg3sfxy3j8dykwz4z72s`, `qor18qur5ahczwjku024j92gm9zqvrg5gqhfhztgeh`, `qor1ftdzgg2pwr5egelucwuv6zs4r5yp0fvk5fd898` |

Keys on chain ([`evidence/register-2026-12-02T13-01-47-457Z.json`](evidence/register-2026-12-02T13-01-47-457Z.json)): eight
ML-DSA-87 keys with proof of possession (sequencer `F22D89BA…C1C7`, watchtower `6240E642…2886`, three meters, three
households) and four ML-KEM-1024 keys (households `AADEEB5C…9783`, `964B250D…1159`, `1E2BF282…1D30`, watchtower
`2EF48164…48BA`).

First runs ([`evidence/`](evidence/)):

| Batch | What happened | Transactions |
|---|---|---|
| 0, 07:00 to 08:00 | honest: 12 meter signatures checked, attested, settled, 3 withdrawals | submit [`0x34f291c9…fc82`](https://explore.qore.network/tx/0x34f291c9a1aef525fa4a5dad6880fb20279161e7f46dcaba631e2706a436fc82?network=testnet), attest [`0xe7b2741b…4721`](https://explore.qore.network/tx/0xe7b2741bec77c534f3b4a4ca23c93541cf80926d7350354565b1d699defd4721?network=testnet), receipt [`0x05822b8a…09e2`](https://explore.qore.network/tx/0x05822b8ad4973c83beeb9c782e9062fdc9b43418c89e0c9861f27d056ece09e2?network=testnet), withdraw [`0x04fbf755…2474`](https://explore.qore.network/tx/0x04fbf755a30a5051fb2597a10c6a1cdba097c2f9c99fc80265a86d4bc43e2474?network=testnet) |
| 1, 08:00 to 09:00 | the sequencer added 2,500 Wh to House 2; rejected by `proveBadTotal` 19 s later | submit [`0x31373320…dc87`](https://explore.qore.network/tx/0x313733208e84876df269a80ffd5662b1a1a0d53cd15dd625d82d8b059209dc87?network=testnet), proof [`0x81e5ba47…69f0`](https://explore.qore.network/tx/0x81e5ba47f0675fb7d62cc0c7c1adf63f9c1f749eb997786b64fdb2db259b69f0?network=testnet) |
| 2, 08:00 to 09:00 | the sequencer tripled one of House 1's readings and kept the old signature; rejected by `proveBadSignature`, where `pqcVerify` ran on chain | submit [`0x3efe2f17…3a0a`](https://explore.qore.network/tx/0x3efe2f17762795e7224abe612f8d158fc7e233383a0c15ed80295ddf23eb3a0a?network=testnet), proof [`0x004aa5dd…34ca`](https://explore.qore.network/tx/0x004aa5dd55ee6b0372de5396d5cefeb1e0002ffb6abf2d27181734b2159734ca?network=testnet) |
| 3, 08:00 to 09:00 | honest re-settlement of the hour, sent from the live page; the watchtower container fetched the data from the public URL | submit [`0x21bc178a…5c26`](https://explore.qore.network/tx/0x21bc178a365cc5c3fe543c9d0c271c50442b4bdacbfa3c4553a3a23bb22f5c26?network=testnet), attest [`0xccd7f051…ad82`](https://explore.qore.network/tx/0xccd7f051a0892d575d1a704ad68cc3f99fa724db501fd2925487880d868bad82?network=testnet) |

The live page keeps settling hours; [`evidence/verify.txt`](evidence/verify.txt) is a `pnpm verify` run over every batch.

## Run it yourself

Node 22, pnpm, Foundry.

```sh
pnpm install
(cd contracts && forge test)        # unit, fuzz and invariant tests
pnpm test                           # sealing, Merkle tree, meters, the watchtower's check
pnpm verify                         # check the deployed contract from public data, no key
```

With your own testnet accounts: `pnpm accounts` (writes `state/accounts.json`, mode 600, never printed), fund the
sequencer, then `tsx scripts/register.ts`, `tsx scripts/deploy.ts` and `tsx scripts/cycle.ts none|inflate|forge`.
`deploy/` runs the page and the watchtower as two containers.

## Tests

- Foundry: 26 unit and fuzz tests and 4 invariants (256 runs × 64 calls) in `contracts/test/`. A stand-in for the two
  precompiles lets the tests run off chain; the real ones run on the testnet (`evidence/`).
- Vitest: 13 tests in `test/`, with real ML-DSA-87 keys and real ML-KEM-1024 sealing: an outsider and the other
  households cannot open an envelope; the watchtower finds an honest batch sound and catches both kinds of lie.
- `pnpm verify` against the testnet, and Playwright in Chromium and WebKit (iPhone 13) against the live page.

## Limits

- Data withheld or not matching its hash is caught by the watchtower (no attestation, an alarm), but a batch can still
  finalize: no data-availability challenge is built. See the [threat model](docs/threat-model.md).
- Meters and households are simulated, and the demo server plays the households to show what one of them sees.
- The challenge window is 120 seconds so the demo moves; a real rollup waits days.
- Hourly totals become public when a household withdraws; a longer period makes them coarser.
- No forced inclusion, one sequencer, one watchtower, no external audit.
- x/rdk, QoreChain's native rollup module, needs a 10,000 QOR stake on diana; Arus settles in a contract whose header
  mirrors `MsgSubmitBatch` instead.

## AI disclosure

We built Arus with AI coding agents (Claude Code), and [AI_USAGE.md](AI_USAGE.md) says what they wrote and what we
decided.

## Built during the fest

Every commit in this repository was made on 2 December 2026 (UTC), during Build Before Q-Day, the QoreChain developer
fest. Some code is reused from our other
fest entries and is credited below.

## Credits

- QoreChain kits: `@qorechain/sdk`, `@qorechain/evm`, `@qorechain/qoreseal`, `@qorechain/qoresign` (Apache-2.0). The
  native-lane and EVM window helpers follow `workshop-3/02-cross-vm` in
  [qorechain/build-before-qday](https://github.com/qorechain/build-before-qday) (Apache-2.0).
- Our earlier fest entries, all Apache-2.0: the precompile key-status decoding and the test stand-in come from
  [aimanmalib/ikrar](https://github.com/aimanmalib/ikrar) (after [aimanmalib/sisir](https://github.com/aimanmalib/sisir));
  the account and window scripts follow [aimanmalib/tirai](https://github.com/aimanmalib/tirai).
- Libraries: viem, @noble/post-quantum, @noble/hashes, @scure/bip39, @scure/base, cosmjs, forge-std, Vitest, Playwright.
- Font: Archivo by Omnibus-Type, SIL Open Font License 1.1, through Fontsource.
- Smart meter privacy research: Molina-Markham, Shenoy, Fu, Cecchet and Irwin, BuildSys '10.

## Licence

Apache-2.0, see [LICENSE](LICENSE).

## Bahasa Melayu

Meter pintar melapor penggunaan atau eksport elektrik setiap 15 minit, dan data meter yang terperinci menunjukkan bila
rumah kosong, bila penghuni tidur dan makan. Arus ialah rollup aplikasi untuk data itu di testnet QoreChain: setiap
bacaan ditandatangani meter dengan ML-DSA-87 dan disegel dengan ML-KEM-1024 kepada isi rumah itu dan watchtower;
kepala batch sejam ditandatangani sequencer dengan ML-DSA-87 dan disahkan di rantai dengan prakompil `pqcVerify`;
watchtower bebas memeriksa setiap batch dan membuktikan sebarang penipuan di rantai; selepas tempoh cabaran, kontrak
mengeluarkan resit penyelesaian dan isi rumah mengeluarkan Wh yang terbukti dengan laluan Merkle.

Cuba tanpa dompet di <https://arus.sasateguh.com>: tekan **Jalankan jam seterusnya**, atau suruh sequencer menipu dan
lihat watchtower menangkapnya. Laman ini dalam Bahasa Melayu dan Inggeris.
