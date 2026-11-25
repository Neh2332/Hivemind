import { type MouseEvent, useId, useRef, useState } from "react";
import { useContextMenu } from "@/components/ContextMenu";
import { Menu } from "@/components/Menu";
import { type GelatoSection, capLabel, cellText, copyText } from "@/lib/gelato";
import { useRoving } from "@/lib/roving";

export const ROWS_SHOWN = 50;

type Cell = GelatoSection["rows"][number][number];

const flat = (value: unknown) => cellText(value).replace(/[\t\r\n]+/g, " ");

const safe = (value: unknown) => (typeof value === "string" && /^[=+\-@]/.test(value) ? `'${flat(value)}` : flat(value));

export function ResultTable({ section }: { section: GelatoSection }) {
  const [all, setAll] = useState(false);
  const captionId = useId();
  const body = useRef<HTMLTableSectionElement>(null);
  const { onKeyDown } = useRoving(body, { orientation: "vertical", selector: '.gelato-row-actions button[aria-haspopup="menu"]', loop: false });
  const ctx = useContextMenu();

  const rows: Cell[][] = Array.isArray(section.rows) ? section.rows.filter(Array.isArray) : [];
  const names = Array.isArray(section.columns) ? section.columns.map(cellText) : [];
  const width = rows.reduce((n, r) => Math.max(n, r.length), names.length);
  const columns = Array.from({ length: width }, (_, i) => names[i] || `Column ${i + 1}`);
  const shown = all ? rows : rows.slice(0, ROWS_SHOWN);
  const noun = rows.length === 1 ? "row" : "rows";
  const caption = `${section.title}, ${rows.length} ${noun}${shown.length < rows.length ? `, showing ${shown.length}` : ""}`;

  if (!rows.length) return <p className="muted gelato-meta">No rows.</p>;

  const line = (row: Cell[]) => columns.map((_, i) => safe(row[i])).join("\t");
  const onRowMenu = (e: MouseEvent<HTMLTableRowElement>, row: Cell[]) => {
    const cell = (e.target as HTMLElement).closest("td");
    const index = cell && cell.dataset.col !== undefined ? Number(cell.dataset.col) : -1;
    ctx.openFor(e, [
      { label: "Copy cell", disabled: index < 0, onSelect: () => copyText(flat(row[index])) },
      { label: "Copy row", onSelect: () => copyText(line(row)) },
    ]);
  };

  return (
    <>
      <div className="gelato-table-scroll" role="region" aria-labelledby={captionId} tabIndex={0} data-scroll-2d="">
        <table className="table gelato-table">
          <caption id={captionId} className="sr-only">
            {caption}
          </caption>
          <thead>
            <tr>
              {columns.map((c, i) => (
                <th key={i} scope="col" className="gelato-cell">
                  {c}
                </th>
              ))}
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody ref={body} onKeyDown={onKeyDown}>
            {shown.map((row, r) => (
              <tr key={r} onContextMenu={(e) => onRowMenu(e, row)}>
                {columns.map((_, i) => (
                  <td key={i} data-col={i} className="gelato-cell">
                    {cellText(row[i])}
                  </td>
                ))}
                <td className="gelato-row-actions">
                  <Menu
                    title={`Actions for row ${r + 1}`}
                    trigger={<span aria-hidden="true">…</span>}
                    items={[
                      { label: "Copy row", onClick: () => copyText(line(row)) },
                      { divider: true, label: "" },
                      ...columns.map((c, i) => ({ label: capLabel(`Copy cell: ${c}`), onClick: () => copyText(flat(row[i])) })),
                    ]}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {shown.length < rows.length && (
        <button type="button" className="btn sm gelato-show-all" onClick={() => setAll(true)}>
          Show all {rows.length}
        </button>
      )}
      {section.truncated && <p className="muted gelato-meta">Cut to 200 rows.</p>}
      {ctx.element}
    </>
  );
}
