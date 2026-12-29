// Presence ("who else is viewing"): two people on the same sheet see each
// other's avatar in the app bar, and a departure clears it. This needs the
// real SSE stream and hub — a component test can only fake the signal.

import { expect, test, type Browser, type Page } from "@playwright/test";

const ANN = "ann.presence@example.com";
const BEN = "ben.presence@example.com";

async function signIn(browser: Browser, email: string): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("/");
  await page.getByTestId("login-username").fill(email);
  await page.getByTestId("login-password").fill("anything");
  await page.getByTestId("login-submit").click();
  await expect(page.getByRole("heading", { name: "Arbor" })).toBeVisible();
  return page;
}

test("each viewer sees the other; leaving clears the avatar", async ({ browser }) => {
  const ann = await signIn(browser, ANN);
  const sheet = `presence-${Date.now().toString(36)}`;
  const nameInput = ann.getByTestId("new-sheet-name");
  await nameInput.fill(sheet);
  await nameInput.press("Enter");
  await expect(ann).toHaveURL(new RegExp(`sheet=${sheet}`));
  await expect(ann.getByTestId("sheet-name")).toBeVisible();
  // Alone: nothing to show.
  await expect(ann.getByTestId("presence-stack")).toHaveCount(0);

  const ben = await signIn(browser, BEN);
  await ben.goto(`/?sheet=${sheet}`);
  await expect(ben.getByTestId("sheet-name")).toBeVisible();

  // Each sees only the other.
  await expect(ben.getByRole("group", { name: `Also viewing: ${ANN}` })).toBeVisible();
  await expect(ann.getByRole("group", { name: `Also viewing: ${BEN}` })).toBeVisible();
  await expect(ann.getByTestId("presence-avatar")).toHaveCount(1);
  await expect(ben.getByTestId("presence-avatar")).toHaveCount(1);

  // Ben leaves: his stream ends, the hub announces it, Ann refetches.
  await ben.context().close();
  await expect(ann.getByTestId("presence-stack")).toHaveCount(0);

  await ann.context().close();
});
