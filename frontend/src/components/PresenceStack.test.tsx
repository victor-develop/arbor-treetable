import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PresenceStack, colorFor, initialsFor } from "./PresenceStack";

describe("PresenceStack", () => {
  it("renders the others and hides the viewer", () => {
    render(<PresenceStack viewers={["me@x.io", "ann.lee@x.io", "bo@x.io"]} self="me@x.io" />);
    const avatars = screen.getAllByTestId("presence-avatar");
    expect(avatars.map((a) => a.dataset.user)).toEqual(["ann.lee@x.io", "bo@x.io"]);
    expect(avatars.map((a) => a.textContent)).toEqual(["AL", "BO"]);
    expect(screen.getByRole("group", { name: "Also viewing: ann.lee@x.io, bo@x.io" })).toBeTruthy();
  });

  it("renders nothing when only the viewer is there", () => {
    const { container } = render(<PresenceStack viewers={["me@x.io"]} self="me@x.io" />);
    expect(container.innerHTML).toBe("");
  });

  it("caps at three and counts the rest as +N, listing everyone in the tooltip", () => {
    const others = ["a@x.io", "b@x.io", "c@x.io", "d@x.io", "e@x.io"];
    render(<PresenceStack viewers={["me@x.io", ...others]} self="me@x.io" />);
    expect(screen.getAllByTestId("presence-avatar")).toHaveLength(3);
    expect(screen.getByTestId("presence-overflow")).toHaveTextContent("+2");
    expect(screen.getByTestId("presence-stack")).toHaveAttribute(
      "title",
      `Also viewing: ${others.join(", ")}`,
    );
  });

  it("gives each user a stable color", () => {
    expect(colorFor("ann@x.io")).toBe(colorFor("ann@x.io"));
    expect(new Set(["a@x.io", "b@x.io", "c@x.io", "d@x.io"].map(colorFor)).size).toBeGreaterThan(1);
  });

  it("derives initials from the local part", () => {
    expect(initialsFor("jane_doe@x.io")).toBe("JD");
    expect(initialsFor("q@x.io")).toBe("Q");
    expect(initialsFor("plain")).toBe("PL");
  });
});
