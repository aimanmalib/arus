#!/usr/bin/env bash
# Hourly backstop for the hostile-call workflow (.github/workflows/adversarial.yml) until 16 December 2026 (UTC).
# GitHub's own schedule can be late or dropped under load (its docs say so, and the first :23 slot on 2 December never
# ran), so this host cron starts the same workflow by hand when no run of it has started in the last 65 minutes.
# The run is an ordinary GitHub Actions run on main: it shows on the Actions page and in the README badge.
set -u
[ "$(date -u +%Y%m%d)" -gt 20261216 ] && exit 0
REPO=aimanmalib/arus
last=$(/usr/bin/gh run list -R "$REPO" --workflow adversarial.yml --limit 1 --json createdAt -q '.[0].createdAt' 2>/dev/null)
if [ -n "$last" ]; then
  age=$(( $(date -u +%s) - $(date -u -d "$last" +%s) ))
  [ "$age" -lt 3900 ] && exit 0
fi
/usr/bin/gh workflow run adversarial.yml -R "$REPO" --ref main >/dev/null 2>&1 || exit 0
echo "$(date -u +%FT%TZ) dispatched (last run: ${last:-none})"
