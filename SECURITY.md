# Security policy

Arus runs on the QoreChain Diana testnet only. Test QOR has no value, but we still want to hear about anything that
breaks what the contract, the watchtower or the demo promises.

## Reporting

Please do not open a public issue. E-mail hello@sasateguh.com with "Arus security" in the subject; it reaches only
the maintainers. Say what you found, how to reproduce it, and what it lets an attacker do. We aim to answer within 7 days.

## In scope

- `contracts/src/ArusSettlement.sol`: settling a batch without the sequencer's ML-DSA-87 signature, proving fraud
  against an honest batch, keeping a lying batch from being proven, withdrawing twice or more than a leaf, finalizing
  a batch early or with a challenge open, or keeping a challenge bond.
- The sealing and the watchtower's check in `src/core/`: reading a household's readings without its key, or a lie the
  check misses.
- The demo server (`src/node/`): reading files outside `web/` or the published data, sending transactions other than
  the run buttons, or leaking a key.
- Anything in the repository or its history that looks like a secret.

## Out of scope

- The QoreChain chain, its precompiles, its key registries and the QoreX wallet. Report those to QoreChain.
- The limits already listed in `docs/threat-model.md`.
