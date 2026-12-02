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
| Sequencer | Liveness, and seeing plaintext readings while it batches them | Integrity: the lies listed below are provable on chain; a wrong header total, which pays nothing, stops the watchtower's attestation |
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
- **Fraud proofs.** The contract re-runs the meter's ML-DSA-87 verification itself (`proveBadSignature`) against the key
  it pinned when the meter was enrolled (v3), so a forged reading cannot be passed off as signed, and an honest reading
  cannot be made to look forged, even after the meter's key rotates.
- **Sending EVM transactions at all.** On QoreChain an EVM transaction is admitted only from an account with a
  registered ML-DSA-87 key and a live authorisation window, opened by a hybrid-signed (secp256k1 + ML-DSA-87) message.
  An EVM transaction itself carries only a secp256k1 signature, so the sequencer and the watchtower open a window only
  for the transactions they are about to send: that many, to the settlement contract only, with a budget for their gas
  and value, for 300 blocks (`ensureWindow`). Between actions no window is open and a stolen secp256k1 key alone sends
  nothing: the page's drill shows five attempts refused (`evidence/classical-drill-*.json`). While a window is open, a
  thief could race the sequencer for its unused slots, into the settlement contract only and within that budget
  (paying into the pool or the bond, or calling a function anyone may call); submitting, attesting and proving still
  need ML-DSA-87.
- **Sealed data.** Readings are sealed with ML-KEM-1024 (QoreSeal, ML-KEM-only mode) to keys read from the chain's KEM
  registry. Recorded ciphertext stays closed to a quantum attacker.

### A lying sequencer

| Lie | What catches it |
|---|---|
| Adds Wh to a household's leaf | `proveBadTotal`: the revealed readings do not add up to the leaf (batch 3 on v2) |
| Changes a reading and keeps the meter's old signature | `proveBadSignature`: `pqcVerify` fails on chain for that reading (batch 4 on v2) |
| Puts another meter's readings under a household | `proveBadTotal`: the leaf's meter is not the household's enrolled meter |
| Repeats a slot, or uses a slot outside the hour | `proveBadTotal` |
| Leaves out some of the hour's readings (totals consistent, just low) | `proveBadTotal` (v3): meters sign every 15-minute slot, 0 Wh included, so a leaf needs all four |
| Settles the same hour twice | `periodHolder`: one live batch per period |
| Rewrites or reorders history | Batches are numbered and each header carries the previous header's hash |
| Replays a header or a reading on another chain or contract | Every signed message starts with a domain tag, the chain id and the contract address |

A proven lie rejects the batch and frees its hour for an honest batch. The slash from the sequencer's bond goes half
to the prover and half to the withdrawal pool (v3), so a sequencer that proves its own lie from another address still
loses half. Payouts are credited and claimed (v3), so a prover or challenger that cannot take QOR cannot block a
rejection.

The contract does not judge the header's total Wh: it is informational and nothing is paid from it. When the leaves do
not add up to it, the watchtower withholds its attestation and raises an alarm (`src/core/check.ts`).

### Data that is withheld or does not match

If the published data is missing, does not hash to the header's data hash, an envelope cannot be opened, or the readings
inside it do not match the leaf, the watchtower cannot build a fraud proof yet. It challenges the leaf instead
(`challengeLeaf`, with a 0.05 QOR bond):

- The sequencer must reveal that leaf's readings and full meter signatures on chain (`answerChallenge`) within the
  response time (60 seconds in the demo). The contract checks them against the leaf and the root, credits the bond to
  the sequencer (v3: whoever sends the answer, the sequencer paid for publishing), marks the leaf as revealed, and
  reopens the window so anyone can prove fraud with what was revealed. The watchtower then judges the
  revealed readings like any others (batch 1 on v2: an envelope sealed to nobody, honest readings revealed, settled).
- Without an answer, anyone may call `rejectUnanswered`: the batch is rejected, its hour is freed, and the challenger
  gets the bond back plus half the slash from the sequencer's bond, credited and claimed (batch 3 on v3; batch 5 on v2).
- While a challenge is open the batch cannot finalize.

The bond makes challenges cost something: a challenge on an honest leaf pays the sequencer for publishing. A revealed
leaf cannot be challenged again (v3), so the delay a challenger can cause is bounded: at most one response time plus
one window per leaf.

### A lying or lazy watchtower

A false fraud proof cannot succeed: the contract checks the Merkle path, the readings hash and the signature itself
(`NoFraud`). A watchtower that sleeps lets a lie finalize, which is why households can prove fraud about their own leaf
too, and why a real deployment would run more than one watchtower.

### Replay and double spending of withdrawals

`withdraw` pays once per leaf and once per household per hour (`withdrawn`, `claimed`). The leaf binds the batch index,
so a leaf from one batch does not prove anything in another. Anyone may send a withdrawal, and the money always goes to
the household committed in the leaf.

## Checked against the live contract

