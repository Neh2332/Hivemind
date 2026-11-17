import type { ChatItem } from "@/lib/chat";

export const MAX_RERUN_COMMAND = 1000;
const SHOWN_FAILURES = 5;

export function TestCard({ item, onRerun, disabled }: { item: ChatItem; onRerun: () => void; disabled: boolean }) {
  const test = item.tool?.test;
  if (!test) return null;
  const failed = test.failed + test.errors > 0;
  const counts = [`${test.passed} passed`, `${test.failed} failed`, test.errors > 0 ? `${test.errors} errors` : "", test.skipped > 0 ? `${test.skipped} skipped` : ""].filter(Boolean).join(" · ");
  return (
    <div className={`chat-test ${failed ? "failed" : "passed"}`}>
      <div className="chat-test-head">
        <span className="chat-test-title">{`${failed ? "✕ Tests failed" : "✓ Tests passed"}: ${test.line}`}</span>
        {!!item.tool?.command && (
          <button type="button" className="btn sm" disabled={disabled} onClick={onRerun}>
            Rerun
          </button>
        )}
      </div>
      <div className="chat-test-counts">{counts}</div>
      {test.failures.slice(0, SHOWN_FAILURES).map((f, i) => (
        <div key={i} className="chat-test-failure">{`${f.path}${f.line ? `:${f.line}` : ""} ${f.name}`}</div>
      ))}
      {test.failures.length > SHOWN_FAILURES && <div className="chat-test-counts">{`+${test.failures.length - SHOWN_FAILURES} more`}</div>}
    </div>
  );
}
