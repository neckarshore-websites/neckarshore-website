#!/usr/bin/env node
/**
 * Membership gate for stats-config.json.
 *
 * The "Repositories" tile on the homepage does not count repositories. It
 * counts the LENGTH OF A HAND-MAINTAINED LIST, and on 2026-08-12 that list
 * had drifted far enough to be wrong in both directions at once: it carried
 * NINE archived repos and was missing THIRTEEN live ones. Net effect 34
 * against a true 38 — the two errors partially cancelled, which is precisely
 * why nobody noticed.
 * Nothing caught it; it surfaced because the Founder looked at the tile and
 * asked whether the number was right.
 *
 * This script is the answer to "why did no gate hold". There was none.
 *
 * DESIGN RULES, in order of importance:
 *
 *  1. COMPARE SETS, NEVER LENGTHS. A length check is blind to the exact
 *     failure that started this: `mmp-prod-or-pretend` was RENAMED to
 *     `prod-or-pretend`, and the GitHub API silently follows the redirect. A
 *     naive repair adds the new name and keeps the old one — length 38, but
 *     37 distinct repos with one counted twice. Set equality on the RESOLVED
 *     full_name catches that; `.repos.length === 38` never can.
 *  2. FAIL CLOSED, AND NEVER SKIP ON A MISSING TOKEN. This needs read access
 *     to all six orgs, which is why it runs inside update-stats.yml (where the
 *     app's tokens exist) and NOT in the PR test job, where the only honest
 *     options would be "always red" or "skip when the secret is absent". The
 *     second is a false green and is exactly what backlog #448 ("vacuity
 *     guards must be CODE, not prose") forbids. No token, no network, no
 *     parse -> exit 1.
 *  3. THE MEMBERSHIP RULE LIVES HERE, NOT IN PROSE. Founder decision
 *     2026-08-12: every non-archived repo of the six company orgs, minus the
 *     empty .github meta-repos. Personal accounts do not count. stats-config
 *     carries the same sentence in `_rule`, but THIS file is what makes it
 *     true. A rule that only exists as a sentence is the drift class we are
 *     closing (see L-NECK-DOC-STATUS-PROSE-UNGATED, n=5).
 *  4. ARCHIVED IS A SEPARATE VERDICT. A repo that got archived since the last
 *     run is reported as such, not as a mystery mismatch, because that is the
 *     single most likely reason this gate ever goes red.
 *  5. ASYMMETRIC VERDICT (Founder 2026-09-29). Two kinds of mismatch are NOT
 *     equally dangerous. A configured repo that is missing, archived or
 *     duplicated means numbers we publish could be WRONG -> halt, exactly as
 *     before. A live repo that is merely NOT YET in the config means the
 *     published set is complete-but-short by the new repo -> publish anyway,
 *     warn, and hand the repo list to the workflow, which files a
 *     dispatch:linus issue. Origin: one new repo (created 2026-09-23) halted
 *     the whole pipeline from 09-24 to 09-29 and froze the public number for a
 *     one-line config gap, while the watchdog's daily issue went unread.
 *     RENAMED moved to the warning side (Founder 2026-11-17, question tool,
 *     "Warnen + Ticket"). The 09-29 text listed it as a halt, but it never
 *     halted: GitHub answers an old slug with the new full_name, so the
 *     resolved set matched and a rename passed silently (seen 2026-11-15, run
 *     43709891771). The numbers are right in that case; only the NAME in
 *     stats-config is stale, and it shows on /repositories and in the test
 *     page's naming. So a rename now warns and hands `renamed` to the
 *     workflow, which files a dispatch:linus issue. A rename kept ALONGSIDE
 *     its old slug still halts as a duplicate (rule 1).
 *  6. NO PRIVATE NAME LEAVES THIS SCRIPT (Founder 2026-12-22, planning#4708).
 *     The repository is public, and so are its Actions logs and issues. A
 *     private repo is listed in stats-config by its GitHub number only
 *     (`privateRepos[].id`) and is printed, warned about and handed to the
 *     ticket step as `privat:id=<number>` (labelFor). The names are read from
 *     GitHub at run time and go to ONE place: the resolved list at
 *     $STATS_CONFIG_RESOLVED, outside the checkout, which the later steps of
 *     the same job read. Each private slug is also registered as a log mask,
 *     as a second line behind the labels, never instead of them.
 *     Sets are still compared, not lengths: the number is the identity.
 *  7. NO NEW DEPENDENCY. Zero-dep Node with fetch, same house style as
 *     scripts/audit-gate.mjs.
 *
 * Usage:  STATS_TOKENS='{"<org>":"<token>",...}' [STATS_CONFIG_RESOLVED=/tmp/x.json] node scripts/check-repo-list.mjs
 * Tests:  node --test tests/unit/check-repo-list.test.mjs   (pure part only)
 */

