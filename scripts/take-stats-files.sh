#!/usr/bin/env bash
# Takes the five computed files out of the artifact and commits them (planning #4961, condition 1).
#
# WHY SO STRICT: the artifact comes from a job that ran npm packages and cloned every repository. This
# script runs next to the deploy key for main, so it treats the artifact as untrusted: exactly these
# five names, regular files, valid JSON. Anything else stops the run and yesterday's numbers stay live.
# It does not judge the numbers; the checks for that run in the job that computes them.
#
# Usage: take-stats-files.sh <directory of the artifact>, from the root of a checkout of main.
# Writes `changed=true|false` to GITHUB_OUTPUT.
set -euo pipefail

FILES=(
  commit-activity.json
  estate-test-scope-history.jsonl
  estate-test-scope.json
  repositories.json
  stats.json
)

fail() { echo "::error::$1 — die neuen Zahlen wurden nicht veroeffentlicht."; exit 1; }

dir="${1:?directory of the artifact is missing}"
[ -d "$dir" ] || fail "Artefakt fehlt"

# Compared as NUL-separated lists, so that a line break in a file name cannot fake a match.
cmp -s <(printf './%s\0' "${FILES[@]}") <(cd "$dir" && find . -mindepth 1 -print0 | LC_ALL=C sort -z) \
  || fail "das Artefakt enthaelt nicht genau die fuenf erwarteten Dateien"

for f in "${FILES[@]}"; do
  if [ -L "$dir/$f" ] || [ ! -f "$dir/$f" ]; then fail "${f} ist keine gewoehnliche Datei"; fi
  # One object per .json, one object per line in the .jsonl; -s turns an empty file into [].
  jq -es 'length > 0 and all(.[]; type == "object")' "$dir/$f" > /dev/null 2>&1 || fail "${f} ist kein gueltiges JSON"
done

for f in "${FILES[@]}"; do
  cp "$dir/$f" "public/$f"
  git add -- "public/$f"
done

if git diff --staged --quiet; then
  echo "No changes to stats — skipping commit"
  echo "changed=false" >> "$GITHUB_OUTPUT"
  exit 0
fi
git -c user.name="github-actions[bot]" -c user.email="github-actions[bot]@users.noreply.github.com" \
  -c core.hooksPath=/dev/null commit --quiet -m "chore: update daily stats"
echo "changed=true" >> "$GITHUB_OUTPUT"
