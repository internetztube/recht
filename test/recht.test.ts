import assert from "node:assert/strict";
import { test } from "node:test";
import { chunks, splitLong } from "../src/build.ts";
import { Matcher } from "../src/caselaw.ts";
import { at } from "../src/countries/at.ts";
import { articles, shortName } from "../src/eu.ts";
import { compare, order, select } from "../src/sync.ts";

const versions = [
  { id: "a", from: "1988-07-01", to: "1993-12-31" },
  { id: "b", from: "1994-01-01", to: null },
  { id: "c", from: "2027-01-01", to: null },
];

test("current and future version", () => {
  const { current, next } = select(versions, "2026-12-30");
  assert.deepEqual([current?.id, next?.id], ["b", "c"]);
});

test("a new version applies from its first day", () => {
  assert.equal(select(versions, "2027-01-01").current?.id, "c");
});

test("a repealed provision has no current version", () => {
  assert.equal(select(versions.slice(0, 1), "2026-12-30").current, undefined);
});

test("provisions sort in their natural order", () => {
  const labels = ["Anl. 1", "§ 10", "§ 2a", "§ 0", "Art. 2 § 1", "§ 2", "Art. 1"];
  assert.deepEqual(labels.sort((a, b) => compare(order(a), order(b))), ["§ 0", "§ 2", "§ 2a", "§ 10", "Art. 1", "Art. 2 § 1", "Anl. 1"]);
});

const matcher = new Matcher(
  at,
  { MRG: ["mrg", "MRG"], ABGB: ["abgb", "ABGB"], WEG: ["weg-2002", "WEG 2002"] },
  { "mrg|§|16": ["§ 16"], "mrg|§|30": ["§ 30"], "abgb|§|1295": ["§ 1295"], "weg-2002|§|16": ["§ 16"] },
);
const targets = (text: string) => [...matcher.cited(text)].flatMap((c) => c.targets.map((t) => t.join(" "))).sort();

test("section with subsection", () => {
  assert.deepEqual(targets("gemäß § 16 Abs 8 Satz 2 MRG präkludiert"), ["mrg § 16"]);
});

test("list of sections", () => {
  assert.deepEqual(targets("nach §§ 16, 30 MRG und § 1295 Abs. 1 ABGB"), ["abgb § 1295", "mrg § 16", "mrg § 30"]);
});

test("an older act of the same name does not count", () => {
  assert.deepEqual(targets("§ 16 WEG 1975"), []);
  assert.deepEqual(targets("§ 16 WEG 2002"), ["weg-2002 § 16"]);
});

test("EU act cited by name", () => {
  assert.deepEqual(targets("Art 6 Abs 1 lit f DSGVO"), ["eu/32016r0679 Art. 6"]);
});

test("EU acts cited by number", () => {
  const text = "VO (EG) Nr 44/2001, VO (EU) 2016/679, RL 93/13/EWG, Richtlinie (EU) 2019/771, Richtlinie 2011/83/EU";
  assert.deepEqual([...at.euCitations(text)].sort(), ["31993L0013", "32001R0044", "32011L0083", "32016R0679", "32019L0771"]);
});

test("the excerpt is one sentence without the repeated form", () => {
  const text = "Davor. Der Antrag ist nach § 16 Abs 8 MRG verfristet.“„Der Antrag ist nach Paragraph 16";
  const a = text.indexOf("§ 16");
  assert.equal(matcher.excerpt(text, a, a + 14), "Der Antrag ist nach § 16 Abs 8 MRG verfristet.");
});

test("a decision is linked through its text and its list of norms", () => {
  const file = `---\nid: "X1"\ndocket: "5Ob1/26a (5Ob2/26b)"\ndecided: "2026-01-02"\nsource_url: "https://example.org/X1"\nnorms: ["ABGB §1295", "MRG §30 Abs2"]\n---\n\nBegründung\nDie Kündigung nach § 30 MRG ist berechtigt.`;
  const d = matcher.decision("OGH", file);
  assert.deepEqual(d.base, { id: "X1", court: "OGH", docket: "5Ob1/26a", date: "2026-01-02", url: "https://example.org/X1" });
  assert.deepEqual(d.hits.map((h) => [h.target.join(" "), h.count, h.quote]).sort(), [
    ["abgb § 1295", 1, ""],
    ["mrg § 30", 2, "… Begründung Die Kündigung nach § 30 MRG ist berechtigt."],
  ]);
});

test("files split at the limit", () => {
  const groups = chunks([["a", "x".repeat(60)], ["b", "x".repeat(60)], ["c", "x".repeat(10)]], 100);
  assert.deepEqual(groups.map((g) => g.map((b) => b[0])), [["a"], ["b", "c"]]);
});

test("a huge annex is split without losing text", () => {
  const text = Array.from({ length: 400 }, (_, i) => `line ${i}\n`).join("");
  const pieces = [...splitLong([["Anl. 1", text]], 500)];
  assert.ok(pieces.length > 5);
  assert.ok(pieces.every(([, t]) => t.length <= 560));
  assert.equal(pieces.map(([, t]) => t).join("").match(/line/g)?.length, 400);
});