import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

import { parseTokens, tokenFor } from "./estate-tokens.mjs";

/**
 * The six company orgs. A personal account is deliberately NOT a member:
 * Comedy-Execution-Engine lives under a personal login and is an estate
 * product, and the Founder still chose the clean account rule over an
 * exception (2026-08-12). Keep it that way — an exception here is an
 * exception the next reader has to discover.
 */
export const ORGS = [
  "neckarshore-agents",
  "neckarshore-ai",
  "neckarshore-mmps",
  "neckarshore-skills",
  "neckarshore-websites",
  "omnopsis-ai",
];

/** Org-level meta repos. They hold org profile/workflow config and no product. */
export const EXCLUDED_NAMES = [".github"];

/**
 * Pure. The only way a repo is written into anything public. A public repo is
 * its full_name; a private one is its number. Anything GitHub does not report
 * as public (`private !== false`) counts as private: unknown never gets named.
 */
export function labelFor(meta) {
  return meta.private === false ? meta.full_name : `privat:id=${meta.id}`;
}

/**
 * Pure. The runtime list the later steps read: the old one-list shape, with
 * names, plus `label` (what may be printed) and `id`. `private` is the LIVE
 * value, not the flag in the file. NEVER write this into the checkout.
 */
export function resolvedConfig({ startDate, entries }) {
  return {
    startDate,
    repos: entries.map(({ entry, meta }) => {
      const [owner, name] = meta.full_name.split("/");
      return {
        id: meta.id,
        owner,
        name,
        label: labelFor(meta),
        private: meta.private !== false,
        ...(entry.statsPath ? { statsPath: entry.statsPath } : {}),
        ...(entry.statsRef ? { statsRef: entry.statsRef } : {}),
      };
    }),
  };
}

/**
 * Pure. Names what is wrong with the committed file itself, by row number and
 * without repeating a name: a private repo listed by name, or a number row that
 * carries more than a number. Runs in the PR suite, where no token exists.
 */
export function namingProblems(config) {
  const out = [];
  if (!Array.isArray(config.repos) || config.repos.length === 0) out.push("repos: keine Liste");
  if (!Array.isArray(config.privateRepos)) out.push("privateRepos: keine Liste");
  (config.repos ?? []).forEach((r, i) => {
    if (r.private !== false) out.push(`repos[${i}]: ein privates Repo gehoert mit seiner Nummer in privateRepos`);
  });
  const allowed = new Set(["id", "statsPath", "statsRef"]);
  (config.privateRepos ?? []).forEach((r, i) => {
    if (!Number.isInteger(r.id) || r.id <= 0) out.push(`privateRepos[${i}]: id ist keine GitHub-Nummer`);
    if (Object.keys(r).some((k) => !allowed.has(k))) {
      out.push(`privateRepos[${i}]: nur id, statsPath und statsRef sind erlaubt`);
    }
  });
  return out;
}

/**
 * Pure comparison. Both inputs are arrays of labels (labelFor); `live` is
 * what GitHub reports today, `configured` is stats-config resolved through
 * any renames. `archived` lists configured entries GitHub reports as archived.
 */
