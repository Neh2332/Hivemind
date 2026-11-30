import { useEffect, useSyncExternalStore } from "react";

const reducedQuery = () => window.matchMedia?.("(prefers-reduced-motion: reduce)");

function subscribe(notify: () => void): () => void {
  const root = document.documentElement;
  const observer = new MutationObserver(notify);
  observer.observe(root, { attributes: true, attributeFilter: ["data-contrast", "data-motion"] });
  const media = reducedQuery();
  media?.addEventListener?.("change", notify);
  return () => {
    observer.disconnect();
    media?.removeEventListener?.("change", notify);
  };
}

function orbsOn(): boolean {
  const { contrast, motion } = document.documentElement.dataset;
  return contrast !== "more" && motion !== "reduce" && !reducedQuery()?.matches;
}

export function Backdrop() {
  const orbs = useSyncExternalStore(subscribe, orbsOn);
  useEffect(() => {
    const root = document.documentElement;
    const mark = () => root.toggleAttribute("data-hidden", document.hidden);
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => {
      document.removeEventListener("visibilitychange", mark);
      root.removeAttribute("data-hidden");
    };
  }, []);
  return (
    <div className="hv-backdrop" aria-hidden="true">
      <div className="hv-comb" />
      {orbs && (
        <>
          <div className="hv-orb-top" />
          <div className="hv-orb-bottom" />
        </>
      )}
      <div className="hv-vignette" />
    </div>
  );
}
