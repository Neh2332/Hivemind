import { IconSearch } from "@/components/icons";
import "./LogoSearchButton.css";

interface Props {
  onClick: () => void;
}

const mac = () => typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform ?? "");

export function LogoSearchButton({ onClick }: Props) {
  const apple = mac();
  return (
    <button type="button" className="hm-logo-search" aria-keyshortcuts={apple ? "Meta+K" : "Control+K"} onClick={onClick}>
      <span className="hm-logo-hex" aria-hidden="true">
        <IconSearch size={15} />
      </span>
      <span className="hm-logo-label">Search anything</span>
      <span className="hm-logo-hint" aria-hidden="true">
        {apple ? "⌘K" : "Ctrl K"}
      </span>
    </button>
  );
}
