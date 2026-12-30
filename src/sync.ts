/**
 * Imports the text in force today from the source corpora into <country>/law/<language>/<level>/.
 *
 * Source corpora are the per-country repositories of lexifina/global-law (one file per provision plus
 * an index of every version with its dates), which are built from the official publications.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { Country } from "./countries/index.ts";
import { lawDir, SOURCES, bucket, saveJson, writeAct, type Head, type Provision } from "./store.ts";

export const GITHUB = "https://github.com/lexifina/";
/** Official sources use a far-future date when the day of entry into force is not fixed yet. */
const OPEN = "9000";

export interface Version {
  id: string;
  from: string;
  to: string | null;
  kundmachungsorgan?: string;
}

export const git = (cwd: string | undefined, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 28 }).trim();

export function fetchSource(repo: string): string {
  const target = join(SOURCES, repo);
  if (existsSync(join(target, ".git"))) {
    git(target, "fetch", "-q", "--depth", "1", "origin", "HEAD");
    git(target, "reset", "-q", "--hard", "FETCH_HEAD");
  } else {
    mkdirSync(SOURCES, { recursive: true });
    git(undefined, "clone", "-q", "--depth", "1", GITHUB + repo, target);
  }
  return target;
}

export function* acts(repo: string): Generator<any> {
  const files = [join(repo, "data", "fassungen.json")];
  const dir = join(repo, "data", "fassungen");
  if (existsSync(dir)) files.push(...readdirSync(dir).filter((f) => f.endsWith(".json")).sort().map((f) => join(dir, f)));
  for (const f of files) {
    if (!existsSync(f)) continue;
    const d = JSON.parse(readFileSync(f, "utf8"));
    yield* d.acts ?? [d];
  }
}

export function folders(repo: string): Record<string, string> {
  for (const name of ["ordner.json", "paths.json"]) {
    const f = join(repo, "data", name);
    if (existsSync(f)) {
      const d = JSON.parse(readFileSync(f, "utf8"));
      return d.paths ?? d;
    }
  }
  throw new Error(`${repo}: no folder index found`);
}

/** Sort key for the natural order: title, articles and sections, annexes. */
export function order(label: string): (number | string)[] {
  const number = (kind: string): [number, string] => {
    const m = label.match(new RegExp(`${kind}\\.?\\s*(\\d+)(\\w*)`));
    return m ? [Number(m[1]), m[2]] : [0, ""];
  };
  return [label === "§ 0" ? 0 : label.startsWith("Anl") ? 2 : 1, ...number("Art"), ...number("§"), ...number("Anl"), label];
}

export function compare(a: (number | string)[], b: (number | string)[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}

/** The version in force and the next future version of one provision. */
export function select(versions: Version[], today: string): { current?: Version; next?: Version } {
  let current: Version | undefined;
  let next: Version | undefined;
  for (const v of versions) {
    if (v.from > today) {
      if (!next || v.from < next.from) next = v;
    } else if ((!v.to || v.to >= today) && (!current || v.from > current.from)) current = v;
  }
  return { current, next };
}

/** Text of one provision file: no blank lines, and no headings that would break the structure of our file. */
export function clean(text: string): string {
  return text.split(/\r?\n/).filter((z) => z.trim()).join("\n").replace(/^#+ (.*)$/gm, "**$1**");
}

export function headOf(country: Country, level: string, a: any, folder: string): Head {
  return {
    title: String(a.kurztitel || a.slug).split(/\s+/).join(" ").trim(),
    short: a.abk || "",
    type: folder.split("/")[0],
    first_published: a.stamm,
    source_id: a.gesetzesnummer,
    source_url: country.actUrl(level, a.gesetzesnummer),
    provision_url: country.documentUrl(level, "{id}"),
    country: country.code,
    level,
    language: country.language,
    language_status: country.languageStatus,
  };
}

function importLevel(country: Country, level: string, repo: string, today: string): string {
  // The corpus holds the text as of its last commit; a version that started later is still the old text.
  const asOf = git(repo, "log", "-1", "--format=%cs");
  const folder = folders(repo);
  const target = lawDir(country.code, country.language, level);
  const keep = new Set<string>();
  let changed = 0;
  for (const a of acts(repo)) {
    const provisions: Provision[] = [];
    const sorted = [...a.provisions].sort((x: any, y: any) => compare(order(x.apa), order(y.apa)));
    for (const p of sorted) {
      const { current: v, next } = select(p.versions, today);
      if (!v) continue;
      const file = join(repo, folder[a.slug], p.file);
      const text = existsSync(file) ? clean(readFileSync(file, "utf8")) : "";
      if (!text) continue;
      provisions.push({
        label: p.apa,
        id: v.id,
        since: v.from,
        until: v.to && v.to < OPEN ? v.to : undefined,
        next_from: next && (next.from < OPEN ? next.from : "open"),
        next_id: next?.id,
        stale: v.from > asOf || undefined,
        amended_by: v.kundmachungsorgan?.split("zuletzt geändert durch ")[1],
        text,
      });
    }
    if (!provisions.length) {
      const v = a.provisions.map((p: any) => select(p.versions, today).current).find(Boolean);
      if (!v) continue;
      // Acts whose content was published as an image or PDF only.
      provisions.push({ label: "§ 0", id: v.id, since: v.from, text: country.noText });
    }
    const path = join(target, bucket(a.slug), `${a.slug}.md`);
    keep.add(path);
    changed += Number(writeAct(path, headOf(country, level, a, folder[a.slug]), provisions));
  }
  if (!keep.size) throw new Error(`${country.code}/${level}: no acts found, stopping`);
  const gone = existsSync(target) ? readdirSync(target, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".md")).map((f) => join(target, f)).filter((f) => !keep.has(f)) : [];
  if (gone.length > Math.max(50, keep.size * 0.05)) throw new Error(`${country.code}/${level}: ${gone.length} acts would be removed, please check`);
  gone.forEach((f) => unlinkSync(f));
  console.log(`${country.code}/${level}: ${keep.size} acts (as of ${asOf}), ${changed} new or changed, ${gone.length} repealed`);
  return asOf;
}

export function sync(country: Country, download = true): void {
  const today = new Date().toISOString().slice(0, 10);
  const get = (repo: string) => (download ? fetchSource(repo) : join(SOURCES, repo));
  const law = Object.fromEntries(Object.entries(country.lawSources).map(([level, repo]) => [level, importLevel(country, level, get(repo), today)]));
  const caselaw = Object.fromEntries(country.caselawSources.map((repo) => [repo, git(get(repo), "log", "-1", "--format=%cs")]));
  saveJson(lawDir(country.code, "status.json"), { checked: today, law, caselaw });
}
