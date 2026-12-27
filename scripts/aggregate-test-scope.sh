#!/usr/bin/env bash
# aggregate-test-scope.sh — roll up per-repo stats.json files into the estate test-scope object.
#
# Pure aggregation (dir-in → JSON-out): given a stats-config.json (repos[] with an optional
# statsPath each) and a directory of already-fetched per-repo stats.json files, it sums the
# additive estate contribution and emits the decomposed estate test-scope object on stdout.
#
# The fetch (curl over the GitHub contents API) deliberately lives in the caller
# (.github/workflows/update-stats.yml), so THIS file — the bug-prone jq logic — is the exact
# code path the unit test exercises (tests/unit/aggregate-test-scope.test.mjs). Separation of
# concerns: network I/O in YAML, no-double-count math here.
#
# No-double-count contract (docs/reference/stats-json-contract.md):
#   - .tests.total and .tests.byType are ADDITIVE (distinct runner totals; sum(byType)==total).
#     ACHTUNG, DAS GILT PRO PRODUZENT UND NICHT FUER DIESE AUSGABE: `byType` wird nur aus den LIVE
#     Produzenten gebaut, `total` aus live+seed. Saat-Zeilen tragen per Definition keine Typangabe,
#     also ist sum(byType) systematisch KLEINER als total. Bis 2026-08-27 benannte kein Feld die
#     Differenz, und ein Leser, der nachrechnete, hielt die Gesamtzahl fuer falsch (genau das ist
#     dem Founder passiert). Deshalb gibt es jetzt `untyped_total`, und die ehrliche Eigenschaft
#     lautet:  sum(byType) + untyped_total == total   (ausser wenn ein audited_floor greift, der
#     total per max() anhebt — dann ist total groesser und `audited_floor.applied` sagt warum).
#   - .tests.lenses are OVERLAPPING, display-only subsets — NEVER summed into total or byType.
# Fail-closed-visible:
#   - a repo with a statsPath whose file is absent/unparseable contributes 0, emits a WARN on
#     stderr, and lands in missing[]. Never a silent 0.
# Fail-soft (rollout window):
#   - a producer with a numeric .tests.total but no .tests.byType (the live omnopsis-backend
#     OLD shape, before the Task-1 producer lands) still contributes its total; byType → {}.
#
# Floor seed (optional 3rd arg — backlog #244):
#   A repo that does NOT yet self-report a stats.json (Plan 3 rollout pending) can still
#   contribute its audited test count via a committed seed file ({floor, repos:[{repo,total}]}).
#   Seed repos are ADDED to the live rollup, but a LIVE producer with the same `repo` slug WINS
#   (the seed entry is dropped) → no double-count; the number auto-corrects toward live data as
#   repos start self-reporting. `reporting`/`expected`/`missing` stay LIVE-ONLY (a seed entry is
#   not a "producer"). `floor:true` from the seed propagates to the output (→ the public tile's
#   load-bearing "+"). Without a seed arg the behaviour is unchanged (floor:false, per_repo=live).
#   A seed row's `audited_sha` (Durchstich SHA that produced its total, or null) is PROPAGATED into
#   the rollup; the seed's `sha_note` (internal provenance) is NOT. Un-audited rows stay null.
#
# Public log (planning#4708, Founder 2026-12-22): a config row may carry `label`, the only form in
#   which it is printed ("privat:id=<number>" for a private repo). The unstamped WARN prints a count;
#   the names go through unstamped[] and the withhold step. A seed row may carry `id` instead of
#   `repo`; it is matched to the config row with that number.
#
# SHA-stamp coverage (Test Charter — the estate count is auditable, SHA-stamped):
#   The output carries `unstamped[]` = merged rows with audited_sha:null (pre-withhold = the TRUE
#   audit signal), and the script emits a stderr WARN listing them. Fail-OPEN: the warn NEVER
#   changes the exit code (guardrail #244 — the count must keep publishing).
#
# Usage:  aggregate-test-scope.sh <stats-config.json> <stats-dir> [seed.json]
#   stats-dir holds one file per fetched producer, named "<owner>__<name>.json".
# Output: estate test-scope JSON on stdout (no updatedAt — the caller stamps that).
set -euo pipefail

CONFIG="${1:?usage: aggregate-test-scope.sh <stats-config.json> <stats-dir> [seed.json]}"
STATS_DIR="${2:?usage: aggregate-test-scope.sh <stats-config.json> <stats-dir> [seed.json]}"
SEED="${3:-}"

# Expected producers = repos that declare a statsPath. A repo with no statsPath is simply not
# yet a producer (expected during the Plan 3 rollout) and is not counted in `expected`.
EXPECTED=$(jq '[.repos[] | select(.statsPath != null)] | length' "$CONFIG")

