import { CornerDownRight, RotateCcw, Save } from "lucide-react";
import { type KeyboardEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

export interface CodeEditorProps {
  value: string;
  onChange: (value: string) => void;
  onSave: () => void;
  onRevert: () => void;
  dirty: boolean;
  saving: boolean;
  eol: "lf" | "crlf";
  wrap: boolean;
  label: string;
  line?: number | null;
  jump?: number;
}

const INDENT = "  ";

export function countLines(text: string): number {
  let n = 1;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) n++;
  return n;
}

export function lineStart(text: string, line: number): number {
  let pos = 0;
  for (let n = 1; n < line; n++) {
    const i = text.indexOf("\n", pos);
    if (i === -1) return pos;
    pos = i + 1;
  }
  return pos;
}

function caretOf(text: string, offset: number): { ln: number; col: number } {
  let ln = 1;
  for (let i = text.indexOf("\n"); i !== -1 && i < offset; i = text.indexOf("\n", i + 1)) ln++;
  return { ln, col: offset - (text.lastIndexOf("\n", offset - 1) + 1) + 1 };
}

export function CodeEditor({ value, onChange, onSave, onRevert, dirty, saving, eol, wrap, label, line, jump }: CodeEditorProps) {
  const ta = useRef<HTMLTextAreaElement>(null);
  const gutterInner = useRef<HTMLDivElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const tabEscape = useRef(false);
  const [caret, setCaret] = useState({ ln: 1, col: 1 });
  const [goto, setGoto] = useState<string | null>(null);
  const [heights, setHeights] = useState<number[] | null>(null);
  const lines = useMemo(() => countLines(value), [value]);
  const numbers = useMemo(() => Array.from({ length: lines }, (_, i) => i + 1).join("\n"), [lines]);

  const syncScroll = useCallback(() => {
    const el = ta.current;
    if (el && gutterInner.current) gutterInner.current.style.transform = `translateY(${-el.scrollTop}px)`;
  }, []);

  const updateCaret = useCallback(() => {
    const el = ta.current;
    if (el) setCaret(caretOf(el.value, el.selectionStart));
  }, []);

  const write = useCallback(
    (text: string, from?: number, to?: number) => {
      const el = ta.current;
      if (!el) return;
      el.focus();
      if (from !== undefined) el.setSelectionRange(from, to ?? from);
      let done = false;
      try {
        done = typeof document.execCommand === "function" && document.execCommand("insertText", false, text);
      } catch {
        done = false;
      }
      if (!done || el.value === value) {
        el.setRangeText(text, el.selectionStart, el.selectionEnd, "end");
        onChange(el.value);
      }
    },
    [onChange, value],
  );

  const goToLine = useCallback(
    (n: number, focus = true) => {
      const el = ta.current;
      if (!el) return;
      const target = Math.max(1, Math.min(n, countLines(el.value)));
      const pos = lineStart(el.value, target);
      if (focus) el.focus();
      el.setSelectionRange(pos, pos);
      const lh = parseFloat(getComputedStyle(el).lineHeight) || 19;
      const top = heights ? heights.slice(0, target - 1).reduce((a, b) => a + b, 0) : (target - 1) * lh;
      el.scrollTop = Math.max(0, top - el.clientHeight / 2);
      syncScroll();
      setCaret({ ln: target, col: 1 });
    },
    [heights, syncScroll],
  );

  useEffect(() => {
    if (line) goToLine(line, false);
  }, [line, jump, goToLine]);

  useLayoutEffect(() => {
    if (!wrap) {
      setHeights(null);
      return;
    }
    const el = ta.current;
    const box = mirror.current;
    if (!el || !box) return;
    let timer = 0;
    const measure = () => {
      const style = getComputedStyle(el);
      box.style.width = `${el.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0)}px`;
      box.replaceChildren(
        ...el.value.split("\n").map((l) => {
          const d = document.createElement("div");
          d.textContent = l || " ";
          return d;
        }),
      );
      const hs = Array.from(box.children).map((c) => (c as HTMLElement).getBoundingClientRect().height);
      box.replaceChildren();
      setHeights(hs.some((h) => h > 0) ? hs : null);
    };
    timer = window.setTimeout(measure, 60);
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(measure, 60);
    }) : null;
    ro?.observe(el);
    return () => {
      window.clearTimeout(timer);
      ro?.disconnect();
    };
  }, [wrap, value]);

  useEffect(syncScroll, [heights, wrap, syncScroll]);

  const selectedLines = (el: HTMLTextAreaElement) => {
    const v = el.value;
    const s = el.selectionStart;
    let e = el.selectionEnd;
    if (e > s && v[e - 1] === "\n") e -= 1;
    const start = v.lastIndexOf("\n", s - 1) + 1;
    const nl = v.indexOf("\n", e);
    const end = nl === -1 ? v.length : nl;
    return { start, end, block: v.slice(start, end) };
  };

  const indent = (el: HTMLTextAreaElement) => {
    const s = el.selectionStart;
    const e = el.selectionEnd;
    if (s === e || !el.value.slice(s, e).includes("\n")) {
      write(INDENT);
      return;
    }
    const { start, end, block } = selectedLines(el);
    const out = block
      .split("\n")
      .map((l) => (l ? INDENT + l : l))
      .join("\n");
    write(out, start, end);
    el.setSelectionRange(start, start + out.length);
  };

  const outdent = (el: HTMLTextAreaElement) => {
    const s = el.selectionStart;
    const e = el.selectionEnd;
    const { start, end, block } = selectedLines(el);
    let firstCut = 0;
    const out = block
      .split("\n")
      .map((l, i) => {
        const cut = l.startsWith("\t") ? 1 : (/^ {1,2}/.exec(l)?.[0].length ?? 0);
        if (i === 0) firstCut = cut;
        return l.slice(cut);
      })
      .join("\n");
    if (out === block) return;
    write(out, start, end);
    if (s === e) {
      const pos = Math.max(start, s - firstCut);
      el.setSelectionRange(pos, pos);
    } else el.setSelectionRange(start, start + out.length);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (mod && !e.shiftKey && !e.altKey && key === "s") {
      e.preventDefault();
      e.stopPropagation();
      onSave();
      return;
    }
    if (mod && !e.shiftKey && !e.altKey && key === "g") {
      e.preventDefault();
      e.stopPropagation();
      setGoto(String(caret.ln));
      return;
    }
    if (e.key === "Escape") {
      tabEscape.current = true;
      return;
    }
    if (e.key === "Tab" && !mod && !e.altKey) {
      if (tabEscape.current) {
        tabEscape.current = false;
        return;
      }
      e.preventDefault();
      if (e.shiftKey) outdent(el);
      else indent(el);
      updateCaret();
      return;
    }
    tabEscape.current = false;
    if (e.key === "Enter" && !mod && !e.shiftKey && !e.altKey && !e.nativeEvent.isComposing) {
      const v = el.value;
      const ls = v.lastIndexOf("\n", el.selectionStart - 1) + 1;
      const lead = /^[ \t]*/.exec(v.slice(ls, el.selectionStart))?.[0] ?? "";
      if (lead) {
        e.preventDefault();
        write(`\n${lead}`);
        updateCaret();
      }
    }
  };

  const submitGoto = () => {
    const n = parseInt(goto ?? "", 10);
    setGoto(null);
    if (Number.isFinite(n)) goToLine(n);
    else ta.current?.focus();
  };

  const digits = String(lines).length;

  return (
    <div className="ce">
      <div className="ce-body">
        <div className="ce-gutter" aria-hidden style={{ width: `calc(${Math.max(2, digits)}ch + 22px)` }}>
          <div ref={gutterInner} className="ce-gutter-inner">
            {heights ? heights.map((h, i) => <div key={i} style={{ height: h }}>{i + 1}</div>) : <pre>{numbers}</pre>}
          </div>
        </div>
        <textarea
          ref={ta}
          className={`ce-text ${wrap ? "wrap" : ""}`}
          value={value}
          aria-label={label}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          wrap={wrap ? "soft" : "off"}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKeyDown}
          onKeyUp={updateCaret}
          onClick={updateCaret}
          onSelect={updateCaret}
          onScroll={syncScroll}
        />
        <div ref={mirror} className="ce-mirror" aria-hidden />
      </div>
      <div className="ce-status" role="group" aria-label="Editor status">
        <span>
          Ln {caret.ln}, Col {caret.col}
        </span>
        <span>{lines === 1 ? "1 line" : `${lines.toLocaleString()} lines`}</span>
        <span title={eol === "crlf" ? "Windows line endings, kept when you save" : "Unix line endings, kept when you save"}>{eol === "crlf" ? "CRLF" : "LF"}</span>
        {dirty ? (
          <span className="badge warning" aria-live="polite">
            ● Modified
          </span>
        ) : (
          <span className="muted" aria-live="polite">
            ✓ Saved
          </span>
        )}
        <div className="grow" />
        {goto !== null ? (
          <form
            className="row"
            style={{ gap: 4 }}
            onSubmit={(e) => {
              e.preventDefault();
              submitGoto();
            }}
          >
            <label className="hint" htmlFor="ce-goto">
              Go to line
            </label>
            <input
              id="ce-goto"
              className="input ce-goto"
              autoFocus
              inputMode="numeric"
              value={goto}
              aria-label={`Line number, 1 to ${lines}`}
              onChange={(e) => setGoto(e.target.value.replace(/[^0-9]/g, ""))}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setGoto(null);
                  ta.current?.focus();
                }
              }}
            />
            <button type="submit" className="btn sm">
              Go
            </button>
          </form>
        ) : (
          <button type="button" className="btn ghost sm" onClick={() => setGoto(String(caret.ln))} title="Go to line (Ctrl+G)">
            <CornerDownRight size={13} /> Go to line
          </button>
        )}
        <button type="button" className="btn ghost sm" onClick={onRevert} disabled={!dirty || saving} title="Throw away your changes and show the file as it is on disk">
          <RotateCcw size={13} /> Revert
        </button>
        <button type="button" className="btn primary sm" onClick={onSave} disabled={!dirty || saving} title="Save (Ctrl+S)">
          <Save size={13} /> {saving ? "Saving…" : "Save"}
        </button>
      </div>
    </div>
  );
}
