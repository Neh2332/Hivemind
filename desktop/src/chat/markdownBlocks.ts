const FENCE = /^ {0,3}(`{3,}|~{3,})/;
// shortcut: a list, indented code, link definition or HTML line makes the whole text one block, upgrade with marked's lexer if long lists re-render too much
const DOUBT = /^\s*(?:[-*+]|\d+[.)])\s|^ {4,}\S|^\t|^ {0,3}\[[^\]]+\]:\s|^\s*<[a-zA-Z/!]/;

export function splitMarkdownBlocks(source: string): string[] {
  const text = source.replace(/\r\n?/g, "\n");
  const blocks: string[] = [];
  let cur: string[] = [];
  let fence = "";
  for (const line of text.split("\n")) {
    const mark = FENCE.exec(line)?.[1] ?? "";
    if (fence) {
      cur.push(line);
      if (mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) fence = "";
    } else if (mark) {
      fence = mark;
      cur.push(line);
    } else if (!line.trim()) {
      if (cur.length) blocks.push(cur.join("\n"));
      cur = [];
    } else if (DOUBT.test(line)) {
      return [text];
    } else {
      cur.push(line);
    }
  }
  if (cur.length) blocks.push(cur.join("\n"));
  return blocks.length ? blocks : [text];
}
