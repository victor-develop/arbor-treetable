// Presence in the app bar: who else has this sheet open. The list is fetched
// (client.sheetViewers), never pushed — a `presence` realtime signal only
// triggers a refetch.

import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { loginAs, mockClient } from "./test/fixture";
import type { ArborClient } from "./api";

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  private listeners: Record<string, Array<() => void>> = {};
  constructor(public url: string) {
    FakeEventSource.instances.push(this);
  }
  addEventListener(kind: string, fn: () => void): void {
    (this.listeners[kind] ??= []).push(fn);
  }
  close(): void {}
  emit(kind: string): void {
    (this.listeners[kind] ?? []).forEach((fn) => fn());
  }
}

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal("EventSource", FakeEventSource);
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "http://localhost/");
  vi.restoreAllMocks();
});

function withViewers(...lists: string[][]) {
  const { client } = mockClient({ snapshot: loginAs("A") });
  const spy = vi.fn();
  for (const l of lists) spy.mockResolvedValueOnce(l);
  spy.mockResolvedValue(lists.at(-1) ?? []);
  return { client: { ...client, sheetViewers: spy } as ArborClient, spy };
}

describe("App — presence", () => {
  it("shows the others' avatars and hides the viewer's own", async () => {
    const { client, spy } = withViewers(["A", "bob@example.com"]);
    render(<App client={client} sheetName="S" />);
    const avatar = await screen.findByTestId("presence-avatar");
    expect(avatar.dataset.user).toBe("bob@example.com");
    expect(screen.getAllByTestId("presence-avatar")).toHaveLength(1);
    expect(screen.getByRole("group", { name: "Also viewing: bob@example.com" })).toBeTruthy();
    expect(spy).toHaveBeenCalledWith("S");
  });

  it("renders nothing when the viewer is alone", async () => {
    const { client, spy } = withViewers(["A"]);
    render(<App client={client} sheetName="S" />);
    await screen.findByTestId("sheet-name");
    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(screen.queryByTestId("presence-stack")).toBeNull();
  });

  it("collapses past three into +N", async () => {
    const { client } = withViewers(["A", "b@x.io", "c@x.io", "d@x.io", "e@x.io", "f@x.io"]);
    render(<App client={client} sheetName="S" />);
    expect(await screen.findByTestId("presence-overflow")).toHaveTextContent("+2");
    expect(screen.getAllByTestId("presence-avatar")).toHaveLength(3);
  });

  it("refetches on a presence signal", async () => {
    const { client, spy } = withViewers(["A", "bob@example.com"], ["A"]);
    render(<App client={client} sheetName="S" />);
    await screen.findByTestId("presence-avatar");
    const calls = spy.mock.calls.length;
    act(() => {
      FakeEventSource.instances.at(-1)!.emit("presence");
    });
    await waitFor(() => expect(spy.mock.calls.length).toBeGreaterThan(calls));
    await waitFor(() => expect(screen.queryByTestId("presence-stack")).toBeNull());
  });

  it("degrades to nothing on a client without sheetViewers", async () => {
    const { client } = mockClient({ snapshot: loginAs("A") });
    render(<App client={client} sheetName="S" />);
    await screen.findByTestId("sheet-name");
    expect(screen.queryByTestId("presence-stack")).toBeNull();
  });
});
