/**
 * Crawler for the Austrian legal information system (RIS): every version of every provision of federal
 * and state law, stored as received, so that everything else can be rebuilt without asking again.
 *
 * Rules of the operator (RIS open data FAQ), enforced here:
 * - at most one request every two seconds, never in parallel
 * - bulk queries only between 20:00 and 05:00 Vienna time, on weekends and on public holidays
 * - bulk queries are announced to the operator beforehand (the workflow checks a repository variable)
 *
 * Layout of the store, one line of JSON per document:
 *   <level>/meta/<act number>.jsonl   the record of the search interface, unchanged
 *   <level>/text/<act number>.jsonl   {"id", "url", "type", "fetched", "content"}
 *   state.json                        how far the crawl has come
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadJson, saveJson } from "./store.ts";

const API = "https://data.bka.gv.at/ris/api/v2.6/";
const PAUSE = 2100;
/** Requests that count as looking something up by hand rather than as a bulk query. */
const SAMPLE = 30;
/** In this order: state law first, because no other open data set has it. */
const SOURCES = [
  { name: "land", endpoint: "Landesrecht", app: "LrKons" },
  { name: "bund", endpoint: "Bundesrecht", app: "BrKons" },
] as const;

const easter = (y: number): Date => {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const g = Math.floor((8 * b + 13) / 25), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 19 * l) / 433);
  const month = Math.floor((h + l - 7 * m + 90) / 25);
  return new Date(Date.UTC(y, month - 1, ((h + l - 7 * m + 33 * month + 19) % 32)));
};

/** Austrian public holidays of a year as MM-DD. */
export function holidays(year: number): Set<string> {
  const days = new Set(["01-01", "01-06", "05-01", "08-15", "10-26", "11-01", "12-08", "12-25", "12-26"]);
  for (const offset of [1, 39, 50, 60]) days.add(new Date(easter(year).getTime() + offset * 86_400_000).toISOString().slice(5, 10));
  return days;
}

/** Whether bulk queries are allowed at this moment: at night, on weekends and on public holidays (Vienna time). */
export function allowed(now: Date): boolean {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Vienna", weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(now).map((p) => [p.type, p.value]));
  const hour = Number(parts.hour);
  return hour >= 20 || hour < 5 || parts.weekday === "Sat" || parts.weekday === "Sun" || holidays(Number(parts.year)).has(`${parts.month}-${parts.day}`);
}

const slug = (s: string) => s.toLowerCase().replaceAll("ä", "ae").replaceAll("ö", "oe").replaceAll("ü", "ue").replaceAll("ß", "ss").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const list = <T>(x: T | T[] | undefined): T[] => (x === undefined ? [] : Array.isArray(x) ? x : [x]);

interface State {
  [source: string]: { page: number; pages?: number; complete?: string };
}

class Budget {
  requests = 0;
  sample: boolean;
  private last = 0;
  private end: number;
  private limit: number;

  constructor(minutes: number, limit: number) {
    this.end = Date.now() + minutes * 60_000;
    this.limit = limit;
    this.sample = limit <= SAMPLE;
  }

  /** Whether another request may be sent; the sample size is the only thing allowed outside the hours for bulk queries. */
  open(): boolean {
    return this.requests < this.limit && Date.now() < this.end && (this.sample || allowed(new Date()));
  }

  async get(url: string): Promise<string | null> {
    for (let attempt = 1; ; attempt++) {
      const wait = this.last + PAUSE - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.last = Date.now();
      this.requests++;
      try {
        const res = await fetch(url, { headers: { "User-Agent": "recht" }, signal: AbortSignal.timeout(90_000) });
        if (res.status === 404) return null;
        if (res.ok) return await res.text();
        throw new Error(`HTTP ${res.status}`);
      } catch (e) {
        if (attempt === 3) throw new Error(`${url}: ${e}`);
        // Back off well beyond the required pause: a failing server should not be asked again at once.
        await new Promise((r) => setTimeout(r, attempt * 60_000));
      }
    }
  }
}