test("every topic names an act once", () => {
  for (const [topic, items] of Object.entries(at.topics)) assert.equal(new Set(items.map(([act]) => act)).size, items.length, topic);
});

test("EU articles without recitals and annexes", () => {
  const xhtml = "<p>Erw&auml;gung</p><p>Artikel 1</p><p>Gegenstand &amp; Ziel</p><div><span>(1)</span><div>Erster Absatz</div></div><p>Artikel 2</p><p>a)</p><p>Punkt</p><p>ANHANG I</p><p>Tabelle</p>";
  assert.deepEqual(articles(xhtml), [["Art. 1", "Gegenstand & Ziel\n(1) Erster Absatz"], ["Art. 2", "a) Punkt"]]);
});

test("EU short names", () => {
  assert.deepEqual([shortName("32004R0261"), shortName("31985L0374"), shortName("32014R0910")], ["Fluggastrechte-VO", "RL 1985/374", "VO 910/2014"]);
});

test("links to the official source", () => {
  assert.equal(at.actUrl("bund", "10002864"), "https://www.ris.bka.gv.at/GeltendeFassung.wxe?Abfrage=Bundesnormen&Gesetzesnummer=10002864");
  assert.match(at.caselawUrl("MRG", "§ 16")!, /Norm=MRG%20%C2%A716$/);
});

test("bulk queries only at night, on weekends and on public holidays", async () => {
  const { allowed, holidays } = await import("../src/ris.ts");
  assert.equal(allowed(new Date("2026-12-30T11:00:00Z")), false, "Wednesday noon");
  assert.equal(allowed(new Date("2026-12-30T19:30:00Z")), true, "Wednesday 20:30 in Vienna");
  assert.equal(allowed(new Date("2026-12-30T03:30:00Z")), true, "Wednesday 04:30 in Vienna");
  assert.equal(allowed(new Date("2026-07-01T03:30:00Z")), false, "Wednesday 05:30 in Vienna, summer time");
  assert.equal(allowed(new Date("2027-01-02T11:00:00Z")), true, "Saturday");
  assert.equal(allowed(new Date("2027-01-06T11:00:00Z")), true, "Epiphany");
  assert.ok(holidays(2027).has("03-29"), "Easter Monday 2027");
  assert.ok(holidays(2027).has("05-27"), "Corpus Christi 2027");
});

test("the spelled-out repetition of a paragraph is removed, other text is left alone", async () => {
  const { single, convert } = await import("../src/decisions.ts");
  const a = "Die Vermutung nach § 163 Abs. 1 ABGB kann auch durch den Beweis der relativen Unwahrscheinlichkeit entkräftet werden.";
  const b = "Die Vermutung nach Paragraph 163, Absatz eins, ABGB kann auch durch den Beweis der relativen Unwahrscheinlichkeit entkräftet werden.";
  assert.equal(single(a + b), a);
  assert.equal(single(a), a);
  assert.equal(single(b), b);
  const plain = "Der Kläger begehrt Zahlung. Der Kläger begehrt Zahlung von 1.000 EUR samt Zinsen und brachte vor, der Beklagte habe nicht gezahlt.";
  assert.equal(single(plain), plain);
  const d = convert(at, "OGH", `---\nid: "X1"\ncourt: "Oberster Gerichtshof (OGH)"\ndecided: "1973-12-06"\nsource: "RIS"\n---\n\n# OGH 1\n\n${a}${b}\n`)!;
  assert.equal(d.path, "at/caselaw/de/ogh/1973/12/X1.md");
  assert.equal(d.text, `---\nid: "X1"\ncourt: "OGH"\ndecided: "1973-12-06"\ncountry: "at"\nlanguage: "de"\nlanguage_status: "official"\n---\n\n# OGH 1\n\n${a}\n`);
});

test("official XML becomes plain text with headings, paragraphs and list items", async () => {
  const { text } = await import("../src/risimport.ts");
  const xml = `<nutzdaten><ueberschrift typ="titel">Kurztitel</ueberschrift><absatz>Produkthaftungsgesetz</absatz><ueberschrift typ="titel" halign="j">Text</ueberschrift><ueberschrift typ="para" ct="text">Haftung</ueberschrift><absatz typ="abs"><gldsym>§ 1.</gldsym> (1) Wird ein Mensch getötet &amp; verletzt, so haftet</absatz><liste><aufzaehlung><listelem ct="text"><symbol stellen="2">1.</symbol>der Unternehmer,</listelem></aufzaehlung></liste><table><tr><td>A</td><td>B</td></tr></table><ueberschrift typ="titel">Anmerkung</ueberschrift><absatz>nicht Teil des Textes</absatz></nutzdaten>`;
  assert.equal(text(xml), "**Haftung**\n§ 1. (1) Wird ein Mensch getötet & verletzt, so haftet\n- 1. der Unternehmer,\nA | B");
});

