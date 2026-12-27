#!/usr/bin/env bash
# check-private-slug-leak.sh — durable CI gate: NO private repo slug in any SERVED public artifact.
#
# Backlog #267 (T-public-artifact-private-slug-ci-gate). The systemic answer to the private-name
# leak class that kept recurring one surface removed: render-filter → served repositories.json
# (#94) → estate-test-scope.json + its missing[] + the Actions log (#95). Each patch was correct
# but reactive; this gate fails the PR before a new SERVED artifact can leak a private slug.
#
# SCOPE: every file under `public/` (Next serves these at URLs; crawlers fetch and index them — this
#   is where #94/#95 actually leaked). "privates Repo", product display names and public slugs are
#   fine; a raw PRIVATE owner/name slug is the defect.
#
# HOW IT KNOWS WHAT IS PRIVATE (no network, no list of names, fail-closed):
#   every owner/name slug of the six company orgs found in a served file must be on the LIVE-public
#   list (public/repositories.json, written daily from GitHub). Anything else is treated as private.
#   Until 2026-12-27 the gate compared against the private names in stats-config.json. Those names
#   are gone (planning#4708, Founder 2026-12-22: "Öffentlich lassen, Namen raus"), and the reversed
#   question is the stronger one: it also catches a private repo nobody has listed anywhere.
#   A named_private slug (disclosure-config.json) is caught the same way: it is not live-public.
#
# OUTPUT: file and line only, never the slug. This log is public too.
#
# Usage:
#   scripts/check-private-slug-leak.sh [scan-dir]   # scan-dir default: public
#   npm run check:privacy
set -euo pipefail

cd "$(dirname "$0")/.."

SCAN_DIR="${1:-public}"
REPOS_JSON="public/repositories.json"

[ -f "$REPOS_JSON" ] || { echo "FATAL: missing required source $REPOS_JSON" >&2; exit 2; }
[ -d "$SCAN_DIR" ] || { echo "FATAL: scan dir $SCAN_DIR not found" >&2; exit 2; }

PUBLIC_SLUGS="$(mktemp)"
HITS="$(mktemp)"
trap 'rm -f "$PUBLIC_SLUGS" "$HITS"' EXIT
jq -r '.repos[] | "\(.owner)/\(.name)"' "$REPOS_JSON" | sort -u > "$PUBLIC_SLUGS"
[ -s "$PUBLIC_SLUGS" ] || { echo "FATAL: $REPOS_JSON lists no public repo — nothing to compare against" >&2; exit 2; }

# The org list is the membership rule in scripts/check-repo-list.mjs (ORGS); the unit test holds the
# two together.
ORGS='neckarshore-agents|neckarshore-ai|neckarshore-mmps|neckarshore-skills|neckarshore-websites|omnopsis-ai'

# grep: -I skips binaries, -o prints each slug on its own as file:line:slug. Exit 1 = no slug at all,
# which is fine; exit 2 = grep itself failed, which must not read as clean.
rc=0
grep -rIonE "(${ORGS})/[A-Za-z0-9._-]*[A-Za-z0-9_-]" "$SCAN_DIR" > "$HITS" || rc=$?
[ "$rc" -le 1 ] || { echo "FATAL: grep failed with exit $rc" >&2; exit 2; }

echo "check-private-slug-leak: $(wc -l < "$HITS" | tr -d ' ') slug(s) in $SCAN_DIR/ checked against $(wc -l < "$PUBLIC_SLUGS" | tr -d ' ') live-public repos."

LEAKS=$(awk -F: 'NR==FNR { pub[$0]=1; next } { slug=$NF; if (!(slug in pub)) print $1 ":" $2 }' "$PUBLIC_SLUGS" "$HITS" | sort -u)
if [ -n "$LEAKS" ]; then
  echo "FATAL: slug(s) of a repo that is not live-public in a SERVED artifact under $SCAN_DIR/ (file:line):" >&2
  echo "$LEAKS" >&2
  echo "" >&2
  echo "A private owner/name slug must never appear raw in a served file. If the repo went public, the" >&2
  echo "next update-stats run lists it in public/repositories.json. If it is an approved-private product," >&2
  echo "it must render as its product name (disclosure-config.json)." >&2
  exit 1
fi

echo "OK: no private repo slug in any served file under $SCAN_DIR/."
