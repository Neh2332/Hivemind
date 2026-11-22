const raw = import.meta.glob("./fixtures/screens/*.txt", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

export const SCREEN_NAMES = Object.keys(raw)
  .map((path) => path.replace(/^.*\/(.+)\.txt$/, "$1"))
  .sort();

export function screenText(name: string): string {
  const text = raw[`./fixtures/screens/${name}.txt`];
  if (text === undefined) throw new Error(`no screen fixture named ${name}`);
  return text;
}

export function screenRows(name: string): string[] {
  return screenText(name).replace(/\n$/, "").split("\n");
}

export function isAlt(name: string): boolean {
  return name.startsWith("alt-");
}