test("EU judgments: case number, keywords, authentic language", async () => {
  const { identify, convert } = await import("../src/cjeu.ts");
  assert.deepEqual(identify("62012CJ0131"), { court: "Court of Justice", folder: "cjeu", docket: "C-131/12" });
  assert.equal(identify("62022TJ0211")?.docket, "T-211/22");
  assert.equal(identify("61978J0120")?.docket, "C-120/78");
  const html = "<html><head><title>x</title></head><body><p>URTEIL DES GERICHTSHOFS</p><p>„Vorlage zur Vorabentscheidung – Personenbezogene Daten – Art. 82“</p><p>In der Rechtssache C‑300/21</p></body></html>";
  const d = convert({ celex: "62021CJ0300", ecli: "ECLI:EU:C:2023:370", decided: "2023-05-04", language: "DEU", interprets: ["32016R0679"] }, html)!;
  assert.equal(d.path, "eu/caselaw/de/cjeu/2023/05/62021CJ0300.md");
  assert.match(d.text, /^summary: "Vorlage zur Vorabentscheidung – Personenbezogene Daten – Art. 82"$/m);
  assert.match(d.text, /^language_status: "official"$/m);
  assert.match(convert({ celex: "62012CJ0131", ecli: "", decided: "2014-05-13", language: "SPA", interprets: [] }, html)!.text, /^language_status: "translation"$/m);
});

test("EU treaties: articles stop before the protocols, old numbering is not matched", async () => {
  const { articles, TREATIES } = await import("../src/eu.ts");
  const found = articles("<p>Artikel 1</p><p>Erster Text</p><p>Artikel 2</p><p>(1)</p><p>Zweiter Text</p><p>PROTOKOLLE</p><p>Artikel 1</p><p>Protokolltext</p>");
  assert.deepEqual(found, [["Art. 1", "Erster Text"], ["Art. 2", "(1) Zweiter Text"]]);
  const tfeu = TREATIES.find((t) => t.short === "AEUV")!;
  assert.equal("12008E267".match(tfeu.editions)?.[1], "267");
  assert.equal("11997E234".match(tfeu.editions), null);
  assert.equal("12008E/PRO/07".match(tfeu.editions), null);
});

test("naming: the principal act gets the shared name, the others their title or number", async () => {
  const { naming } = await import("../src/sync.ts");
  const acts = [
    { slug: "stbg", id: "10005577", title: "Staatsbürgerschafts-Übergangsrecht 1985", rank: 1, size: 5 },
    { slug: "stbg-10005579", id: "10005579", title: "Staatsbürgerschaftsgesetz 1985", rank: 1, size: 75 },
    { slug: "tarif", id: "1", title: "Tarif", rank: 2, size: 3 },
    { slug: "tarif-2", id: "2", title: "Tarif", rank: 2, size: 2 },
    { slug: "tarif-3", id: "3", title: "Tarif", rank: 2, size: 2 },
    { slug: "x", id: "9", title: "X", rank: 2, size: 90 },
    { slug: "x-8", id: "8", title: "X-Gesetz", rank: 1, size: 4 },
  ];
  const names = naming(acts);
  assert.equal(names.get("10005579"), "stbg");
  assert.equal(names.get("10005577"), "staatsbuergerschafts-uebergangsrecht-1985");
  assert.deepEqual([names.get("1"), names.get("2"), names.get("3")], ["tarif", "tarif-2", "tarif-3"]);
  // A statute outranks a larger ordinance.
  assert.equal(names.get("8"), "x");
  assert.equal(new Set(names.values()).size, acts.length);
  // An act that has a file keeps its name, whatever the rule would say today.
  const kept = naming(acts, new Map([["10005577", "stbg"]]));
  assert.equal(kept.get("10005577"), "stbg");
  assert.notEqual(kept.get("10005579"), "stbg");
});

test("parts are named after their provisions and described by their headings", async () => {
  const { tag, unique, keywords } = await import("../src/build.ts");
  assert.equal(tag("§ 7a"), "p007a");
  assert.equal(tag("Art. 10"), "art010");
  assert.equal(tag("Anl. 1 (piece 2)"), "anl001x002");
  assert.equal(tag("2027-01-01"), "2027-01-01");
  assert.deepEqual(unique(["s", "s", "t", "s"]), ["s", "s-2", "t", "s-3"]);
  assert.deepEqual(keywords("## § 57 StbG\n**ABSCHNITT VI**\n**Erwerb der Staatsbürgerschaft durch Anzeige**\n§ 57. (1) Ein Fremder erwirbt"), ["Erwerb der Staatsbürgerschaft durch Anzeige"]);
  assert.deepEqual(keywords("## § 9 StbG\n§ 9. Der Aufenthalt von Fremden als Träger von Vorrechten und Befreiungen bleibt außer Betracht."), ["§ 9: Der Aufenthalt von Fremden als Träger von Vorrechten und…"]);
});

test("EU judgments: a numeric reference that is no character does not stop the conversion", async () => {
  const { read } = await import("../src/cjeu.ts");
  const { lines } = read("<p>Urteil &#65; &#1114112; &#xD800; &#x20AC;</p>");
  assert.deepEqual(lines, ["Urteil A &#1114112; &#xD800; €"]);
});
