import { memo } from "react";
import { Card, StatusPill } from "@/ui";
import type { ChatItem } from "../types";
import { FileLink } from "./FileLink";

interface Failure {
  name: string;
  path: string;
  line: number;
}

const failuresOf = (list: unknown[]): Failure[] =>
  list
    .filter((f): f is Record<string, unknown> => !!f && typeof f === "object")
    .map((f) => ({ name: String(f.name ?? ""), path: typeof f.path === "string" ? f.path : "", line: typeof f.line === "number" ? f.line : 0 }))
    .filter((f) => f.name || f.path);

export const TestResult = memo(function TestResult({ item }: { item: ChatItem }) {
  const t = item.tool?.test;
  if (!t) return null;
  const bad = t.failed > 0 || t.errors > 0;
  const failures = failuresOf(t.failures ?? []);
  return (
    <Card as="section" small className="chat-row chat-test" aria-label="Test results" data-chat-item={item.id}>
      <div className="chat-test-head">
        <StatusPill
          status={bad ? "failed" : "done"}
          label={
            <>
              <span aria-hidden="true">{bad ? "✗" : "✓"}</span> {bad ? "Failed" : "Passed"}
            </>
          }
        />
        {t.framework && <span className="chat-test-framework">{t.framework}</span>}
        <span className="chat-test-counts">
          {t.passed} passed, {t.failed} failed, {t.skipped} skipped{t.errors ? `, ${t.errors} errors` : ""}
        </span>
      </div>
      {failures.length > 0 && (
        <ul className="chat-test-failures" aria-label="Failed tests">
          {failures.map((f, i) => (
            <li key={`${f.name}:${i}`}>
              <span aria-hidden="true">✗</span> <span className="selectable">{f.name || f.path}</span>
              {f.path && f.name && (
                <>
                  {" "}
                  <FileLink path={f.path} line={f.line || null} />
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
});
