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
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import type { Caselaw } from "./caselaw.ts";
import { countries, type Country, type PlannedItem } from "./countries/index.ts";
import { identify, judgments, pathOf, type Judgment } from "./cjeu.ts";
import { TREATIES, type EuAct } from "./eu.ts";
import { CACHE, OUT, bucket, lawDir, loadJson, readAct, write, type Head, type Provision } from "./store.ts";

/** Characters per file, about 7,000 tokens. */
const PART = 24_000;

const GUIDE = `How to answer a legal question with these files:

1. First ask for what is missing: date of the events, state, consumer or business, the contract, running deadlines.
2. Open the act, then the part with the provision. Answer only from text you have read here, never from memory.
3. Heed every NOTE: versions that are about to change or expire. For past events the version of that time often applies.
4. Read the decisions listed under the provision and open the two most relevant in full. The excerpts are picked automatically and may quote a party's submission. Treat decisions marked "before current version" with care. Say what speaks against your view.
5. Check special acts, state law and EU law that may take precedence.
6. Finally open "in force today (official)" of the main act. If that fails, say so.
7. Answer in the user's language and quote the law in its original language: short answer, reasoning with provision and case number plus link, counter-arguments, deadlines, open points, how certain you are. Never invent provisions or case numbers.`;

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
  private base: string;

  constructor(base: string) {
    this.base = `${base.replace(/\/+$/, "")}/`;
  }

  /** Link to the commits of a law file, if the files are served from GitHub. */
  history(path: string): string {
    const m = this.base.match(/^https:\/\/raw\.githubusercontent\.com\/([^/]+\/[^/]+)\//);
    return m ? ` · [earlier versions](https://github.com/${m[1]}/commits/main/${path})` : "";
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

  /** Small content: one file. Large: an overview linking to numbered parts. */
  parts(path: string, title: string, short: string, head: string, blocks: Block[], extra?: string): void {
    const groups = chunks(blocks);
    if (groups.length === 1) {
      this.write(`${path}.md`, title, `${head}\n\n${groups[0].map((b) => b[1]).join("\n")}`);
      return;
    }
    const names = groups.map((g) => (g[0][0] === g.at(-1)![0] ? g[0][0] : `${g[0][0]} to ${g.at(-1)![0]}`));
    // What each part is about: the headings of its provisions.
    const about = groups.map((g) => {
      const s = [...new Set(g.map((b) => b[1].match(/^\*\*(.+?)\*\*$/m)?.[1]).filter(Boolean))].join(" · ");
      return s ? `: ${s.length > 260 ? `${s.slice(0, 260)} …` : s}` : "";
    });
    this.write(`${path}.md`, title, `${head}\n\nOpen the part you need:\n\n${names.map((n, i) => `- ${this.link(`${path}/${i + 1}.md`, n)}${about[i]}`).join("\n")}`);
    groups.forEach((g, i) => {
      const nav = [this.link(`${path}.md`, `${short} overview`)];
      if (extra) nav.push(extra);
      if (i > 0) nav.push(this.link(`${path}/${i}.md`, `previous: ${names[i - 1]}`));
      if (i + 1 < groups.length) nav.push(this.link(`${path}/${i + 2}.md`, `next: ${names[i + 1]}`));
      this.write(`${path}/${i + 1}.md`, `${short}, ${names[i]}`, `${nav.join(" · ")}\n\n${g.map((b) => b[1]).join("\n")}`);
    });
  }

  /** An alphabetical list of links, split into files that can be read in one go. */
  register(path: string, title: string, entries: [text: string, path: string][], intro = ""): void {
    const sorted = entries.map((e) => [fold(e[0]), e] as const).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map((e) => e[1]);
    const groups = chunks(sorted.map(([text, p]): Block => [text, `- ${this.link(p, text)}\n`]));
    if (groups.length === 1) {
      this.write(`${path}.md`, title, `${intro}\n\n${groups[0].map((b) => b[1]).join("")}`);
      return;
    }
    const range = (g: Block[]) => `${g[0][0].slice(0, 40).trim()} … ${g.at(-1)![0].slice(0, 40).trim()}`;
    this.write(`${path}.md`, title, `${intro}\n\nAlphabetical, open the section you need:\n\n${groups.map((g, i) => `- ${this.link(`${path}/${i + 1}.md`, range(g))}`).join("\n")}`);
    groups.forEach((g, i) => this.write(`${path}/${i + 1}.md`, `${title}, part ${i + 1} of ${groups.length}`, g.map((b) => b[1]).join("")));
  }
}

/** What a listed decision is about and where it cites the provision. */
const about = (d: { summary?: string; quote: string }): string =>
  (d.summary ? `: ${d.summary}` : "") + (d.quote ? `${d.summary ? " | cites:" : ":"} ${d.quote}` : "");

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
  /** day -> "name\tpath\twhat" -> labels */
  const upcoming: Record<string, Record<string, string[]>> = {};

  for (const level of Object.keys(country.levels)) {
    const dir = lawDir(country.code, country.language, level);
    if (!existsSync(dir)) continue;
    const main = level === country.caselawLevel;
    for (const f of readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".md")).sort()) {
      const act = basename(f, ".md");
      const { head, provisions } = readAct(join(dir, f));
      const name = (main && country.aliases[act]) || head.short || head.title;
      const path = `${root}/${level}/${bucket(act)}/${act}`;
      const type = country.types[head.type] ?? { label: head.type };
      const live = `[in force today (official)](${country.actUrl(level, head.source_id)})`;
      let top = `${type.label}, first published ${head.first_published}. ${live}${w.history(`${country.code}/law/${country.language}/${level}/${bucket(act)}/${act}.md`)}`;
      const changes = provisions.filter((p) => p.next_from || p.until).map((p) => `${p.label} (${p.next_from ? `new from ${p.next_from}` : `until ${p.until}`})`);
      if (changes.length) top += `\n\n**Enacted changes:** ${changes.slice(0, 60).join(", ")}${changes.length > 60 ? " and more" : ""}`;
      const actCases = main ? cases[act] ?? {} : {};
      w.parts(path, head.title + (name !== head.title ? ` (${name})` : ""), name, top,
        provisions.map((p): Block => [p.label, provisionMd(w, country, head, name, p, actCases)]), live);
      (lists[main ? type.register ?? level : level] ??= []).push([name === head.title ? head.title : `${name}: ${head.title}`, `${path}.md`]);
      names[`${level}/${act}`] = name;
      for (const p of provisions) {
        const [day, what] = p.next_from ? [p.next_from, "new version"] : [p.until, "last day in force"];
        if (day && day !== "open" && day >= status.checked) ((upcoming[day] ??= {})[`${name.slice(0, 90)}\t${path}.md\t${what}`] ??= []).push(p.label);
      }
    }
  }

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
  if (unknown.length) console.log(`WARNING, ${country.code}: unknown acts in topics: ${unknown.join(", ")}`);
  const topics = Object.entries(country.topics).map(([topic, items]) => `### ${topic}\n\n${items.filter(([act]) => known(act)).map(([act, what]) =>
    `- ${w.link(`${root}/${country.caselawLevel}/${bucket(act)}/${act}.md`, names[`${country.caselawLevel}/${act}`])}: ${what}`).join("\n")}`).join("\n\n");
  const everything = [
    ...Object.entries(country.registers).map(([register, title]) => w.link(`${root}/${register}.md`, title)),
    w.link(`${root}/upcoming.md`, "Enacted changes by date"),
    w.link(`${root}/planned.md`, "Planned legislation"),
    w.link("eu/ai/de.md", "EU law"),
  ];
  const lastDecision = Object.values(status.caselaw).sort().at(-1);
  w.write(`${root}/start.md`, `${country.name}: law for AI assistants`, `Law in force with court decisions under each provision. Language of the texts: ${country.language} (${country.languageStatus}). Law as of ${status.law[country.caselawLevel]}, decisions of ${Object.values(country.courts).join(", ")} up to ${lastDecision}.

${GUIDE}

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
  const index = `Law in force as plain text for AI assistants, one folder per country (ISO code), then language. Statutes and decisions are in their original language; navigation is English.\n\n${lines.join("\n")}`;
  w.write("start.md", "recht: law for AI assistants", index);
  w.write("llms.txt", "recht", index);
  console.log(`${w.count} files for assistants`);
}