PER_REPO_FILE=$(mktemp)
MISSING_FILE=$(mktemp)
LIVE_SLUG_FILE=$(mktemp)
MISMATCH_FILE=$(mktemp)
RED_FILE=$(mktemp)
UNMIGRATED_FILE=$(mktemp)
DECLARED_FILE=$(mktemp)
trap 'rm -f "$PER_REPO_FILE" "$MISSING_FILE" "$LIVE_SLUG_FILE" "$MISMATCH_FILE" "$RED_FILE" "$UNMIGRATED_FILE" "$DECLARED_FILE"' EXIT

while IFS=$'\t' read -r OWNER NAME SLUG LABEL; do
  FILE="${STATS_DIR}/${OWNER}__${NAME}.json"

  # Valid iff the file exists AND carries a numeric .tests.total (works for both the old
  # {tests:{total}} shape and the new {tests:{total,byType}} contract shape).
  if [ ! -f "$FILE" ] || ! jq -e '.tests.total | numbers' "$FILE" >/dev/null 2>&1; then
    echo "WARN: ${LABEL} — stats.json absent or unparseable (no numeric .tests.total); contributing 0" >&2
    printf '%s\n' "$SLUG" >> "$MISSING_FILE"
    continue
  fi

  # The CONFIG slug counts as live from here on, red or green: a red producer must keep its seed
  # row out too, or the seed would publish an old green number for a repo whose suite is red.
  printf '%s\n' "$SLUG" >> "$LIVE_SLUG_FILE"

  # The CONFIG slug is what live-wins matches on (see LIVE_SLUGS below). A producer whose emitted
  # .repo differs from it (a repo renamed upstream, config not yet followed) is recorded as a pair —
  # visible, never fatal. An absent .repo is not a mismatch (it falls back to the config slug).
  # Recorded BEFORE the red gate, so a renamed red repo stays visible too (CodeRabbit on #420).
  jq -c --arg slug "$SLUG" 'select(.repo != null and .repo != $slug) | {config: $slug, emitted: .repo}' \
    "$FILE" >> "$MISMATCH_FILE"

  # Red gate (AD-66 point 5 (a), design #4209 section 4): a producer whose own run was not fully
  # green (`.red == true`) contributes NOTHING — not to total, byType, untyped_total, endpoints,
  # declared or per_repo — and is named in red[] with a WARN. Visible, never a silent 0. Only the
  # literal `true` is red; an absent field is the pre-contract shape and stays green (fail-soft).
  if jq -e '.red == true' "$FILE" >/dev/null 2>&1; then
    # red_detail is NOT printed: it can name a private repo's failing test, and the Actions log of
    # this public repo is readable by anyone. The label is printed, as in the missing WARN above.
    echo "WARN: ${LABEL} — stats.json says red:true; contributing 0" >&2
    printf '%s\n' "$SLUG" >> "$RED_FILE"
    continue
  fi

  # Counting marker (AD-66 point 4, option (a), Lenin 2026-11-22 on #4209): a producer without
  # `tests.counting: "passed"` is NAMED in unmigrated[] and still counted. No zeroing before the
  # binding date — that rule is a later, separate change.
  if ! jq -e '.tests.counting == "passed"' "$FILE" >/dev/null 2>&1; then
    printf '%s\n' "$SLUG" >> "$UNMIGRATED_FILE"
  fi

  # Declared counts (executed-but-ungated or listed): summed per type BESIDE total, never into it.
  # Numbers only: a string value ("4") would abort the sum below under set -e and stop the publish.
  jq -c '.tests.declared // {} | if type == "object" then with_entries(select(.value | type == "number")) else {} end' "$FILE" >> "$DECLARED_FILE"

  # Normalize the per-repo contribution. byType/lenses/endpoints degrade gracefully if absent.
  jq -c --arg slug "$SLUG" '{
    repo: (.repo // $slug),
    audited_sha: (.audited_sha // null),
    total: .tests.total,
    byType: (.tests.byType // {}),
    lenses: (.tests.lenses // {}),
    endpoints: (.endpoints // 0)
  }' "$FILE" >> "$PER_REPO_FILE"

done < <(jq -r '.repos[] | select(.statsPath != null) | [.owner, .name, (.owner + "/" + .name), (.label // (.owner + "/" + .name))] | @tsv' "$CONFIG")

MISSING_JSON=$(sort "$MISSING_FILE" | jq -R . | jq -s .)
RED_JSON=$(sort "$RED_FILE" | jq -R . | jq -s -c .)
UNMIGRATED_JSON=$(sort "$UNMIGRATED_FILE" | jq -R . | jq -s -c .)
DECLARED_JSON=$(jq -s -c 'reduce .[] as $d ({}; reduce ($d | to_entries[]) as $e (.; .[$e.key] = ((.[$e.key] // 0) + $e.value)))' "$DECLARED_FILE")

# Floor-seed contribution (backlog #244): seed repos NOT already covered by a live producer.
# Live wins by slug → a repo that starts self-reporting drops out of the seed (no double-count).
# Seed entries carry no byType/endpoints (totals-only floor) and `seeded:true`.
# The match key is the CONFIG slug (owner/name from stats-config.json), NOT the .repo a producer
# emits. Until 2026-10-29 it was the emitted .repo: imap-mailbox-cleanup was renamed to
# mailbox-autopilot, its producer emitted the new slug, the seed still carried the old one, and the
# old seed row (171) survived next to the live row — a double count from 2026-10-06 to 2026-10-29
# (Lenin report 2026-10-29 e). The config slug is the key the fetch and the seed are both written
# against; a divergence from the emitted .repo goes to slug_mismatch[] instead of deciding the match.
LIVE_SLUGS=$(jq -R . "$LIVE_SLUG_FILE" | jq -s -c .)
SLUG_MISMATCH_JSON=$(jq -s -c 'sort_by(.config)' "$MISMATCH_FILE")
SEED_FLOOR=false
SEED_JSON='[]'
AUDITED_FLOOR='null'
if [ -n "$SEED" ]; then
  if [ ! -f "$SEED" ]; then
    echo "ERROR: seed file '$SEED' not found" >&2
    exit 1
  fi
  SEED_FLOOR=$(jq '.floor // false' "$SEED")
  # Audited floor (optional seed field `audited_floor` — Founder directive 2026-07-10): a Lenin
  # estate-recount total ({total, audited, source}) that per-repo pipeline coverage has not caught
  # up to yet (under-reporting emitters / not-yet-reporting repos). Output total = max(live+seed
  # sum, audited_floor.total); the field is emitted with `applied: true|false` so consumers (and
  # the TC-CNT-085 honesty invariant) can verify WHY the headline exceeds Σ per_repo. Self-
  # retiring: once live producers sum past it, `applied` flips false and the organic number leads.
  # Carries NO repo slugs (per_repo[] + missing[] stay the only slug-bearing fields, TC-CNT-083).
  AUDITED_FLOOR=$(jq -c '.audited_floor // null' "$SEED")
  # Propagate the seed's audited_sha (Test Charter: the estate count is auditable, SHA-stamped).
  # A seed row that a Lenin Durchstich covered carries its SHA here → it reaches the rollup. An
  # un-audited row stays null (do NOT invent SHAs). sha_note is INTERNAL provenance, never copied
  # into the rollup. A PRIVATE repo's SHA is nulled downstream by withhold-private-repos.sh.
  # A seed row with `id` gets its slug from the config row of the same number, so live-wins matches
  # it like any other. No such config row → "id:<number>", which the withhold step turns into
  # "privates Repo": still counted, never named.
  SEED_JSON=$(jq -c --argjson live "$LIVE_SLUGS" --slurpfile cfg "$CONFIG" '
    ([$cfg[0].repos[] | select(.id != null) | {key: (.id | tostring), value: (.owner + "/" + .name)}] | from_entries) as $byId
    | [ .repos[]
      | (if .repo == null then .repo = ($byId[.id | tostring] // "id:\(.id)") else . end)
      | select((.repo as $r | $live | index($r)) | not)
      | { repo: .repo, audited_sha: (.audited_sha // null), total: (.total // 0), byType: {}, lenses: {}, endpoints: 0, seeded: true } ]
  ' "$SEED")
fi

# Aggregate over the MERGED set (live + seed). total = Σ .total; byType = merge-add per key
# (live only — seed is totals-only); endpoints = Σ. lenses are intentionally NOT aggregated
# (they overlap and would double-count). `reporting`/`expected`/`missing` stay LIVE-ONLY.
# Output shape (#244): repos = MERGED count, floor = seed flag, per_repo = the merged array.
OUT=$(jq -s -S \
  --argjson expected "$EXPECTED" \
  --argjson missing "$MISSING_JSON" \
  --argjson seed "$SEED_JSON" \
  --argjson floor "$SEED_FLOOR" \
  --argjson afloor "$AUDITED_FLOOR" \
  --argjson mismatch "$SLUG_MISMATCH_JSON" \
  --argjson red "$RED_JSON" \
  --argjson unmigrated "$UNMIGRATED_JSON" \
  --argjson declared "$DECLARED_JSON" \
  '. as $live
  | ($live + $seed) as $merged
  | {
    total: ([$merged[].total] | add // 0),
    byType: (reduce $live[].byType as $b ({}; reduce ($b | to_entries[]) as $e (.; .[$e.key] = ((.[$e.key] // 0) + $e.value)))),
    # Die Summe der Zeilen, die NICHTS zu byType beitragen — sie macht die Differenz zwischen
    # sum(byType) und total benennbar statt unerklaerlich.
    # DEFINITION UEBER byType-LEERE, NICHT UEBER `seeded`: der Fall "Live-Produzent mit numerischem
    # total, aber ohne byType" ist im Fail-soft-Absatz oben ausdruecklich vorgesehen (alte
    # omnopsis-backend-Form). Ueber `seeded` gezaehlt wuerde die Zusicherung an genau diesem Fall
    # brechen; ueber byType-Leere gezaehlt ist sie per Konstruktion wahr. Heute liefern beide
    # Definitionen dieselbe Zahl — die Wahl zahlt sich erst spaeter aus. (Beim Schreiben dieser
    # Zeile waren es 419; seit PR #214 zwei Stunden spaeter sind es 354, weil dort 65 Tests aus
    # zwei archivierten Repos aus der Saat fielen. Die Zahl steht hier bewusst nicht mehr fest
    # verdrahtet: sie ist eine Momentaufnahme und veraltet schneller als die Aussage darueber.)
    untyped_total: ([$merged[] | select((.byType | length) == 0) | .total] | add // 0),
    endpoints: ([$merged[].endpoints] | add // 0),
    reporting: ($live | length),
    expected: $expected,
    missing: $missing,
    # Red producers (excluded above, slug only) and producers without tests.counting "passed"
    # (still counted, named only). Both are slug-bearing: withhold-private-repos.sh maps them.
    red: $red,
    unmigrated: $unmigrated,
    # Display-only, never added to total (contract section 2).
    declared: $declared,
    floor: $floor,
    repos: ($merged | length),
    unstamped: ([$merged[] | select(.audited_sha == null) | .repo] | sort),
    # Pairs {config, emitted} where a live producer emits a .repo other than its config slug. A
    # TRANSIENT pipeline field like unstamped[]: slug-bearing, so withhold-private-repos.sh maps
    # both sides and update-stats.yml strips it from the served artifact.
    slug_mismatch: $mismatch,
    per_repo: $merged
  }
  | (if $afloor == null then .
     else . + {
       audited_floor: ($afloor + { applied: (($afloor.total // 0) > .total) }),
       total: ([ .total, ($afloor.total // 0) ] | max)
     } end)' "$PER_REPO_FILE")

# --- SHA-stamp coverage warn (Test Charter: the estate count is auditable, SHA-stamped) ---
# A merged row with audited_sha:null is UN-STAMPED (no covering Durchstich, or a live producer
# that omits it). `unstamped[]` is keyed on the PRE-withhold audited_sha = the TRUE audit signal:
# the audited-but-private repos carry their real SHA here and are NOT flagged (post-withhold they'd
# ALL read null → daily cry-wolf). The workflow maps unstamped[] through withhold-private-repos.sh
# (same 3-way as missing[]) so the persistent job summary never leaks a raw private slug.
# Fail-OPEN by design — NEVER exit non-zero; the estate count must keep publishing (guardrail #244).
UNSTAMPED_N=$(printf '%s' "$OUT" | jq '.unstamped | length' 2>/dev/null || echo 0)
if [ "${UNSTAMPED_N:-0}" -gt 0 ] 2>/dev/null; then
  # Count only: this runs BEFORE the withhold step, so the slugs are still raw here. The workflow
  # prints the list from the withheld object right after (planning#4708).
  echo "WARN: ${UNSTAMPED_N} merged row(s) carry audited_sha:null (un-stamped) — see unstamped[]" >&2
fi

# --- slug-mismatch warn: count only; the pairs live in slug_mismatch[] (mapped by the withhold,
# named in the job summary). Fail-OPEN, like the unstamped warn.
MISMATCH_N=$(printf '%s' "$SLUG_MISMATCH_JSON" | jq 'length' 2>/dev/null || echo 0)
if [ "${MISMATCH_N:-0}" -gt 0 ] 2>/dev/null; then
  echo "WARN: ${MISMATCH_N} live producer(s) emit a .repo that differs from their config slug — see slug_mismatch[] (live-wins matched on the config slug)" >&2
fi

printf '%s\n' "$OUT"
