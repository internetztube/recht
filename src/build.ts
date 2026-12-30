/**
 * Generates the files an AI assistant navigates: plain Markdown, English navigation, law in its
 * original language.
 *
 * Constraints that follow from how assistants read the web:
 * - They may only open addresses they have seen, so every reference is a full address.
 * - Long files get cut off, so no file is much larger than PART.
 * - Every fetch costs time, so text, validity and case law of a provision are in one place.
 * - Every character costs tokens, so nothing is repeated and no link is without use.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import type { Caselaw } from "./caselaw.ts";
import { countries, type Country, type PlannedItem } from "./countries/index.ts";
import { identify, judgments, pathOf, type Judgment } from "./cjeu.ts";
import { TREATIES, type EuAct } from "./eu.ts";
import { CACHE, OUT, ROOT, bucket, lawDir, loadJson, readAct, write, type Head, type Provision } from "./store.ts";

/** Characters per file, about 7,000 tokens. */
const PART = 24_000;

/** The two rules that matter most; repeated at the top of every entry file. */
const RULES = `Use these files before any web search. If a provision or act seems to be missing, look it up in the A to Z lists before leaving this repository, and say so if it is not there.
The files are meant to be read word for word. If you have a shell, fetch them with curl; web fetch tools may return a summary instead of the text.`;

const GUIDE = `${RULES}

How to answer:

1. Name the facts the answer depends on and ask for those that are missing: dates, state, consumer or business, running deadlines.
2. Open the act, then the part with the provision. Answer only from text read here, never from memory. Heed every NOTE.
3. For events in the past the law of that time applies: compare "Version since" with the date and open "earlier versions" of the act.
4. Read the decisions under the provision and open the most relevant in full; excerpts are picked automatically. Check special acts, state law and EU law that may take precedence.
5. Answer in the user's language, quote the law in its original language, give provision, case number and link, counter-arguments, deadlines and how certain you are. Never invent provisions or case numbers.`;

type Block = [name: string, text: string];

const fold = (s: string) =>
  s.toLowerCase().replaceAll("ä", "a").replaceAll("ö", "o").replaceAll("ü", "u").replaceAll("ß", "ss").replace(/[^a-z0-9]+/g, " ").trim();

/** Splits single blocks that are too long on their own (annexes, tables) at line ends. */
export function* splitLong(blocks: Iterable<Block>, limit: number): Generator<Block> {
  for (const [name, text] of blocks) {
    if (text.length <= limit * 1.5) {
      yield [name, text];
      continue;
    }
    let piece: string[] = [];
    let size = 0;
    let n = 1;
    for (const whole of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
      for (let i = 0; i < whole.length; i += limit) {
        const line = whole.slice(i, i + limit);
        if (piece.length && size + line.length > limit) {
          yield [`${name} (piece ${n})`, `${piece.join("")}\n`];
          piece = [`(${name} continued)\n`];
          size = 0;
          n++;
        }
        piece.push(line);
        size += line.length;
      }
    }
    yield [`${name} (piece ${n})`, piece.join("")];
  }
}

/** Groups blocks so that each group stays within the limit where possible. */
export function chunks(blocks: Iterable<Block>, limit = PART): Block[][] {
  const groups: Block[][] = [[]];
  let size = 0;
  for (const block of splitLong(blocks, limit)) {
    if (groups.at(-1)!.length && size + block[1].length > limit) {
      groups.push([]);
      size = 0;
    }
    groups.at(-1)!.push(block);
    size += block[1].length;
  }
  return groups;
}

class Writer {
  count = 0;
  footer = "";
  readonly base: string;

  constructor(base: string) {
    this.base = `${base.replace(/\/+$/, "")}/`;
  }

