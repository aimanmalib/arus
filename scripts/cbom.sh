#!/usr/bin/env bash
# CBOM (CycloneDX 1.6) of the Arus deployment with QoreScan: the settlement contract's Solidity, the site's TLS and the
# live PQC key state of every Arus account on the testnet. Read only, no key. Writes docs/cbom/cbom.json, or the file
# given as the first argument. Pattern from aimanmalib/mentari scripts/cbom.sh (Apache-2.0). See docs/cbom/README.md.
set -euo pipefail
cd "$(dirname "$0")/.."
out=${1:-docs/cbom/cbom.json}
mapfile -t addrs < <(node -e '
  const p = require("./config/accounts.public.json");
  for (const x of [p.sequencer, p.watchtower, ...p.households, ...p.households.map((h) => h.meter)]) console.log(x.qor);')
args=()
for a in "${addrs[@]}"; do args+=(--address "$a"); done
pnpm exec qorescan scan --name arus --network testnet "${args[@]}" --tls "arus.sasateguh.com:443" \
  --solidity contracts/src --out "$out"
echo "cbom: ${#addrs[@]} accounts, arus.sasateguh.com:443, contracts/src -> $out"
