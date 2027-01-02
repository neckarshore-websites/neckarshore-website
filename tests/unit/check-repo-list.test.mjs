import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  evaluate,
  report,
  findRenames,
  renamedOutput,
  labelFor,
  maskable,
  namingProblems,
  resolvedConfig,
  ORGS,
  EXCLUDED_NAMES,
} from "../../scripts/check-repo-list.mjs";

/**
 * The network half of check-repo-list.mjs needs a cross-org PAT and therefore
 * runs in update-stats.yml, not here. What IS testable without a token is the
 * part that actually decides the verdict — and it is the part that would have
 * caught the 2026-08-12 drift. These tests pin the two failure modes that a
 * length comparison cannot see.
 */

test("green when the configured set equals the live set", () => {
  const v = evaluate({
    configured: ["neckarshore-ai/example-a", "neckarshore-mmps/example-c"],
    live: ["neckarshore-mmps/example-c", "neckarshore-ai/example-a"],
  });
  assert.equal(v.ok, true);
  assert.deepEqual(v.missing, []);
  assert.deepEqual(v.stale, []);
  assert.match(report(v), /^OK:/);
});

test("a live repo missing from the config is reported as missing", () => {
  const v = evaluate({
    configured: ["neckarshore-ai/example-a"],
    live: ["neckarshore-ai/example-a", "neckarshore-mmps/example-b"],
  });
  assert.equal(v.ok, false);
  assert.deepEqual(v.missing, ["neckarshore-mmps/example-b"]);
  assert.match(report(v), /\+ neckarshore-mmps\/example-b/);
});

test("a configured repo that is no longer live is reported as stale", () => {
  const v = evaluate({
    configured: ["neckarshore-ai/example-a", "neckarshore-ai/example-old"],
    live: ["neckarshore-ai/example-a"],
  });
  assert.equal(v.ok, false);
  assert.deepEqual(v.stale, ["neckarshore-ai/example-old"]);
});

test("EQUAL LENGTHS ARE NOT EQUAL SETS — the case a count check cannot see", () => {
  // Exactly the 2026-08-12 shape: one repo dropped, one added, count unchanged.
  const v = evaluate({
    configured: ["neckarshore-ai/example-a", "neckarshore-ai/example-old"],
    live: ["neckarshore-ai/example-a", "neckarshore-mmps/example-b"],
  });
  assert.equal(v.counts.configured, v.counts.live, "Vorbedingung: gleiche Anzahl");
  assert.equal(v.ok, false, "gleiche Anzahl darf NICHT gruen sein");
  assert.deepEqual(v.missing, ["neckarshore-mmps/example-b"]);
  assert.deepEqual(v.stale, ["neckarshore-ai/example-old"]);
});

test("a rename kept alongside its old slug is caught as a duplicate", () => {
  // `mmp-prod-or-pretend` resolves to `prod-or-pretend`; keeping both entries
  // makes the resolved list carry the same repo twice. Length says 2, truth says 1.
  const v = evaluate({
    configured: ["neckarshore-mmps/prod-or-pretend", "neckarshore-mmps/prod-or-pretend"],
    live: ["neckarshore-mmps/prod-or-pretend"],
  });
  assert.equal(v.ok, false);
  assert.deepEqual(v.duplicates, ["neckarshore-mmps/prod-or-pretend"]);
  assert.match(report(v), /zaehlt zweimal/);
});

test("an archived repo still listed fails even when the sets match", () => {
  const v = evaluate({
    configured: ["neckarshore-ai/example-old"],
    live: ["neckarshore-ai/example-old"],
    archived: ["neckarshore-ai/example-old"],
  });
  assert.deepEqual(v.archivedInConfig, ["neckarshore-ai/example-old"]);
  assert.match(report(v), /Archiviert und trotzdem gelistet/);
});