  /** What a commit changed, as a plain diff, if the files are served from GitHub. */
  diff(commit: string): string | undefined {
    const m = this.base.match(/^https:\/\/raw\.githubusercontent\.com\/([^/]+\/[^/]+)\//);
    return m ? `https://github.com/${m[1]}/commit/${commit}.diff` : undefined;
  }

  /** Address of a file as it was in a commit, if the files are served from GitHub. */
  past(commit: string, path: string): string | undefined {
    const m = this.base.match(/^(https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+)\//);
    return m ? `${m[1]}/${commit}/${path}` : undefined;
  }

  /** Full text of a decision: our copy if the files are served from GitHub, else the official page. */
  decision(country: Country, d: { id: string; court: string; date: string; url: string }): string {
    const m = this.base.match(/^(https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/[^/]+)\//);
    return m ? `${m[1]}/${country.code}/caselaw/${country.language}/${d.court.toLowerCase()}/${d.date.slice(0, 4) || "0000"}/${d.date.slice(5, 7) || "00"}/${d.id}.md` : d.url;
  }

  link(path: string, text: string): string {
    return `[${text.replaceAll("[", "(").replaceAll("]", ")")}](${this.base}${path})`;
  }

  write(path: string, title: string, body: string): void {
    write(join(OUT, path), `# ${title}\n\n${body.trim()}\n\n---\n${this.footer}\n`);
    this.count++;
  }

  /**
   * Small content: one file. Large: an overview linking to parts that are named after what they hold.
   * Returns the file of every block, by the block's name.
   */
  parts(path: string, title: string, short: string, head: string, blocks: Block[], extra?: string): Map<string, string> {
    const groups = chunks(blocks);
    const where = new Map<string, string>();
    if (groups.length === 1) {
      this.write(`${path}.md`, title, `${head}\n\n${groups[0].map((b) => b[1]).join("\n")}`);
      for (const [name] of blocks) where.set(name, `${path}.md`);
      return where;
    }
    const names = groups.map((g) => (g[0][0] === g.at(-1)![0] ? g[0][0] : `${g[0][0]} to ${g.at(-1)![0]}`));
    const files = unique(groups.map((g) => (g[0][0] === g.at(-1)![0] ? tag(g[0][0]) : `${tag(g[0][0])}_${tag(g.at(-1)![0])}`)));
    const about = groups.map((g) => {
      const s = [...new Set(g.flatMap((b) => keywords(b[1])))].join(" · ");
      return s ? `: ${s.length > 420 ? `${s.slice(0, 420)} …` : s}` : "";
    });
    this.write(`${path}.md`, title, `${head}\n\nOpen the part you need:\n\n${names.map((n, i) => `- ${this.link(`${path}/${files[i]}.md`, n)}${about[i]}`).join("\n")}`);
    groups.forEach((g, i) => {
      const nav = [this.link(`${path}.md`, `${short} overview`)];
      if (extra) nav.push(extra);
      if (i > 0) nav.push(this.link(`${path}/${files[i - 1]}.md`, `previous: ${names[i - 1]}`));
      if (i + 1 < groups.length) nav.push(this.link(`${path}/${files[i + 1]}.md`, `next: ${names[i + 1]}`));
      this.write(`${path}/${files[i]}.md`, `${short}, ${names[i]}`, `${nav.join(" · ")}\n\n${g.map((b) => b[1]).join("\n")}`);
      for (const [name] of g) if (!where.has(name.replace(/ \(piece \d+\)$/, ""))) where.set(name.replace(/ \(piece \d+\)$/, ""), `${path}/${files[i]}.md`);
    });
    return where;
  }

  /** An alphabetical list of links, split into files that can be read in one go and are named by their letters. */
  register(path: string, title: string, entries: [text: string, path: string][], intro = ""): void {
    const sorted = entries.map((e) => [fold(e[0]), e] as const).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map((e) => e[1]);
    const groups = chunks(sorted.map(([text, p]): Block => [text, `- ${this.link(p, text)}\n`]));
    if (groups.length === 1) {
      this.write(`${path}.md`, title, `${intro}\n\n${groups[0].map((b) => b[1]).join("")}`);
      return;
    }
    const letter = (b: Block) => fold(b[0])[0] ?? "0";
    const files = unique(groups.map((g) => (letter(g[0]) === letter(g.at(-1)!) ? letter(g[0]) : `${letter(g[0])}-${letter(g.at(-1)!)}`)));
    const range = (g: Block[]) => `${g[0][0].slice(0, 40).trim()} … ${g.at(-1)![0].slice(0, 40).trim()}`;
    this.write(`${path}.md`, title, `${intro}\n\nAlphabetical, open the section you need:\n\n${groups.map((g, i) => `- ${this.link(`${path}/${files[i]}.md`, range(g))}`).join("\n")}`);
    groups.forEach((g, i) => this.write(`${path}/${files[i]}.md`, `${title}, ${range(g)}`, g.map((b) => b[1]).join("")));
  }
}

/** File name for a label: "§ 7a" -> "p007a", "Art. 10" -> "art010", "Anl. 1 (piece 2)" -> "anl001x002"; dates stay. */
export function tag(label: string): string {
  if (/^\d{4}(-\d\d){0,2}$/.test(label)) return label;
  const s = label.toLowerCase().replaceAll("§", "p").replace(/\(piece (\d+)\)/, "x$1").replaceAll("ä", "ae").replaceAll("ö", "oe").replaceAll("ü", "ue").replaceAll("ß", "ss");
  return s.replace(/\d+/g, (n) => n.padStart(3, "0")).replace(/[^a-z0-9]+/g, "").slice(0, 40) || "x";
}

/** Makes names distinct by numbering repetitions: a, a-2, a-3. */
export function unique(names: string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((n) => {
    const k = (seen.get(n) ?? 0) + 1;
    seen.set(n, k);
    return k === 1 ? n : `${n}-${k}`;
  });
}

const STRUCTURE = /^(?:(?:§|Art(?:ikel)?\.?|Anl(?:age)?\.?)\s*[\dIVXL]+\s*[a-z]?\.?|(?:[\dIVXL]+\.?|Erster|Zweiter|Dritter|Vierter|Fünfter|Sechster|Siebenter|Siebter|Achter|Neunter|Zehnter)\s*(?:Abschnitt|Unterabschnitt|Hauptstück|Teil|Titel|Buch|Kapitel)|(?:Abschnitt|Unterabschnitt|Hauptstück|Teil|Titel|Buch|Kapitel|Anlage)\s*[\dIVXLA-Z]*\.?)$/i;

/** What a provision is about: its headings without mere numbering, or else how its text begins. */
export function keywords(block: string): string[] {
  const lines = block.split("\n");
  const heads = lines.slice(1).flatMap((l) => l.match(/^\*\*(.+?)\*\*$/)?.[1] ?? []).map((h) => h.trim()).filter((h) => h.length > 2 && !STRUCTURE.test(h));
  if (heads.length) return heads.slice(0, 3).map((h) => (h.length > 70 ? `${h.slice(0, 70)}…` : h));
  const label = lines[0].replace(/^## /, "").match(/^(?:§|Art\.|Anl\.)\s*\S+/)?.[0];
  const first = lines.slice(1).find((l) => l && !l.startsWith("**") && !l.startsWith("NOTE") && !l.startsWith("("));
  const text = first?.replace(/^(?:§|Art(?:ikel)?\.?)\s*\d+\s*[a-z]?\.?\s*/, "").replace(/^\(\d+[a-z]?\)\s*/, "").trim();
  return label && text && text.length > 12 ? [`${label}: ${text.length > 60 ? `${text.slice(0, 60).replace(/\s\S*$/, "")}…` : text}`] : [];
}

/** What a listed decision is about and where it cites the provision. */
const about = (d: { summary?: string; quote: string }): string => {
  const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n).replace(/\s\S*$/, "")} …` : s);
  return (d.summary ? `: ${cut(d.summary, 180)}` : "") + (d.quote ? `${d.summary ? " | cites:" : ":"} ${cut(d.quote, 240)}` : "");
};

/** Every commit of the dated history that changed a file of the law book: path -> commits, newest first. */
function commits(country: Country): Map<string, { commit: string; day: string; gazette: string }[]> {
  const out = new Map<string, { commit: string; day: string; gazette: string }[]>();
  let log = "";
  try {
    if (execFileSync("git", ["rev-parse", "--is-shallow-repository"], { cwd: ROOT, encoding: "utf8" }).trim() !== "false") return out;
    log = execFileSync("git", ["-c", "core.quotePath=false", "log", "--no-renames", "--diff-filter=d", "--format=%x01%H%x09%s", "--name-only", "--", `${country.code}/law`], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 30 });
  } catch {
    return out;
  }
  for (const entry of log.split("\x01").slice(1)) {
    const [first, ...files] = entry.split("\n");
    const [commit, subject] = first.split("\t");
    const m = subject.match(/^(\d{4}-\d\d-\d\d): .*?(?:\(([^()]*)\))?$/);
    if (!m) continue;
    for (const f of files) if (f.endsWith(".md")) out.set(f, [...(out.get(f) ?? []), { commit, day: m[1], gazette: m[2] ?? "" }]);
  }
  return out;
}

function provisionMd(w: Writer, country: Country, head: Head, name: string, p: Provision, cases: Caselaw[string]): string {
  const t = [`## ${p.label} ${name}`, p.text, `Version since ${p.since}${p.amended_by ? ` (${p.amended_by})` : ""}, [source](${country.documentUrl(head.level, p.id)})`];
  if (p.stale) t.push(`NOTE: amended recently, the text here is still the old one: [official text](${country.documentUrl(head.level, p.id)})`);
  if (p.until) t.push(`NOTE: in force only until ${p.until}`);
  if (p.next_from) {
    const when = p.next_from === "open" ? "a date still to be fixed" : p.next_from;
    t.push(`NOTE: new version from ${when}: [future text](${country.documentUrl(head.level, p.next_id!)})`);
  }
  const c = cases[p.label];
  if (c) {
    t.push(`Decisions (${c.list.length} of ${c.total}):`);
    for (const x of c.list) {
      const old = x.date < p.since ? " [before current version]" : "";
      t.push(`- [${x.court} ${x.docket}](${w.decision(country, x)}) ${x.date}${old}${about(x)}`);
    }
    const url = country.caselawUrl(name, p.label);
    if (url) t.push(`- [latest, live](${url})`);
  }
  return `${t.join("\n")}\n`;
}

interface Status {
  checked: string;
  law: Record<string, string>;
  caselaw: Record<string, string>;
}

function buildCountry(w: Writer, country: Country): Status {
  const root = `${country.code}/ai/${country.language}`;
  rmSync(join(OUT, country.code, "ai"), { recursive: true, force: true });
  const status = loadJson<Status | null>(lawDir(country.code, "status.json"), null);
  if (!status) throw new Error(`${country.code}: run sync first`);
  const cases = loadJson<Caselaw>(join(CACHE, country.code, "caselaw.json"), {});
  const planned = loadJson<Record<string, PlannedItem[]>>(join(CACHE, country.code, "planned.json"), {});
  w.footer = `${w.link(`${root}/start.md`, "Start")} · checked ${status.checked} · ${country.attribution}`;
  const lists: Record<string, [string, string][]> = {};
  const names: Record<string, string> = {};
  /** "level/act" -> label of a provision -> file that holds it */
  const where: Record<string, Map<string, string>> = {};
  const amendments = commits(country);
  const index: string[] = [];
  /** Acts that share their name with a principal act. */
  const secondary = new Set<string>();
  /** day -> "name\tpath\twhat" -> labels */
  const upcoming: Record<string, Record<string, string[]>> = {};

  for (const level of Object.keys(country.levels)) {
    const dir = lawDir(country.code, country.language, level);
    if (!existsSync(dir)) continue;
    const main = level === country.caselawLevel;
    const all = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".md")).sort().map((f) => {
      const act = basename(f, ".md");
      const { head, provisions } = readAct(join(dir, f));
      return { act, head, provisions, name: (main && country.aliases[act]) || head.short || head.title, path: `${root}/${level}/${bucket(act)}/${act}` };
    });
    // Acts that go by the same name are easily mistaken for one another; each one points to the others.
    const namesakes = new Map<string, typeof all>();
    for (const a of all) namesakes.set(fold(a.name), [...(namesakes.get(fold(a.name)) ?? []), a]);
    for (const group of namesakes.values()) group.sort((a, b) => (country.rank[a.head.type] ?? 9) - (country.rank[b.head.type] ?? 9) || b.provisions.length - a.provisions.length);
    for (const { act, head, provisions, name, path } of all) {
      const same = namesakes.get(fold(name))!;
      const others = same.filter((o) => o.act !== act).slice(0, 8);
      if (same[0].act !== act && same.some((o) => o.head.title !== head.title)) secondary.add(`${level}/${act}`);
      const list = () => `${others.map((o) => `${w.link(`${o.path}.md`, o.head.title)} (${o.provisions.length} provisions)`).join(", ")}${same.length - 1 > others.length ? " and more" : ""}`;
      const note = !others.length ? ""
        : same.every((o) => o.head.title === head.title)
          ? `> NOTE: ${same.length - 1} other act${same.length > 2 ? "s carry" : " carries"} the same title; make sure this is the one you need: ${list()}\n\n`
        : same[0].act === act
          ? `> NOTE: ${same.length - 1} other act${same.length > 2 ? "s go" : " goes"} by the name ${name}: ${list()}\n\n`
          : `> NOTE: This is not the principal act called ${name}. That is ${w.link(`${same[0].path}.md`, same[0].head.title)} (${same[0].provisions.length} provisions); this file has ${provisions.length}.\n\n`;
      const type = country.types[head.type] ?? { label: head.type };
      const live = `[in force today (official)](${country.actUrl(level, head.source_id)})`;
      const file = `${country.code}/law/${country.language}/${level}/${bucket(act)}/${act}.md`;
      // The act as it stood in the past: one entry per amendment, each the whole act of that day.
      const past = (amendments.get(file) ?? []).filter((c) => w.past(c.commit, file));
      let earlier = "";
      if (past.length) {
        earlier = ` · ${w.link(`${path}.versions.md`, `earlier versions (${past.length})`)}`;
        w.parts(`${path}.versions`, `${head.title}: earlier versions`, `${name} versions`,
          `${w.link(`${path}.md`, `${name}, version in force`)}\n\nFor events in the past the law of that time applies. Take the last entry on or before the day in question; each link is the whole act as it stood from that day (plain text, search it for the provision). "What changed" is the diff of that day's amendment; it covers every act amended by the same gazette on that day, so look for this act's file name in it. Days before 1970 are those the source records. Official text on any day: ${country.actUrlOn(level, head.source_id, "YYYY-MM-DD")} (put the day in place of YYYY-MM-DD).`,
          past.map((c): Block => [c.day, `- from ${c.day}${c.gazette ? ` (${c.gazette})` : ""}: [${name} as it stood](${w.past(c.commit, file)}) · [what changed](${w.diff(c.commit)})`]));
      }
      index.push([name === head.title ? "" : name, head.title, type.label, level, `${w.base}${path}.md`].join("\t"));
      let top = `${note}${type.label}, first published ${head.first_published}. ${live}${earlier} · ${w.link(file, "whole act in one file, without decisions")}`;
      const changes = provisions.filter((p) => p.next_from || p.until).map((p) => `${p.label} (${p.next_from ? `new from ${p.next_from}` : `until ${p.until}`})`);
      if (changes.length) top += `\n\n**Enacted changes:** ${changes.slice(0, 60).join(", ")}${changes.length > 60 ? " and more" : ""}`;
      const actCases = main ? cases[act] ?? {} : {};
      where[`${level}/${act}`] = w.parts(path, head.title + (name !== head.title ? ` (${name})` : ""), name, top,
        provisions.map((p): Block => [p.label, provisionMd(w, country, head, name, p, actCases)]), live + earlier);
      (lists[main ? type.register ?? level : level] ??= []).push([name === head.title ? head.title : `${name}: ${head.title}`, `${path}.md`]);
      names[`${level}/${act}`] = name;
      for (const p of provisions) {
        const [day, what] = p.next_from ? [p.next_from, "new version"] : [p.until, "last day in force"];
        if (day && day !== "open" && day >= status.checked) ((upcoming[day] ??= {})[`${name.slice(0, 90)}\t${path}.md\t${what}`] ??= []).push(p.label);
      }
    }
  }

