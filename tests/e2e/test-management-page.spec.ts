import { type Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import fs from "node:fs";
import path from "node:path";

/**
 * /test-management — "Wie ich teste" detail surface (backlog #245, UD5 Front-10).
 *
 * Verifies the page is DATA-BOUND to the same single source as the homepage tile
 * (public/estate-test-scope.json) — never a second hardcoded figure that can drift — and
 * holds the honesty guardrails (EXACT aggregate + load-bearing "+" per the 2026-07-10 Founder
 * directive, backed by a dated audited_floor when it exceeds Σ per_repo). Since #370 (Founder
 * order 2026-11-14) the table lists EVERY repository with tests, split by test level, and the
 * levels are totalled; the old Top-N rollup is retired. Since variant B (Founder-approved
 * 2026-11-14) the table is grouped and collapsible. Also checks the test-purpose list and the
 * /tests→/test-management 308.
 */

const ROUTE = "/test-management";

function loadScope() {
  const raw = JSON.parse(
    fs.readFileSync(
      path.join(process.cwd(), "public", "estate-test-scope.json"),
      "utf-8",
    ),
  );
  return {
    total: raw.total as number,
    repos: raw.repos as number,
    floor: Boolean(raw.floor),
    per_repo: (raw.per_repo ?? []) as {
      repo: string;
      total: number;
      byType?: Record<string, number>;
    }[],
    byType: (raw.byType ?? {}) as Record<string, number>,
    untyped_total: (raw.untyped_total ?? 0) as number,
    // Optional audited floor (Founder directive 2026-07-10): when the headline exceeds Σ per_repo,
    // this dated + sourced field is the ONLY legitimate reason (TC-CNT-085).
    audited_floor: (raw.audited_floor ?? null) as {
      total: number;
      audited: string;
      source: string;
      applied: boolean;
    } | null,
  };
}

/** The live public-repo set — the same single source the withholder keeps named (#94/#525). */
function publicRepoSet(): Set<string> {
  const raw = JSON.parse(
    fs.readFileSync(
      path.join(process.cwd(), "public", "repositories.json"),
      "utf-8",
    ),
  );
  return new Set(
    (raw.repos ?? []).map(
      (r: { owner: string; name: string }) => `${r.owner}/${r.name}`,
    ),
  );
}

/**
 * High-sensitivity private repo SLUGS that must NEVER reach the public /test-management surface.
 * Post disclosure-config (Pass-2a): the 4 approved private products are DISCLOSED by product name
 * (Omnopsis/Phonesis) but their raw slug is still forbidden — omnopsis-backend/-frontend render as
 * "Omnopsis", never "omnopsis-backend". A curated canary, not the full private set: a hit here is a
 * real privacy regression. A repo legitimately going public is a deliberate review trigger.
 */
const PRIVATE_CANARIES = [
  "omnopsis-backend",
  "snakeoil-check",
  "omnopsis-frontend",
  "observatory",
];

/** The disclosure allow-list: named_private slugs + slug→product-name display map (Pass-2a). */
function loadDisclosureConfig(): {
  named_private: string[];
  display_overrides: Record<string, string>;
} {
  return JSON.parse(
    fs.readFileSync(
      path.join(process.cwd(), "disclosure-config.json"),
      "utf-8",
    ),
  );
}

async function ldNodes(page: Page): Promise<Record<string, unknown>[]> {
  const blocks = page.locator('script[type="application/ld+json"]');
  const count = await blocks.count();
  const nodes: Record<string, unknown>[] = [];
  for (let i = 0; i < count; i++) {
    const txt = await blocks.nth(i).textContent();
    if (txt) {
      const parsed = JSON.parse(txt);
      nodes.push(
        ...((parsed["@graph"] ?? [parsed]) as Record<string, unknown>[]),
      );
    }
  }
  return nodes;
}

test.describe("Content surface — /test-management (KI-Testen detail)", () => {
  test("TC-CNT-068: 200, single H1, canonical, WebPage JSON-LD with its own @id", async ({
    page,
  }) => {
    const res = await page.goto(ROUTE);
    expect(res?.status()).toBe(200);
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      "https://neckarshore.ai/test-management",
    );
    const webpages = (await ldNodes(page)).filter(
      (n) => n["@type"] === "WebPage",
    );
    expect(webpages.length).toBeGreaterThanOrEqual(1);
    expect(
      webpages.some(
        (w) => w["@id"] === "https://neckarshore.ai/test-management#webpage",
      ),
    ).toBe(true);
  });

  test("TC-CNT-069: headline number is data-bound to estate-test-scope.json (exact + '+')", async ({
    page,
  }) => {
    const scope = loadScope();
    // Exact figure (Founder directive 2026-07-10 — round-down framing retired) + load-bearing "+".
    const expected =
      scope.total.toLocaleString("de-DE") + (scope.floor ? "+" : "");

    await page.goto(ROUTE);
    const main = page.locator("main");
    // Same single source as the tile → no second literal that can drift.
    await expect(main).toContainText(`${expected} automatisierte Tests`);
    await expect(main).toContainText(`${scope.repos} meiner Repositories`);
  });

  test("TC-CNT-070: public-safe — phonesis absent; runner-counted + re-check passage present", async ({
    page,
  }) => {
    await page.goto(ROUTE);
    const body = (await page.locator("main").textContent()) ?? "";
    // Hard guardrail: the private SLUG never reaches the public surface. Post disclosure-config the
    // PRODUCT name "Phonesis" is Founder-approved (it would render by name IF phonesis-voicebank
    // ever gains test-scope data — it has none today), so the privacy line is the slug, not the word.
    expect(body).not.toContain("phonesis-voicebank");
    // The GEO-citable method passage (the lever #246 points at).
    expect(body).toContain("Test-Runner");
    expect(body).toContain("grep");
    expect(body).toContain("gegengeprüft"); // the re-check method, framed generically
  });

  test("TC-CNT-112: block 3 explains the repositories without a count, sums read from the data (#370)", async ({
    page,
  }) => {
    await page.goto(ROUTE);
    const read = (f: string) =>
      JSON.parse(
        fs.readFileSync(path.join(process.cwd(), "public", f), "utf-8"),
      );
    const all = read("stats.json").repos as number;
    const counted = read("estate-test-scope.json").repos as number;
    const reasons = read("test-scope-reasons.json") as {
      groups: { key: string; rows: unknown[]; private_count: number }[];
    };
    const section = page.locator("[data-scope-reasons]");
    await expect(section.getByRole("heading", { level: 2 })).toContainText(
      String(all - counted),
    );
    for (const g of reasons.groups) {
      await expect(
        section.locator(`[data-reason-group="${g.key}"] h3`),
      ).toContainText(String(g.rows.length + g.private_count));
    }
    await expect(section.locator("[data-reasons-mismatch]")).toHaveCount(0);
    expect((await section.textContent()) ?? "").not.toContain(
      "phonesis-voicebank",
    );
  });

  test("TC-CNT-071: grouped table lists every repository with tests, split by level (#370, variant B)", async ({
    page,
  }) => {
    await page.goto(ROUTE);
    const scope = loadScope();
    const table = page.locator("[data-repo-breakdown] table");
    await expect(table).toBeVisible();
    // Repository · Unit · Integration · End-to-End · Andere · Gesamt (Typ and Smoke retired).
    const head = (await table.locator("thead").textContent()) ?? "";
    for (const h of [
      "Repository",
      "Unit",
      "Integration",
      "End-to-End",
      "Andere",
      "Gesamt",
    ]) {
      expect(head).toContain(h);
    }
    expect(head).not.toContain("Typ");
    expect(head).not.toContain("Smoke");
    // Every named repository is a row; the withheld ones are summed into ONE line. Collapsed
    // groups still render their rows (hidden), so crawlers and no-JS readers get all of them.
    const withheld = scope.per_repo.filter(
      (r) => r.repo === "privates Repo",
    ).length;
    const rows = table.locator("tr[data-repo-row]");
    await expect(rows).toHaveCount(
      scope.per_repo.length - withheld + (withheld > 0 ? 1 : 0),
    );
    if (withheld > 0) {
      await expect(table).toContainText(
        withheld === 1
          ? "1 privates Repository"
          : `${withheld} private Repositories`,
      );
    }
    const totals = (await rows.locator("td:last-child").allTextContents()).map(
      (t) => Number(t.replace(/\./g, "")),
    );
    expect(totals.reduce((s, n) => s + n, 0)).toBe(scope.total);
    // The grand total repeats the headline, with its "+".
    const headline =
      scope.total.toLocaleString("de-DE") + (scope.floor ? "+" : "");
    await expect(table.locator("[data-grand-total]")).toHaveText(headline);
    // A row without a split says so instead of showing zeros.
    const unsplitNamed = scope.per_repo.filter(
      (r) =>
        r.repo !== "privates Repo" && Object.keys(r.byType ?? {}).length === 0,
    ).length;
    await expect(table.locator("td[data-unsplit]")).toHaveCount(unsplitNamed);
    const tableText = (await table.textContent()) ?? "";
    // Shared display names are told apart; raw private slugs never appear.
    expect(tableText).toContain("1\u00a0von\u00a0");
    expect(tableText).not.toContain("clearpath-52");
    expect(tableText).not.toContain("privates Repo ");
  });

  test("TC-CNT-111: groups open and close; MMPs and websites start open", async ({
    page,
  }) => {
    await page.goto(ROUTE);
    const mmp = page.locator('[data-test-group="mmp"]');
    const skills = page.locator('[data-test-group="skill"]');
    await expect(mmp.locator("button")).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await expect(mmp.locator("tr[data-repo-row]").first()).toBeVisible();
    await expect(skills.locator("button")).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await expect(skills.locator("tr[data-repo-row]").first()).toBeHidden();
    await skills.locator("button").click();
    await expect(skills.locator("button")).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await expect(skills.locator("tr[data-repo-row]").first()).toBeVisible();
  });

  test("TC-CNT-109: the level bar and legend are data-bound and sum to the headline (#370)", async ({
    page,
  }) => {
    const scope = loadScope();
    const typed = Object.values(scope.byType).reduce((s, n) => s + n, 0);
    // The invariant the page asserts at build time, checked on the data the e2e run serves.
    expect(typed + scope.untyped_total).toBe(scope.total);

    await page.goto(ROUTE);
    const block = page.locator("[data-level-totals]");
    const main3 =
      (scope.byType.unit ?? 0) +
      (scope.byType.integration ?? 0) +
      (scope.byType.e2e ?? 0);
    const expected: Record<string, [string, number]> = {
      unit: ["Unit", scope.byType.unit ?? 0],
      integration: ["Integration", scope.byType.integration ?? 0],
      e2e: ["End-to-End", scope.byType.e2e ?? 0],
      andere: ["Andere", scope.total - main3],
    };
    for (const [key, [label, n]] of Object.entries(expected)) {
      const item = block.locator(`li[data-level="${key}"]`);
      await expect(item).toContainText(label);
      await expect(item).toContainText(n.toLocaleString("de-DE"));
    }
    const headline =
      scope.total.toLocaleString("de-DE") + (scope.floor ? "+" : "");
    await expect(block.locator("[data-headline-total]")).toHaveText(headline);
    await expect(block).toContainText("Täglich automatisch aktualisiert");
    await expect(block.locator("[data-stand]")).toContainText("Uhr");
  });

  test("TC-CNT-110: the overtaken sentences are gone (#370 corrections 1 and 3)", async ({
    page,
  }) => {
    await page.goto(ROUTE);
    const body = (await page.locator("main").textContent()) ?? "";
    // The figure is exact since the Founder directive of 2026-07-10, not rounded down.
    expect(body).not.toContain("nach unten");
    expect(body).not.toContain("gerundet");
    // The level split exists now.
    expect(body).not.toContain("nur teilweise verfügbar");
    expect(body).toContain("exakte Zahl");
  });

  test("TC-CNT-074: 'Was abgedeckt ist' separates counted levels from test purposes (#370)", async ({
    page,
  }) => {
    await page.goto(ROUTE);
    const main = page.locator("main");
    // No count of purposes in the text (Engels' wording rule 1, #370): the list speaks for itself.
    await expect(main).not.toContainText("13 Testarten");
    // Plain text, not chips: they looked clickable and were not (design critique 2026-11-14).
    const texts = (
      (await page.locator("[data-purposes]").textContent()) ?? ""
    ).split(" · ");
    expect(texts.length).toBeGreaterThan(0);
    for (const level of ["Unit", "Integration", "End-to-End", "Smoke"]) {
      expect(texts).not.toContain(level);
    }
    for (const t of ["Accessibility", "Security", "SEO/GEO"])
      expect(texts).toContain(t);
    // A→Z, case-insensitive (global sorting rule).
    expect(texts).toEqual(
      [...texts].sort((a, b) =>
        a.localeCompare(b, "de", { sensitivity: "base" }),
      ),
    );
  });

  test("TC-CNT-072: sitemap lists /test-management", async ({ request }) => {
    const xml = await (await request.get("/sitemap.xml")).text();
    expect(xml).toContain("https://neckarshore.ai/test-management");
    // the short-lived old path must NOT be a sitemap entry.
    expect(xml).not.toContain("<loc>https://neckarshore.ai/tests</loc>");
  });

  test("TC-CNT-075: /tests permanently redirects to /test-management (308)", async ({
    request,
  }) => {
    const res = await request.get("/tests", { maxRedirects: 0 });
    expect([301, 308]).toContain(res.status());
    expect(res.headers()["location"]).toBe("/test-management");
  });

  test("TC-CNT-073: homepage Tests tile links to /test-management with a 'mehr' cue", async ({
    page,
  }) => {
    await page.goto("/");
    const link = page.locator('a[data-track="stats_tests_detail"]');
    await expect(link).toHaveAttribute("href", "/test-management");
    await expect(link).toContainText("Automatisierte Tests");
    // The repo count was removed from the tile; a "mehr" cue signals the detail page.
    await expect(page.getByTestId("tests-subline")).toContainText("mehr");
  });

  test("TC-CNT-083: PRIVACY INVARIANT — estate-test-scope.json leaks zero private repo SLUGs (per_repo + missing)", () => {
    const file = path.join(process.cwd(), "public", "estate-test-scope.json");
    const raw = fs.readFileSync(file, "utf-8");
    const scope = JSON.parse(raw);
    const pub = publicRepoSet();

    // Structural + self-maintaining (stronger than the 4 canaries, mirrors TC-CNT-078): the two
    // slug-bearing fields are per_repo[].repo and missing[] (verified the complete set against
    // the emitted structure). Every value that still looks like a slug (contains "/") MUST be a
    // confirmed-public repo. Withheld entries become "privates Repo" (no "/") and slip the
    // filter — that is the design. This also guards the missing[] fail-day vector: the only
    // statsPath producer is the PRIVATE omnopsis-backend, so a failed fetch would land its slug
    // here in cleartext absent the withhold.
    const slugs: string[] = [
      ...(scope.per_repo ?? []).map((r: { repo: string }) => r.repo),
      ...(scope.missing ?? []),
      // Since 2026-12-04 (AD-66 point 5 (a)) two more slug arrays reach this file.
      ...(scope.red ?? []),
      ...(scope.unmigrated ?? []),
    ];
    for (const slug of slugs) {
      if (slug.includes("/")) {
        expect(
          pub.has(slug),
          `"${slug}" is named in estate-test-scope.json but is not a confirmed-public repo`,
        ).toBe(true);
      }
    }

    // Named canary: none of the 4 R2-confirmed private names anywhere in the raw public file.
    for (const name of PRIVATE_CANARIES) {
      expect(
        raw,
        `private repo "${name}" must not appear in estate-test-scope.json`,
      ).not.toContain(name);
    }

    // The page still has data to render (we did not anonymize the file into uselessness).
    expect((scope.per_repo ?? []).length).toBeGreaterThan(0);

    // `unstamped` is a TRANSIENT pipeline field (SHA-stamp coverage WARN + job summary) and MUST
    // NOT be persisted to the served artifact — otherwise it is a THIRD slug-bearing field the
    // slug scan above does not cover. update-stats.yml strips it via `del(.unstamped)`; this locks
    // the "exactly two slug-bearing fields" assumption so a future re-add fails loudly here.
    expect(
      scope.unstamped,
      "unstamped must stay transient — never persisted to the served estate-test-scope.json",
    ).toBeUndefined();
  });

  test("TC-CNT-084: PRIVACY INVARIANT — /test-management renders no private repo name", async ({
    page,
  }) => {
    await page.goto(ROUTE);
    const mainText = (await page.locator("main").textContent()) ?? "";
    for (const name of PRIVATE_CANARIES) {
      expect(
        mainText,
        `private repo "${name}" must not render on the public /test-management page`,
      ).not.toContain(name);
    }
    // Withholding is active: the served data carries anonymized rows ("privates Repo", count kept,
    // no name/Typ). Since #370 every row renders, so the label is on the page whenever the data has
    // such rows; the hard privacy guarantee is still the canary loop above (no raw private name ever renders);
    // this positive assertion verifies — ranking-independently — that the withholding transform ran.
    expect(loadScope().per_repo.some((r) => r.repo === "privates Repo")).toBe(
      true,
    );
  });

  test("TC-CNT-085: HONESTY INVARIANT — headline total is Σ per_repo OR a dated, sourced audited floor", () => {
    const scope = loadScope();
    const sum = scope.per_repo.reduce((s, r) => s + r.total, 0);
    // Disclosure renames slugs only — it must never touch a count. The headline must be EITHER
    // the per-repo row-sum OR the declared audited_floor.total (whichever is greater) — nothing
    // else. Guards against (a) a transform that drops/alters entries AND (b) silent inflation:
    // any total not backed by the row-sum MUST be backed by a dated + sourced audit field.
    const floorTotal = scope.audited_floor?.total ?? 0;
    expect(scope.total).toBe(Math.max(sum, floorTotal));
    if (scope.total > sum) {
      // The excess is only legitimate with full audit provenance + the applied marker.
      expect(scope.audited_floor?.applied).toBe(true);
      expect(scope.audited_floor?.audited).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect((scope.audited_floor?.source ?? "").length).toBeGreaterThan(10);
    }
  });

  test("TC-CNT-086: DISCLOSURE INVARIANT — approved-private products by product name, slug never raw", async ({
    page,
  }) => {
    const cfg = loadDisclosureConfig();
    const rawEstate = fs.readFileSync(
      path.join(process.cwd(), "public", "estate-test-scope.json"),
      "utf-8",
    );
    const scope = loadScope();

    // HARD RULE (data-driven, always holds): no named_private SLUG in the committed public file …
    for (const slug of cfg.named_private) {
      expect(
        rawEstate,
        `named_private slug leaked raw in estate-test-scope.json: ${slug}`,
      ).not.toContain(slug);
    }

    await page.goto(ROUTE);
    const mainText = (await page.locator("main").textContent()) ?? "";
    // … nor on the rendered page.
    for (const slug of cfg.named_private) {
      expect(
        mainText,
        `named_private slug leaked raw on the page: ${slug}`,
      ).not.toContain(slug);
    }

    // POSITIVE: since #370 the board lists every repository, so every approved-private product in
    // the data is shown by its product name (shared names carry "· k von n", which still contains
    // the name).
    const privateProductNames = new Set(
      cfg.named_private.map((s) => cfg.display_overrides[s]),
    );
    const listed = scope.per_repo;
    const rendered = new Set(
      listed.map((r) => r.repo).filter((name) => privateProductNames.has(name)),
    );
    for (const name of rendered) {
      expect(
        mainText,
        `approved-private product "${name}" is in the data but not rendered by name`,
      ).toContain(name);
    }
  });
});