test("the membership rule is pinned in code, not only in prose", () => {
  assert.deepEqual(
    ORGS,
    [
      "neckarshore-agents",
      "neckarshore-ai",
      "neckarshore-mmps",
      "neckarshore-skills",
      "neckarshore-websites",
      "omnopsis-ai",
    ],
    "Founder-Entscheidung 2026-08-12: genau diese sechs Orgs, keine persoenlichen Accounts",
  );
  assert.deepEqual(EXCLUDED_NAMES, [".github"]);
});

// ---------------------------------------------------------------------------
// Asymmetric verdict (Founder 2026-09-29): "not yet configured" publishes with
// a warning; everything that could make a published number wrong halts.
// ---------------------------------------------------------------------------

test("missing-only does NOT halt — publish with the known set and warn", () => {
  const v = evaluate({
    configured: ["neckarshore-ai/example-a"],
    live: ["neckarshore-ai/example-a", "neckarshore-mmps/example-new"],
  });
  assert.equal(v.ok, false, "not a clean match");
  assert.equal(v.halt, false, "a merely unconfigured live repo must not stop publishing");
  assert.match(report(v), /^WARNUNG:/);
  assert.match(report(v), /\+ neckarshore-mmps\/example-new/);
  assert.doesNotMatch(report(v), /^FAIL/);
});

test("a stale configured repo halts", () => {
  const v = evaluate({
    configured: ["neckarshore-ai/example-a", "neckarshore-ai/example-old"],
    live: ["neckarshore-ai/example-a"],
  });
  assert.equal(v.halt, true);
  assert.match(report(v), /^FAIL/);
});

test("a duplicate halts", () => {
  const v = evaluate({
    configured: ["neckarshore-mmps/prod-or-pretend", "neckarshore-mmps/prod-or-pretend"],
    live: ["neckarshore-mmps/prod-or-pretend"],
  });
  assert.equal(v.halt, true);
});

test("an archived configured repo halts", () => {
  const v = evaluate({
    configured: ["neckarshore-ai/example-old"],
    live: ["neckarshore-ai/example-old"],
    archived: ["neckarshore-ai/example-old"],
  });
  assert.equal(v.halt, true);
});

test("missing PLUS stale (the rename shape) still halts — the stale half wins", () => {
  const v = evaluate({
    configured: ["neckarshore-mmps/mmp-prod-or-pretend"],
    live: ["neckarshore-mmps/prod-or-pretend"],
  });
  assert.equal(v.halt, true);
  assert.match(report(v), /^FAIL/);
});

test("a clean match neither halts nor warns", () => {
  const v = evaluate({ configured: ["neckarshore-ai/example-a"], live: ["neckarshore-ai/example-a"] });
  assert.equal(v.ok, true);
  assert.equal(v.halt, false);
});

// Renamed entries (Founder 2026-11-17, question tool: "Warnen + Ticket").
// GitHub answers an old slug with the new full_name, so the resolved set stays
// right and the published numbers too; only the NAME in stats-config is stale
// (it reaches /repositories and the test page's naming). Seen 2026-11-15
// (run 43709891771): it passed silently. Now it warns and files an issue.
// ---------------------------------------------------------------------------

test("findRenames names an entry whose slug resolves to another full_name", () => {
  const r = findRenames([
    { configured: "neckarshore-mmps/mmp-prod-or-pretend", resolved: "neckarshore-mmps/prod-or-pretend" },
    { configured: "neckarshore-ai/example-a", resolved: "neckarshore-ai/example-a" },
  ]);
  assert.deepEqual(r, [
    { from: "neckarshore-mmps/mmp-prod-or-pretend", to: "neckarshore-mmps/prod-or-pretend" },
  ]);
});

test("findRenames ignores a difference in letter case only", () => {
  assert.deepEqual(
    findRenames([{ configured: "neckarshore-ai/Example-A", resolved: "neckarshore-ai/example-a" }]),
    [],
  );
});

test("findRenames sees a move to another org as a rename", () => {
  assert.deepEqual(
    findRenames([{ configured: "neckarshore-ai/example-c", resolved: "neckarshore-mmps/example-c" }]),
    [{ from: "neckarshore-ai/example-c", to: "neckarshore-mmps/example-c" }],
  );
});

