import { expect, test } from "@playwright/test";

test.describe("the Arus page", () => {
  test("shows the replay day, the batches with their transactions, and no sideways scroll", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto("/?lang=en");
    await expect(page.locator("h1")).toHaveText("Arus");
    await expect(page.locator(".batch").first()).toBeVisible({ timeout: 60_000 });
    await expect(page.locator("#strip .cell")).toHaveCount(36);
    // every batch links its submit transaction on the explorer
    const links = page.locator('.batch a[href^="https://explore.qore.network/tx/"]');
    expect(await links.count()).toBeGreaterThan(3);
    // at least one batch settled with a receipt, and one lie rejected
    await expect(page.locator(".chip.Finalized").first()).toBeVisible();
    await expect(page.locator(".chip.Rejected").first()).toBeVisible();
    // three ways to make the sequencer lie
    await expect(page.locator("[data-run=inflate], [data-run=forge], [data-run=hide]")).toHaveCount(3);
    // a batch whose readings nobody could show: challenged, unanswered, rejected
    const hidden = page.locator(".batch", { hasText: "the sequencer committed readings it cannot show" }).first();
    await expect(hidden.getByText(/Watchtower asked for House \d's readings on chain/)).toBeVisible();
    await expect(hidden.getByText(/No answer within 60 s: rejected/)).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    expect(errors).toEqual([]);
  });

  test("a household opens its own readings, each signature checked in this browser against the chain's key", async ({ page }) => {
    await page.goto("/?lang=en");
    await page.locator('[data-view="1"]').click();
    await expect(page.locator("#strip .bar").first()).toBeVisible({ timeout: 60_000 });
    await expect(page.locator(".pane.own .readings li")).toHaveCount(4);
    await expect(page.locator(".pane.own .readings .ok")).toHaveCount(4);
    // The browser's own check (key from the chain's x/pqc registry, bytes rebuilt here), not the server's verdict.
    await expect(page.locator(".pane.own .readings .ok", { hasText: "checked in this browser" })).toHaveCount(4, { timeout: 30_000 });
    await expect(page.locator(".pane.pub .cipher")).toContainText(/[0-9a-f]{64}/);
  });

  test("reads in Malay", async ({ page }) => {
    await page.goto("/?lang=ms");
    await expect(page.locator("[data-run=none]")).toHaveText("Jalankan jam seterusnya");
    await expect(page.locator("#lang")).toHaveText("EN");
    await page.locator("#lang").click();
    await expect(page.locator("[data-run=none]")).toHaveText("Run the next hour");
  });

  test("switching to Malay redraws the published-data panel without a reload", async ({ page }) => {
    await page.goto("/?lang=en");
    await expect(page.locator(".pane.own")).toContainText("In this demo the server holds", { timeout: 60_000 });
    await page.locator("#lang").click();
    await expect(page.locator("[data-run=none]")).toHaveText("Jalankan jam seterusnya");
    await expect(page.locator(".pane.own")).toContainText("Dalam demo ini pelayan memegang kunci");
    await expect(page.locator(".pane.own")).not.toContainText("In this demo the server holds");
    await expect(page.locator("#day-cap")).toContainText("UTC+8");
  });

  test("run the next hour: the watchtower checks it on the testnet", async ({ page }) => {
    test.skip(!process.env.ARUS_E2E_WRITE, "sends testnet transactions; set ARUS_E2E_WRITE=1");
    await page.goto("/?lang=en");
    const button = page.locator("[data-run=none]");
    await expect(button).toBeEnabled({ timeout: 120_000 });
    const before = await page.locator(".batch h3").first().textContent();
    await button.click();
    await expect(page.locator(".batch h3").first()).not.toHaveText(before ?? "", { timeout: 120_000 });
    await expect(page.locator(".batch").first().getByText(/attested with ML-DSA-87/)).toBeVisible({ timeout: 120_000 });
  });
});
