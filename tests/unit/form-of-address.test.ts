/**
 * One way to address readers (Founder 2027-01-01: "Sie, du nur bei Apps").
 * Company pages say "Sie", app and tool pages say "du". Nobody says "ihr".
 *
 * Not covered: an imperative without a pronoun ("Schreib mir"), and the blog,
 * whose closing question to the readers keeps its "ihr".
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PRODUCT_FAQS } from "../../src/lib/product-faqs";

const ROOT = join(import.meta.dirname, "../..");

const DU = /(?<![\p{L}\d])([Dd]u|[Dd]ich|[Dd]ir|[Dd]ein(e|er|em|en|es)?)(?![\p{L}\d])/gu;
/**
 * "ihr" counts only before a verb in -t ("ihr entscheidet"): "ihr Modell" is a possessive, and so is
 * "Ihr selbst gehostetes Modell". The words in -t that are no verbs are named and
 * skipped ("ihr selbst hostet" is an address again); add one when it is missing.
 */
const IHR = /(?<![\p{L}\d])([Ee]uch|[Ee]uer|[Ee]ure[rmns]?|[Ii]hr(?= (?:(?:erst|fast|jetzt|längst|meist|nicht|oft|selbst|sonst|zuerst|zuletzt) )*(?!(?:erst|fast|jetzt|längst|meist|nicht|oft|selbst|sonst|zuerst|zuletzt)(?!\p{L}))\p{Ll}+t(?!\p{L})))(?![\p{L}\d])/gu;

function visible(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, " ").replace(/\s+/g, " ");
}
const read = (path: string) => visible(readFileSync(join(ROOT, path), "utf8"));
const hits = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((m) => text.slice(Math.max(0, m.index - 30), m.index + 30));

test("company pages address the reader as 'Sie'", () => {
  for (const path of ["src/app/page.tsx", "src/app/ki-beratung/page.tsx", "src/app/ki-fahrplan/page.tsx", "src/app/products/omnopsis/page.tsx", "src/components/ContactForm.tsx"]) {
    const text = read(path);
    assert.deepEqual([...hits(text, DU), ...hits(text, IHR)], [], path);
  }
  const faq = PRODUCT_FAQS.omnopsis.map((f) => `${f.q} ${f.a}`).join(" ");
  assert.ok(faq.length > 500, "the Omnopsis questions were not found");
  assert.deepEqual([...hits(faq, DU), ...hits(faq, IHR)], [], "Omnopsis FAQ");
});

test("no page, product text or component says 'ihr' to the reader", () => {
  const files = ["src/app", "src/lib", "src/components", "src/content/products", "src/content/websites"].flatMap((dir) =>
    readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" })
      .filter((f) => /\.(tsx?|md)$/.test(f) && !/\.test\./.test(f))
      .map((f) => `${dir}/${f}`),
  );
  assert.ok(files.length > 50, `only ${files.length} files read`);
  for (const path of files) assert.deepEqual(hits(read(path), IHR), [], path);
});

test("the patterns tell an address from a possessive", () => {
  assert.equal(hits("Ihr entscheidet, und eure Daten bleiben bei euch.", IHR).length, 3);
  for (const text of ["ihr selbst hostet", "ihr jetzt entscheidet", "wenn ihr nicht wollt", "ihr oft fragt"]) {
    assert.equal(hits(text, IHR).length, 1, text);
  }
  assert.equal(hits("Ihr selbst gehostetes Modell, Ihr meist genutztes Werkzeug.", IHR).length, 0);
  assert.equal(hits("Ihr Projekt, ihr KI-Modell, neue Daten, teurer.", IHR).length, 0);
  assert.equal(hits("Du gibst dein Repo an.", DU).length, 2);
  assert.equal(hits("durch die Direktion, dirigieren", DU).length, 0);
});
