/**
 * Gate for the separation of the stats pipeline into three jobs (planning #4961, James' condition 1).
 *
 * The deploy key for main does not expire and passes the required checks. The job that computes the
 * numbers runs npm packages and clones every repository, so the two must never share a runner. These
 * tests read the SHIPPED workflow and run the SHIPPED takeover script on real git repositories.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** What the daily run publishes, sorted. */
const FIVE = [
  "commit-activity.json",
  "estate-test-scope-history.jsonl",
  "estate-test-scope.json",
  "repositories.json",
  "stats.json",
];

/** A file without its comment lines. */
const code = (path) =>
  readFileSync(join(ROOT, path), "utf8")
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");

/** The jobs of a workflow, by name. */
const jobsOf = (file) =>
  Object.fromEntries(
    code(`.github/workflows/${file}`)
      .split(/^jobs:$/m)[1]
      .split(/^ {2}(?=[\w-]+:$)/m)
      .slice(1)
      .map((job) => [job.match(/^[\w-]+/)[0], job]),
  );

const stepsOf = (job) => job.split(/^ {6}- /m).slice(1);

// --- the shipped workflow -------------------------------------------------------------------------

/**
 * The whole job, word for word, without comments and with the pinned commits left out. A new step, runner,
 * container, permission or variable (BASH_ENV would run code before the script) has to come past this text.
 */
const PUBLISH_JOB = `publish:
    needs: update-stats
    if: github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    environment: main-push
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@<commit>
        with:
          ref: main
          persist-credentials: false
      - uses: actions/download-artifact@<commit>
        with:
          name: stats-files
          path: \${{ runner.temp }}/stats-files
      - name: Commit the five files
        id: commit
        env:
          STATS_FILES: \${{ runner.temp }}/stats-files
        run: bash scripts/take-stats-files.sh "$STATS_FILES"
      - name: Push to main
        if: steps.commit.outputs.changed == 'true'
        env:
          DEPLOY_KEY: \${{ secrets.MAIN_PUSH_DEPLOY_KEY }}
        run: bash scripts/push-main.sh`;