export function evaluate({ configured, live, archived = [], renamed = [] }) {
  const liveSet = new Set(live);
  const configuredSet = new Set(configured);

  const missing = [...liveSet].filter((r) => !configuredSet.has(r)).sort();
  const stale = [...configuredSet].filter((r) => !liveSet.has(r)).sort();
  const duplicates = configured.filter((r, i) => configured.indexOf(r) !== i).sort();
  const archivedInConfig = [...archived].sort();
  const renamedInConfig = [...renamed].sort((a, b) => a.from.localeCompare(b.from));

  // HALT = the published numbers could be wrong. Missing-only is NOT a halt.
  const halt =
    stale.length > 0 || duplicates.length > 0 || archivedInConfig.length > 0;

  return {
    halt,
    // ONE verdict, archived included. An earlier version kept `ok` free of the
    // archived check and handled it separately at the call site — so report()
    // printed "OK" for a config that still listed a dead repo. Two verdicts
    // for one question is how a gate ends up contradicting itself.
    ok:
      missing.length === 0 &&
      stale.length === 0 &&
      duplicates.length === 0 &&
      archivedInConfig.length === 0 &&
      renamedInConfig.length === 0,
    missing,
    stale,
    duplicates,
    archivedInConfig,
    renamed: renamedInConfig,
    counts: { configured: configuredSet.size, live: liveSet.size },
  };
}

/**
 * Pure. Each entry pairs the slug written in stats-config with the full_name
 * GitHub resolved it to. A different full_name is a rename or an org move; a
 * `privat:id=…` label means the repo went private and its row belongs into
 * privateRepos. Either way the name on the left already stands in the file.
 * Letter case alone is not: GitHub resolves slugs case-insensitively.
 */
export function findRenames(pairs) {
  return pairs
    .filter((p) => p.configured.toLowerCase() !== p.resolved.toLowerCase())
    .map((p) => ({ from: p.configured, to: p.resolved, ...(p.row === undefined ? {} : { row: p.row }) }));
}

/**
 * Pure. The renames as the next job gets them. A repo that went private is named by its row: its old
 * name is now a private one and therefore masked, and GitHub drops a job output that contains a
 * masked value, so the issue would never be filed.
 */
export function renamedOutput(renamed) {
  return renamed.map((r) => `${r.to.startsWith("privat:id=") ? `repos[${r.row}]` : r.from}>${r.to}`).join(" ");
}

function renamedLines(renamed) {
  if (!renamed.length) return [];
  return [
    "",
    "Umbenannt, verschoben oder privat geworden (die Zahlen stimmen; den Eintrag in",
    "stats-config AENDERN, nicht einen zweiten anlegen; privat:id=... gehoert als",
    "Nummer in privateRepos):",
    ...renamed.map((r) => `  ~> ${r.from} -> ${r.to}`),
  ];
}

