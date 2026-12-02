# AI usage

We built Arus with AI coding agents. This file says how: the workflow, what the agents generated, and what we did
ourselves.

## Workflow

Aiman works with Claude models through Claude Code. Arus was built in one day, 2 December 2026 (UTC), by one builder
session with two review sessions beside it, inside a pipeline he set up for hackathons.

1. **Coordinator.** A coordinator session read the fest rules, the prize page and the project gallery, and wrote a
   brief for this entry in the Protocol Builders category. It named the idea (a rollup for smart-meter data), its
   parts (sequencer, settlement contract, withdrawal, watchtower, ML-KEM data, threat model), a schedule with
   checkpoints, a testnet budget, and the rules: testnet only, no keys in the repository or logs, every public number
   from a test or a transaction.
2. **Builder.** One Claude Code session (Claude Opus 5.5) ran as a self-paced loop. In each pass it checked the time
   against the checkpoints, built the next part, ran the tests, committed and pushed, and wrote progress to a report
   for the coordinator. It found QoreChain's native rollup module in the SDK, read its parameters on diana (a
   10,000 QOR stake), and first kept the contract design from the brief, with a header that mirrors `MsgSubmitBatch`.
   When the fest funded the stake that afternoon, it added the native rollup `arus-1` beside the contract and ran two
   fraud drills on it.
   Later the same day it found that its own threat model listed withheld data as unpunished, and the pipeline's rule is
   to fix a known weakness while time remains: it added leaf challenges, deployed version 2 of the contract, and kept
   version 1 on chain as history.
3. **Reviews.** Two separate review sessions read the work with fresh eyes: one reviewed contract v2, and one judged
   the whole entry as a judge would, against the live page and the chain. The builder fixed what they found: contract
   v3 carries the first review's five fixes, and the second led to the sized EVM windows, the browser's check against
   the chain's keys, plainer claims in the text, and evidence read from the chain instead of written by hand. What is
   still open is in the README's limits.
4. **Checks outside the model.** Foundry unit, fuzz and invariant tests; Vitest with real ML-DSA-87 keys and real
   ML-KEM-1024 sealing; full cycles on the testnet, including lying batches of each kind that the contract rejected;
   `pnpm verify`, which re-checks every batch from public data; Playwright in Chromium and WebKit (iPhone 13);
   gitleaks; a style linter for public text; CI on GitHub.

## What the agents generated

- `contracts/`: ArusSettlement, the tests and the invariant handler. The precompile decoding and the test stand-in
  were adapted from our earlier entry Ikrar.
- `src/`: the message encoders, the Merkle tree, the simulated meters, the sequencer, the watchtower's check, the
  server, and the page in English and Malay.
- `scripts/`: accounts, key registration, deployment, the cycle runner and the verifier.
- `deploy/`, the README, this file and the threat model.

## What we did

- Aiman chose to enter Protocol Builders as a team of two with Hana, a fellow student, and set the direction for his
  pipeline on 2 December: enter every track the team is eligible for and make each entry as strong as it can be,
  without mistakes.
- Aiman registered for the fest with his GitHub, X and QoreX accounts, and holds the accounts the pipeline runs on.
- The standing rules the agents work under are his: testnet only, no keys in repositories or logs, no posts or messages
  in our names, bilingual pages, values in config rather than code, and text that passes his style linter.

## Where AI output was checked against something outside the model

- Every transaction hash in the README comes from a script run recorded in `evidence/` or from the live page's journal,
  and `pnpm verify` re-derives every receipt from the chain and the published data.
- The contract verifies every ML-DSA-87 signature itself with `pqcVerify`; the watchtower and the verifier check the
  same signatures again off chain with `@qorechain/pqc`, and the page checks them in the browser against the keys it
  reads from the chain.
- The paper on meter data was confirmed by its DOI record (title, authors, venue, year) before it was cited.
