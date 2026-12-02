#!/usr/bin/env bash
# Test gate: typecheck, unit tests, contracts (build, format, unit + fuzz + invariant), secret scan.
# Runs the same on a developer machine and in CI. Missing tools are installed at pinned versions, each download
# checked against its published sha256. Copied from aimanmalib/ikrar scripts/gerbang-ujian.sh (Apache-2.0), itself adapted
# from aimanmalib/sisir.
set -euo pipefail
while IFS= read -r v; do unset "$v"; done < <(env | grep -o '^GIT_[A-Z_]*' || true)
cd "$(dirname "$0")/.."
root=$PWD

FOUNDRY_VERSION=v1.8.7
FOUNDRY_SHA256=ba470eb718e779e4b0e3f1520b5284231b1bf98e9a39de07fb8f77ed70525bcf
GITLEAKS_VERSION=8.30.1
GITLEAKS_SHA256=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
tools="$root/.tools"
step() { printf '\n== %s\n' "$1"; }
fail() { echo "gate: $*" >&2; exit 1; }
fetch() { curl -fsSL --retry 3 -o "$3" "$1"; echo "$2  $3" | sha256sum -c --quiet - || fail "checksum mismatch for $1"; }
started=$(date +%s)

export PATH="$tools/bin:$HOME/.foundry/bin:$PATH"
if ! command -v gitleaks >/dev/null; then
  step "install gitleaks $GITLEAKS_VERSION"; mkdir -p "$tools/bin"
  fetch "https://github.com/gitleaks/gitleaks/releases/download/v$GITLEAKS_VERSION/gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz" "$GITLEAKS_SHA256" "$tmp/g.tgz"
  tar -xzf "$tmp/g.tgz" -C "$tools/bin" gitleaks
fi
if ! forge --version 2>/dev/null | grep -q "Version: ${FOUNDRY_VERSION#v}"; then
  step "install foundry $FOUNDRY_VERSION"; mkdir -p "$tools/bin"
  fetch "https://github.com/foundry-rs/foundry/releases/download/$FOUNDRY_VERSION/foundry_${FOUNDRY_VERSION}_linux_amd64.tar.gz" "$FOUNDRY_SHA256" "$tmp/f.tgz"
  tar -xzf "$tmp/f.tgz" -C "$tools/bin" forge cast anvil
fi
[ -f contracts/lib/forge-std/src/Test.sol ] || { step "fetch submodules"; git submodule update --init --depth 1; }

step "forge build"; (cd contracts && forge build --deny-warnings) >"$tmp/b.log" 2>&1 || { tail -n 30 "$tmp/b.log"; fail "forge build failed"; }
step "forge fmt"; (cd contracts && forge fmt --check) || fail "run 'forge fmt' in contracts/"
step "forge test (unit, fuzz, invariant)"
(cd contracts && forge test) >"$tmp/t.log" 2>&1 || { tail -n 40 "$tmp/t.log"; fail "forge test failed"; }
grep -E "Suite result|tests passed" "$tmp/t.log"
grep -q "0 failed, 0 skipped" "$tmp/t.log" || fail "forge skipped or failed tests"

step "typecheck"; pnpm -s typecheck
step "vitest"; pnpm -s test

step "secret scan"
gitleaks git --redact --no-banner --log-level warn . || fail "gitleaks found a secret in the history"
mkdir -p "$tmp/scan"
git ls-files -z --cached --others --exclude-standard \
  | while IFS= read -r -d '' f; do [ -f "$f" ] && [ ! -L "$f" ] && printf '%s\0' "$f"; done \
  | xargs -0 -r cp --parents -t "$tmp/scan"
gitleaks dir --redact --no-banner --log-level warn "$tmp/scan" || fail "gitleaks found a secret in the working tree"
echo; echo "gate: OK in $(( $(date +%s) - started ))s"
