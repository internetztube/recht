/**
 * Builds the history of the law book: one commit per amendment, dated with the day it entered into force
 * and naming the gazette that made it.
 *
 * The source corpora record every version of every provision as a commit. This step replays them into
 * our one-file-per-act layout and feeds the result to `git fast-import`. It runs once, to create the
 * branch the weekly update then continues.
 */
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import type { Country } from "./countries/index.ts";
import { COMMITTER, SOURCES, actText, bucket, lawDir, type Head, type Provision } from "./store.ts";
import { acts, clean, compare, folders, git, headOf, names, order, select, type Version } from "./sync.ts";

interface Act {
  path: string;
  head: Head;
  name: string;
  /** provision file -> label and versions */
  files: Map<string, { label: string; versions: Version[] }>;
  /** provision file -> blob in the source repository, as of the commit being replayed */
  state: Map<string, string>;
  last: string;
  /** Day of the latest change replayed so far. */
  day: string;
}

interface Event {
  level: string;
  repo: string;
  commit: string;
  /** Day of entry into force; never earlier than the change before it in the same act. */
  date: string;
  /** Position of the commit in its source. */
  index: number;
  author: string;
  email: string;
  gazette: string;
  act: Act;
  changes: [file: string, blob: string | null][];
}

const ZERO = /^0+$/;

/**
 * Every change of one source, split by act, in the order of the source.
 *
 * A source adds acts in batches, each with its whole past, so its commits are in order within an act but
 * not across acts. Commits without a day of entry into force (corrections, moved files) take the day of
 * the act's latest change.
 */
function events(country: Country, level: string): Event[] {
  const name = country.lawSources[level];
  const repo = join(SOURCES, name);
  if (git(repo, "rev-parse", "--is-shallow-repository") === "true") git(repo, "fetch", "-q", "--unshallow", "origin");
  const folder = folders(repo);
  const named = names(country, repo, lawDir(country.code, country.language, level));
  const byFolder = new Map<string, Act>();
  for (const a of acts(repo)) {
    if (!folder[a.slug]) continue;
    // The files of the history carry no links to the source: those came with a later commit, and leaving
    // them out keeps every version identical to the one first published, whatever the file is called.
    const { source_url: _, provision_url: __, ...rest } = headOf(country, level, a, folder[a.slug]);
    const head = rest as Head;
    const slug = named.get(String(a.gesetzesnummer)) ?? a.slug;
    byFolder.set(folder[a.slug].split("/").at(-1)!, {
      path: `${country.code}/law/${country.language}/${level}/${bucket(slug)}/${slug}.md`,
      head,
      name: country.aliases[slug] || (head.short && head.short.toLowerCase() !== slug ? head.short : head.title),
      files: new Map(a.provisions.map((p: any) => [p.file, { label: p.apa, versions: p.versions }])),
      state: new Map(),
      last: "",
      day: "",
    });
  }
  const trailer = (key: string) => `%(trailers:key=${key},valueonly,separator=)`;
  const log = git(repo, "log", "--reverse", "--no-renames", "--raw", "--no-abbrev", `--format=%x01%H%x02%as%x02%an%x02%ae%x02${trailer("In-force")}%x02${trailer("Gazette")}`);
  const list: Event[] = [];
  let index = 0;
  for (const entry of log.split("\x01").slice(1)) {
    const [first, ...lines] = entry.split("\n");
    const [commit, authored, author, email, inForce, gazette] = first.split("\x02");
    const changes = new Map<Act, Event["changes"]>();
    for (const line of lines) {
      if (!line.startsWith(":")) continue;
      const [info, path] = line.split("\t");
      const parts = path.split("/");
      // <act folder>/<provision file>, where the file can sit in a subfolder and the act folder under kind and year
      let act: Act | undefined;
      let file = "";
      for (let i = parts.length - 2; i >= 0 && !act; i--) {
        file = parts.slice(i + 1).join("/");
        if (byFolder.get(parts[i])?.files.has(file)) act = byFolder.get(parts[i]);
      }
      if (!act) continue;
      const blob = info.split(" ")[3];
      if (!changes.has(act)) changes.set(act, []);
      changes.get(act)!.push([file, ZERO.test(blob) ? null : blob]);
    }
    index++;
    for (const [act, files] of changes) {
      // A file that moves shows up as removed and added: apply removals first.
      files.sort((a, b) => Number(b[1] === null) - Number(a[1] === null));
      const date = inForce.trim() || act.day || authored;
      if (date > act.day) act.day = date;
      list.push({ level, repo, commit, date: act.day, index, author, email, gazette: gazette.trim(), act, changes: files });
    }
  }
  return list;
}

