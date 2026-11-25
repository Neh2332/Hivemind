import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode, useState } from "react";
import { ContextMenu } from "@/components/ContextMenu";
import { Drawer } from "@/components/shell/Drawer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Dialogs } from "@/components/Dialogs";
import { Modal } from "@/components/Modal";
import { ask, useDialogs } from "@/lib/dialogs";

const noop = () => {};

afterEach(() => cleanup());

describe("modal first focus", () => {
  it("focuses the primary footer button when nothing is marked", () => {
    render(
      <Modal title="T" onClose={noop} footer={<><button className="btn">Cancel</button><button className="btn primary">OK</button></>}>
        body
      </Modal>,
    );
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "OK" }));
  });

  it("focuses the first input before the primary button", () => {
    render(
      <Modal title="T" onClose={noop} footer={<button className="btn primary">OK</button>}>
        <input aria-label="Name" />
      </Modal>,
    );
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Name" }));
  });

  it("focuses a button marked with data-autofocus first", () => {
    render(
      <Modal title="T" onClose={noop} footer={<><button className="btn" data-autofocus>Later</button><button className="btn primary">OK</button></>}>
        <input aria-label="Name" />
      </Modal>,
    );
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Later" }));
  });
});

describe("modal semantics", () => {
  it("danger tone is an alertdialog", () => {
    render(
      <Modal title="Delete it?" tone="danger" onClose={noop}>
        body
      </Modal>,
    );
    expect(screen.getByRole("alertdialog", { name: "Delete it?" }).getAttribute("aria-modal")).toBe("true");
  });

  it("role prop wins", () => {
    render(
      <>
        <Modal title="Plain" tone="danger" role="dialog" onClose={noop}>
          one
        </Modal>
        <Modal title="Urgent" role="alertdialog" onClose={noop}>
          two
        </Modal>
      </>,
    );
    expect(screen.getByRole("dialog", { name: "Plain" })).toBeTruthy();
    expect(screen.getByRole("alertdialog", { name: "Urgent" })).toBeTruthy();
  });

  it("aria-describedby points at the body", () => {
    render(
      <Modal title="T" onClose={noop}>
        <p>The body text</p>
      </Modal>,
    );
    const id = screen.getByRole("dialog").getAttribute("aria-describedby")!;
    expect(document.getElementById(id)?.textContent).toBe("The body text");
  });

  it("title is an h2", () => {
    render(
      <Modal title="Rename" onClose={noop}>
        body
      </Modal>,
    );
    expect(screen.getByRole("heading", { level: 2, name: "Rename" }).id).toBe(screen.getByRole("dialog").getAttribute("aria-labelledby"));
  });

  it("Tab wraps and focus returns to the opener", () => {
    function Host() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)}>opener</button>
          {open && (
            <Modal title="T" onClose={() => setOpen(false)} footer={<button className="btn primary">OK</button>}>
              <input aria-label="Name" />
            </Modal>
          )}
        </>
      );
    }
    render(<Host />);
    const opener = screen.getByText("opener");
    opener.focus();
    fireEvent.click(opener);
    const name = screen.getByRole("textbox", { name: "Name" });
    const ok = screen.getByRole("button", { name: "OK" });
    ok.focus();
    expect(fireEvent.keyDown(ok, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close" }));
    fireEvent.keyDown(document.activeElement!, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(ok);
    name.focus();
    fireEvent.keyDown(name, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("Escape closes only the top overlay", () => {
    function Host() {
      const [outer, setOuter] = useState(true);
      const [inner, setInner] = useState(true);
      return (
        <>
          {outer && (
            <Modal title="Outer" onClose={() => setOuter(false)}>
              outer
            </Modal>
          )}
          {inner && (
            <Modal title="Inner" onClose={() => setInner(false)}>
              inner
            </Modal>
          )}
        </>
      );
    }
    render(<Host />);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Inner" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Outer" })).toBeTruthy();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a dialog that cannot be dismissed ignores Escape", () => {
    const onClose = vi.fn();
    render(
      <Modal title="T" dismissable={false} onClose={onClose}>
        body
      </Modal>,
    );
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("confirm dialog fields", () => {
  afterEach(() => useDialogs.setState({ confirm: null }));

  it("ties the label to the input and shows an alert for an empty value", async () => {
    render(<Dialogs />);
    await act(async () => {
      void ask({ title: "Rename", input: { label: "New name" } });
    });
    const input = screen.getByRole("textbox", { name: "New name" });
    fireEvent.keyDown(input, { key: "Enter" });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toMatch(/New name/);
    expect(input.getAttribute("aria-describedby")).toBe(alert.id);
    expect(input.getAttribute("aria-invalid")).toBe("true");
  });
});

describe("modal backdrop", () => {
  it("backdrop closes on click, not on press", () => {
    const onClose = vi.fn();
    render(
      <Modal title="T" onClose={onClose}>
        <p>body</p>
      </Modal>,
    );
    const backdrop = document.querySelector(".modal-backdrop") as HTMLElement;
    fireEvent.pointerDown(backdrop);
    fireEvent.mouseDown(backdrop);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.mouseUp(backdrop);
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("a press inside the dialog that ends on the backdrop does not close", () => {
    const onClose = vi.fn();
    render(
      <Modal title="T" onClose={onClose}>
        <p>body</p>
      </Modal>,
    );
    fireEvent.pointerDown(screen.getByText("body"));
    fireEvent.click(document.querySelector(".modal-backdrop") as HTMLElement);
    expect(onClose).not.toHaveBeenCalled();
  });
});

function Opener({ kind }: { kind: "modal" | "drawer" | "context" }) {
  const [open, setOpen] = useState(false);
  return (
    <main id="main" tabIndex={-1}>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      {kind === "modal" && open && (
        <Modal title="T" onClose={() => setOpen(false)} footer={<button className="btn primary">OK</button>}>
          body
        </Modal>
      )}
      {kind === "drawer" && (
        <Drawer open={open} onClose={() => setOpen(false)} title="D">
          <button type="button">Inside</button>
        </Drawer>
      )}
      {kind === "context" && open && <ContextMenu x={10} y={10} items={[{ label: "Rename", onSelect: noop }]} onClose={() => setOpen(false)} />}
    </main>
  );
}

describe("overlays return focus under StrictMode", () => {
  it.each(["modal", "drawer", "context"] as const)("%s: Escape puts focus back on the button that opened it", async (kind) => {
    render(
      <StrictMode>
        <Opener kind={kind} />
      </StrictMode>,
    );
    const button = screen.getByRole("button", { name: "Open" });
    button.focus();
    await act(async () => {
      fireEvent.click(button);
    });
    expect(document.activeElement).not.toBe(button);
    await act(async () => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(document.querySelector(".modal-backdrop, .hv-drawer, [role=menu]")).toBeNull();
    expect(document.activeElement).toBe(button);
  });
});
