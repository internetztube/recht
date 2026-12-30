/**
 * Fetches the EU treaties and the regulations and directives that the countries' courts cite most, in
 * their latest consolidated version, from the EU Publications Office (CELLAR). Language of the texts: German.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { countries } from "./countries/index.ts";
import { CACHE, loadJson, saveJson, write } from "./store.ts";

const COUNT = 120;
const LANGUAGE = "DEU";
const SPARQL = "https://publications.europa.eu/webapi/rdf/sparql?";
const DOCUMENT = "https://publications.europa.eu/resource/celex/";
const NAMES: Record<string, string> = {
  "32016R0679": "DSGVO", "32004R0261": "Fluggastrechte-VO", "32012R1215": "EuGVVO", "32008R0593": "Rom I-VO",
  "32007R0864": "Rom II-VO", "32011L0083": "Verbraucherrechte-RL", "31993L0013": "Klausel-RL", "32022R2065": "DSA",
  "32024R1689": "KI-VO", "32013R0604": "Dublin III-VO",
};
/**
 * Primary law in the consolidated version of 2016 (OJ C 202, 7.6.2016). The article numbers have been the
 * same since the Treaty of Lisbon, so citations and judgments since 1 December 2009 refer to these texts;
 * "EGV" and "EG" articles carry the older numbers and are not matched.
 */
export const TREATIES: { celex: string; short: string; title: string; editions: RegExp }[] = [
  { celex: "12016E", short: "AEUV", title: "Vertrag über die Arbeitsweise der Europäischen Union", editions: /^12(?:008|010|012|016)E(\d{3})$/ },
  { celex: "12016M", short: "EUV", title: "Vertrag über die Europäische Union", editions: /^12(?:008|010|012|016)M(\d{3})$/ },
  { celex: "12016P", short: "GRC", title: "Charta der Grundrechte der Europäischen Union", editions: /^12(?:007|010|012|016)P(\d{3})$/ },
];
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export interface EuAct {
  celex: string;
  short: string;
  title: string;
  /** Date of the consolidated version, or "as first published". */
  version: string;
  /** CELEX number of the document the text was taken from. */
  source: string;
  /** Number of national decisions citing the act. */
  cited: number;
  articles: [label: string, text: string][];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function get(url: string, headers: Record<string, string> = {}): Promise<string | undefined> {
  let error: unknown;
  for (let i = 0; i < 3; i++) {
    await sleep(1000);
    try {
      const res = await fetch(url, { headers: { "User-Agent": "recht", ...headers }, signal: AbortSignal.timeout(120_000) });
      if (res.ok) return await res.text();
      if (res.status === 404 || res.status === 406) return undefined;
      error = new Error(`HTTP ${res.status}`);
    } catch (e) {
      error = e;
    }
    await sleep(5000 * (i + 1));
  }
  throw new Error(`${url}: ${error}`);
}

/** Title and latest consolidated version of the acts that are in force. */
async function facts(celex: string[]): Promise<Record<string, { title: string; consolidated?: string }>> {
  const values = celex.map((c) => `"${c}"^^xsd:string`).join(" ");
  const query = `PREFIX cdm: <http://publications.europa.eu/ontology/cdm#> PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>
SELECT ?c ?t (MAX(?k) AS ?cons) WHERE { VALUES ?c { ${values} }
 ?w cdm:resource_legal_id_celex ?c ; cdm:resource_legal_in-force "true"^^xsd:boolean .
 ?e cdm:expression_belongs_to_work ?w ; cdm:expression_title ?t ;
    cdm:expression_uses_language <http://publications.europa.eu/resource/authority/language/${LANGUAGE}> .
 OPTIONAL { ?x cdm:act_consolidated_consolidates_resource_legal ?w ; cdm:resource_legal_id_celex ?k .
            FILTER(STRSTARTS(STR(?k), CONCAT("0", SUBSTR(STR(?c), 2)))) } } GROUP BY ?c ?t`;
  const d = JSON.parse((await get(SPARQL + new URLSearchParams({ query, format: "application/sparql-results+json" })))!);
  return Object.fromEntries(d.results.bindings.map((b: any) => [b.c.value, { title: b.t.value, consolidated: b.cons?.value }]));
}

/** All articles of an act; recitals, annexes, protocols and declarations are left out. */
export function articles(xhtml: string): [string, string][] {
  const text = xhtml
    .replace(/<\/?(?:p|div|tr|table|br|li|h[1-3]|dd|dt)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (m, dec, hex, name) =>
      dec ? String.fromCodePoint(Number(dec)) : hex ? String.fromCodePoint(parseInt(hex, 16)) : ENTITIES[name] ?? m);
  const out: [string, string[]][] = [];
  let marker = "";
  for (const raw of text.split("\n")) {
    const line = raw.split(/\s+/).filter(Boolean).join(" ");
    if (!line) continue;
    if (out.length && /^(?:(?:ANHANG|ANLAGE)(?: [IVXL\d]+)?|PROTOKOLLE|ANHÄNGE)$/.test(line)) break;
    if (/^Artikel \d+[a-z]?$/.test(line)) out.push([line.replace("Artikel", "Art."), []]);
    else if (out.length) {
      // "(1)" and "a)" stand on a line of their own in the source; join them with their text.
      if (/^(\(\d+[a-z]?\)|[a-z]{1,3}\)|\d+\.|[ivx]+\)|[—–-])$/.test(line)) marker = `${line} `;
      else {
        out.at(-1)![1].push(marker + line);
        marker = "";
      }
    }
  }
  return out.filter(([, lines]) => lines.length).map(([label, lines]) => [label, lines.join("\n")]);
}

