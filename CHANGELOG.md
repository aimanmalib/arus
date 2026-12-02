# Changelog

## 0.6.2, 2 December 2026 (UTC)

- `scripts/hostile-backup.sh`: a host cron starts the hourly hostile-call workflow when GitHub's schedule has not run it
  for 65 minutes (GitHub's first scheduled slot never ran), so the hourly claim holds until 16 December.

## 0.6.1, 2 December 2026 (UTC)

- The hostile-call script reads the contract's state at the same block it calls, so a batch the live page submits during
  a run cannot change the expected reason (a false CI failure, not a false pass).

## 0.6.0, 2 December 2026 (UTC)

- 898 hostile calls against the live contract v3 at block 11162428, 0 accepted: forged and one-byte-altered ML-DSA-87
  signatures, replays (earlier batches, headers signed for v2, withdrawals), signatures of classical size, callers and
  meters without a post-quantum key, headers over the limits, wrong recipients and amounts, false fraud proofs, forged
  receipts; 25 classes, each an eth_call simulation refused with the expected reason (`scripts/adversarial.ts`,
  `evidence/adversarial-2026-12-02.json`). A random 60 run every hour in CI until 16 December; the page and the README
  say so.

## 0.5.0, 2 December 2026 (UTC)

- Contract v3 (`0x9bf6bc44571a701032e4e1e487510fc63b618a18`, live since 16:55 UTC) fixes the five findings of the
  independent review of v2: payouts credited and claimed, a leaf revealed at most once with the answered bond to the
  sequencer, every slot of the hour must carry a reading, meter keys pinned at enrolment, half of each slash to the
  withdrawal pool. v1 and v2 stay on chain as history.
- The watchtower proves a leaf that leaves out a reading, sends the pinned meter key with a signature proof, and claims
  what it is owed; the sequencer claims answered bonds.
- Foundry 34 unit and fuzz tests and 5 invariants (the balance now includes what the contract owes).
- The classical-key drill takes turns with runs and the settlement loop (one gate on the sequencer key) and closes a
  window an earlier action left open before it measures or tries anything; the drill and a run wait out a settlement
  pass instead of answering busy; Vitest 23; an e2e test for the language switch.
- Film v3, 121 s: the classical-key drill, the native rollup with both fraud drills, contract v3.

## 0.4.0, 2 December 2026 (UTC)

- Second native fraud drill: the Arus watchtower built its proof before the lying batch was sent and challenged in the
  next block; the chain upheld it and credited the watchtower (`C8161BAD…`). The first drill was challenged first by
  another account on the network (`84C7A04F…`).
- x/rdk gives a rejected batch's index to the next batch: the page, the watchtower and `pnpm verify` name rejected
  batches by their transactions, read from the chain's events; `pnpm verify` fails when the native layer cannot be read.
- `evidence/native/chain.json`: every native transaction, written by `scripts/native-evidence.ts` from the chain's events.
- EVM windows are opened for exactly the transactions about to be sent (count, gas, value; 300 blocks), so between
  actions none is open; the classical-key drill has a fifth attempt, paying into the settlement contract, and all five
  are refused.
- The sequencer waits for a submitter bond instead of paying for a native batch the chain would refuse; the page shows
  the bond.
- The browser checks each meter signature against the key it reads from the chain's x/pqc registry, over bytes it
  rebuilds from the reading shown.
- The watchtower withholds its attestation and raises an alarm for the two lies contract v2 cannot prove (a header total
  that is not the sum of the leaves, a leaf with fewer readings than the hour).
- Vitest 21.

## 0.3.0, 2 December 2026 (UTC)

- Native rollup `arus-1` on x/rdk (qledger-v1, inbox-based sequencing): every batch settled in the contract is posted to its
  inbox (`MsgPostRollupData`) and carried by x/rdk batches anchored with the sequencer's ML-DSA-87 signature; the watchtower
  re-executes each native batch and challenges a wrong state root (`MsgChallengeBatch`). Built on `@qorechain/rdk`.
- Classical-key drill on the page: the sequencer's secp256k1 key alone is refused by the chain and the contract.
- QoreScan CBOM (`docs/cbom`) with tests and a CI scan; meter signatures checked again in the browser with
  `@qorechain/pqc`, which `pnpm verify` uses too. Auto-runs continue until 16 December.
- An independent review of contract v2 and its findings in the threat model; fixes on the branch `v3-review-fixes`.
- Vitest 20.

## 0.2.0, 2 December 2026 (UTC)

- Contract v2 (`0xb3e997ceb3d1317c4d12dbebb1927166b685607e`): leaf challenges. `challengeLeaf` (with a bond) makes the
  sequencer reveal a leaf's readings and signatures on chain through `answerChallenge`, or `rejectUnanswered` rejects
  the batch. Covers data that is withheld or does not match its leaf. v1 stays on chain as history.
- The watchtower challenges on such data and judges revealed readings; the sequencer answers from its own copy; a third
  lie on the page, "Hide one house's readings".
- Foundry 31 unit and fuzz tests and 5 invariants; Vitest 16, including a check that every transaction hash in the
  README is in `evidence/`.

## 0.1.0, 2 December 2026 (UTC)

- `ArusSettlement.sol`: ML-DSA-87 signed batch headers checked with `pqcKeyStatus` and `pqcVerify`; watchtower
  attestations; fraud proofs for wrong totals and for readings without the meter's signature; settlement receipts;
  withdrawals with a Merkle path; one live batch per hour.
- Foundry unit, fuzz and invariant tests; Vitest with real ML-DSA-87 keys and ML-KEM-1024 sealing; test gate and CI.
- Testnet: eight ML-DSA-87 and four ML-KEM-1024 keys registered, the contract deployed, an honest batch settled, two
  lying batches rejected on chain (`evidence/`).
- Sequencer, simulated meters and the watchtower as separate processes; `pnpm verify` checks every batch from public
  data with no key.
- Demo at arus.sasateguh.com, in English and Bahasa Melayu.
