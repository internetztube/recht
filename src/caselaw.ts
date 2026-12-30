/**
 * Links court decisions to the provisions they apply.
 *
 * Rule based, no AI model: finds citations such as "§ 1295 Abs 1 ABGB" in the text and in the
 * decision's list of norms. For each provision it keeps the most recent decisions and those that
 * deal with it most.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Country } from "./countries/index.ts";
import { CACHE, lawDir, SOURCES, readAct, saveJson } from "./store.ts";

const RECENT = 4;
const CENTRAL = 4;

export interface Decision {
  id: string;
  court: string;
  docket: string;
  date: string;
  url: string;
  quote: string;
  /** What the decision is about, in the words of the court's own headnote or keywords. */
  summary?: string;
}
/** act -> provision label -> decisions */
export type Caselaw = Record<string, Record<string, { total: number; list: Decision[] }>>;

/** act and provision label */
type Target = [string, string];

/** "WEG 2002" and "WEG" are the same name; the year is compared separately. */
const key = (short: string) => short.replace(/\s*(19|20)\d\d$/, "").replaceAll(" ", "").toUpperCase();
const year = (name: string) => name.match(/\d{4}$/)?.[0];

export class Matcher {
  private country: Country;
  /** short name (as key) -> [act, short name] */
  private names: Record<string, [string, string]>;
  /** "act|kind|number" -> provision labels */
  private places: Record<string, string[]>;
  private eu: Record<string, string>;

  constructor(country: Country, names: Record<string, [string, string]>, places: Record<string, string[]>) {
    this.country = country;
    this.names = names;
    this.places = places;
    this.eu = Object.fromEntries(Object.entries(country.euNames).map(([n, c]) => [key(n), `eu/${c.toLowerCase()}`]));
  }

  /** Reads the short names and provisions of the acts decisions are linked to. */
  static load(country: Country): Matcher {
    const candidates: Record<string, [number, number, string, string][]> = {};
    const places: Record<string, string[]> = {};
    const dir = lawDir(country.code, country.language, country.caselawLevel);
    for (const f of readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".md")).sort()) {
      const act = basename(f, ".md");
      const { head, provisions } = readAct(join(dir, f));
      const short = country.aliases[act] || head.short;
      if (!short) continue;
      (candidates[key(short)] ??= []).push([country.rank[head.type] ?? 9, -provisions.length, act, short]);
      for (const p of provisions) {
        const section = p.label.match(/§\s*(\d+\w*)/);
        const article = p.label.match(/^Art\.?\s*(\d+\w*)$/);
        if (section && section[1] !== "0") (places[`${act}|§|${section[1].toLowerCase()}`] ??= []).push(p.label);
        else if (!section && article) (places[`${act}|Art|${article[1].toLowerCase()}`] ??= []).push(p.label);
      }
    }
    // Several acts can share a short name: the highest ranking, largest one wins.
    const names = Object.fromEntries(Object.entries(candidates).map(([n, c]) => {
      const best = c.sort((a, b) => a[0] - b[0] || a[1] - b[1] || (a[2] < b[2] ? -1 : 1))[0];
      return [n, [best[2], best[3]] as [string, string]];
    }));
    return new Matcher(country, names, places);
  }

  get size(): number {
    return Object.keys(this.names).length;
  }

  targets(kind: string, numbers: string[], name: string): Target[] {
    const act = this.names[key(name)];
    const article = kind.startsWith("Art");
    if (!act) {
      const celex = this.eu[key(name)];
      return celex && article ? numbers.map((n) => [celex, `Art. ${n}`]) : [];
    }
    // "WEG 1975" is not today's "WEG 2002".
    if (year(name) && year(act[1]) && year(name) !== year(act[1])) return [];
    return numbers.flatMap((n) => (this.places[`${act[0]}|${article ? "Art" : "§"}|${n.toLowerCase()}`] ?? []).map((label): Target => [act[0], label]));
  }

  /** Every citation in a text with its position and the provisions it refers to. */
  *cited(text: string): Generator<{ start: number; end: number; targets: Target[] }> {
    for (const m of text.matchAll(this.country.citation)) {
      const targets = this.targets(m[1], [m[2], ...(m[3].match(/\d+[a-z]?/g) ?? [])], m[4]);
      if (targets.length) yield { start: m.index, end: m.index + m[0].length, targets };
    }
  }

  /** The sentence holding the citation. */
  excerpt(text: string, a: number, b: number): string {
    const from = Math.max(0, a - 220);
    const before = [...text.slice(from, a).matchAll(this.country.sentenceEnd)].at(-1);
    const after = text.slice(b, b + 260).matchAll(this.country.sentenceEnd).next().value;
    const s = text.slice(before ? from + before.index + before[0].length : from, after ? b + after.index + 1 : b + 260);
    let words = s.split(/\s+/).filter(Boolean).join(" ").replace(/^\[\d+\] /, "");
    // the sources repeat each paragraph in spelled-out form: cut where the excerpt starts over
    const again = words.length > 80 ? words.indexOf(words.slice(0, 40), 40) : -1;
    if (again > 0) words = words.slice(0, again).trim();
    return (before ? "" : "… ") + words + (after && again < 0 ? "" : " …");
  }

  /** One decision file: its data, the provisions it applies and the EU acts it cites. */
  decision(court: string, content: string): { base: Omit<Decision, "quote">; hits: { target: Target; count: number; quote: string }[]; eu: Set<string> } {
    const split = content.indexOf("\n---\n");
    const head: Record<string, any> = {};
    for (const line of content.slice(4, split).split("\n")) {
      const i = line.indexOf(": ");
      try {
        head[line.slice(0, i)] = JSON.parse(line.slice(i + 2));
      } catch {
        // not a value we need
      }
    }
    const text = content.slice(split + 5);
    const reasoning = text.match(this.country.reasoning)?.index ?? 0;
    const found = new Map<string, { target: Target; count: number; span?: [number, number] }>();
    const add = (target: Target) => {
      const k = target.join("\t");
      if (!found.has(k)) found.set(k, { target, count: 0 });
      const f = found.get(k)!;
      f.count++;
      return f;
    };
    for (const c of this.cited(text)) {
      for (const k of new Set(c.targets.map((t) => t.join("\t")))) {
        const f = add(k.split("\t") as Target);
        // Prefer a citation from the court's reasoning over one from the parties' submissions.
        if (!f.span || (f.span[0] < reasoning && reasoning <= c.start)) f.span = [c.start, c.end];
      }
    }
    for (const n of head.norms ?? []) {
      const m = String(n).match(this.country.normList);
      if (m) this.targets(m[2], [m[3]], m[1]).forEach(add);
    }
    return {
      base: { id: head.id, court, docket: String(head.docket).replace(/\s*\(.*/, ""), date: head.decided, url: head.source_url, ...(summary(head, text) ? { summary: summary(head, text) } : {}) },
      // The EU treaties were renumbered on 1 December 2009; an older decision means a different article.
      hits: [...found.values()].filter((f) => !/^eu\/1/.test(f.target[0]) || String(head.decided) >= "2009-12-01").map((f) => ({ target: f.target, count: f.count, quote: f.span ? this.excerpt(text, ...f.span) : "" })),
      eu: this.country.euCitations(text),
    };
  }
}