`scripts/adversarial.ts` turns the threats above into hostile calls against the deployed contract: 898 at block
11162428 in 25 classes (`evidence/adversarial-2026-12-02.json`), every one refused with the expected reason. They are
`eth_call` simulations, so they show what the contract's own checks refuse; what the chain refuses before a contract runs
(a classical-only transaction, a transaction outside a window) is the classical-key drill's part. A random 60 run every
hour in CI until 16 December 2026 (UTC).

## What stays visible

- Public: the envelopes (ciphertext), their hashes, the leaf hashes, the household addresses, how many households and
  readings each batch has, and the sum of all households' Wh in the header.
- On chain after a withdrawal: that household's total for that hour (the leaf is calldata).
- In a fraud proof or an answered challenge: the disputed household's readings for that hour (needed for the contract
  to judge). On v2, House 2's readings for one hour are public this way (the answer to the challenge on batch 1).
- To the sequencer and the watchtower: every reading in the clear (envelopes are sealed to the household and the
  watchtower).
- In the demo, the server also holds the three households' ML-KEM keys, so the page can show what one household sees.
  A real household keeps its own key.

A longer period (a day or a billing month instead of an hour) makes the public totals coarser; it is a constructor
argument (`periodSeconds`).

## Limits

- A leaf can only be challenged one at a time per batch, and each answered challenge reopens the window: a challenger
  can delay a batch by up to one response time plus one window per leaf, at the cost of a bond each time.
- Garbage inside an envelope whose leaf still commits honest readings is settled by revealing those readings, so the
  household's readings for that hour become public.
- Meters are simulated. A meter whose key is extracted can sign false readings that no one can tell from real ones.
- A meter's key is pinned at enrolment (v3). A meter that rotates its key needs a new enrolment, which this demo
  does not build.
- The challenge window is 120 seconds so the demo moves; a real rollup waits days.
- The bond is 1 QOR and each proven lie takes 0.2 QOR; several lies outstanding at once can exhaust it.
- No forced inclusion: a sequencer can leave a household out. The household sees no leaf for itself, but cannot force one.
- The published data is served by the demo host. It is content-addressed and the watchtower fetches it from the public URL,
  but it is one server.
- The contract has unit, fuzz and invariant tests and no external audit. It has no owner, pause or upgrade.
- The settlement contract holds the household ledger; the native rollup (below) carries commitments to it.

## The native rollup `arus-1` (x/rdk)

The sequencer posts each settled batch's commitment (receipt id, header hash, roots) to the inbox of `arus-1` and
submits x/rdk batches that consume them, anchored with its ML-DSA-87 signature in x/multilayer.

| Threat | What happens |
|---|---|
| The sequencer publishes a native state root its inbox does not produce | Any account may file `MsgChallengeBatch`; the chain re-executes the inbox, rejects the batch, slashes the 1,000 QOR submitter bond (half to the challenger, half burned) and rolls the inbox back. Two drills: one challenged by another account on the network in the next block, one by the Arus watchtower in the next block (`evidence/native/`). |
| A batch skips or reorders inbox posts | The inbox accumulator and the range data hash bind the batch to the exact posts it consumes. |
| A forged anchor | The anchor signature is checked against the rollup creator's registered ML-DSA-87 key; `verifySettlementReceipt` checks it again, with the chain binding. |
| The sequencer loses its bond | No native batch can be submitted until it bonds again; posts wait in the inbox. The page shows the bond. |

Limits of this layer: its fraud proof covers the qledger state, which stays empty because the commitments are not
ledger transactions; it catches a batch that lies about its inbox, not one that lies about meter data (the contract
layer does that). A rejected batch's index is given to the next batch, so rejected batches are named by their
transactions (`fraudHistory` in `src/node/native.ts`). Each drill burns 500 QOR of testnet funds.

## Found by an independent review (2 December 2026, contract v2), fixed in contract v3

A separate review session read `ArusSettlement.sol` with fresh eyes and confirmed each finding below with a throwaway
Foundry test. Contract v3 (`0x9bf6bc44571a701032e4e1e487510fc63b618a18`, live since 16:55 UTC) fixes all five, each
with a test in `contracts/test/`; v2 stays on chain as history.

| Finding | Severity | Fix in v3 |
|---|---|---|
| A challenger that is a contract without a way to receive QOR makes every later payout to it fail, which blocks `proveBad*` and `rejectUnanswered` on that batch for good. | high | Pull payments: credit amounts, let recipients `claim`. |
| Anyone can challenge a leaf and answer it themselves in one transaction, getting the bond back, so finalization can be pushed back again and again for the cost of gas. | high (liveness) | Reveal a leaf at most once; the bond goes to the sequencer. |
| A leaf that leaves out some of a household's signed readings passes every proof (the totals are consistent, just low). | medium | Require a reading for every slot of the period (meters sign 0 Wh too). |
| The whole slash goes to whoever proves first, so a lying sequencer can prove its own lie from another address and get the slash back. | medium | Send half of each slash to the withdrawal pool. |
| Proofs check a meter's current key, so rotating it makes its earlier honest readings look forged. | low | Pin the meter's key hash at enrolment and check against it. |
