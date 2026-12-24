/**
 * Our own tracker counts every change of page once (Founder 2026-12-24). Until then it counted
 * page loads only, and pages opened through next/link were missing from the numbers.
 */
import type { Page } from "@playwright/test";
import { test, expect } from "./site-test";

type PageView = { page: string; referrer: string | null; utm?: Record<string, string> };

async function collectPageViews(page: Page): Promise<PageView[]> {
  const views: PageView[] = [];
  await page.route("**/api/track", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}");
    if (body.event === "page_view") views.push(body);
    await route.fulfill({ status: 200, json: { ok: true } });
  });
  return views;
}

const paths = (views: PageView[]) => views.map((v) => v.page);

test.describe("Tracker — page views", () => {
  test("TC-TRK-001: a page opened through an internal link counts once, and so does the way back", async ({ page }) => {
    const views = await collectPageViews(page);
    await page.goto("/products?utm_source=probe");
    await expect.poll(() => paths(views)).toEqual(["/products"]);
    expect(views[0].utm).toEqual({ utm_source: "probe" });

    // A mark on window survives only without a page load, so this proves the case is the right one.
    await page.evaluate(() => Object.assign(window, { sameLoad: true }));
    await page.locator('main a[href="/products/md-viewer"]').first().click();
    await expect(page).toHaveURL(/\/products\/md-viewer$/);
    await expect.poll(() => paths(views)).toEqual(["/products", "/products/md-viewer"]);
    expect(await page.evaluate(() => "sameLoad" in window)).toBe(true);
    expect(views[1].referrer).toBe(`https://${new URL(page.url()).hostname}`);
    expect(views[1].utm).toBeUndefined();

    await page.goBack();
    await expect.poll(() => paths(views)).toEqual(["/products", "/products/md-viewer", "/products"]);
  });

  test("TC-TRK-002: a jump to a section on the same page does not count", async ({ page }) => {
    const views = await collectPageViews(page);
    await page.goto("/");
    await expect.poll(() => paths(views)).toEqual(["/"]);
    await page.evaluate(() => {
      window.location.hash = "services";
    });
    await expect(page).toHaveURL(/#services$/);
    await page.waitForTimeout(500);
    expect(paths(views)).toEqual(["/"]);
  });
});
