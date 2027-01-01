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

# The site reads these files with JSON.parse, and jq is more lenient: it also reads a second object, a byte
# order mark and numbers such as NaN, .5 or 05. So everything outside the quoted texts is checked word by word too.
NUMBER='-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?'

json_ok() { # <file>: one object per .json, one object per line in the .jsonl
  local words bad
  case "$1" in
    *.jsonl) jq -eRn '[inputs] | length > 0 and all(.[]; fromjson | type == "object")' "$1" ;;
    *) jq -es 'length == 1 and (.[0] | type == "object")' "$1" ;;
  esac > /dev/null 2>&1 || return 1
  # What is left without the quoted texts and the brackets, one word per line.
  words="$(LC_ALL=C sed -E 's/"([^"\\]|\\.)*"//g' "$1" | LC_ALL=C tr '][{}:,' '\n')" || return 1
  bad="$(LC_ALL=C grep -vcE "^[[:space:]]*(true|false|null|${NUMBER})?[[:space:]]*\$" <<< "$words")" || true
  [ "$bad" = 0 ]
}

dir="${1:?directory of the artifact is missing}"
[ -d "$dir" ] || fail "Artefakt fehlt"

# Compared as NUL-separated lists, so that a line break in a file name cannot fake a match.
cmp -s <(printf './%s\0' "${FILES[@]}") <(cd "$dir" && find . -mindepth 1 -print0 | LC_ALL=C sort -z) \
  || fail "das Artefakt enthaelt nicht genau die fuenf erwarteten Dateien"

for f in "${FILES[@]}"; do
  if [ -L "$dir/$f" ] || [ ! -f "$dir/$f" ]; then fail "${f} ist keine gewoehnliche Datei"; fi
  json_ok "$dir/$f" || fail "${f} ist kein gueltiges JSON"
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