/** Reads blobs from a source repository in bulk and keeps their cleaned text. */
function load(repo: string, blobs: string[], texts: Map<string, string>): void {
  for (let i = 0; i < blobs.length; i += 2000) {
    const out = spawnSync("git", ["cat-file", "--batch"], { cwd: repo, input: blobs.slice(i, i + 2000).join("\n") + "\n", maxBuffer: 1 << 30 }).stdout;
    let at = 0;
    while (at < out.length) {
      const end = out.indexOf(10, at);
      const [blob, , size] = out.toString("latin1", at, end).split(" ");
      const n = Number(size);
      texts.set(blob, clean(out.toString("utf8", end + 1, end + 1 + n)));
      at = end + 1 + n + 1;
    }
  }
}

function render(act: Act, date: string, texts: Map<string, string>): string {
  const provisions: Provision[] = [];
  for (const [file, blob] of act.state) {
    const text = texts.get(blob);
    if (!text) continue;
    const { label, versions } = act.files.get(file)!;
    // The version of that day; for a text the index does not date, the first version after it.
    const v = select(versions, date).current ?? versions.filter((x) => x.from > date).sort((a, b) => (a.from < b.from ? -1 : 1))[0] ?? versions[0];
    provisions.push({ label, id: v?.id ?? "", since: v?.from ?? date, amended_by: v?.kundmachungsorgan?.split("zuletzt geändert durch ")[1], text });
  }
  if (!provisions.length) return "";
  provisions.sort((a, b) => compare(order(a.label), order(b.label)));
  return actText(act.head, provisions);
}

/** Git cannot record dates before 1970: such commits get the first second of 1970 and the real day in the message. */
const seconds = (date: string) => Math.max(1, Date.parse(`${date}T12:00:00Z`) / 1000);

export async function history(selected: Country[], target: string, branch: string): Promise<void> {
  if (git(target, "branch", "--list", branch)) throw new Error(`Branch ${branch} exists in ${target}: delete it first or choose another name`);
  const all = selected.flatMap((c) => Object.keys(c.lawSources).map((level) => events(c, level)));
  const texts = new Map<string, string>();
  for (const list of all) {
    if (!list.length) continue;
    const blobs = new Set(list.flatMap((e) => e.changes.map((c) => c[1]).filter((b): b is string => b !== null)));
    load(list[0].repo, [...blobs], texts);
  }
  // By day; on the same day, changes of one source commit stay together.
  const sorted = all.flat().map((e, i) => [e, i] as const).sort((a, b) => (a[0].date < b[0].date ? -1 : a[0].date > b[0].date ? 1 : a[0].repo === b[0].repo ? a[0].index - b[0].index || a[1] - b[1] : a[1] - b[1]));
  const merged: Event[][] = [];
  for (const [e] of sorted) {
    const group = merged.at(-1);
    if (group && group[0].commit === e.commit && group[0].date === e.date) group.push(e);
    else merged.push([e]);
  }

  const importer = spawn("git", ["fast-import", "--quiet", "--date-format=raw"], { cwd: target, stdio: ["pipe", "inherit", "inherit"] });
  const send = async (data: string) => {
    if (!importer.stdin.write(data)) await once(importer.stdin, "drain");
  };
  const data = (s: string) => `data ${Buffer.byteLength(s)}\n${s}\n`;
  let commits = 0;
  for (const group of merged) {
    const e = group[0];
    const touched = new Set<Act>();
    for (const { act, changes } of group) {
      for (const [file, blob] of changes) {
        if (blob) act.state.set(file, blob);
        else act.state.delete(file);
      }
      touched.add(act);
    }
    const files: string[] = [];
    const names: string[] = [];
    for (const act of touched) {
      const content = render(act, e.date, texts);
      if (content === act.last) continue;
      files.push(content ? `M 100644 inline ${act.path}\n${data(content)}` : `D ${act.path}\n`);
      names.push(act.name);
      act.last = content;
    }
    if (!files.length) continue;
    const who = `${COMMITTER} ${seconds(e.date)} +0000`;
    const subject = `${e.date}: ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""} (${e.gazette || "text as recorded by the source"})`;
    const message = `${subject}\n\nIn-force: ${e.date}\n${e.gazette ? `Gazette: ${e.gazette}\n` : ""}`;
    await send(`commit refs/heads/${branch}\nauthor ${who}\ncommitter ${who}\n${data(message)}${files.join("")}\n`);
    commits++;
  }
  importer.stdin.end();
  const [code] = await once(importer, "close");
  if (code) throw new Error(`git fast-import failed with code ${code}`);
  console.log(`${commits} commits on branch ${branch}, from ${merged[0]?.[0].date} to ${merged.at(-1)?.[0].date}`);
}