test("a renamed entry does NOT halt — publish, warn, name both slugs", () => {
  const v = evaluate({
    configured: ["neckarshore-mmps/prod-or-pretend"],
    live: ["neckarshore-mmps/prod-or-pretend"],
    renamed: [{ from: "neckarshore-mmps/mmp-prod-or-pretend", to: "neckarshore-mmps/prod-or-pretend" }],
  });
  assert.equal(v.halt, false, "a stale name with correct numbers must not stop publishing");
  assert.equal(v.ok, false, "a stale name is not a clean match");
  const text = report(v);
  assert.match(text, /^WARNUNG:/);
  assert.match(text, /mmp-prod-or-pretend -> neckarshore-mmps\/prod-or-pretend/);
  assert.doesNotMatch(text, /^FAIL/);
});

test("a rename next to a real halt reason is listed in the FAIL report too", () => {
  const v = evaluate({
    configured: ["neckarshore-mmps/prod-or-pretend", "neckarshore-ai/example-old"],
    live: ["neckarshore-mmps/prod-or-pretend"],
    renamed: [{ from: "neckarshore-mmps/mmp-prod-or-pretend", to: "neckarshore-mmps/prod-or-pretend" }],
  });
  assert.equal(v.halt, true);
  assert.match(report(v), /mmp-prod-or-pretend -> neckarshore-mmps\/prod-or-pretend/);
});

test("renamed and unconfigured together: one warning carries both", () => {
  const v = evaluate({
    configured: ["neckarshore-mmps/prod-or-pretend"],
    live: ["neckarshore-mmps/prod-or-pretend", "neckarshore-mmps/example-new"],
    renamed: [{ from: "neckarshore-mmps/mmp-prod-or-pretend", to: "neckarshore-mmps/prod-or-pretend" }],
  });
  assert.equal(v.halt, false);
  const text = report(v);
  assert.match(text, /\+ neckarshore-mmps\/example-new/);
  assert.match(text, /mmp-prod-or-pretend -> /);
});

// ---------------------------------------------------------------------------
// Private repos by number, never by name (Founder 2026-12-22, planning#4708).
// ---------------------------------------------------------------------------

const CONFIG = JSON.parse(readFileSync(new URL("../../stats-config.json", import.meta.url), "utf8"));

test("the committed stats-config.json lists private repos by number only", () => {
  assert.deepEqual(namingProblems(CONFIG), []);
  assert.ok(CONFIG.privateRepos.length > 0, "an empty list would make this test vacuous");
});

test("a private repo listed by name is a problem, and the message does not repeat the name", () => {
  const problems = namingProblems({
    ...CONFIG,
    repos: [...CONFIG.repos, { owner: "neckarshore-ai", name: "example-secret", private: true }],
  });
  assert.equal(problems.length, 1);
  assert.doesNotMatch(problems[0], /example-secret/);
});

test("a number row may carry nothing that names the repo", () => {
  for (const row of [{ id: 1, name: "example-secret" }, { id: 1, note: "example-secret" }, { id: "example-secret" }]) {
    const problems = namingProblems({ ...CONFIG, privateRepos: [row] });
    assert.ok(problems.length > 0, JSON.stringify(row));
    assert.doesNotMatch(problems.join(), /example-secret/);
  }
});

test("labelFor names a repo only when GitHub says it is public", () => {
  assert.equal(labelFor({ id: 7, full_name: "o/pub", private: false }), "o/pub");
  assert.equal(labelFor({ id: 7, full_name: "o/secret", private: true }), "privat:id=7");
  assert.equal(labelFor({ id: 7, full_name: "o/secret" }), "privat:id=7", "unknown visibility counts as private");
});

test("an unlisted private repo is reported by number — no name in the report", () => {
  const listed = { id: 7, full_name: "o/secret-a", private: true };
  const unlisted = { id: 8, full_name: "o/secret-b", private: true };
  const v = evaluate({ configured: [labelFor(listed)], live: [listed, unlisted].map(labelFor) });
  assert.equal(v.halt, false);
  assert.match(report(v), /\+ privat:id=8/);
  assert.doesNotMatch(report(v), /secret/);
});