/** Render a verdict for a CI log. Returns a string; the caller decides on exit. */
export function report(v) {
  if (v.ok) {
    return `OK: stats-config listet genau die ${v.counts.live} lebenden Repos der sechs Orgs.`;
  }
  if (!v.halt) {
    const out = [];
    if (v.missing.length) {
      out.push(
        `WARNUNG: ${v.missing.length} lebende(s) Repo(s) noch nicht in stats-config ` +
          `(${v.counts.configured} gelistet, ${v.counts.live} live).`,
        "Veroeffentlicht wird trotzdem, mit der bekannten Liste — die Repo-Zahl liegt",
        "bis zur Aufnahme um diese Anzahl zu niedrig. Aufnehmen:",
      );
      v.missing.forEach((r) => out.push(`  + ${r}`));
    } else {
      out.push(
        `WARNUNG: ${v.renamed.length} Eintrag/Eintraege in stats-config tragen einen alten Namen.`,
        "Veroeffentlicht wird trotzdem — die Zahlen stimmen, nur der Name ist veraltet.",
      );
    }
    out.push(...renamedLines(v.renamed));
    return out.join("\n");
  }
  const out =
    v.counts.configured === v.counts.live
      ? [
          `FAIL: stats-config und GitHub melden beide ${v.counts.live} Repos, es sind aber`,
          "nicht dieselben. Genau dafuer vergleicht dieses Gate Mengen und nicht Anzahlen.",
        ]
      : [`FAIL: stats-config (${v.counts.configured}) weicht von GitHub (${v.counts.live}) ab.`];
  if (v.missing.length) {
    out.push("", "Lebt, fehlt aber in stats-config (aufnehmen):");
    v.missing.forEach((r) => out.push(`  + ${r}`));
  }
  if (v.stale.length) {
    out.push(
      "",
      "In stats-config, aber nicht in der Live-Menge (archiviert, geloescht",
      "oder umbenannt — bei einer Umbenennung den Eintrag AENDERN, nicht einen",
      "zweiten anlegen):",
    );
    v.stale.forEach((r) => out.push(`  - ${r}`));
  }
  if (v.duplicates.length) {
    out.push("", "Doppelt in stats-config (zaehlt zweimal):");
    v.duplicates.forEach((r) => out.push(`  ! ${r}`));
  }
  if (v.archivedInConfig.length) {
    out.push("", "Archiviert und trotzdem gelistet:");
    v.archivedInConfig.forEach((r) => out.push(`  ~ ${r}`));
  }
  out.push(...renamedLines(v.renamed));
  return out.join("\n");
}

// --------------------------------------------------------------------------
// Network half. Only runs when this file is executed directly.
// --------------------------------------------------------------------------

