# Contributing

Thanks for helping. Issues and pull requests are welcome.

## Before you open a pull request

```sh
corepack enable && pnpm install
bash scripts/gerbang-ujian.sh   # forge build, fmt, unit/fuzz/invariant tests, typecheck, vitest, secret scan
```

- A change to `contracts/src/ArusSettlement.sol` needs a Foundry test that fails without it. Money rules belong in the
  invariants in `contracts/test/ArusInvariant.t.sol`.
- A change to what is signed or hashed must change `src/core/messages.ts` and the contract together.
- Values that may change (households, replay day, demo limits, contract parameters) go in `config/arus.json`, not in code.
- Text on the page goes in `web/i18n/en.json` and `web/i18n/ms.json`, with the same keys in both.
- Never commit `state/`, a mnemonic or a key. The test gate runs gitleaks over the history and the working tree.
