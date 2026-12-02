# Arus threat model

Arus settles smart-meter data for three simulated households on the QoreChain testnet. This file lists what it
protects, from whom, how, and where it stops. Every mechanism named here is in `contracts/src/ArusSettlement.sol`,
`src/core/` or `src/node/`, and the on-chain runs are in `evidence/`.

## What is worth protecting

| Asset | Why it matters |
|---|---|
| 15-minute readings | They show when a home is empty, when people sleep and cook (Molina-Markham et al., BuildSys 2010). Kept for years, so "harvest now, decrypt later" applies. |
| Hourly totals per household | They decide the credit a household withdraws. |
| QOR in the contract | The sequencer's bond (pays fraud provers) and the withdrawal pool (pays households). |
| Keys | Meter ML-DSA-87 keys, the sequencer's and watchtower's ML-DSA-87 keys, household and watchtower ML-KEM-1024 keys. |

## Who is trusted for what

| Party | Trusted for | Not trusted for |
|---|---|---|
| Meter | Measuring and signing honestly (sealed hardware in real life) | Nothing else |
| Sequencer | Liveness, and seeing plaintext readings while it batches them | Integrity: every lie it can tell about a leaf is provable |
| Watchtower | Being online and checking within the window; it reads every envelope | Integrity: the contract re-checks every proof it sends |
| Household | Its own data | Nothing about other households (it cannot open their envelopes) |
| Chain | Running the contract, the precompiles and the key registries correctly | |

One honest checker per leaf is enough: the watchtower checks every leaf, and each household can open its own envelope
and send the same fraud proof about its own leaf.

## Threats and what stops them

### Q-Day: classical keys are broken

An attacker recovers secp256k1 private keys from public keys.

- **Batches.** `submitBatch` accepts a header only with an ML-DSA-87 signature that the `pqcVerify` precompile checks
  against the key the sequencer registered (`pqcKeyStatus`: registered, ML-DSA-87, proof of possession). A secp256k1
  signature, or any key other than the registered one, is refused (`BadSignature`, `NotQuantumReady`).
- **Attestations.** Same check against the watchtower's registered key.
- **Fraud proofs.** The contract re-runs the meter's ML-DSA-87 verification itself (`proveBadSignature`), so a forged
  reading cannot be passed off as signed, and an honest reading cannot be made to look forged.
- **Sending EVM transactions at all.** On QoreChain an EVM transaction is admitted only from an account with a
  registered ML-DSA-87 key and a live authorisation window, opened by a hybrid-signed (secp256k1 + ML-DSA-87) message.
  The sequencer's and watchtower's windows are scoped to the settlement contract. A stolen secp256k1 key alone moves
  nothing.
- **Sealed data.** Readings are sealed with ML-KEM-1024 (QoreSeal, ML-KEM-only mode) to keys read from the chain's KEM
  registry. Recorded ciphertext stays closed to a quantum attacker.

### A lying sequencer

| Lie | What catches it |
|---|---|
| Adds Wh to a household's leaf | `proveBadTotal`: the revealed readings do not add up to the leaf (batch 1 on diana) |
| Changes a reading and keeps the meter's old signature | `proveBadSignature`: `pqcVerify` fails on chain for that reading (batch 2 on diana) |
| Puts another meter's readings under a household | `proveBadTotal`: the leaf's meter is not the household's enrolled meter |
| Repeats a slot, or uses a slot outside the hour | `proveBadTotal` |
| Settles the same hour twice | `periodHolder`: one live batch per period |
| Rewrites or reorders history | Batches are numbered and each header carries the previous header's hash |
| Replays a header or a reading on another chain or contract | Every signed message starts with a domain tag, the chain id and the contract address |

A proven lie rejects the batch, frees its hour for an honest batch, and pays the prover from the sequencer's bond.

### Data that is withheld or does not match

If the published data is missing, does not hash to the header's data hash, an envelope cannot be opened, or the readings
inside it do not match the leaf, the watchtower cannot build a fraud proof yet. It challenges the leaf instead
(`challengeLeaf`, with a 0.05 QOR bond):

- The sequencer must reveal that leaf's readings and full meter signatures on chain (`answerChallenge`) within the
  response time (60 seconds in the demo). The contract checks them against the leaf and the root, pays the bond to the
  answerer, and reopens the window so anyone can prove fraud with what was revealed. The watchtower then judges the
  revealed readings like any others (batch 1 on v2: an envelope sealed to nobody, honest readings revealed, settled).
