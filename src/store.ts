/**
 * On-disk format of the law book: one Markdown file per act, one line per paragraph of text.
 * One paragraph per line means `git diff` shows exactly which paragraph was removed or added.
 * The format is specified in FORMAT.md.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const ROOT = join(import.meta.dirname, "..");
/** The law book of a country: <country>/law/<language>/<level>/<first letter>/<act>.md */
export const lawDir = (country: string, ...rest: string[]): string => join(ROOT, country, "law", ...rest);
export const SOURCES = join(ROOT, ".sources");
export const CACHE = join(ROOT, ".cache");
/** Generated files are written into the repository itself: <country>/ai/<language>/… */
export const OUT = ROOT;

export interface Head {
  title: string;
  /** Short name such as "MRG"; empty if the act has none. */
  short: string;
  /** Type of act as the source names it. */
  type: string;
  first_published: string;
  /** Identifier of the act in the official source. */
  source_id: string;
  /** The act as in force today in the official source. */
  source_url: string;
  /** A single provision in the official source; "{id}" stands for the provision's id. */
  provision_url: string;
  country: string;
  level: string;
  language: string;
  language_status: "official" | "translation";
}

export interface Provision {
  label: string;
  /** Identifier of this version of the provision in the official source. */
  id: string;
  since: string;
  until?: string;
  /** First day of the next version, or "open" if that day is not fixed yet. */
  next_from?: string;
  next_id?: string;
  /** True if the source changed the provision after the text here was taken. */
  stale?: boolean;
  amended_by?: string;
  text: string;
}

export function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

/** Every commit is made in the name of the automation that runs the updates. */
export const COMMITTER = "github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>";

/** Subfolder of an act: its first letter, so that no folder grows beyond what a web interface lists. */
export const bucket = (slug: string): string => (/^[a-z]/.test(slug) ? slug[0] : "0-9");

/** The file of an act: front matter, title, then each provision with its data and text. */
export function actText(head: Head, provisions: Provision[]): string {
  const lines = ["---", ...Object.entries(head).map(([k, v]) => `${k}: ${JSON.stringify(v)}`), "---", "", `# ${head.title}`, ""];
  for (const { text, ...meta } of provisions) {
    const kept = Object.fromEntries(Object.entries(meta).filter(([, v]) => v));
    lines.push(`## ${meta.label}`, `<!-- ${JSON.stringify(kept)} -->`, "", text.trim(), "");
  }
  return lines.join("\n");
}

/** Writes an act; returns true if the file changed. */
export function writeAct(path: string, head: Head, provisions: Provision[]): boolean {
  const content = actText(head, provisions);
  if (existsSync(path) && readFileSync(path, "utf8") === content) return false;
  write(path, content);
  return true;
}

export function readAct(path: string): { head: Head; provisions: Provision[] } {
  const s = readFileSync(path, "utf8");
  const end = s.indexOf("\n---\n");
  const head = Object.fromEntries(
    s.slice(4, end).split("\n").map((line) => {
      const i = line.indexOf(": ");
      return [line.slice(0, i), JSON.parse(line.slice(i + 2))];
    }),
  ) as Head;
  const rest = s.slice(end + 5);
  const hits = [...rest.matchAll(/^## .*\n<!-- (\{.*\}) -->\n/gm)];
  const provisions = hits.map((h, i) => ({
    ...JSON.parse(h[1]),
    text: rest.slice(h.index + h[0].length, hits[i + 1]?.index ?? rest.length).trim(),
  }));
  return { head, provisions };
}

export function loadJson<T>(path: string, fallback: T): T {
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : fallback;
}

export function saveJson(path: string, data: unknown): void {
  write(path, JSON.stringify(data));
}