test("the set gate holds for numbers: one gone, one new, same length — halts", () => {
  const v = evaluate({ configured: ["privat:id=7"], live: ["privat:id=8"] });
  assert.equal(v.counts.configured, v.counts.live);
  assert.equal(v.halt, true);
});

test("a repo listed by name that went private is reported as a changed entry, not a halt", () => {
  const label = labelFor({ id: 7, full_name: "o/was-public", private: true });
  const renamed = findRenames([{ configured: "o/was-public", resolved: label }]);
  const v = evaluate({ configured: [label], live: [label], renamed });
  assert.equal(v.halt, false);
  assert.match(report(v), /o\/was-public -> privat:id=7/);
});

test("resolvedConfig keeps the old one-list shape and adds label and id", () => {
  const out = resolvedConfig({
    startDate: "2026-03-22",
    entries: [
      { entry: { owner: "o", name: "old", private: false }, meta: { id: 1, full_name: "o/pub", private: false } },
      { entry: { id: 7, statsPath: "stats.json", statsRef: "d" }, meta: { id: 7, full_name: "o/secret", private: true } },
    ],
  });
  assert.deepEqual(out, {
    startDate: "2026-03-22",
    repos: [
      { id: 1, owner: "o", name: "pub", label: "o/pub", private: false },
      { id: 7, owner: "o", name: "secret", label: "privat:id=7", private: true, statsPath: "stats.json", statsRef: "d" },
    ],
  });
});

test("only full private slugs are masked — a blanked word in public text would spell the name", () => {
  const metas = [
    { id: 1, full_name: "o/obsidian-word-autopilot", private: false },
    { id: 2, full_name: "o/word", private: true },
    { id: 3, full_name: "o/obsidian", private: true },
  ];
  assert.deepEqual(maskable(metas), ["o/word"], "no bare name, and no slug that sits inside a public one");
});

test("update-stats.yml prints labels, never the slug or the resolved list", () => {
  const yml = readFileSync(new URL("../../.github/workflows/update-stats.yml", import.meta.url), "utf8");
  const code = yml.split("\n").filter((l) => !/^\s*#/.test(l));
  const printing = code.filter((l) => /^\s*(echo|printf)\b/.test(l) && /\$\{?(REPO|NAME|OWNER|CONFIG|STATS_URL|CLONE_URL|META)\b/.test(l));
  assert.deepEqual(
    printing.filter((l) => !/\|\s*jq\b/.test(l) && !/public_slugs\.txt/.test(l)),
    [],
    "a line prints a repo by name; print ${LABEL}",
  );
  assert.ok(!code.some((l) => /\b(aggregate-test-scope\.sh|check-stats-staleness\.mjs) stats-config\.json/.test(l)));
  assert.ok(!code.some((l) => /cat .*RESOLVED/.test(l) && !/CONFIG=\$\(cat/.test(l)));
});

test("the renames handed to the next job never contain a masked name", () => {
  // GitHub drops a job output that contains a masked value, and the issue is then never filed.
  const metas = [
    { id: 7, full_name: "o/was-public", private: true },
    { id: 8, full_name: "o/new-name", private: false },
  ];
  const renamed = findRenames([
    { configured: "o/was-public", resolved: labelFor(metas[0]), row: 3 },
    { configured: "o/old-name", resolved: labelFor(metas[1]), row: 0 },
  ]);
  const out = renamedOutput(renamed);
  assert.equal(out, "repos[3]>privat:id=7 o/old-name>o/new-name");
  for (const slug of maskable(metas)) assert.ok(!out.includes(slug), `masked name in the output: ${slug}`);
});

test("the script hands over nothing but renamedOutput() and labels", () => {
  const code = readFileSync(new URL("../../scripts/check-repo-list.mjs", import.meta.url), "utf8");
  assert.match(code, /const pairs = renamedOutput\(verdict\.renamed\);/);
  assert.match(code, /writeOutput\("renamed", pairs\)/);
  assert.match(code, /resolved: labelFor\(meta\), row \}/);
});