  write(join(OUT, root, "index.tsv"), `short\ttitle\ttype\tlevel\turl\n${index.join("\n")}\n`);
  for (const [register, title] of Object.entries(country.registers)) w.register(`${root}/${register}`, title, lists[register] ?? []);
  const levels: string[] = [];
  for (const [level, name] of Object.entries(country.levels)) {
    if (level === country.caselawLevel) continue;
    const official = `[official search](${country.levelUrl(level)})`;
    if (lists[level]) {
      w.register(`${root}/${level}`, `State law: ${name}`, lists[level], official);
      levels.push(`- ${w.link(`${root}/${level}.md`, name)}`);
    } else levels.push(`- ${name}: not included yet, ${official}`);
  }

  const days = Object.keys(upcoming).sort().map((day): Block => [day, `## ${day}\n\n${Object.keys(upcoming[day]).sort().map((k) => {
    const [name, path, what] = k.split("\t");
    const labels = upcoming[day][k];
    return `- ${w.link(path, name)}: ${labels.slice(0, 12).join(", ")}${labels.length > 12 ? " and more" : ""} (${what})`;
  }).join("\n")}\n`]);
  w.write(`${root}/planned.md`, "Planned legislation, not enacted yet",
    `Live: ${Object.entries(country.plannedLive).map(([n, u]) => `[${n}](${u})`).join(", ")}\n\n${Object.entries(planned).map(([group, items]) =>
      `## ${group}\n\n${items.map((x) => `- ${x.date}: [${x.title}](${x.url})`).join("\n")}`).join("\n\n")}`);
  w.parts(`${root}/upcoming`, "Enacted changes by date", "Changes", `Not enacted yet: ${w.link(`${root}/planned.md`, "planned legislation")}`,
    days.length ? days : [["none", "None known."]]);

  const known = (act: string) => `${country.caselawLevel}/${act}` in names;
  const unknown = [...new Set(Object.values(country.topics).flat().map(([act]) => act).filter((act) => !known(act)))].sort();
  if (unknown.length) throw new Error(`${country.code}: unknown acts in topics: ${unknown.join(", ")}`);
  const misled = Object.values(country.topics).flat().map(([act]) => act).filter((act) => secondary.has(`${country.caselawLevel}/${act}`));
  if (misled.length) throw new Error(`${country.code}: topics point to acts that are not the principal act of their name: ${misled.join(", ")}`);
  // A provision named in a topic leads straight to the file that holds it.
  const direct = (act: string, what: string) => what.replace(/(§§?|Art\.) (\d+[a-z]?)/g, (m, kind: string, n: string) => {
    const file = where[`${country.caselawLevel}/${act}`]?.get(`${kind === "Art." ? "Art." : "§"} ${n}`);
    if (!file) throw new Error(`${country.code}: topic of ${act} names ${m}, which the act does not have`);
    return w.link(file, m);
  });
  const topics = Object.entries(country.topics).map(([topic, items]) => `### ${topic}\n\n${items.filter(([act]) => known(act)).map(([act, what]) =>
    `- ${w.link(`${root}/${country.caselawLevel}/${bucket(act)}/${act}.md`, names[`${country.caselawLevel}/${act}`])}: ${direct(act, what)}`).join("\n")}`).join("\n\n");
  const everything = [
    ...Object.entries(country.registers).map(([register, title]) => w.link(`${root}/${register}.md`, title)),
    w.link(`${root}/upcoming.md`, "Enacted changes by date"),
    w.link(`${root}/planned.md`, "Planned legislation"),
    w.link("eu/ai/de.md", "EU law"),
  ];
  const lastDecision = Object.values(status.caselaw).sort().at(-1);
  w.write(`${root}/start.md`, `${country.name}: law for AI assistants`, `Law in force with court decisions under each provision. Language of the texts: ${country.language} (${country.languageStatus}). Law as of ${status.law[country.caselawLevel]}, decisions of ${Object.values(country.courts).join(", ")} up to ${lastDecision}.

${GUIDE}

Find any act by name or abbreviation with a shell: \`curl -s ${w.base}${root}/index.tsv | grep -i <word>\` (one line per act: short name, title, type, level, address). Without a shell use the A to Z lists under "Everything".

## By topic

${topics}

## Everything

${everything.map((e) => `- ${e}`).join("\n")}

## States

${levels.join("\n")}`);
  return status;
}

function buildEu(w: Writer): number {
  const acts = loadJson<EuAct[]>(join(CACHE, "eu.json"), []);
  const cases: Caselaw = {};
  for (const c of countries) {
    for (const [act, byLabel] of Object.entries(loadJson<Caselaw>(join(CACHE, c.code, "caselaw.json"), {}))) {
      if (!act.startsWith("eu/")) continue;
      for (const [label, found] of Object.entries(byLabel)) {
        const merged = ((cases[act] ??= {})[label] ??= { total: 0, list: [] });
        merged.total += found.total;
        merged.list.push(...found.list.map((d) => ({ ...d, url: w.decision(c, d) })));
      }
    }
  }
  rmSync(join(OUT, "eu", "ai"), { recursive: true, force: true });
  w.footer = `${w.link("eu/ai/de.md", "EU law")} · Source: EUR-Lex, © European Union. Consolidated texts are documentation tools; only the Official Journal is authentic.`;
  // Judgments of the EU courts that are stored, with the court's own keywords as summary.
  const stored: { j: Judgment; path: string; docket: string; court: string; summary: string }[] = [];
  for (const j of judgments()) {
    const path = pathOf(j);
    if (!path || !existsSync(join(OUT, path))) continue;
    const head = readFileSync(join(OUT, path), "utf8").slice(0, 3000);
    const id = identify(j.celex)!;
    stored.push({ j, path, docket: id.docket, court: id.court, summary: JSON.parse(head.match(/^summary: (".*")$/m)?.[1] ?? '""') });
  }
  const line = (s: (typeof stored)[number], length: number) =>
    `- ${w.link(s.path, `${s.docket}`)} ${s.j.decided}${s.j.language === "DEU" ? "" : " (translation)"}${s.summary ? `: ${s.summary.length > length ? `${s.summary.slice(0, length)} …` : s.summary}` : ""}`;
  const byYear = new Map<string, typeof stored>();
  for (const s of stored) byYear.set(s.j.decided.slice(0, 4), [...(byYear.get(s.j.decided.slice(0, 4)) ?? []), s]);
  for (const [year, list] of byYear) {
    w.parts(`eu/ai/de/caselaw/${year}`, `Judgments of the EU courts, ${year}`, year, `${list.length} judgments, newest first. Text in German; "translation" means German was not the language of the case.`,
      list.map((s): Block => [s.j.decided, `${line(s, 400)}\n`]));
  }
  if (stored.length) {
    w.write("eu/ai/de/caselaw.md", "Judgments of the EU courts by year", [...byYear.keys()].sort().reverse().map((y) => `- ${w.link(`eu/ai/de/caselaw/${y}.md`, y)}: ${byYear.get(y)!.length} judgments`).join("\n"));
  }
  const eurlex = (celex: string) => `https://eur-lex.europa.eu/legal-content/DE/TXT/?uri=CELEX:${celex}`;
  for (const x of acts) {
    w.footer = `${w.link("eu/ai/de.md", "EU law")} · Source of this text: [EUR-Lex, CELEX ${x.source}](${eurlex(x.source)}), © European Union. Consolidated texts are documentation tools; only the Official Journal is authentic.`;
    const treaty = TREATIES.find((t) => t.celex === x.celex);
    // A judgment names the article of a treaty it interprets, so it is listed there; for other acts it names the act.
    const byArticle = new Map<string, typeof stored>();
    if (treaty) {
      for (const s of stored) {
        for (const label of new Set(s.j.interprets.flatMap((i) => i.match(treaty.editions)?.[1] ?? []).map((n) => `Art. ${Number(n)}`))) {
          byArticle.set(label, [...(byArticle.get(label) ?? []), s]);
        }
      }
    }
    const interpreting = treaty ? [] : stored.filter((s) => s.j.interprets.includes(x.celex));
    const courts = interpreting.length
      ? `\n\nJudgments of the EU courts interpreting this act (${Math.min(interpreting.length, 30)} of ${interpreting.length}, newest first):\n${interpreting.slice(0, 30).map((s) => line(s, 260)).join("\n")}`
      : "";
    const blocks = x.articles.map(([label, text]): Block => {
      const t = [`## ${label} ${x.short}`, text];
      const c = cases[`eu/${x.celex.toLowerCase()}`]?.[label];
      if (c) {
        t.push(`National decisions (${c.list.length} of ${c.total}):`);
        for (const y of c.list) t.push(`- [${y.court} ${y.docket}](${y.url}) ${y.date}${about(y)}`);
      }
      const eu = byArticle.get(label);
      if (eu) {
        t.push(`Judgments of the EU courts (${Math.min(eu.length, 12)} of ${eu.length}, newest first):`);
        t.push(...eu.slice(0, 12).map((s) => line(s, 260)));
      }
      return [label, `${t.join("\n")}\n`];
    });
    w.parts(`eu/ai/de/${x.celex.toLowerCase()}`, x.title, x.short,
      treaty
        ? `Primary law, consolidated version of ${x.version} (OJ C 202). Article numbers as in force since 1 December 2009; older decisions cite the former numbers. [EUR-Lex, with protocols and declarations](${eurlex(x.source)})`
        : `CELEX ${x.celex}, consolidated version ${x.version}. [EUR-Lex, with recitals and annexes](${eurlex(x.celex)})${courts}`, blocks);
  }
  w.footer = `${w.link("start.md", "Start")} · Source: [EUR-Lex](https://eur-lex.europa.eu/homepage.html?locale=de), © European Union. Only the Official Journal is authentic.`;
  w.register("eu/ai/de", "EU law in German: the treaties, the Charter, and the regulations and directives national courts cite most",
    acts.map((x) => [`${x.short}: ${x.title}`.slice(0, 220), `eu/ai/de/${x.celex.toLowerCase()}.md`]),
    `Language: de (official; all 24 official EU languages are equally authentic). Any other act: [EUR-Lex](https://eur-lex.europa.eu/homepage.html?locale=de)${stored.length ? `\n\n${w.link("eu/ai/de/caselaw.md", "Judgments of the EU courts by year")}` : ""}`);
  return acts.length;
}

export function build(base: string): void {
  const w = new Writer(base);
  const lines = countries.map((country) => {
    const status = buildCountry(w, country);
    return `- ${w.link(`${country.code}/ai/${country.language}/start.md`, `${country.name} (${country.code})`)}: language ${country.language} (${country.languageStatus}), checked ${status.checked}`;
  });
  if (buildEu(w)) lines.push(`- ${w.link("eu/ai/de.md", "European Union (eu)")}: language de (official)`);
  w.footer = "Not legal advice. Texts are not authentic; only the official gazettes are binding.";
  const index = `${RULES}\n\nLaw in force as plain text for AI assistants, one folder per country (ISO code), then language. Statutes and decisions are in their original language; navigation is English.\n\n${lines.join("\n")}`;
  w.write("start.md", "recht: law for AI assistants", index);
  w.write("llms.txt", "recht", index);
  console.log(`${w.count} files for assistants`);
}
