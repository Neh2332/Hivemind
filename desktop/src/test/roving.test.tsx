import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { useRef, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { type RovingOrientation, useRoving } from "@/lib/roving";

afterEach(cleanup);

function List({ orientation = "vertical", loop }: { orientation?: RovingOrientation; loop?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const { onKeyDown } = useRoving(ref, { orientation, selector: "button", loop });
  return (
    <>
      <div ref={ref} onKeyDown={onKeyDown}>
        <button type="button">One</button>
        <button type="button" aria-disabled="true">
          Two
        </button>
        <button type="button">Three</button>
      </div>
      <a href="#after">After</a>
    </>
  );
}

function Grid() {
  const ref = useRef<HTMLDivElement>(null);
  const { onKeyDown } = useRoving(ref, { orientation: "grid", selector: ".card" });
  return (
    <div ref={ref} onKeyDown={onKeyDown}>
      <ul>
        <li>
          <button type="button" className="card">
            A1
          </button>
        </li>
        <li>
          <button type="button" className="card">
            A2
          </button>
        </li>
      </ul>
      <ul>
        <li>
          <button type="button" className="card">
            B1
          </button>
        </li>
      </ul>
      <ul>
        <li>
          <button type="button" className="card">
            C1
          </button>
        </li>
        <li>
          <button type="button" className="card">
            C2
          </button>
        </li>
      </ul>
    </div>
  );
}

const btn = (name: string) => screen.getByRole("button", { name });
const tabbable = () => screen.getAllByRole("button").filter((b) => b.tabIndex === 0);

describe("useRoving", () => {
  it("only one item is tabbable", async () => {
    const user = userEvent.setup();
    render(<List />);
    expect(tabbable()).toEqual([btn("One")]);
    await user.tab();
    expect(document.activeElement).toBe(btn("One"));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "After" }));
  });

  it("arrow keys move focus and tabindex", async () => {
    const user = userEvent.setup();
    render(<List />);
    await user.tab();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(btn("Two"));
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(btn("Three"));
    expect(tabbable()).toEqual([btn("Three")]);
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(btn("Two"));
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(btn("Two"));
  });

  it("horizontal lists use Left and Right", async () => {
    const user = userEvent.setup();
    render(<List orientation="horizontal" />);
    await user.tab();
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(btn("Two"));
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(btn("Two"));
    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(btn("One"));
  });

  it("Home and End jump", async () => {
    const user = userEvent.setup();
    render(<List />);
    await user.tab();
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(btn("Three"));
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(btn("One"));
    expect(tabbable()).toEqual([btn("One")]);
  });

  it("loops at the ends", async () => {
    const user = userEvent.setup();
    render(<List />);
    await user.tab();
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(btn("Three"));
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(btn("One"));
  });

  it("stops at the ends when loop is off", async () => {
    const user = userEvent.setup();
    render(<List loop={false} />);
    await user.tab();
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(btn("One"));
    await user.keyboard("{End}{ArrowDown}");
    expect(document.activeElement).toBe(btn("Three"));
  });

  it("grid moves across columns with Left and Right", async () => {
    const user = userEvent.setup();
    render(<Grid />);
    await user.tab();
    expect(document.activeElement).toBe(btn("A1"));
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(btn("A2"));
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(btn("B1"));
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(btn("C1"));
    await user.keyboard("{ArrowDown}{ArrowLeft}");
    expect(document.activeElement).toBe(btn("B1"));
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(document.activeElement).toBe(btn("C1"));
  });

  it("aria-disabled items stay reachable", async () => {
    const user = userEvent.setup();
    render(<List />);
    await user.tab();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(btn("Two"));
    expect(btn("Two").getAttribute("aria-disabled")).toBe("true");
    expect(tabbable()).toEqual([btn("Two")]);
  });

  it("a clicked item becomes the tab stop", async () => {
    const user = userEvent.setup();
    render(<List />);
    await user.click(btn("Three"));
    expect(tabbable()).toEqual([btn("Three")]);
  });

  it("a list that mounts after the first render still roves", async () => {
    const user = userEvent.setup();
    function Late() {
      const ref = useRef<HTMLDivElement>(null);
      const [shown, setShown] = useState(false);
      const { onKeyDown } = useRoving(ref, { orientation: "vertical", selector: ".item" });
      return (
        <>
          <button type="button" onClick={() => setShown(true)}>
            Show
          </button>
          {shown && (
            <div ref={ref} onKeyDown={onKeyDown}>
              <button type="button" className="item">
                One
              </button>
              <button type="button" className="item">
                Two
              </button>
              <button type="button" className="item">
                Three
              </button>
            </div>
          )}
        </>
      );
    }
    render(<Late />);
    await user.click(btn("Show"));
    await user.click(btn("Three"));
    expect(screen.getAllByRole("button").filter((b) => b.classList.contains("item") && b.tabIndex === 0)).toEqual([btn("Three")]);
  });

  it("the tab stop survives the active item being removed", async () => {
    const user = userEvent.setup();
    function Items() {
      const [names, setNames] = useState(["One", "Two", "Three"]);
      return (
        <>
          {names.map((n) => (
            <button key={n} type="button" className="item" onClick={() => setNames(names.filter((x) => x !== n))}>
              {n}
            </button>
          ))}
        </>
      );
    }
    function Owner() {
      const ref = useRef<HTMLDivElement>(null);
      const { onKeyDown } = useRoving(ref, { orientation: "vertical", selector: ".item" });
      return (
        <div ref={ref} onKeyDown={onKeyDown}>
          <Items />
        </div>
      );
    }
    render(<Owner />);
    await user.click(btn("Three"));
    await waitFor(() => expect(tabbable()).toEqual([btn("One")]));
  });

  it("the tab stop starts on the current item", () => {
    function Current() {
      const ref = useRef<HTMLDivElement>(null);
      const { onKeyDown } = useRoving(ref, { orientation: "vertical", selector: "button" });
      return (
        <div ref={ref} onKeyDown={onKeyDown}>
          <button type="button">One</button>
          <button type="button" aria-current="true">
            Two
          </button>
          <button type="button">Three</button>
        </div>
      );
    }
    render(<Current />);
    expect(tabbable()).toEqual([btn("Two")]);
  });

  it("focusIndex focuses the item and makes it the tab stop", async () => {
    let api: ReturnType<typeof useRoving> | null = null;
    function Probe() {
      const ref = useRef<HTMLDivElement>(null);
      api = useRoving(ref, { orientation: "vertical", selector: "button" });
      return (
        <div ref={ref}>
          <button type="button">X</button>
          <button type="button">Y</button>
        </div>
      );
    }
    render(<Probe />);
    api!.focusIndex(1);
    expect(document.activeElement).toBe(btn("Y"));
    expect(tabbable()).toEqual([btn("Y")]);
  });
});
