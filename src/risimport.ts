/**
 * Turns the raw data of the Austrian legal information system (see ris.ts) into the law book, for every
 * level that has no other source. Reads only what is stored: nothing is fetched here.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Country } from "./countries/index.ts";
import { ROOT, bucket, lawDir, writeAct, type Provision } from "./store.ts";
import { compare, order, select, type Version } from "./sync.ts";

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const plain = (s: string) =>
  s.replace(/<[^>]*>/g, "")
    .replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (m, dec, hex, name) => (dec ? String.fromCodePoint(Number(dec)) : hex ? String.fromCodePoint(parseInt(hex, 16)) : ENTITIES[name] ?? m))
    .split(/\s+/).filter(Boolean).join(" ");

/** The part of a document under one of its captions ("Text", "Abkürzung", …), as XML. */
function section(xml: string, caption: string): string {
  const start = xml.indexOf(`>${caption}</ueberschrift>`);
  if (start < 0) return "";
  const from = xml.indexOf(">", start + 1) + 1;
  const end = xml.indexOf('<ueberschrift typ="titel"', from);
  return xml.slice(from, end < 0 ? xml.indexOf("</nutzdaten>", from) : end);
}

/** The text of a provision: headings in bold, one line per paragraph, list items and table rows. */
export function text(xml: string): string {
  const lines: string[] = [];
  const body = section(xml, "Text");
  for (const m of body.matchAll(/<(ueberschrift|absatz|listelem|tr)\b[^>]*>([\s\S]*?)<\/\1>/g)) {
    if (m[1] === "tr") {
      const cells = [...m[2].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/g)].map((c) => plain(c[1]));
      if (cells.some(Boolean)) lines.push(cells.join(" | "));
      continue;
    }
    const symbol = m[1] === "listelem" ? m[2].match(/<symbol\b[^>]*>([\s\S]*?)<\/symbol>/) : null;
    const s = plain(symbol ? m[2].replace(symbol[0], "") : m[2]);
    if (!s && !symbol) continue;
    lines.push(m[1] === "ueberschrift" ? `**${s}**` : symbol ? `- ${plain(symbol[1])} ${s}`.trimEnd() : s);
  }
  return lines.join("\n");
}

const slug = (s: string) => s.toLowerCase().replaceAll("ä", "ae").replaceAll("ö", "oe").replaceAll("ü", "ue").replaceAll("ß", "ss").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
const lines = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : []);

/** Writes the acts of the given levels; an act is written only once all its provisions in force are stored. */
export function importRaw(country: Country, only?: string[]): void {
  const root = join(ROOT, country.code, "raw");
  if (!existsSync(root)) return;
  const today = new Date().toISOString().slice(0, 10);
  for (const level of readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)) {
    if (only ? !only.includes(level) : country.lawSources[level] || !country.levels[level]) continue;
    const used = new Set<string>();
    let written = 0;
    let waiting = 0;
    for (const file of readdirSync(join(root, level, "meta")).sort()) {
      const texts = new Map<string, string>();
      for (const l of lines(join(root, level, "text", file))) {
        const d = JSON.parse(l);
        if (d.type !== "none") texts.set(d.id, d.content);
      }
      // label -> versions; a record read twice counts once, the later one wins
      const records = new Map<string, any>();
      for (const l of lines(join(root, level, "meta", file))) {
        const d = JSON.parse(l);
        records.set(d.Data.Metadaten.Technisch.ID, d);
      }
      const byLabel = new Map<string, (Version & { doc: any })[]>();
      let law: any;
      for (const [id, d] of records) {
        const group = d.Data.Metadaten.Bundesrecht ?? d.Data.Metadaten.Landesrecht;
        const k = group.BrKons ?? group.LrKons;
        law ??= group;
        const label = String(k.ArtikelParagraphAnlage ?? "").split(/\s+/).join(" ");
        if (!label || !k.Inkrafttretensdatum) continue;
        if (!byLabel.has(label)) byLabel.set(label, []);
        byLabel.get(label)!.push({ id, from: k.Inkrafttretensdatum, to: k.Ausserkrafttretensdatum ?? null, kundmachungsorgan: k.Kundmachungsorgan, doc: k });
      }
      const provisions: Provision[] = [];
      let complete = true;
      let short = "";
      for (const [label, versions] of byLabel) {
        const { current: v, next } = select(versions, today);
        if (!v) continue;
        const xml = texts.get(v.id);
        if (xml === undefined) {
          complete = false;
          break;
        }
        if (label === "§ 0") short ||= plain(section(xml, "Abkürzung"));
        const t = text(xml);
        if (!t) continue;
        provisions.push({
          label, id: v.id, since: v.from, until: v.to ?? undefined, next_from: next?.from, next_id: next?.id,
          amended_by: v.kundmachungsorgan?.split("zuletzt geändert durch ")[1]?.trim(), text: t,
        });
      }
      if (!complete) {
        waiting++;
        continue;
      }
      if (!provisions.length || !law) continue;
      const k = law.BrKons ?? law.LrKons;
      const title = plain(String(law.Kurztitel ?? ""));
      let name = slug(short || title) || k.Gesetzesnummer;
      if (used.has(name)) name = `${name}-${k.Gesetzesnummer}`;
      used.add(name);
      provisions.sort((a, b) => compare(order(a.label), order(b.label)));
      writeAct(join(lawDir(country.code, country.language, level), bucket(name), `${name}.md`), {
        title, short, type: level === "bund" ? String(k.Typ ?? "") : "landesrecht",
        first_published: `${k.StammnormPublikationsorgan ?? ""} ${k.StammnormBgblnummer ?? ""}`.trim(),
        source_id: String(k.Gesetzesnummer), source_url: country.actUrl(level, String(k.Gesetzesnummer)), provision_url: country.documentUrl(level, "{id}"),
        country: country.code, level, language: country.language, language_status: country.languageStatus,
      }, provisions);
      written++;
    }
    console.log(`${country.code}/${level}: ${written} acts from raw data, ${waiting} waiting for texts`);
  }
}