- Without an answer, anyone may call `rejectUnanswered`: the batch is rejected, its hour is freed, and the challenger
  gets the bond back plus the reward from the sequencer's bond (batch 5 on v2).
- While a challenge is open the batch cannot finalize.

The bond makes challenges cost something: a challenge on an honest leaf pays the sequencer for publishing. A challenger
can still delay finalization by one response time plus one window per challenge, one challenge at a time.

### A lying or lazy watchtower

A false fraud proof cannot succeed: the contract checks the Merkle path, the readings hash and the signature itself
(`NoFraud`). A watchtower that sleeps lets a lie finalize, which is why households can prove fraud about their own leaf
too, and why a real deployment would run more than one watchtower.

### Replay and double spending of withdrawals

`withdraw` pays once per leaf and once per household per hour (`withdrawn`, `claimed`). The leaf binds the batch index,
so a leaf from one batch does not prove anything in another. Anyone may send a withdrawal, and the money always goes to
the household committed in the leaf.

## What stays visible

- Public: the envelopes (ciphertext), their hashes, the leaf hashes, the household addresses, how many households and
  readings each batch has, and the sum of all households' Wh in the header.
- On chain after a withdrawal: that household's total for that hour (the leaf is calldata).
- In a fraud proof or an answered challenge: the disputed household's readings for that hour (needed for the contract
  to judge).
- To the sequencer and the watchtower: every reading in the clear.

A longer period (a day or a billing month instead of an hour) makes the public totals coarser; it is a constructor
argument (`periodSeconds`).

## Limits

- A leaf can only be challenged one at a time per batch, and each answered challenge reopens the window: a determined
  challenger can delay a batch, at the cost of a bond each time.
- Garbage inside an envelope whose leaf still commits honest readings is settled by revealing those readings, so the
  household's readings for that hour become public.
- Meters are simulated. A meter whose key is extracted can sign false readings that no one can tell from real ones.
- Rotating a meter's key while one of its batches is in the challenge window makes its honest readings fail against the
  new key. Rotate between batches.
- The challenge window is 120 seconds so the demo moves; a real rollup waits days.
- The bond is 1 QOR and each proven lie takes 0.2 QOR; several lies outstanding at once can exhaust it.
- No forced inclusion: a sequencer can leave a household out. The household sees no leaf for itself, but cannot force one.
- The published data is served by the demo host. It is content-addressed and the watchtower fetches it from the public URL,
  but it is one server.
- The contract has unit, fuzz and invariant tests and no external audit. It has no owner, pause or upgrade.
- x/rdk, QoreChain's native rollup module, needs a 10,000 QOR stake on diana; Arus settles in a contract instead. Its
  header mirrors `MsgSubmitBatch` (state root, link to the previous batch, data hash, counts).

## Found by an independent review (2 December 2026, contract v2)

A separate review session read `ArusSettlement.sol` with fresh eyes and confirmed each finding below with a throwaway
Foundry test. They are open in the deployed v2 contract. The fixes are designed and written for the contract on the
branch `v3-review-fixes` (tests not yet updated, not deployed: the live contract path was frozen while the native mirror
was built).

| Finding | Severity | Fix |
|---|---|---|
| A challenger that is a contract without a way to receive QOR makes every later payout to it fail, which blocks `proveBad*` and `rejectUnanswered` on that batch for good. | high | Pull payments: credit amounts, let recipients `claim`. |
| Anyone can challenge a leaf and answer it themselves in one transaction, getting the bond back, so finalization can be pushed back again and again for the cost of gas. | high (liveness) | Reveal a leaf at most once; the bond goes to the sequencer. |
| A leaf that leaves out some of a household's signed readings passes every proof (the totals are consistent, just low). | medium | Require a reading for every slot of the period (meters sign 0 Wh too). |
| The whole slash goes to whoever proves first, so a lying sequencer can prove its own lie from another address and get the slash back. | medium | Send half of each slash to the withdrawal pool. |
| Proofs check a meter's current key, so rotating it makes its earlier honest readings look forged. | low | Pin the meter's key hash at enrolment and check against it. |
