/**
 * Gate for the read tokens and the push key of the stats pipeline (planning #4961).
 *
 * The scripts run here as shipped, against a fake GitHub that answers like the real one: a token sees
 * the private repos of its own organisation only, everything else is a 404. A script that reaches for
 * the wrong token, or for none, therefore fails here and not in the nightly run.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { EXCLUDED_NAMES, findByNumber, liveSet, ORGS } from "../../scripts/check-repo-list.mjs";
import { measureRow, tokensForRow } from "../../scripts/check-seed-sha-freshness.mjs";
import { parseTokens, tokenFor } from "../../scripts/estate-tokens.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (path) => readFileSync(join(ROOT, path), "utf8");
const TOKENS = Object.fromEntries(ORGS.map((org) => [org, `tok-${org}`]));

// --- the module ---------------------------------------------------------------------------------

test("a missing, unreadable or incomplete map is refused, and no message quotes a token", () => {
  const incomplete = Object.fromEntries(Object.entries(TOKENS).filter(([org]) => org !== "omnopsis-ai"));
  for (const raw of [undefined, "", "tok-secret{", '["tok-secret"]', "null", JSON.stringify(incomplete)]) {
    assert.throws(
      () => parseTokens(raw, ORGS),
      (err) => !/tok-/.test(err.message),
      String(raw),
    );
  }
  assert.throws(() => parseTokens(JSON.stringify(incomplete), ORGS), /omnopsis-ai/);
  assert.throws(() => parseTokens(JSON.stringify({ ...TOKENS, "neckarshore-ai": "" }), ORGS), /neckarshore-ai/);
  assert.deepEqual(parseTokens(JSON.stringify(TOKENS), ORGS), TOKENS);
});

test("each owner gets its own token, an unknown one gets an error instead of an anonymous request", () => {
  assert.equal(tokenFor(TOKENS, "neckarshore-mmps"), "tok-neckarshore-mmps");
  assert.equal(tokenFor(TOKENS, "Neckarshore-MMPs"), "tok-neckarshore-mmps");
  assert.throws(() => tokenFor(TOKENS, "somebody-else"), /somebody-else/);
});

// --- check-repo-list: numbers are looked up, not asked for ----------------------------------------

test("a private repo is found by number across the orgs; archived stays visible, gone halts", () => {
  const all = [
    { id: 1, name: "a", full_name: "o/a", private: true, archived: false },
    { id: 2, name: "b", full_name: "p/b", private: true, archived: true },
    { id: 3, name: EXCLUDED_NAMES[0], full_name: `o/${EXCLUDED_NAMES[0]}`, private: false, archived: false },
  ];
  assert.equal(findByNumber(all, 2).archived, true);
  assert.throws(() => findByNumber(all, 9), /privat:id=9/);
  assert.deepEqual(liveSet(all).map((r) => r.id), [1]);
});

// --- the shipped scripts against a GitHub that separates the organisations ------------------------

const CONFIG = JSON.parse(read("stats-config.json"));

/** The estate as the config describes it; the private repos are spread over all six orgs. */
const ESTATE = [
  ...CONFIG.repos.map((r, i) => ({ id: i + 1, owner: r.owner, name: r.name, private: false, archived: false })),
  ...CONFIG.privateRepos.map((r, i) => ({
    id: r.id,
    owner: ORGS[i % ORGS.length],
    name: `example-secret-${i}`,
    private: true,
    archived: false,
  })),
].map((r) => ({ ...r, full_name: `${r.owner}/${r.name}` }));

const FAKE_GITHUB = `
const estate = JSON.parse(process.env.FAKE_ESTATE);
const answer = (status, body) => new Response(JSON.stringify(body), { status });
globalThis.fetch = async (url, init = {}) => {
  const { pathname } = new URL(url);
  const token = (init.headers?.Authorization ?? "").replace("Bearer tok-", "");
  const org = pathname.match(/^\\/orgs\\/([^/]+)\\/repos$/);
  if (org) return token === org[1] ? answer(200, estate.filter((r) => r.owner === org[1])) : answer(404, {});
  const repo = pathname.match(/^\\/repos\\/([^/]+)\\/([^/]+)(\\/stats\\/commit_activity)?$/);
  const hit = repo && estate.find((r) => r.full_name === repo[1] + "/" + repo[2]);
  if (!hit || (hit.private && token !== hit.owner)) return answer(404, {});
  return answer(200, repo[3] ? [{ week: 1774137600, total: 1 }] : hit);
};
`;

