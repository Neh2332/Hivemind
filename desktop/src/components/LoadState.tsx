export function Loading({ what }: { what: string }) {
  return (
    <div className="scm-state" aria-busy="true">
      <span className="sr-only">Loading {what}…</span>
      <div className="spinner" aria-hidden="true" />
    </div>
  );
}

export function Failed({ title, detail, onRetry }: { title: string; detail: string; onRetry: () => void }) {
  return (
    <div className="scm-state" role="alert">
      <h2>{title}</h2>
      <p className="selectable">{detail}</p>
      <button type="button" className="btn" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}
