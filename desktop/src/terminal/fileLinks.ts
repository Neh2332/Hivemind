export interface FileLink {
  start: number;
  length: number;
  path: string;
  line: number | null;
}

const FILE_LINK = /(?<![\w/:.@\\-])(?:\.\/)?(?:[\w@-][\w@.-]*\/)*[\w-][\w.-]*\.[A-Za-z][A-Za-z0-9]{1,7}(?::(\d{1,6}))?(?::\d{1,6})?(?![\w/])/g;
const MAX_SCAN = 2000;

export function findFileLinks(text: string): FileLink[] {
  const links: FileLink[] = [];
  for (const m of text.slice(0, MAX_SCAN).matchAll(FILE_LINK)) {
    const path = m[0].replace(/(?::\d+){1,2}$/, "").replace(/^\.\//, "");
    links.push({ start: m.index, length: m[0].length, path, line: m[1] ? Number(m[1]) : null });
  }
  return links;
}