function runScript(script, { tokens = TOKENS, estate = ESTATE, env = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "estate-"));
  const fake = join(dir, "fake-github.mjs");
  writeFileSync(fake, FAKE_GITHUB);
  const resolved = join(dir, "resolved.json");
  const result = spawnSync("node", ["--import", fake, join(ROOT, script)], {
    env: {
      PATH: process.env.PATH,
      FAKE_ESTATE: JSON.stringify(estate),
      STATS_TOKENS: JSON.stringify(tokens),
      STATS_CONFIG_RESOLVED: resolved,
      ...env,
    },
    encoding: "utf8",
  });
  return { exit: result.status, out: result.stdout + result.stderr, resolved };
}

test("check-repo-list reads all six orgs, each with its own token, and resolves every number", () => {
  const { exit, out, resolved } = runScript("scripts/check-repo-list.mjs");
  assert.equal(exit, 0, out);
  assert.match(out, new RegExp(`genau die ${ESTATE.length} lebenden Repos`));
  assert.doesNotMatch(out, /example-secret|tok-/);
  const list = JSON.parse(readFileSync(resolved, "utf8")).repos;
  assert.equal(list.length, ESTATE.length);
  assert.ok(list.every((r) => r.owner && r.name && r.label));
});

test("two swapped tokens stop check-repo-list", () => {
  const swapped = { ...TOKENS, "neckarshore-ai": TOKENS["omnopsis-ai"], "omnopsis-ai": TOKENS["neckarshore-ai"] };
  assert.equal(runScript("scripts/check-repo-list.mjs", { tokens: swapped }).exit, 1);
});

test("a private repo that left the six orgs stops check-repo-list and is named by number", () => {
  const gone = ESTATE.find((r) => r.private);
  const { exit, out } = runScript("scripts/check-repo-list.mjs", { estate: ESTATE.filter((r) => r !== gone) });
  assert.equal(exit, 1);
  assert.match(out, new RegExp(`privat:id=${gone.id}`));
  assert.doesNotMatch(out, /example-secret/);
});

test("both scripts refuse to run without tokens", () => {
  for (const script of ["scripts/check-repo-list.mjs", "scripts/fetch-commit-activity.mjs"]) {
    const { exit, out } = runScript(script, { env: { STATS_TOKENS: "" } });
    assert.equal(exit, 1, script);
    assert.match(out, /STATS_TOKENS fehlt/);
  }
});

// --- the seed watchdog ----------------------------------------------------------------------------

test("a seed row by name uses its org's token, a row by number tries them until one sees it", async () => {
  assert.deepEqual(tokensForRow({ repo: "omnopsis-ai/x" }, TOKENS), ["tok-omnopsis-ai"]);
  const asked = [];
  const github = async (_path, _sha, token) => {
    asked.push(token);
    return token === "tok-neckarshore-mmps" ? { status: 200, aheadBy: 3 } : { status: 404, aheadBy: null };
  };
  assert.equal((await measureRow({ id: 7, audited_sha: "abc" }, TOKENS, github)).aheadBy, 3);
  assert.deepEqual(asked, ["tok-neckarshore-agents", "tok-neckarshore-ai", "tok-neckarshore-mmps"]);
});

test("only a 404 moves on to the next token; a repo nobody sees stays a finding", async () => {
  let calls = 0;
  const limited = async () => (calls++, { status: 403, aheadBy: null, error: "GitHub-API 403" });
  assert.equal((await measureRow({ id: 7, audited_sha: "abc" }, TOKENS, limited)).error, "GitHub-API 403");
  assert.equal(calls, 1);
  const nobody = async () => ({ status: 404, aheadBy: null, error: "GitHub-API 404" });
  assert.equal((await measureRow({ id: 7, audited_sha: "abc" }, TOKENS, nobody)).aheadBy, null);
});

// --- the shipped workflow files -------------------------------------------------------------------

const code = (path) =>
  read(path)
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");

