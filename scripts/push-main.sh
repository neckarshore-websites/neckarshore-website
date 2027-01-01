#!/usr/bin/env bash
# Pushes HEAD to main over SSH with this repository's deploy key (planning #4961).
#
# WHY A DEPLOY KEY: main requires eight checks and a pull request. The job's GITHUB_TOKEN is refused
# there, and the app that reads the estate must not be able to write. The key belongs to this one
# repository, cannot read any other and does not expire. Same shape as report-index.yml in
# neckarshore-planning (#4034, MASCHIN 2026-11-10, Founder "Ja Deploy Key").
#
# The key lives in a 0600 file for the length of this script. GitHub's host keys come from its own
# API, so the first contact is checked too. Hooks are off for the push.
# Needs: DEPLOY_KEY, GITHUB_REPOSITORY. Fails closed without a key.
set -euo pipefail

if [ -z "${DEPLOY_KEY:-}" ]; then
  echo "::error::MAIN_PUSH_DEPLOY_KEY fehlt (Environment main-push) — die neuen Zahlen wurden nicht veroeffentlicht."
  exit 1
fi

dir="$(mktemp -d "${RUNNER_TEMP:-/tmp}/push-key.XXXXXX")"
trap 'rm -rf "$dir"' EXIT
( umask 077; printf '%s\n' "$DEPLOY_KEY" > "$dir/key" )
unset DEPLOY_KEY

curl -fsS https://api.github.com/meta | jq -r '.ssh_keys[] | "github.com " + .' > "$dir/known_hosts"
[ -s "$dir/known_hosts" ] || { echo "::error::keine Host-Schluessel von api.github.com/meta"; exit 1; }

export GIT_SSH_COMMAND="ssh -i $dir/key -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$dir/known_hosts"
git -c core.hooksPath=/dev/null push "git@github.com:${GITHUB_REPOSITORY}.git" HEAD:main
