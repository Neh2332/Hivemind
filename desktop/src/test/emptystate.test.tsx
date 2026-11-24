import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EmptyState } from "@/components/EmptyState";
import { axeViolations } from "./a11y";

afterEach(cleanup);

describe("EmptyState", () => {
  it("renders a heading, one sentence and one primary action", async () => {
    const onClick = vi.fn();
    const { container } = render(
      <EmptyState
        icon={<svg data-testid="icon" />}
        title="No tasks yet"
        body="Tasks you or Claude create show up here."
        action={{ label: "New task…", onClick }}
      />,
    );
    expect(screen.getByRole("heading", { level: 2, name: "No tasks yet" })).toBeTruthy();
    expect(screen.getByText("Tasks you or Claude create show up here.").tagName).toBe("P");
    expect(screen.getByTestId("icon").parentElement?.getAttribute("aria-hidden")).toBe("true");
    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0].className).toBe("btn primary");
    fireEvent.click(buttons[0]);
    expect(onClick).toHaveBeenCalledOnce();
    expect(container.firstElementChild?.className).toBe("hv-empty");
    expect(await axeViolations(container)).toEqual([]);
  });

  it("the primary tooltip names its key", () => {
    render(<EmptyState title="No tasks yet" body="Nothing here." action={{ label: "New task…", onClick: () => {}, keys: "Ctrl+Shift+N" }} />);
    const button = screen.getByRole("button", { name: "New task…" });
    expect(button.title).toBe("New task… (Ctrl+Shift+N)");
  });

  it("the secondary is a plain button", () => {
    const onSecondary = vi.fn();
    render(
      <EmptyState
        title="Not a git repository"
        body="Start one to track changes."
        action={{ label: "Start a repository", onClick: () => {} }}
        secondary={{ label: "Learn more", onClick: onSecondary }}
      />,
    );
    const secondary = screen.getByRole("button", { name: "Learn more" });
    expect(secondary.className).toBe("btn");
    expect(secondary.title).toBe("");
    fireEvent.click(secondary);
    expect(onSecondary).toHaveBeenCalledOnce();
    expect(screen.getAllByRole("button").filter((b) => b.classList.contains("primary"))).toHaveLength(1);
  });

  it("renders without any action", () => {
    render(<EmptyState title="Pick a run" body="Choose a run on the left to see its jobs." />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
