// The sheet's occasional actions (Settings, Import / export, Agent tokens,
// Roles, Act as…) live in the app bar's ⋯ menu; open it before reaching them.
import { fireEvent, screen } from "@testing-library/react";

async function ensureMoreMenuOpen(): Promise<void> {
  if (screen.queryByTestId("more-menu")) return;
  fireEvent.click(await screen.findByTestId("more-menu-button"));
  await screen.findByTestId("more-menu");
}

export async function findMoreItem(testId: string): Promise<HTMLElement> {
  await ensureMoreMenuOpen();
  return screen.findByTestId(testId);
}

export async function queryMoreItem(testId: string): Promise<HTMLElement | null> {
  await ensureMoreMenuOpen();
  return screen.queryByTestId(testId);
}
