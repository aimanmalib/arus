#!/usr/bin/env bash
# Hourly host check of the live Arus demo through the judging period (cron; silent after 17 December 2026 UTC):
# the sequencer and watchtower balances above a margin over the page's floors, the x/rdk submitter bond, and a batch
# settled recently. A problem is sent once a day per kind with ~/bin/notify.sh (warn); nothing else happens here.
# Values: config/arus.json demo (floors) and the margins below. Reads public endpoints only; holds no key.
set -u
cd "$(dirname "$0")/.." || exit 0
[ "$(date -u +%Y%m%d)" -gt 20261217 ] && exit 0
REST=https://api-testnet.qore.host
PAGE=https://arus.sasateguh.com
SEQ=qor1k3cujl6j5fgtsn8hefrxyutk08e6x95q0q4t7x
TOWER=qor1d44vx252d7xavekyk2zlg9yqd6ua5gc3v5x73p
SEQ_WARN=${SEQ_WARN:-15}    # QOR; the page pauses runs at demo.minSequencerQor (3)
TOWER_WARN=${TOWER_WARN:-3} # QOR; the page pauses runs at demo.minWatchtowerQor (0.5)
STALE_H=${STALE_H:-4}       # hours without a new batch (auto-runs every 45 to 90 minutes)
SENT=${XDG_STATE_HOME:-$HOME/.local/state}/arus-watch
mkdir -p "$SENT"

qor() { /usr/bin/curl -s -m 20 "$REST/cosmos/bank/v1beta1/balances/$1/by_denom?denom=uqor" | /usr/bin/python3 -c 'import json,sys; print(int(json.load(sys.stdin)["balance"]["amount"]) / 1e6)' 2>/dev/null; }
say() { # kind, message: once a day per kind
  local f="$SENT/$1-$(date -u +%Y%m%d)"
  [ -e "$f" ] && return 0
  touch "$f"
  "$HOME/bin/notify.sh" "Arus demo: $2" warn >/dev/null 2>&1 || true
}
below() { /usr/bin/python3 -c "import sys; sys.exit(0 if float('${1:-0}' or 0) < float('$2') else 1)"; }

s=$(qor $SEQ); t=$(qor $TOWER)
[ -n "$s" ] && below "$s" "$SEQ_WARN" && say seq "sequencer $SEQ holds $s QOR (warn below $SEQ_WARN; runs pause at 3). Top it up before the judges run out of hours to watch."
[ -n "$t" ] && below "$t" "$TOWER_WARN" && say tower "watchtower $TOWER holds $t QOR (warn below $TOWER_WARN; runs pause at 0.5)."
bond=$(/usr/bin/curl -s -m 20 "$REST/qorechain/rdk/v1/submitter_bond/arus-1/$SEQ" | /usr/bin/python3 -c 'import json,sys; d=json.load(sys.stdin); print(int(d.get("amount") or "0") / 1e6)' 2>/dev/null)
[ -n "$bond" ] && below "$bond" 1000 && say bond "x/rdk submitter bond for arus-1 is $bond QOR (< 1,000): native batches wait until the sequencer bonds again (scripts/rdk-create.ts)."
last=$(/usr/bin/curl -s -m 30 "$PAGE/api/state" | /usr/bin/python3 -c 'import json,sys; b=json.load(sys.stdin)["batches"]; print(max((x.get("submittedAtUnix") or x.get("submittedAt") or 0) for x in b) if b else 0)' 2>/dev/null)
if [ -z "$last" ]; then
  say page "$PAGE/api/state did not answer."
elif [ "${last%.*}" -gt 0 ] && [ $(( $(date +%s) - ${last%.*} )) -gt $(( STALE_H * 3600 )) ]; then
  say stale "no new batch for more than $STALE_H hours (last at $(date -u -d @"${last%.*}" +%H:%M) UTC): check the arus container and the balances."
fi
exit 0
