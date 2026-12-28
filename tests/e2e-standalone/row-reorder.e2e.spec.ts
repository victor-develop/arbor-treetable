// Row drag-to-reorder on the standalone backend. Regression anchor: moveNode
// returned "executed" + "Saved" but the standalone repo ignored `after`, so the
// row snapped back and the order never changed, even after a reload.

import { expect, test, type Page } from "@playwright/test";

const USER = "reorder.e2e@example.com";

const rowOrder = (page: Page) =>
  page.getByTestId(/^row-/).evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")!.slice(4)));

async function dragRow(page: Page, src: string, dest: string, yFrac: number) {
  const target = page.getByTestId(`row-${dest}`);
  const box = await target.boundingBox();
  if (!box) throw new Error(`no bounding box for row-${dest}`);
  await page.getByTestId(`row-${src}`).hover();
  await page.getByTestId(`drag-handle-${src}`).dragTo(target, {
    targetPosition: { x: box.width / 2, y: box.height * yFrac },
  });
}

test("dragging a row reorders it, and the order survives a reload", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("login-username").fill(USER);
  await page.getByTestId("login-password").fill("anything");
  await page.getByTestId("login-submit").click();

  const name = `reorder-${Date.now().toString(36)}`;
  await page.getByTestId("new-sheet-name").fill(name);
  await page.getByTestId("new-sheet-name").press("Enter");
  await expect(page).toHaveURL(new RegExp(`sheet=${name}`));

  for (let i = 1; i <= 3; i++) {
    await page.getByRole("button", { name: /add node/i }).first().click();
    await expect(page.getByTestId(/^row-/)).toHaveCount(i);
  }
  const [a, b, c] = await rowOrder(page);

  // first → after last
  await dragRow(page, a, c, 0.85);
  await expect(page.getByTestId("banner")).toContainText("Saved");
  await expect.poll(() => rowOrder(page)).toEqual([b, c, a]);

  // last → before first (after = null → front)
  await dragRow(page, a, b, 0.15);
  await expect.poll(() => rowOrder(page)).toEqual([a, b, c]);

  await dragRow(page, c, a, 0.85);
  await expect.poll(() => rowOrder(page)).toEqual([a, c, b]);

  await page.reload();
  await expect.poll(() => rowOrder(page)).toEqual([a, c, b]);
});
