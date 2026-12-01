import { cleanup, render } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import * as icons from "../components/icons";

const FILES: Record<string, string> = {
  IconChat: "chat",
  IconWorkspaces: "workspaces",
  IconTasks: "tasks",
  IconDev: "dev-tools",
  IconGitHub: "github",
  IconSettings: "settings",
  IconHive: "hive",
  IconSend: "send",
  IconOptions: "options",
  IconNew: "new",
  IconChevronDown: "chevron-down",
  IconSwitcher: "switcher",
  IconClose: "close",
  IconPause: "pause",
  IconStop: "stop",
  IconMessage: "message",
  IconCheck: "check",
  IconLock: "lock",
  IconTeam: "team",
  IconGelato: "gelato",
};

const MIDNIGHT = ["IconHome", "IconInbox", "IconReview", "IconPlans", "IconTaskBox", "IconFolder", "IconPlay", "IconHistory", "IconBox", "IconBook", "IconNotes", "IconBars", "IconKey", "IconBell", "IconSearch"];

const RAW = import.meta.glob("../../../docs/design/hive-glass/icons/*.svg", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

function source(file: string): string {
  const key = Object.keys(RAW).find((k) => k.endsWith(`/${file}.svg`));
  if (!key) throw new Error(`missing ${file}.svg`);
  return RAW[key];
}

const attrs = (pairs: Iterable<[string, string]>) =>
  [...pairs].map(([k, v]) => `${k}=${v}`).sort().join(" ");

afterEach(cleanup);

describe("icons", () => {
  it("exports exactly the 20 design package icons", () => {
    expect(Object.keys(icons).filter((k) => !MIDNIGHT.includes(k)).sort()).toEqual(Object.keys(FILES).sort());
    expect(Object.keys(RAW)).toHaveLength(20);
  });

  for (const [name, file] of Object.entries(FILES)) {
    const Icon = (icons as unknown as Record<string, (p: icons.IconProps) => ReactElement>)[name];

    it(`${name} matches ${file}.svg`, () => {
      const raw = source(file);
      const { container } = render(<Icon />);
      const svg = container.querySelector("svg")!;
      expect(svg.getAttribute("aria-hidden")).toBe("true");
      expect(svg.getAttribute("viewBox")).toBe("0 0 24 24");
      expect(svg.getAttribute("fill")).toBe("none");
      expect(svg.getAttribute("stroke")).toBe("currentColor");
      expect(svg.getAttribute("stroke-width")).toBe(raw.match(/stroke-width="([\d.]+)"/)![1]);
      const shapes = [...svg.querySelectorAll("path,circle,rect")].map((el) =>
        attrs([...el.attributes].map((a) => [a.name, a.value] as [string, string])),
      );
      const rawShapes = [...raw.matchAll(/<(?:path|circle|rect)\b([^>]*?)\/>/g)].map((m) =>
        attrs([...m[1].matchAll(/([\w-]+)="([^"]*)"/g)].map((a) => [a[1], a[2]] as [string, string])),
      );
      expect(shapes).toEqual(rawShapes);
    });

    it(`${name} takes size and strokeWidth props and no fixed colour`, () => {
      const { container } = render(<Icon size={20} strokeWidth={3} />);
      const svg = container.querySelector("svg")!;
      expect(svg.getAttribute("width")).toBe("20");
      expect(svg.getAttribute("height")).toBe("20");
      expect(svg.getAttribute("stroke-width")).toBe("3");
      expect(svg.outerHTML).not.toMatch(/#[0-9a-f]{3,6}|rgb\(/i);
    });
  }
});
