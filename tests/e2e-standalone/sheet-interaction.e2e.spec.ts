// Sheet interaction (phase 2) against the real standalone server: a status
// select is a pill + dropdown that commits (mouse and keyboard), another user's
// suggestion shows as an amber pending cell whose dot opens the side panel on
// that change request, and the panel's tabs all open and close.

import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const OWNER = "owner.interaction@example.com";
const OTHER = "other.interaction@example.com";

async function signIn(page: Page, email: string) {
  await page.goto("/");
  await page.getByTestId("login-username").fill(email);
  await page.getByTestId("login-password").fill("anything");
  await page.getByTestId("login-submit").click();
  await expect(page.getByRole("heading", { name: "Arbor" })).toBeVisible();
}

function api(request: APIRequestContext) {
  const call = async (method: string, data: Record<string, unknown>) => {
    const res = await request.post(`/api/method/${method}`, { data });
    const j = await res.json();
    expect(res.ok(), `${method} ${JSON.stringify(j)}`).toBeTruthy();
    return j.message ?? j;
  };
  return {
    call,
    act: (action_id: string, params: Record<string, unknown>) =>
      call("arbor.execute_action", { action_id, params }),
    snap: async (sheet: string) => {
      const j = await (await request.get(`/api/method/arbor.get_sheet_snapshot?sheet=${sheet}`)).json();
      return j.message ?? j;
    },
  };
}

test("select pill + dropdown, pending dot → Requests, and the side panel tabs", async ({ page, browser }) => {
  await signIn(page, OWNER);
  const owner = api(page.request);
  const name = `interaction-${Date.now().toString(36)}`;
  const sheet = (await owner.call("arbor.create_sheet", { name, label: "Item" })).sheet as string;
  await owner.act("addColumn", {
    sheet,
    field: "status",
    label: "Status",
    type: "single-select-split",
    options: { groups: [{ label: "", options: ["Not started", "In progress", "Blocked", "Done"] }] },
  });
  await owner.act("addColumn", { sheet, field: "due", label: "Due", type: "text" });
  const s0 = await owner.snap(sheet);
  const col = (field: string) => s0.columns.find((c: { field: string }) => c.field === field).name as string;
  const labelCol = s0.columns.find((c: { is_label: boolean }) => c.is_label).name as string;
  const node = (await owner.act("addNode", { sheet, parent: null })).data.node as string;
  await owner.act("updateCell", { sheet, node, column: labelCol, value: "Checkout" });
  await owner.act("updateCell", { sheet, node, column: col("status"), value: ["Not started"] });
  // A second, unnamed row for the Untitled placeholder check.
  const blank = (await owner.act("addNode", { sheet, parent: null })).data.node as string;

  await page.goto(`/?sheet=${sheet}`);
  await expect(page.getByTestId("view-mode-live")).toHaveAttribute("aria-pressed", "true");
  const statusCell = page.getByTestId(`row-${node}`).locator(`[data-column="${col("status")}"]`);
  await expect(statusCell.getByTestId("pill-Not started")).toBeVisible();

  // Mouse: open, pick "In progress"; the server keeps it across a reload.
  await statusCell.getByTestId("select-trigger").click();
  const listbox = page.getByRole("listbox", { name: "Status" });
  await expect(listbox).toBeVisible();
  await expect(listbox.getByRole("option")).toHaveCount(4);
  await page.getByTestId("select-option-In progress").click();
  await expect(listbox).toBeHidden();
  await expect(statusCell.getByTestId("pill-In progress")).toBeVisible();
  await expect(page.getByTestId("banner")).toContainText("Saved");
  await page.reload();
  await expect(statusCell.getByTestId("pill-In progress")).toBeVisible();

  // Keyboard: focus, ArrowDown opens on the current value, two down is "Done".
  await statusCell.getByTestId("select-trigger").focus();
  await page.keyboard.press("ArrowDown");
  await expect(listbox).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(statusCell.getByTestId("pill-Done")).toBeVisible();
  await expect(statusCell.getByTestId("pill-Done")).toHaveAttribute("data-tone", "green");

  // The Untitled placeholder is padded so its italic overhang isn't clipped.
  const placeholder = page.getByTestId(`label-${blank}`).getByText("Untitled");
  await expect(placeholder).toBeVisible();
  const ph = await placeholder.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { italic: cs.fontStyle, pad: parseFloat(cs.paddingRight), display: cs.display };
  });
  expect(ph).toEqual({ italic: "italic", pad: expect.any(Number), display: "inline-block" });
  expect(ph.pad).toBeGreaterThan(0);

  // Another user suggests a due date (they can't edit Due) → a pending CR.
  const otherCtx = await browser.newContext({ baseURL: page.url().split("/?")[0] });
  const otherPage = await otherCtx.newPage();
  await signIn(otherPage, OTHER);
  const other = api(otherPage.request);
  const out = await other.act("updateCell", { sheet, node, column: col("due"), value: "2027-02-08" });
  expect(out.kind).toBe("suggested");
  await otherCtx.close();

  await page.reload();
  const dueCell = page.getByTestId(`row-${node}`).locator(`[data-column="${col("due")}"]`);
  await expect(dueCell).toHaveClass(/is-pending/);
  await dueCell.getByTestId("pending-marker").click();
  const panel = page.getByTestId("side-panel");
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute("data-tab", "requests");
  const card = panel.getByTestId(`cr-panel-${out.change_request}`);
  await expect(card).toHaveAttribute("data-focused", "true");
  await expect(card).toContainText("Checkout · Due → 2027-02-08");
  await card.getByTestId("cr-approve").click();
  await expect(dueCell).toContainText("2027-02-08");
  await expect(dueCell).not.toHaveClass(/is-pending/);

  // Tabs: Activity, Agent; Escape closes; the toolbar reopens on Requests.
  await page.getByTestId("side-tab-activity").click();
  await expect(panel.getByTestId("side-body-activity")).toBeVisible();
  await page.getByTestId("side-tab-agent").click();
  await expect(panel.getByTestId("agent-input")).toBeVisible();
  await panel.getByTestId("agent-input").press("Escape");
  await expect(panel).toBeHidden();
  await page.getByTestId("open-requests").click();
  await expect(panel).toHaveAttribute("data-tab", "requests");
  await expect(panel.getByTestId("governance-panel")).toBeVisible();

  // A cell's comment affordance opens the Comments tab for that cell.
  await statusCell.hover();
  await statusCell.getByTestId("comment-glyph").click();
  await expect(panel).toHaveAttribute("data-tab", "comments");
  await panel.getByTestId("comment-composer").fill("Shipped to staging");
  await panel.getByTestId("comment-post").click();
  await expect(panel.getByText("Shipped to staging")).toBeVisible();
  await page.getByTestId("side-panel-close").click();
  await expect(panel).toBeHidden();
});
