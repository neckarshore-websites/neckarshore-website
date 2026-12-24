/**
 * Guards the safe class of dependabot-auto-merge.yml: patch and minor merge on green checks,
 * a major never does (neckarshore-planning, docs/reference/dependabot-auto-merge-policy.md).
 * Reads the shipped condition and evaluates it.
 * It does not run the workflow and does not know which checks GitHub requires.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const ROOT = new URL("../../", import.meta.url);
const workflow = readFileSync(new URL(".github/workflows/dependabot-auto-merge.yml", ROOT), "utf8");
const config = readFileSync(new URL(".github/dependabot.yml", ROOT), "utf8");

const conditions = [...workflow.matchAll(/if: >\n([\s\S]*?)\n\s+run: gh pr merge --auto/g)].map((m) => m[1]);

function arms(ecosystem, update, dependency) {
  const outputs = {
    "package-ecosystem": ecosystem,
    "update-type": update && `version-update:semver-${update}`,
    "dependency-type": dependency,
  };
  // `a || (b && c)` is all the condition uses; anything else fails here instead of passing.
  const groups = conditions[0].split("||").map((group) => {
    const m = group.trim().match(/^(?:\(([^()]*)\)|([^()]*))$/);
    assert.ok(m, `unexpected brackets in the condition: ${group.trim()}`);
    return m[1] ?? m[2];
  });
  return groups.some((group) =>
    group.split("&&").every((term) => {
      const m = term.trim().match(/^steps\.meta\.outputs\.([\w-]+) (==|!=) '([^']*)'$/);
      assert.ok(m, `cannot read this part of the condition: ${term.trim()}`);
      assert.ok(m[1] in outputs, `unknown output: ${m[1]}`);
      return (outputs[m[1]] === m[3]) === (m[2] === "==");
    }),
  );
}

test("one merge step, and it carries the condition", () => {
  assert.equal(conditions.length, 1);
  assert.equal(workflow.match(/run: gh pr merge/g).length, 1);
});

for (const [ecosystem, update, dependency, expected] of [
  ["npm_and_yarn", "patch", "direct:production", true],
  ["npm_and_yarn", "minor", "direct:production", true],
  ["npm_and_yarn", "minor", "direct:development", true],
  ["npm_and_yarn", "minor", "indirect", true],
  ["npm_and_yarn", "major", "direct:production", false],
  ["npm_and_yarn", "major", "direct:development", false],
  ["npm_and_yarn", "major", "indirect", false],
  ["npm_and_yarn", "", "direct:production", false],
  ["github_actions", "minor", "direct:production", true],
  ["github_actions", "", "direct:production", true], // a digest bump may carry no update type
  ["github_actions", "major", "direct:production", false],
]) {
  test(`${ecosystem} ${update || "(no update type)"} ${dependency}: ${expected ? "auto" : "manual"}`, () => {
    assert.equal(arms(ecosystem, update, dependency), expected);
  });
}

test("no allow: block, so an indirect update can only be a security update", () => {
  assert.doesNotMatch(config, /^\s*(?:-\s+)?allow:/m);
});