test("no workflow uses a personal token, and the app may only read", () => {
  for (const file of readdirSync(join(ROOT, ".github/workflows"))) {
    assert.doesNotMatch(code(`.github/workflows/${file}`), /secrets\.\w*PAT\b/, file);
  }
  const action = code(".github/actions/estate-read-tokens/action.yml");
  assert.deepEqual([...action.matchAll(/^\s+owner: (\S+)$/gm)].map((m) => m[1]), ORGS);
  assert.equal(action.match(/permission-contents: read$/gm).length, ORGS.length);
  assert.doesNotMatch(action, /permission-\S+: (?!read$)/m);
  const uses = [...action.matchAll(/uses: (\S+)/g)].map((m) => m[1]);
  assert.ok(uses.every((u) => /^actions\/create-github-app-token@[0-9a-f]{40}$/.test(u)), uses.join());
  for (const org of ORGS) assert.match(action, new RegExp(`"${org}": env\\.T_${org.replaceAll("-", "_")}\\b`));
});

test("the push key reaches one step only, and only a run on main gets it", () => {
  const yml = code(".github/workflows/update-stats.yml");
  assert.equal(yml.match(/MAIN_PUSH_DEPLOY_KEY/g).filter(Boolean).length, 1);
  assert.match(yml, /environment: \$\{\{ github\.ref == 'refs\/heads\/main' && 'main-push' \|\| 'estate-read' \}\}/);
  assert.match(yml, /persist-credentials: false/);
  assert.doesNotMatch(yml, /contents: write/);
  assert.doesNotMatch(yml, /git push/, "the push lives in scripts/push-main.sh");
});

test("every job that uses the app's key runs in an environment, so no other branch can read it", () => {
  for (const file of readdirSync(join(ROOT, ".github/workflows"))) {
    const jobs = code(`.github/workflows/${file}`).split(/^ {2}(?=[\w-]+:$)/m);
    for (const job of jobs.filter((j) => j.includes("STATS_APP_PRIVATE_KEY"))) {
      assert.match(job, /^ {4}environment: (estate-read|\$\{\{.*'main-push' \|\| 'estate-read' \}\})/m, file);
    }
  }
});

// --- the shipped push script ----------------------------------------------------------------------

function push({ key = "KEY", curl = `echo '{"ssh_keys":["ssh-ed25519 AAAA"]}'`, git = "exit 0" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "push-"));
  const log = join(dir, "git.log");
  const stub = (name, body) => {
    writeFileSync(join(dir, name), `#!/bin/bash\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  stub("curl", curl);
  stub(
    "git",
    `f=$(sed -E 's/^ssh -i ([^ ]+) .*/\\1/' <<<"$GIT_SSH_COMMAND")
echo "$*" > "${log}"; echo "$GIT_SSH_COMMAND" >> "${log}"
ls -l "$f" | cut -c1-10 >> "${log}"; cat "$f" >> "${log}"; echo "env:\${DEPLOY_KEY:-none}" >> "${log}"
${git}`,
  );
  const result = spawnSync("bash", [join(ROOT, "scripts/push-main.sh")], {
    env: { PATH: `${dir}:${process.env.PATH}`, RUNNER_TEMP: dir, GITHUB_REPOSITORY: "o/r", DEPLOY_KEY: key },
    encoding: "utf8",
  });
  return {
    exit: result.status,
    out: result.stdout + result.stderr,
    log: existsSync(log) ? readFileSync(log, "utf8") : "",
    leftovers: readdirSync(dir).filter((f) => f.startsWith("push-key.")),
  };
}

test("the push goes to main over SSH, with a private key file that is gone afterwards", () => {
  const { exit, out, log, leftovers } = push();
  assert.equal(exit, 0, out);
  assert.match(log, /push git@github\.com:o\/r\.git HEAD:main/);
  assert.match(log, /StrictHostKeyChecking=yes/);
  assert.match(log, /^-rw-------$/m);
  assert.match(log, /^KEY$/m);
  assert.match(log, /^env:none$/m, "git and its children must not inherit the key");
  assert.doesNotMatch(out, /KEY/);
  assert.deepEqual(leftovers, []);
});

test("no key, no host keys or a refused push: the step fails and leaves no key behind", () => {
  const noKey = push({ key: "" });
  assert.equal(noKey.exit, 1);
  assert.equal(noKey.log, "", "git must not be reached");
  const noHosts = push({ curl: `echo '{"ssh_keys":[]}'` });
  assert.equal(noHosts.exit, 1);
  assert.equal(noHosts.log, "");
  const refused = push({ git: "exit 1" });
  assert.equal(refused.exit, 1);
  assert.deepEqual([...noHosts.leftovers, ...refused.leftovers], []);
});

test("the push script is executable", () => {
  assert.ok(statSync(join(ROOT, "scripts/push-main.sh")).mode & 0o100);
});