export function shortName(celex: string): string {
  const [year, kind, number] = [celex.slice(1, 5), celex[5], Number(celex.slice(6))];
  return NAMES[celex] ?? (kind === "R" ? `VO ${number}/${year}` : `RL ${year}/${number}`);
}

export async function eu(): Promise<void> {
  const cited: Record<string, number> = {};
  for (const c of countries) {
    for (const [celex, n] of Object.entries(loadJson<Record<string, number>>(join(CACHE, c.code, "eu_citations.json"), {}))) {
      cited[celex] = (cited[celex] ?? 0) + n;
    }
  }
  const candidates = Object.keys(cited).sort((a, b) => cited[b] - cited[a] || (a < b ? -1 : 1)).slice(0, COUNT * 2);
  const known: Awaited<ReturnType<typeof facts>> = {};
  for (let i = 0; i < candidates.length; i += 40) Object.assign(known, await facts(candidates.slice(i, i + 40)));
  const out: EuAct[] = [];
  for (const t of TREATIES) {
    const file = join(CACHE, "eu", `${t.celex}.html`);
    if (!existsSync(file)) {
      write(file, (await get(DOCUMENT + encodeURIComponent(`${t.celex}/TXT`), { Accept: "application/xhtml+xml, text/html;q=0.9", "Accept-Language": LANGUAGE.toLowerCase() })) ?? "");
    }
    const found = articles(readFileSync(file, "utf8"));
    if (found.length < 50) throw new Error(`eu: ${t.short} has only ${found.length} articles, stopping`);
    out.push({ celex: t.celex, short: t.short, title: t.title, version: "2016-06-07", source: `${t.celex}/TXT`, cited: cited[t.celex] ?? 0, articles: found });
  }
  for (const celex of candidates) {
    if (TREATIES.some((t) => t.celex === celex)) continue;
    if (!known[celex] || out.length >= COUNT + TREATIES.length) continue;
    const { title, consolidated } = known[celex];
    let found: [string, string][] = [];
    for (const version of [consolidated, celex]) {
      if (!version) continue;
      const file = join(CACHE, "eu", `${version}.html`);
      if (!existsSync(file)) {
        write(file, (await get(DOCUMENT + version, { Accept: "application/xhtml+xml, text/html;q=0.9", "Accept-Language": LANGUAGE.toLowerCase() })) ?? "");
      }
      found = articles(readFileSync(file, "utf8"));
      if (found.length) {
        out.push({
          celex,
          short: shortName(celex),
          title: title.split(/\s+/).join(" ").slice(0, 300),
          version: version === celex ? "as first published" : `${version.slice(-8, -4)}-${version.slice(-4, -2)}-${version.slice(-2)}`,
          source: version,
          cited: cited[celex],
          articles: found,
        });
        break;
      }
    }
    if (!found.length) console.log("eu: no text for", celex);
  }
  if (out.length < 20) throw new Error(`eu: only ${out.length} acts found, stopping`);
  saveJson(join(CACHE, "eu.json"), out);
  console.log(`eu: ${out.length} acts`);
}
