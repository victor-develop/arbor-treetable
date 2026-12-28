import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import App from "./App";
import { loginAs, mockClient } from "./test/fixture";
import type { Outcome } from "./api";

// The sheet-page notice floats over the grid: confirmations fade on their own,
// errors wait to be dismissed, and a suggestion links to its request.

async function editNotesAsOwner(outcome: Outcome) {
  const { client } = mockClient({ snapshot: loginAs("B"), outcome });
  render(<App client={client} sheetName="S" />);
  await screen.findByTestId("tree-table");
  const cell = screen.getByTestId("row-X").querySelector('[data-column="col:notes"] [data-testid="cell"]')!;
  fireEvent.click(cell);
  fireEvent.change(screen.getByTestId("cell-input"), { target: { value: "ship by Q3" } });
  fireEvent.blur(screen.getByTestId("cell-input"));
  return screen.findByTestId("banner");
}

describe("App — floating notice", () => {
  it("renders as a toast, outside the grid flow", async () => {
    const banner = await editNotesAsOwner({ kind: "executed" });
    expect(banner).toHaveClass("arbor-toast");
    expect(banner.closest(".arbor-body")).toBeNull();
  });

  it("a Saved notice disappears by itself", async () => {
    const banner = await editNotesAsOwner({ kind: "executed" });
    expect(banner).toHaveAttribute("data-kind", "saved");
    await waitFor(() => expect(screen.queryByTestId("banner")).toBeNull(), { timeout: 4000 });
  });

  it("an error stays until dismissed", async () => {
    const banner = await editNotesAsOwner({ kind: "read", error: "INTERNAL_ERROR" });
    expect(banner).toHaveAttribute("data-kind", "error");
    await new Promise((r) => setTimeout(r, 3000));
    expect(screen.getByTestId("banner")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("banner-close"));
    expect(screen.queryByTestId("banner")).toBeNull();
  });

  it("a suggestion links to its request in the side panel", async () => {
    const banner = await editNotesAsOwner({
      kind: "suggested",
      change_request: "CR7",
      resolved_approver: "D",
    });
    expect(banner).toHaveAttribute("data-kind", "suggested");
    const link = screen.getByTestId("banner-cr");
    expect(link).toHaveTextContent("View request");
    expect(link).toHaveAttribute("data-change-request", "CR7");
    expect(banner).not.toHaveTextContent("CR7");
    fireEvent.click(link);
    expect(await screen.findByTestId("side-panel")).toBeInTheDocument();
    expect(screen.getByTestId("side-tab-requests")).toHaveAttribute("aria-selected", "true");
  });
});
