import { afterEach, describe, expect, it } from "vitest";
import { useFilesNav } from "@/lib/filesNav";
import { setLeaveGuard } from "@/lib/leaveGuard";
import { useApp } from "@/store";

afterEach(() => {
  useFilesNav.getState().clear();
  useApp.setState({ view: "home" });
});

describe("filesNav.open", () => {
  it("sets the path and switches to Files", () => {
    useFilesNav.getState().open("a.ts", 3);
    expect(useFilesNav.getState()).toMatchObject({ path: "a.ts", line: 3 });
    expect(useApp.getState().view).toBe("files");
  });

  it("keeps no pending path when the leave guard refuses the switch", async () => {
    const off = setLeaveGuard(async () => false);
    useFilesNav.getState().open("a.ts", 3);
    await Promise.resolve();
    await Promise.resolve();
    off();
    expect(useFilesNav.getState().path).toBeNull();
    expect(useApp.getState().view).toBe("home");
  });

  it("sets the path after the guard allows the switch", async () => {
    const off = setLeaveGuard(async () => true);
    useFilesNav.getState().open("b.ts");
    await Promise.resolve();
    await Promise.resolve();
    off();
    expect(useFilesNav.getState().path).toBe("b.ts");
    expect(useApp.getState().view).toBe("files");
  });

  it("sets the path directly when Files is already open", () => {
    useApp.setState({ view: "files" });
    const off = setLeaveGuard(async () => false);
    useFilesNav.getState().open("c.ts", 9);
    off();
    expect(useFilesNav.getState()).toMatchObject({ path: "c.ts", line: 9 });
  });
});
