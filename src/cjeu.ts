/**
 * Judgments of the Court of Justice of the European Union and the General Court, from the EU
 * Publications Office (CELLAR), in German.
 *
 * Only the version in the language of the case is authentic (Rules of Procedure of the Court of Justice,
 * Article 41); every other language version is a translation. Each file states which one it is.
 *
 *   eu/raw/caselaw/index.jsonl                      what the catalogue says about each judgment
 *   eu/raw/caselaw/<year>/<celex>.de.html           the document as received
 *   eu/caselaw/de/<court>/<year>/<month>/<celex>.md  our text of it
 *
 * Nothing is fetched twice: a judgment whose document is stored is only converted again.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, write } from "./store.ts";

const SPARQL = "https://publications.europa.eu/webapi/rdf/sparql?";
const DOCUMENT = "https://publications.europa.eu/resource/celex/";
const AUTHORITY = "http://publications.europa.eu/resource/authority/";
const PAUSE = 2000;
/** The Court of Justice gave its first judgment in 1954. */
const FIRST_YEAR = 1954;
const COURTS: Record<string, [folder: string, name: string, prefix: string]> = {
  CJ: ["cjeu", "Court of Justice", "C"], TJ: ["gc", "General Court", "T"], FJ: ["cst", "Civil Service Tribunal", "F"],
};
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export interface Judgment {
  celex: string;
  ecli: string;
  decided: string;
  /** Language of the case, ISO 639-3 as the catalogue gives it (DEU, FRA, …). */
  language: string;
  /** CELEX numbers of the acts the judgment interprets. */
  interprets: string[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let last = 0;

async function get(url: string, headers: Record<string, string> = {}): Promise<string | undefined> {
  for (let attempt = 1; ; attempt++) {
    await sleep(Math.max(0, last + PAUSE - Date.now()));
    last = Date.now();
    try {
      const res = await fetch(url, { headers: { "User-Agent": "recht", ...headers }, signal: AbortSignal.timeout(120_000) });
      if (res.ok) return await res.text();
      if (res.status === 404 || res.status === 406) return undefined;
      throw new Error(`HTTP ${res.status}`);
    } catch (e) {
      if (attempt === 3) throw new Error(`${url}: ${e}`);
      await sleep(attempt * 30_000);
    }
  }
}

/** Every judgment that exists in German, newest first. Asked year by year: the catalogue refuses long result lists. */
async function catalogue(): Promise<Judgment[]> {
  const all: Judgment[] = [];
  for (let year = new Date().getUTCFullYear(); year >= FIRST_YEAR; year--) {
    const query = `PREFIX cdm: <http://publications.europa.eu/ontology/cdm#> PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>
SELECT ?c ?d (SAMPLE(?ecli) AS ?e) (SAMPLE(?l) AS ?lang) (GROUP_CONCAT(DISTINCT ?ac; separator=" ") AS ?acts) WHERE {
 ?w cdm:work_has_resource-type <${AUTHORITY}resource-type/JUDG> ; cdm:resource_legal_id_celex ?c ; cdm:work_date_document ?d .
 FILTER(?d >= "${year}-01-01"^^xsd:date && ?d <= "${year}-12-31"^^xsd:date)
 ?x cdm:expression_belongs_to_work ?w ; cdm:expression_uses_language <${AUTHORITY}language/DEU> .
 OPTIONAL { ?w cdm:case-law_ecli ?ecli } OPTIONAL { ?w cdm:case-law_uses_procedure_language ?l }
 OPTIONAL { ?w cdm:case-law_interpretes_resource_legal ?a . ?a cdm:resource_legal_id_celex ?ac }
} GROUP BY ?c ?d ORDER BY DESC(?d) ?c`;
    const body = await get(SPARQL + new URLSearchParams({ query, format: "application/sparql-results+json" }));
    for (const b of JSON.parse(body ?? "{}").results?.bindings ?? []) {
      all.push({ celex: b.c.value, ecli: b.e?.value ?? "", decided: String(b.d.value).slice(0, 10), language: b.lang?.value.split("/").at(-1) ?? "", interprets: (b.acts?.value ?? "").split(" ").filter(Boolean) });
    }
  }
  return all;
}

/** "62012CJ0131" -> court and case number "C-131/12". */
export function identify(celex: string): { court: string; folder: string; docket: string } | undefined {
  const m = celex.match(/^6(\d{4})(CJ|TJ|FJ|J)(\d{4})/);
  if (!m) return undefined;
  const [folder, court, prefix] = COURTS[m[2] === "J" ? "CJ" : m[2]];
  return { court, folder, docket: `${prefix}-${Number(m[3])}/${m[1].slice(2)}` };
}

/** The lines of a judgment and, where the court gives them, its keywords. */
/** The character of a numeric reference; a number that is no character stays as written. */
const character = (code: number, written: string): string => (code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : written);

export function read(html: string): { lines: string[]; summary: string } {
  const lines = html
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<\/?(?:p|div|tr|table|br|li|h[1-6]|dd|dt)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (m, dec, hex, name) => (dec || hex ? character(dec ? Number(dec) : parseInt(hex, 16), m) : ENTITIES[name] ?? m))
    .split("\n").map((l) => l.split(/\s+/).filter(Boolean).join(" ")).filter(Boolean);
  // Since the 1990s a judgment opens with its keywords in quotation marks, separated by dashes.
  let summary = lines.slice(0, 40).find((l) => /^[„"«]/.test(l) && /\s[–—-]\s/.test(l))?.replace(/^[„"«]\s*|\s*[“"»]$/g, "") ?? "";
  if (!summary) {
    const from = lines.findIndex((l) => /^Schlüsselwörter$/i.test(l));
    const to = lines.findIndex((l, i) => i > from && /^(Leitsätze|Parteien|Entscheidungsgründe)$/i.test(l));
    if (from >= 0 && to > from) summary = lines.slice(from + 1, to).join(" ");
  }
  return { lines, summary: summary.length > 600 ? `${summary.slice(0, 600)} …` : summary };
}

export function convert(j: Judgment, html: string): { path: string; text: string } | undefined {
  const id = identify(j.celex);
  if (!id) return undefined;
  const { lines, summary } = read(html);
  const official = j.language === "DEU";
  const head: Record<string, unknown> = {
    id: j.celex, ecli: j.ecli, court: id.court, docket: id.docket, decided: j.decided, summary, interprets: j.interprets,
    source_url: `https://eur-lex.europa.eu/legal-content/DE/TXT/?uri=CELEX:${j.celex}`,
    country: "eu", language: "de", language_of_case: j.language.toLowerCase(), language_status: official ? "official" : j.language ? "translation" : "unknown",
  };
  const fields = Object.entries(head).filter(([, v]) => (Array.isArray(v) ? v.length : v !== "")).map(([k, v]) => `${k}: ${JSON.stringify(v)}`);
  return {
    path: `eu/caselaw/de/${id.folder}/${j.decided.slice(0, 4)}/${j.decided.slice(5, 7)}/${j.celex}.md`,
    text: `---\n${fields.join("\n")}\n---\n\n# ${id.court} ${id.docket}\n\n${lines.join("\n")}\n`,
  };
}

export const rawPath = (j: Judgment) => join(ROOT, "eu", "raw", "caselaw", j.decided.slice(0, 4), `${j.celex}.de.html`);
export const INDEX = join(ROOT, "eu", "raw", "caselaw", "index.jsonl");
/** Where convert() puts a judgment, relative to the repository. */
export function pathOf(j: Judgment): string | undefined {
  const id = identify(j.celex);
  return id && `eu/caselaw/de/${id.folder}/${j.decided.slice(0, 4)}/${j.decided.slice(5, 7)}/${j.celex}.md`;
}

/** Judgments the catalogue lists in German although no German text is served: celex -> day of the last attempt. */
const ABSENT = join(ROOT, "eu", "raw", "caselaw", "absent.json");
/** After this many failed requests in a row the source is left alone until the next run. */
const GIVE_UP = 10;

export const judgments = (): Judgment[] => (existsSync(INDEX) ? readFileSync(INDEX, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

/** Refreshes the catalogue, fetches what is missing (newest first) for the given time, converts everything stored. */
export async function cjeu(minutes: number, limit: number, offline = false): Promise<void> {
  const end = Date.now() + minutes * 60_000;
  let list = judgments();
  if (!offline) {
    list = await catalogue();
    write(INDEX, list.map((j) => JSON.stringify(j)).join("\n") + "\n");
  }
  const absent: Record<string, string> = existsSync(ABSENT) ? JSON.parse(readFileSync(ABSENT, "utf8")) : {};
  const today = new Date().toISOString().slice(0, 10);
  // A text that was absent is asked for again after a month, not on every run.
  const retry = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
  const unconverted: Record<string, string> = {};
  let fetched = 0;
  let stored = 0;
  let failed = 0;
  let row = 0;
  for (const j of list) {
    const raw = rawPath(j);
    if (!existsSync(raw)) {
      if (offline || fetched >= limit || Date.now() > end || row >= GIVE_UP || absent[j.celex] > retry) continue;
      let html: string | undefined;
      try {
        html = await get(DOCUMENT + j.celex, { Accept: "application/xhtml+xml, text/html", "Accept-Language": "deu" });
        row = 0;
      } catch (e) {
        // One document that cannot be fetched must not cost what the run has stored; it is tried again next time.
        console.log(`eu: ${e}`);
        failed++;
        row++;
        continue;
      }
      fetched++;
      if (!html) {
        absent[j.celex] = today;
        continue;
      }
      delete absent[j.celex];
      write(raw, html);
    }
    let d: ReturnType<typeof convert>;
    try {
      d = convert(j, readFileSync(raw, "utf8"));
    } catch (e) {
      // The raw text is kept; the list of what could not be converted is stored next to it.
      unconverted[j.celex] = String(e);
      continue;
    }
    if (!d) continue;
    const target = join(ROOT, d.path);
    if (!existsSync(target) || readFileSync(target, "utf8") !== d.text) write(target, d.text);
    stored++;
  }
  write(join(ROOT, "eu", "raw", "caselaw", "unconverted.json"), `${JSON.stringify(unconverted, null, 1)}\n`);
  if (Object.keys(unconverted).length) console.log(`eu: ${Object.keys(unconverted).length} judgments could not be converted, see eu/raw/caselaw/unconverted.json`);
  if (!offline) write(ABSENT, `${JSON.stringify(Object.fromEntries(Object.entries(absent).sort()), null, 1)}\n`);
  console.log(`eu: ${list.length} judgments in German in the catalogue, ${fetched} fetched now, ${failed} failed, ${Object.keys(absent).length} without German text, ${stored} stored`);
  if (row >= GIVE_UP) console.log(`eu: stopped fetching after ${GIVE_UP} failed requests in a row`);
}