function append(path: string, record: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(record)}\n`);
}

/** Folder and file of a record: federal law under bund, state law under the name of the state. */
function place(source: string, doc: any): { level: string; act: string; id: string } | undefined {
  const m = doc?.Data?.Metadaten;
  const id = m?.Technisch?.ID;
  const law = m?.Bundesrecht ?? m?.Landesrecht;
  const act = (law?.BrKons ?? law?.LrKons)?.Gesetzesnummer;
  if (!id || !act) return undefined;
  return { level: source === "bund" ? "bund" : slug(String(law.Bundesland ?? "land")), act: String(act), id };
}

/** Reads the records of the search interface page by page. Returns false if the budget ran out first. */
async function index(root: string, state: State, source: (typeof SOURCES)[number], budget: Budget, recent: boolean): Promise<boolean> {
  const s = (state[source.name] ??= { page: 1 });
  // After the first complete pass only what the source changed lately is read again.
  let page = recent ? 1 : s.page;
  for (let read = 0; ; read++) {
    // A sample reads one page per source, so that it also gets to the texts.
    if (budget.sample && read) return false;
    if (!recent && s.pages && page > s.pages) break;
    if (!budget.open()) return false;
    const body = await budget.get(`${API}${source.endpoint}?Applikation=${source.app}&DokumenteProSeite=OneHundred&Seitennummer=${page}${recent ? "&ImRisSeit=EinemMonat" : ""}`);
    const result = body && JSON.parse(body).OgdSearchResult?.OgdDocumentResults;
    if (!result) throw new Error(`${source.name}: page ${page} has no result: ${body?.slice(0, 200)}`);
    const pages = Math.ceil(Number(result.Hits?.["#text"] ?? 0) / 100);
    for (const doc of list<any>(result.OgdDocumentReference)) {
      const p = place(source.name, doc);
      if (p) append(join(root, p.level, "meta", `${p.act}.jsonl`), doc);
    }
    page++;
    if (!recent) {
      s.page = page;
      s.pages = pages;
      saveJson(join(root, "state.json"), state);
    } else if (page > pages) break;
  }
  if (!recent) {
    s.complete = new Date().toISOString().slice(0, 10);
    saveJson(join(root, "state.json"), state);
  }
  return true;
}

const ID = /^\{"id":"([^"]+)"/;

/** Every record of a source without a stored text, versions in force first. */
function missing(root: string, source: string): { path: string; id: string; url?: string; type: string }[] {
  const current: ReturnType<typeof missing> = [];
  const past: ReturnType<typeof missing> = [];
  for (const level of readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)) {
    const meta = join(root, level, "meta");
    if ((level === "bund") !== (source === "bund") || !existsSync(meta)) continue;
    for (const file of readdirSync(meta)) {
      const text = join(root, level, "text", file);
      const have = new Set(existsSync(text) ? readFileSync(text, "utf8").split("\n").map((l) => l.match(ID)?.[1]) : []);
      const seen = new Set<string>();
      for (const line of readFileSync(join(meta, file), "utf8").split("\n")) {
        if (!line) continue;
        const doc = JSON.parse(line);
        const id = doc.Data.Metadaten.Technisch.ID;
        if (have.has(id) || seen.has(id)) continue;
        seen.add(id);
        const urls = list<any>(doc.Data.Dokumentliste?.ContentReference).flatMap((c) => list<any>(c.Urls?.ContentUrl));
        const pick = urls.find((u) => u.DataType === "Xml") ?? urls.find((u) => u.DataType === "Html");
        const law = doc.Data.Metadaten.Bundesrecht ?? doc.Data.Metadaten.Landesrecht;
        ((law.BrKons ?? law.LrKons).Ausserkrafttretensdatum ? past : current).push({ path: text, id, url: pick?.Url, type: pick?.DataType.toLowerCase() ?? "none" });
      }
    }
  }
  return [...current, ...past];
}

export async function crawl(root: string, minutes: number, limit: number): Promise<void> {
  if (limit > SAMPLE && !allowed(new Date())) {
    console.log("Outside the hours for bulk queries (20:00 to 05:00 Vienna time, weekends, public holidays): nothing fetched.");
    return;
  }
  const budget = new Budget(minutes, limit);
  const state = loadJson<State>(join(root, "state.json"), {});
  let left = 0;
  let stored = 0;
  // One source after the other: its records first, then its texts.
  for (const source of SOURCES) {
    const indexed = await index(root, state, source, budget, Boolean(state[source.name]?.complete));
    if (!indexed && !budget.sample) break;
    const todo = missing(root, source.name);
    left += todo.length;
    for (const t of todo) {
      if (!budget.open()) break;
      const content = t.url ? await budget.get(t.url) : null;
      append(t.path, { id: t.id, url: t.url ?? "", type: content === null ? "none" : t.type, fetched: new Date().toISOString().slice(0, 10), content: content ?? "" });
      stored++;
    }
    if (!budget.open()) break;
  }
  const progress = SOURCES.map((s) => `${s.name} index ${state[s.name]?.complete ? "complete" : `page ${(state[s.name]?.page ?? 1) - 1} of ${state[s.name]?.pages ?? "?"}`}`).join(", ");
  console.log(`${budget.requests} requests; ${progress}; ${stored} texts stored, ${left - stored} to go`);
}