test("the push key sits alone: the last step of one job, which runs nothing foreign", () => {
  const { publish, ...others } = jobsOf("update-stats.yml");
  assert.deepEqual(Object.keys(others), ["update-stats", "report"]);
  const text = publish
    .replace(/@[0-9a-f]{40}\b/g, "@<commit>")
    .replace(/\s+#.*$/gm, "")
    .replace(/\n\s*(?=\n|$)/g, "");
  assert.equal(text, PUBLISH_JOB);
  for (const script of ["take-stats-files.sh", "push-main.sh"]) {
    assert.doesNotMatch(code(`scripts/${script}`), /\b(npm|npx|node|tsx|apt|apt-get|pip|clone|source|eval)\b/, script);
  }
});

test("nothing set for the whole workflow reaches the job with the push key", () => {
  const keys = [...code(".github/workflows/update-stats.yml").matchAll(/^([^\s#][^:]*):/gm)].map((m) => m[1]);
  assert.deepEqual(keys, ["name", "on", "concurrency", "permissions", "jobs"]);
});

test("the push key and its environment are named once each, in no other workflow or action", () => {
  const files = readdirSync(join(ROOT, ".github"), { recursive: true }).filter((f) => /\.ya?ml$/.test(f));
  // In backticks it is the text of an issue, not a setting.
  for (const word of [/MAIN_PUSH_DEPLOY_KEY/g, /(?<!`)main-push/g]) {
    const found = files.flatMap((f) => (code(`.github/${f}`).replace(/\s#.*$/gm, "").match(word) ?? []).map(() => f));
    assert.deepEqual(found, ["workflows/update-stats.yml"], String(word));
  }
});

test("the job that computes only reads, and hands over the five public files and nothing else", () => {
  const compute = jobsOf("update-stats.yml")["update-stats"];
  assert.doesNotMatch(compute, /: write$/m);
  assert.doesNotMatch(compute, /scripts\/(push-main|take-stats-files)\.sh/);
  const uploads = stepsOf(compute).filter((s) => s.includes("actions/upload-artifact@"));
  assert.equal(uploads.length, 1);
  assert.equal(stepsOf(compute).at(-1), uploads[0], "the handover comes after every check");
  assert.deepEqual([...uploads[0].matchAll(/^ {12}(\S+)$/gm)].map((m) => m[1]), FIVE.map((f) => `public/${f}`));
});

test("no job token may write to the repository, and no checkout leaves a token behind", () => {
  const yml = code(".github/workflows/update-stats.yml");
  assert.doesNotMatch(yml, /contents: write/);
  assert.equal(yml.match(/persist-credentials: false/g).length, yml.match(/actions\/checkout@/g).length);
});

test("the report covers a red, cancelled or skipped job, runs on main only and holds no key", () => {
  const { report } = jobsOf("update-stats.yml");
  assert.match(report, /^ {4}needs: \[update-stats, publish\]$/m);
  assert.match(report, /^ {4}if: always\(\) && github\.ref == 'refs\/heads\/main'$/m);
  assert.doesNotMatch(report, /^ {4}environment:/m);
  assert.match(
    report,
    /RUN_RESULT: \$\{\{ needs\.update-stats\.result != 'success' && needs\.update-stats\.result \|\| needs\.publish\.result \}\}/,
  );
  assert.match(report, /name: Ausfall melden\n {8}if: failure\(\) \|\| env\.RUN_RESULT != 'success'\n/);
  // Both the issue and the ping judge the whole run, not only this job.
  const judged = /JOB_STATUS: \$\{\{ env\.RUN_RESULT != 'success' && env\.RUN_RESULT \|\| job\.status \}\}/g;
  assert.equal(report.match(judged).length, 2);
});

test("every job that uses the app's key runs in estate-read, so no other branch can read it", () => {
  const holders = [];
  for (const file of readdirSync(join(ROOT, ".github/workflows"))) {
    for (const [name, job] of Object.entries(jobsOf(file))) {
      if (!job.includes("STATS_APP_PRIVATE_KEY")) continue;
      holders.push(file);
      assert.match(job, /^ {4}environment: estate-read\b/m, `${file}: ${name}`);
    }
  }
  assert.deepEqual(holders.sort(), ["seed-sha-watchdog.yml", "update-stats.yml"]);
});

// --- the shipped takeover script ------------------------------------------------------------------

/** A checkout of main and an artifact next to it; `change` tampers with the artifact. */
function take(change = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), "take-"));
  const repo = join(dir, "repo");
  const artifact = join(dir, "artifact");
  mkdirSync(join(repo, "public"), { recursive: true });
  mkdirSync(artifact);
  for (const f of FIVE) {
    writeFileSync(join(repo, "public", f), '{"n":1}\n');
    writeFileSync(join(artifact, f), f.endsWith(".jsonl") ? '{"n":1}\n{"n":2}\n' : '{"n":2}\n');
  }
  const git = (...args) => {
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-q", "-m", "start");
  change(artifact);
  const output = join(dir, "output");
  writeFileSync(output, "");
  const result = spawnSync("bash", [join(ROOT, "scripts/take-stats-files.sh"), artifact], {
    cwd: repo,
    env: { PATH: process.env.PATH, HOME: dir, GITHUB_OUTPUT: output },
    encoding: "utf8",
  });
  return {
    exit: result.status,
    out: result.stdout + result.stderr,
    output: readFileSync(output, "utf8"),
    commits: git("log", "--format=%an: %s").split("\n"),
    files: git("show", "--name-only", "--format=", "HEAD").split("\n"),
    dirty: git("status", "--porcelain"),
  };
}

test("five sound files become one commit with exactly these files", () => {
  const r = take();
  assert.equal(r.exit, 0, r.out);
  assert.equal(r.output, "changed=true\n");
  assert.deepEqual(r.commits, ["github-actions[bot]: chore: update daily stats", "t: start"]);
  assert.deepEqual(r.files, FIVE.map((f) => `public/${f}`));
  assert.equal(r.dirty, "");
});

test("unchanged numbers make no commit, and the last step is told so", () => {
  const r = take((a) => FIVE.forEach((f) => writeFileSync(join(a, f), '{"n":1}\n')));
  assert.equal(r.exit, 0, r.out);
  assert.equal(r.output, "changed=false\n");
  assert.equal(r.commits.length, 1);
});

test("a tampered artifact is refused as a whole: nothing committed, nothing copied", () => {
  const replaceStats = (make) => (a) => {
    rmSync(join(a, "stats.json"));
    make(join(a, "stats.json"));
  };
  const cases = {
    "a sixth file": (a) => writeFileSync(join(a, "push-main.sh"), "echo stolen"),
    "a hidden file": (a) => writeFileSync(join(a, ".gitattributes"), "* filter=x"),
    "a directory more": (a) => mkdirSync(join(a, "scripts")),
    "a missing file": replaceStats(() => {}),
    "a link instead of a file": replaceStats((f) => symlinkSync(join(ROOT, "package.json"), f)),
    "a directory instead of a file": replaceStats((f) => mkdirSync(f)),
    "an empty file": (a) => writeFileSync(join(a, "stats.json"), ""),
    "no JSON": (a) => writeFileSync(join(a, "repositories.json"), "<html>"),
    "a history line that is no object": (a) => writeFileSync(join(a, "estate-test-scope-history.jsonl"), '{"n":1}\n7\n'),
    "a history line with two objects": (a) => writeFileSync(join(a, "estate-test-scope-history.jsonl"), '{"n":1}{"n":2}\n'),
    "a history object over two lines": (a) => writeFileSync(join(a, "estate-test-scope-history.jsonl"), '{"n":1,\n"m":2}\n'),
    "no artifact": (a) => rmSync(a, { recursive: true }),
  };
  for (const [name, change] of Object.entries(cases)) {
    const r = take(change);
    assert.equal(r.exit, 1, name);
    assert.match(r.out, /::error::/, name);
    assert.equal(r.output, "", name);
    assert.equal(r.commits.length, 1, name);
    assert.equal(r.dirty, "", name);
  }
});

test("a file the site's JSON.parse would refuse does not pass", () => {
  // jq reads all of these, which is why it cannot be the only judge.
  const broken = {
    "two objects": '{"n":1}\n{"n":2}\n',
    "a byte order mark": '\uFEFF{"n":2}\n',
    ...Object.fromEntries(["NaN", "-Infinity", ".5", "5.", "+5", "05"].map((n) => [`the number ${n}`, `{"s":"x","n":[${n}]}\n`])),
  };
  for (const [name, text] of Object.entries(broken)) {
    assert.throws(() => JSON.parse(text), name);
    for (const file of name === "two objects" ? ["stats.json"] : ["stats.json", "estate-test-scope-history.jsonl"]) {
      const r = take((a) => writeFileSync(join(a, file), file.endsWith(".jsonl") ? `{"n":1}\n${text}` : text));
      assert.equal(r.exit, 1, `${name} in ${file}`);
      assert.match(r.out, /kein gueltiges JSON/, `${name} in ${file}`);
      assert.equal(r.commits.length, 1, `${name} in ${file}`);
    }
  }
});

test("sound numbers and words in quotes pass", () => {
  const text = '{"a":[0,-0.5,1e3,2.5E-7,true,false,null],"b":"NaN, +5, \\"05\\" {.5}","c":{}}\n';
  JSON.parse(text);
  const r = take((a) => FIVE.forEach((f) => writeFileSync(join(a, f), text)));
  assert.equal(r.exit, 0, r.out);
});

test("the files on main today pass the takeover", () => {
  const r = take((a) => FIVE.forEach((f) => writeFileSync(join(a, f), readFileSync(join(ROOT, "public", f)))));
  assert.equal(r.exit, 0, r.out);
  assert.equal(r.output, "changed=true\n");
});

test("the takeover script is executable", () => {
  assert.ok(statSync(join(ROOT, "scripts/take-stats-files.sh")).mode & 0o100);
});