async function gh(path, token) {
  const res = await fetch(`https://api.github.com${path}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "neckarshore-repo-list-gate",
    },
  });
  if (!res.ok) {
    throw new Error(`GitHub ${res.status} auf ${path}`);
  }
  return res.json();
}

/** Every repo of the six orgs, archived and meta repos included. */
async function fetchAll(tokens) {
  const out = [];
  for (const org of ORGS) {
    const token = tokenFor(tokens, org);
    for (let page = 1; ; page++) {
      const batch = await gh(`/orgs/${org}/repos?per_page=100&page=${page}&type=all`, token);
      if (!Array.isArray(batch)) throw new Error(`Unerwartete Antwort fuer ${org}`);
      for (const repo of batch) {
        out.push({
          id: repo.id,
          name: repo.name,
          full_name: repo.full_name,
          private: repo.private,
          archived: repo.archived,
        });
      }
      if (batch.length < 100) break;
    }
  }
  return out;
}

/** Pure. The membership rule (design rule 3) applied to everything the orgs hold. */
export function liveSet(all) {
  return all.filter((r) => !r.archived && !EXCLUDED_NAMES.includes(r.name));
}

/**
 * Pure. A number does not say which org it belongs to, and a token reads one org only. So a private
 * repo is found in the list of all repos instead of being asked for by number. Archived ones are in
 * that list, which keeps "archived" its own verdict. A number that is nowhere was deleted, left the
 * six orgs or is out of the app's sight: halt, as the 404 did before.
 */
export function findByNumber(all, id) {
  const meta = all.find((r) => r.id === id);
  if (!meta) {
    throw new Error(
      `privat:id=${id} steht in stats-config, aber in keiner der sechs Orgs ` +
        "(geloescht, verschoben, oder die App sieht das Repo nicht)",
    );
  }
  return meta;
}

async function resolveConfigured(config, all, tokens) {
  const entries = [];
  const pairs = [];
  for (const [row, e] of config.repos.entries()) {
    // Resolves renames: GitHub answers the old slug with the current full_name.
    const meta = await gh(`/repos/${e.owner}/${e.name}`, tokenFor(tokens, e.owner));
    entries.push({ entry: e, meta });
    pairs.push({ configured: `${e.owner}/${e.name}`, resolved: labelFor(meta), row });
  }
  for (const e of config.privateRepos) {
    // A number survives renames and org moves, so there is no pair to compare.
    entries.push({ entry: e, meta: findByNumber(all, e.id) });
  }
  return {
    entries,
    resolved: entries.map(({ meta }) => labelFor(meta)),
    archived: entries.filter(({ meta }) => meta.archived).map(({ meta }) => labelFor(meta)),
    renamed: findRenames(pairs),
  };
}

/**
 * Pure. Second line behind the labels: the strings the runner blanks in the log.
 * Full owner/name ONLY, never the bare name. A bare name can be an ordinary word
 * inside public text, and a blank in a sentence everybody knows spells the name
 * out ("obsidian-***-autopilot"). For the same reason a slug that is the start of
 * a public one is left out.
 */
export function maskable(metas) {
  const open = metas.filter((m) => m.private === false).map((m) => m.full_name);
  return metas
    .filter((m) => m.private !== false)
    .map((m) => m.full_name)
    .filter((slug) => !open.some((o) => o.includes(slug)));
}

function maskNames(metas) {
  if (!process.env.GITHUB_ACTIONS) return;
  for (const slug of maskable(metas)) console.log(`::add-mask::${slug}`);
}

async function main() {
  let tokens;
  try {
    tokens = parseTokens(process.env.STATS_TOKENS, ORGS);
  } catch (err) {
    console.error(
      `FAIL: ${err.message}. Dieses Gate braucht Lesezugriff auf alle sechs Orgs und\n` +
        "darf NICHT stillschweigend uebersprungen werden — ein uebersprungenes Gate\n" +
        "meldet gruen und behauptet damit etwas, das es nicht geprueft hat.",
    );
    process.exit(1);
  }

  const config = JSON.parse(readFileSync(new URL("../stats-config.json", import.meta.url), "utf8"));
  const naming = namingProblems(config);
  if (naming.length) {
    console.error(`FAIL: stats-config.json hat die falsche Form:\n  ${naming.join("\n  ")}`);
    process.exit(1);
  }

  const all = await fetchAll(tokens);
  maskNames(all);
  const live = liveSet(all);
  const { entries, resolved, archived, renamed } = await resolveConfigured(config, all, tokens);
  const verdict = evaluate({ configured: resolved, live: live.map(labelFor), archived, renamed });

  console.log(report(verdict));
  if (verdict.halt) process.exit(1);
  if (process.env.STATS_CONFIG_RESOLVED) {
    writeFileSync(
      process.env.STATS_CONFIG_RESOLVED,
      JSON.stringify(resolvedConfig({ startDate: config.startDate, entries }), null, 2) + "\n",
    );
  }
  if (!verdict.ok) {
    // Missing and/or renamed only: publish, but make it loud and hand the lists to the workflow.
    if (verdict.missing.length) {
      console.log(`::warning::Nicht in stats-config: ${verdict.missing.join(", ")}`);
      writeOutput("unconfigured", verdict.missing.join(" "));
    }
    if (verdict.renamed.length) {
      const pairs = renamedOutput(verdict.renamed);
      console.log(`::warning::Alter Name in stats-config: ${pairs}`);
      writeOutput("renamed", pairs);
    }
  }
}

/**
 * Hands a list to the next workflow step via $GITHUB_OUTPUT
 * (`unconfigured=<label ...>`, `renamed=<old>label ...>`). Outside Actions the
 * variable is absent and the warning above is the whole signal — that is the
 * local-run case, not a skipped gate: the verdict was still computed and printed.
 */
function writeOutput(key, value) {
  const out = process.env.GITHUB_OUTPUT;
  if (!out) return;
  appendFileSync(out, `${key}=${value}\n`);
}

const invokedDirectly = process.argv[1] && process.argv[1].endsWith("check-repo-list.mjs");
if (invokedDirectly) {
  main().catch((err) => {
    console.error(`FAIL: ${err.message}`);
    process.exit(1);
  });
}
