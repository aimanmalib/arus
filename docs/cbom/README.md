# Cryptographic inventory (CBOM)

[`cbom.json`](cbom.json) is a CycloneDX 1.6 CBOM written by [QoreScan](https://github.com/qorechain/qorescan) 0.1.0 on
2 December 2026 (UTC) with `pnpm cbom` ([`scripts/cbom.sh`](../../scripts/cbom.sh)). It reads only public data and needs no
key. It covers `contracts/src`, the TLS endpoint `arus.sasateguh.com:443`, and the testnet key state of the 8 accounts
Arus signs with (sequencer, watchtower, 3 households, 3 meters).

| Where | What QoreScan found |
| --- | --- |
| Contract (`ArusSettlement.sol`) | ML-DSA-87 through the `pqcVerify` (`0x0A01`) and `pqcKeyStatus` (`0x0A02`) precompiles; Keccak-256 for hashes. No classical signature algorithm in the contract's own code. |
| Accounts on the testnet | All 8 hold a registered ML-DSA-87 key beside their secp256k1 key; the 3 households and the watchtower also publish an ML-KEM-1024 key in the KEM registry. |
| Chain (`qorechain-diana`) | secp256k1 on the EVM lane and Ed25519 for the validators' consensus keys. These belong to the chain, not to Arus. |
| Site TLS | TLS 1.3 with the hybrid key exchange X25519MLKEM768 and AES-128-GCM. The certificate chain is ECDSA and RSA, which QoreScan marks quantum-vulnerable: it comes from the certificate authority, and nothing on chain depends on it. |

QoreScan says its output is an inventory aid, not a certification or an audit. CI runs the scan again on every push as a
step that cannot fail the build.
