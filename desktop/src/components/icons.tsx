import type { ReactNode, SVGProps } from "react";

export type IconProps = { size?: number; strokeWidth?: number } & Omit<
  SVGProps<SVGSVGElement>,
  "width" | "height" | "viewBox" | "fill" | "stroke" | "strokeWidth"
>;

function make(defaultWidth: number, body: ReactNode) {
  return function Icon({ size = 16, strokeWidth = defaultWidth, ...rest }: IconProps) {
    return (
      <svg
        viewBox="0 0 24 24"
        width={size}
        height={size}
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        {...rest}
      >
        {body}
      </svg>
    );
  };
}

export const IconChat = make(
  1.7,
  <path d="M5 5h14a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 19 16h-8l-5 4v-4H5a1.5 1.5 0 0 1-1.5-1.5v-8A1.5 1.5 0 0 1 5 5z" />,
);
export const IconWorkspaces = make(
  1.7,
  <>
    <path d="M3.5 8l8.5-4.5L20.5 8 12 12.5z" />
    <path d="M3.5 12.2l8.5 4.5 8.5-4.5" />
    <path d="M3.5 16.3l8.5 4.5 8.5-4.5" />
  </>,
);
export const IconTasks = make(
  1.7,
  <>
    <path d="M10 6.5h10M10 12h10M10 17.5h10" />
    <path d="M3.8 6.5l1.4 1.4 2.4-2.6M3.8 12l1.4 1.4 2.4-2.6M3.8 17.5l1.4 1.4 2.4-2.6" />
  </>,
);
export const IconDev = make(
  1.7,
  <path d="M14.7 6.3a4 4 0 0 0-5.2 5.2L4 17l3 3 5.5-5.5a4 4 0 0 0 5.2-5.2l-2.5 2.5-2.3-.7-.7-2.3z" />,
);
export const IconGitHub = make(
  1.7,
  <>
    <circle cx="6.5" cy="5.5" r="2" />
    <circle cx="6.5" cy="18.5" r="2" />
    <circle cx="17.5" cy="7.5" r="2" />
    <path d="M6.5 7.5v9M17.5 9.5c0 4.5-6.5 4-11 7" />
  </>,
);
export const IconSettings = make(
  1.7,
  <>
    <circle cx="12" cy="12" r="3" />
    <path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M5.6 18.4l1.8-1.8M16.6 7.4l1.8-1.8" />
  </>,
);
export const IconTeam = make(
  1.8,
  <>
    <circle cx="9" cy="8" r="3.2" />
    <path d="M3 19.5c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5" />
    <circle cx="17" cy="9" r="2.4" />
    <path d="M16.5 14.2c2.7.2 4.5 2.1 4.5 4.8" />
  </>,
);
export const IconGelato = make(
  1.8,
  <>
    <path d="M7 10.5a5 5 0 0 1 10 0z" />
    <path d="M7.5 10.5L12 21l4.5-10.5" />
  </>,
);
export const IconHive = make(1.8, <path d="M12 2.5l8.2 4.75v9.5L12 21.5l-8.2-4.75v-9.5z" />);
export const IconSend = make(2.2, <path d="M12 19V5M5.5 11.5L12 5l6.5 6.5" />);
export const IconOptions = make(
  1.8,
  <>
    <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
    <circle cx="15" cy="7" r="2" />
    <circle cx="9" cy="17" r="2" />
  </>,
);
export const IconNew = make(1.8, <path d="M12 5v14M5 12h14" />);
export const IconChevronDown = make(2, <path d="M6 9l6 6 6-6" />);
export const IconSwitcher = make(2, <path d="M8 9l4-4 4 4M8 15l4 4 4-4" />);
export const IconClose = make(2.4, <path d="M6 6l12 12M18 6L6 18" />);
export const IconPause = make(2, <path d="M9 5v14M15 5v14" />);
export const IconStop = make(2, <rect x="6" y="6" width="12" height="12" rx="2" />);
export const IconMessage = make(1.8, <path d="M4 5h16v11H9l-5 4z" />);
export const IconCheck = make(2, <path d="M5 12.5l4.5 4.5L19 7.5" />);
export const IconLock = make(
  2,
  <>
    <rect x="5" y="11" width="14" height="10" rx="2" />
    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
  </>,
);
export const IconHome = make(1.8, <path d="M3 11l9-7 9 7v9H15v-6H9v6H3z" />);
export const IconInbox = make(
  1.8,
  <>
    <path d="M3 13l3-8h12l3 8v6H3z" />
    <path d="M3 13h5l1 3h6l1-3h5" />
  </>,
);
export const IconReview = make(
  1.8,
  <>
    <path d="M12 3v18" />
    <path d="M4 9h5M6.5 6.5v5" />
    <path d="M15 15h5" />
  </>,
);
export const IconPlans = make(
  1.8,
  <>
    <path d="M10 6h10M10 12h10M10 18h10" />
    <path d="M4 6h1M4 12h1M4 18h1" />
  </>,
);
export const IconTaskBox = make(
  1.8,
  <>
    <rect x="4" y="4" width="16" height="16" rx="3" />
    <path d="M8.5 12.5l2.5 2.5 4.5-5" />
  </>,
);
export const IconFolder = make(1.8, <path d="M3 6.5h6l2 2h10V19H3z" />);
export const IconPlay = make(1.8, <path d="M7 5l12 7-12 7z" />);
export const IconHistory = make(
  1.8,
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </>,
);
export const IconBox = make(
  1.8,
  <>
    <path d="M3 7.5l9-4.5 9 4.5v9L12 21l-9-4.5z" />
    <path d="M3 7.5l9 4.5 9-4.5M12 12v9" />
  </>,
);
export const IconBook = make(
  1.8,
  <>
    <path d="M5 4h14v16H7a2 2 0 0 1-2-2z" />
    <path d="M5 18a2 2 0 0 1 2-2h12" />
  </>,
);
export const IconNotes = make(
  1.8,
  <>
    <path d="M6 3h9l4 4v14H6z" />
    <path d="M15 3v4h4M9 12h7M9 16h7" />
  </>,
);
export const IconBars = make(1.8, <path d="M5 20V11M12 20V4M19 20v-7" />);
export const IconKey = make(
  1.8,
  <>
    <circle cx="8" cy="15" r="4" />
    <path d="M10.8 12.2L20 3M16 7l3 3" />
  </>,
);
export const IconBell = make(
  1.8,
  <>
    <path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15z" />
    <path d="M10 21h4" />
  </>,
);
export const IconSearch = make(
  2.6,
  <>
    <circle cx="11" cy="11" r="6.5" />
    <path d="M20 20l-4-4" />
  </>,
);
