/**
 * After sending, the thank-you message is in view and has the focus. Until 2026-12-26 the tall form
 * collapsed to one line, the page jumped, and only the FAQ below was left on screen (seen with a test
 * mail on 2026-12-22 at 1470x802).
 *
 * The local server has no SMTP password, so the send action logs the mail and answers "success".
 */
import { test, expect } from "./site-test";

const SIZES = [
  { name: "laptop", width: 1470, height: 802 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "large phone", width: 414, height: 896 },
  { name: "phone", width: 393, height: 852 },
];

test.describe("Contact form — thank-you message", () => {
  // Never against a live site: there the form sends a real mail.
  test.skip(({ baseURL }) => new URL(baseURL ?? "https://unknown.invalid").hostname !== "localhost", "sends a real mail outside localhost");

  for (const { name, width, height } of SIZES) {
    test(`TC-CNF-001: it is in view and focused after sending (${name})`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.goto("/");
      await page.getByLabel("Name", { exact: true }).fill("Test");
      await page.getByLabel("E-Mail", { exact: true }).fill("test@example.com");
      await page.getByLabel("Nachricht", { exact: true }).fill("Nur ein Test.");
      // The send button high on the screen, the fields scrolled out above it: here the short message
      // took the place of the form's upper edge, out of sight.
      const send = page.getByRole("button", { name: "Nachricht senden" });
      await send.evaluate((el) => window.scrollBy({ top: el.getBoundingClientRect().top - 160, behavior: "instant" }));
      await send.click();

      const thanks = page.getByText("Danke für Ihre Nachricht").locator("..");
      await expect(thanks).toBeVisible();
      await expect(thanks).toBeInViewport({ ratio: 1 });
      await expect(thanks).toBeFocused();
      // Clear of the fixed navigation, and still there once the page has settled.
      await page.waitForTimeout(800);
      const nav = await page.locator("nav").first().boundingBox();
      const box = await thanks.boundingBox();
      expect(box!.y).toBeGreaterThan(nav!.y + nav!.height);
      expect(box!.y + box!.height).toBeLessThan(height);
    });
  }
});