/** The court's headnote if the decision has one, else its keywords. */
export function summary(head: Record<string, any>, text: string): string {
  const note = text.match(/^(?:Leitsatz|Rechtssatz)\n([^\n]+)/m)?.[1] ?? (typeof head.keywords === "string" ? head.keywords : "");
  const s = note.split(/\s+/).filter(Boolean).join(" ").replace(/-\s(?=[a-zäöü])/g, "");
  // The source's placeholder for a decision it has not indexed yet.
  if (/^Auswertung in Arbeit/.test(s)) return "";
  return s.length > 240 ? `${s.slice(0, 240)} …` : s;
}

type Ranked = [rank: string, decision: Decision];

function push(bucket: Map<string, Ranked[]>, k: string, entry: Ranked, size: number): void {
  let list = bucket.get(k);
  if (!list) bucket.set(k, (list = []));
  list.push(entry);
  if (list.length > size * 4) top(list, size);
}

function top(list: Ranked[], size: number): Ranked[] {
  list.sort((a, b) => (a[0] < b[0] ? 1 : -1));
  list.length = Math.min(list.length, size);
  return list;
}

export function caselaw(country: Country): void {
  const matcher = Matcher.load(country);
  const recent = new Map<string, Ranked[]>();
  const central = new Map<string, Ranked[]>();
  const total = new Map<string, number>();
  const eu = new Map<string, number>();
  let files = 0;
  for (const repo of country.caselawSources) {
    const root = join(SOURCES, repo, "decisions");
    if (!existsSync(root)) continue;
    for (const folder of readdirSync(root)) {
      for (const y of readdirSync(join(root, folder))) {
        for (const f of readdirSync(join(root, folder, y))) {
          if (!f.endsWith(".md")) continue;
          files++;
          const d = matcher.decision(country.courts[folder], readFileSync(join(root, folder, y, f), "utf8"));
          for (const c of d.eu) eu.set(c, (eu.get(c) ?? 0) + 1);
          for (const h of d.hits) {
            const k = h.target.join("\t");
            total.set(k, (total.get(k) ?? 0) + 1);
            const e = { ...d.base, quote: h.quote };
            push(recent, k, [`${e.date} ${e.id}`, e], RECENT);
            push(central, k, [`${String(Math.min(h.count, 12)).padStart(2, "0")} ${e.date} ${e.id}`, e], RECENT + CENTRAL);
          }
        }
      }
    }
  }
  if (!files) throw new Error(`${country.code}: no decisions found`);
  const out: Caselaw = {};
  let links = 0;
  for (const [k, n] of total) {
    const [act, label] = k.split("\t");
    const chosen = new Map<string, Decision>();
    for (const [, e] of [...top(recent.get(k)!, RECENT), ...top(central.get(k)!, RECENT + CENTRAL)]) {
      if (chosen.size < RECENT + CENTRAL && !chosen.has(e.id)) chosen.set(e.id, e);
    }
    (out[act] ??= {})[label] = { total: n, list: [...chosen.values()].sort((a, b) => (a.date < b.date ? 1 : -1)) };
    links += n;
  }
  saveJson(join(CACHE, country.code, "caselaw.json"), out);
  saveJson(join(CACHE, country.code, "eu_citations.json"), Object.fromEntries([...eu].sort((a, b) => b[1] - a[1]).slice(0, 1000)));
  console.log(`${country.code}: ${files} decisions, ${matcher.size} short names, ${links} links to ${total.size} provisions in ${Object.keys(out).length} acts`);
}
