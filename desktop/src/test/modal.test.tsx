import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Modal } from "@/components/Modal";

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
