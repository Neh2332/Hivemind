import type { FileKind } from "./types";

const LANGUAGES: Record<string, string> = {
  ts: "TypeScript",
  tsx: "TypeScript JSX",
  mts: "TypeScript",
  cts: "TypeScript",
  js: "JavaScript",
  jsx: "JavaScript JSX",
  mjs: "JavaScript",
  cjs: "JavaScript",
  json: "JSON",
  jsonc: "JSON with comments",
  json5: "JSON5",
  py: "Python",
  pyi: "Python stub",
  pyw: "Python",
  ipynb: "Jupyter notebook",
  rs: "Rust",
  go: "Go",
  java: "Java",
  kt: "Kotlin",
  kts: "Kotlin script",
  scala: "Scala",
  swift: "Swift",
  c: "C",
  h: "C header",
  cc: "C++",
  cpp: "C++",
  cxx: "C++",
  hpp: "C++ header",
  hh: "C++ header",
  cs: "C#",
  fs: "F#",
  vb: "Visual Basic",
  rb: "Ruby",
  php: "PHP",
  pl: "Perl",
  lua: "Lua",
  r: "R",
  dart: "Dart",
  ex: "Elixir",
  exs: "Elixir",
  erl: "Erlang",
  hs: "Haskell",
  clj: "Clojure",
  zig: "Zig",
  nim: "Nim",
  sql: "SQL",
  graphql: "GraphQL",
  gql: "GraphQL",
  proto: "Protocol Buffers",
  html: "HTML",
  htm: "HTML",
  xml: "XML",
  svg: "SVG",
  css: "CSS",
  scss: "SCSS",
  sass: "Sass",
  less: "Less",
  vue: "Vue",
  svelte: "Svelte",
  astro: "Astro",
  md: "Markdown",
  markdown: "Markdown",
  mdx: "MDX",
  rst: "reStructuredText",
  txt: "Plain text",
  log: "Log",
  csv: "CSV",
  tsv: "TSV",
  yaml: "YAML",
  yml: "YAML",
  toml: "TOML",
  ini: "INI",
  cfg: "Config",
  conf: "Config",
  env: "Environment",
  properties: "Properties",
  sh: "Shell",
  bash: "Bash",
  zsh: "Zsh",
  fish: "Fish",
  ps1: "PowerShell",
  psm1: "PowerShell",
  psd1: "PowerShell",
  bat: "Batch",
  cmd: "Batch",
  tf: "Terraform",
  hcl: "HCL",
  lock: "Lock file",
  diff: "Diff",
  patch: "Diff",
  tex: "LaTeX",
};

const NAMES: Record<string, string> = {
  dockerfile: "Dockerfile",
  makefile: "Makefile",
  cmakelists: "CMake",
  "cmakelists.txt": "CMake",
  gemfile: "Ruby",
  rakefile: "Ruby",
  procfile: "Procfile",
  justfile: "Just",
  ".gitignore": "Git ignore",
  ".gitattributes": "Git attributes",
  ".editorconfig": "EditorConfig",
  ".env": "Environment",
  ".npmrc": "npm config",
  "license": "Plain text",
};

const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif", "svg", "apng", "jfif", "tif", "tiff"]);
const AUDIO = new Set(["mp3", "wav", "ogg", "oga", "m4a", "aac", "flac", "opus"]);
const VIDEO = new Set(["mp4", "webm", "mov", "m4v", "ogv"]);
const MARKDOWN = new Set(["md", "markdown", "mdx"]);

export const MAX_UPLOAD = 50_000_000;

export function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

export function parentOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

export function extOf(name: string): string {
  const base = baseName(name);
  const i = base.lastIndexOf(".");
  return i <= 0 ? "" : base.slice(i + 1).toLowerCase();
}

export function languageOf(name: string): string {
  const base = baseName(name).toLowerCase();
  if (NAMES[base]) return NAMES[base];
  if (base.startsWith("dockerfile")) return "Dockerfile";
  if (base.startsWith(".env")) return "Environment";
  const ext = extOf(base);
  return LANGUAGES[ext] ?? (ext ? ext.toUpperCase() : "Plain text");
}

export function isTextName(name: string): boolean {
  const base = baseName(name).toLowerCase();
  if (NAMES[base] || base.startsWith("dockerfile") || base.startsWith(".env")) return true;
  return Object.prototype.hasOwnProperty.call(LANGUAGES, extOf(base)) && kindOf(base) !== "image";
}

export function kindOf(name: string): FileKind {
  const ext = extOf(name);
  if (IMAGE.has(ext)) return "image";
  if (ext === "pdf") return "pdf";
  if (AUDIO.has(ext)) return "audio";
  if (VIDEO.has(ext)) return "video";
  if (MARKDOWN.has(ext)) return "markdown";
  return "text";
}

export const isSvg = (name: string): boolean => extOf(name) === "svg";

export const KIND_LABEL: Record<FileKind, string> = {
  text: "Text",
  markdown: "Markdown",
  image: "Image",
  pdf: "PDF",
  audio: "Audio",
  video: "Video",
  binary: "Binary",
};

export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1000) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let v = bytes;
  let u = -1;
  while (v >= 1000 && u < units.length - 1) {
    v /= 1000;
    u += 1;
  }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[u]}`;
}

export function joinPath(folder: string, rel: string): string {
  return folder ? `${folder}/${rel}` : rel;
}

export function safeRelative(rel: string): string | null {
  const parts = rel.split(/[\\/]+/).filter((p) => p && p !== ".");
  if (!parts.length || parts.some((p) => p === ".." || p.includes(":") || p.includes("\0"))) return null;
  return parts.join("/");
}
