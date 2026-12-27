/**
 * Unit tests for scripts/check-private-slug-leak.sh — the durable #267 privacy gate.
 *
 * The gate fails a PR if a slug of our orgs that is not LIVE-public (public/repositories.json)
 * appears raw in any SERVED artifact under public/. It is the systemic guard for the leak class
 * that recurred one surface removed (#94/#95). Since planning#4708 no private name stands in this
 * repo to compare against, so the gate asks the reversed question. Locked here:
 *
 *   1. GREEN on the committed tree.
 *   2. DETECTS a slug that is not live-public, one that no file here lists included (exit 1).
 *   3. The output names file and line, never the slug: the CI log is public.
 *   4. ALLOWS live-public slugs, product names and "privates Repo".
 *
 * Run: npm run test:unit   (also runnable standalone: npm run check:privacy)
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ORGS } from "../../scripts/check-repo-list.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const SCRIPT = path.join(ROOT, "scripts", "check-private-slug-leak.sh");

/** Run the gate against `scanDir` (default: the repo's real public/). Returns {status, stdout, stderr}. */
function runGate(scanDir) {
  const args = [SCRIPT];
  if (scanDir) args.push(scanDir);
  return spawnSync("bash", args, { cwd: ROOT, encoding: "utf-8" });
}

/** Write a single served-file fixture containing `content` into a fresh temp dir; return the dir. */
function fixtureDir(content, name = "served.json") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "privacy-gate-"));
  fs.writeFileSync(path.join(dir, name), content);
  return dir;
}

test("GREEN: the committed public/ surface has no private slug (gate passes)", () => {
  const res = runGate();
  assert.equal(res.status, 0, `gate should pass on the committed tree:\n${res.stdout}\n${res.stderr}`);
});

test("DETECTS: a slug nobody has listed fails the gate, and the log does not repeat it", () => {
  const dir = fixtureDir('{"per_repo":[{"repo":"neckarshore-ai/example-unlisted-private","total":30}]}');
  try {
    const res = runGate(dir);
    assert.equal(res.status, 1, "a slug that is not live-public must fail the gate");
    assert.match(res.stderr, /served\.json:1/, "file and line are reported");
    assert.doesNotMatch(res.stdout + res.stderr, /example-unlisted-private/, "the slug itself is not");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("DETECTS: a private slug that merely starts like a public one", () => {
  const dir = fixtureDir('{"a":"neckarshore-mmps/trustscope","b":"neckarshore-mmps/trustscope-internal"}');
  try {
    assert.equal(runGate(dir).status, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the gate's org list is the membership rule of check-repo-list.mjs", () => {
  const line = fs.readFileSync(SCRIPT, "utf-8").match(/^ORGS='([^']+)'$/m);
  assert.deepEqual(line[1].split("|"), ORGS);
});

test("DETECTS: a named_private product's RAW slug still fails (it must render as its product name)", () => {
  const dir = fixtureDir('{"per_repo":[{"repo":"omnopsis-ai/omnopsis-backend","total":588}]}');
  try {
    const res = runGate(dir);
    assert.equal(res.status, 1, "omnopsis-backend raw slug must fail — the page shows 'Omnopsis'");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ALLOWED: a public slug and a product display-name never trip the gate", () => {
  const dir = fixtureDir(
    '{"per_repo":[{"repo":"neckarshore-websites/goldoni-website"},{"repo":"Omnopsis"},{"repo":"privates Repo"}],"text":"see neckarshore-ai/live-checks."}',
  );
  try {
    const res = runGate(dir);
    assert.equal(res.status, 0, `public slug + product name + anonymized label are all fine:\n${res.stderr}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("FORMERLY PUBLIC: allowed in the history file only, and only when listed", () => {
  // Run against a copy of the repo's list without the repo, as on the day it leaves.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "privacy-gate-root-"));
  try {
    fs.mkdirSync(path.join(root, "scripts"));
    fs.mkdirSync(path.join(root, "public"));
    fs.copyFileSync(SCRIPT, path.join(root, "scripts", "gate.sh"));
    const live = { repos: [{ owner: "neckarshore-ai", name: "live-checks" }] };
    fs.writeFileSync(path.join(root, "public/repositories.json"), JSON.stringify(live));
    const run = (file, slug) => {
      const dir = fixtureDir(JSON.stringify({ per_repo: { [slug]: 14 } }), file);
      const res = spawnSync("bash", [path.join(root, "scripts/gate.sh"), dir], { encoding: "utf-8" });
      fs.rmSync(dir, { recursive: true, force: true });
      return res.status;
    };
    const left = "neckarshore-websites/grafowerk-website";
    assert.equal(run("estate-test-scope-history.jsonl", left), 0, "listed, in the history");
    assert.equal(run("estate-test-scope.json", left), 1, "listed, but in a file about today");
    assert.equal(run("estate-test-scope-history.jsonl", "neckarshore-ai/example-unlisted"), 1, "not listed");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
