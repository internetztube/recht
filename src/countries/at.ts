/** Austria. Source: RIS (Rechtsinformationssystem des Bundes, Federal Chancellery), CC BY 4.0. */
import type { Country, PlannedItem } from "./index.ts";

const RIS = "https://www.ris.bka.gv.at/";
/** level -> code of the level in RIS */
const RIS_CODE: Record<string, string> = {
  bund: "Bundesnormen", burgenland: "LrBgld", kaernten: "LrK", niederoesterreich: "LrNO", oberoesterreich: "LrOO",
  salzburg: "LrSbg", steiermark: "LrStmk", tirol: "LrT", vorarlberg: "LrVbg", wien: "LrW",
};

// JavaScript's \b only knows ASCII letters; these treat umlauts as letters too.
const B = "(?![A-Za-zÄÖÜäöüß0-9_])";
const DETAIL = `(?:\\s*(?:Abs|Z|lit|Satz|S|Fall|HS|ff|f)${B}\\.?\\s*(?:\\d+[a-z]?|[a-z]{1,2}${B}|[IVX]+${B})?,?)`;
const NAME = "([A-ZÄÖÜ][A-Za-zÄÖÜäöü\\-]*[A-ZÄÖÜ][A-Za-zÄÖÜäöü\\-]*(?:\\s(?:19|20)\\d\\d)?)";
const EU_REGULATION = /(?<![A-Za-zÄÖÜäöüß])(?:Verordnung|VO)\s*\((?:EU|EG|EWG)\)\s*(?:Nr\.?\s*)?(\d{1,4})\/(\d{2,4})(?!\d)/g;
const EU_DIRECTIVE = /(?<![A-Za-zÄÖÜäöüß])(?:Richtlinie|RL)\s*(?:\((?:EU|EG)\)\s*)?(\d{2,4})\/(\d{1,4})(?:\/(?:EU|EG|EWG))?(?![A-Za-zÄÖÜäöüß0-9])/g;

const fullYear = (y: string) => (y.length === 4 ? y : (y > "50" ? "19" : "20") + y);
const validYear = (y: string) => y.length === 4 && y >= "1958" && y <= "2100";

const PLANNED: Record<string, [string, string]> = {
  Begut: ["Ministerial drafts (Begutachtungsentwürfe), open for comments", "BeginnBegutachtungsfrist"],
  RegV: ["Government bills (Regierungsvorlagen), before parliament", "Beschlussdatum"],
};

async function ris(app: string, page: number): Promise<{ hits: number; refs: any[] }> {
  // RIS asks for at most one request every two seconds.
  await new Promise((r) => setTimeout(r, 2100));
  const q = new URLSearchParams({ Applikation: app, ImRisSeit: "SechsMonaten", DokumenteProSeite: "OneHundred", Seitennummer: String(page) });
  const res = await fetch(`https://data.bka.gv.at/ris/api/v2.6/Bundesrecht?${q}`, { headers: { "User-Agent": "recht" } });
  if (!res.ok) throw new Error(`RIS answered ${res.status}`);
  const d = (await res.json()).OgdSearchResult;
  if (d.Error) throw new Error(JSON.stringify(d.Error));
  const refs = d.OgdDocumentResults.OgdDocumentReference ?? [];
  return { hits: Number(d.OgdDocumentResults.Hits["#text"]), refs: Array.isArray(refs) ? refs : [refs] };
}

export const at: Country = {
  code: "at",
  name: "Austria",
  language: "de",
  languageStatus: "official",
  attribution: "Source: RIS (Bundeskanzleramt), CC BY 4.0, via lexifina/global-law. Not authentic; only the official gazette is binding.",
  lawSources: { bund: "austria-law", burgenland: "austria-burgenland-law" },
  caselawSources: ["austria-oberster-gerichtshof-caselaw", "austria-verfassungsgerichtshof-caselaw", "austria-verwaltungsgerichtshof-caselaw"],
  caselawLevel: "bund",
  courts: { ogh: "OGH", "verfassungsgerichtshof-vfgh": "VfGH", "verwaltungsgerichtshof-vwgh": "VwGH" },
  levels: {
    bund: "Federal law (Bund)", burgenland: "Burgenland", kaernten: "Kärnten", niederoesterreich: "Niederösterreich",
    oberoesterreich: "Oberösterreich", salzburg: "Salzburg", steiermark: "Steiermark", tirol: "Tirol",
    vorarlberg: "Vorarlberg", wien: "Wien",
  },
  types: {
    bundesverfassungsgesetze: { label: "Federal constitutional act", register: "acts" },
    bundesgesetze: { label: "Federal act", register: "acts" },
    verordnungen: { label: "Ordinance", register: "ordinances" },
    kundmachungen: { label: "Notice", register: "ordinances" },
    sonstige: { label: "Other", register: "ordinances" },
    landesrecht: { label: "State law" },
  },
  registers: { acts: "All federal acts A to Z", ordinances: "All federal ordinances and notices A to Z" },
  rank: { bundesverfassungsgesetze: 0, bundesgesetze: 1, verordnungen: 2 },
  topics: {
    "Renting and housing": [["mrg", "tenancy: rent limits § 16, deposit § 16b, forbidden agreements § 27, end and fixed terms § 29, protection against termination § 30"], ["abgb", "§§ 1090 ff lease where the MRG does not apply"], ["weg-2002", "condominiums"], ["wgg", "non-profit housing"], ["heizkg", "heating costs"]],
    "Buying, warranty, consumer protection": [["abgb", "§§ 922 ff warranty, §§ 871 ff mistake"], ["kschg", "consumer protection: withdrawal § 3, unfair terms § 6"], ["vgg", "warranty for goods and digital services"], ["fagg", "distance and doorstep contracts, 14 days withdrawal"], ["produkthaftungsgesetz", "damage caused by defective products"]],
    "Employment": [["angg", "white-collar employees: notice, dismissal, sick pay"], ["azg", "working time and overtime"], ["arg", "rest periods"], ["urlg", "annual leave § 2, pay in lieu when the employment ends § 10"], ["arbvg", "works council, challenging a dismissal §§ 105 ff"], ["avrag", "written terms, transfer of business, non-compete"], ["dhg", "liability of employees"], ["efzg", "continued pay"], ["mschg", "maternity protection and parental leave"], ["glbg", "discrimination"]],
    "Family and inheritance": [["abgb", "§§ 137 ff children, §§ 531 ff succession, §§ 89 ff marriage"], ["eheg", "divorce for fault § 49, after separation § 55, division of assets § 81, spousal maintenance"], ["epg", "registered partnership"], ["aussstrg", "custody, maintenance and probate proceedings"]],
    "Damages and insurance": [["abgb", "§§ 1293 ff damages, § 1489 limitation"], ["ekhg", "road accidents"], ["versvg", "insurance contracts"], ["ahg", "state liability"]],
    "Road traffic": [["stvo-1960", "traffic rules, fines § 99"], ["kfg-1967", "vehicles"], ["fsg", "driving licence, its withdrawal § 24 and § 26"]],
    "Criminal law": [["stgb", "offences"], ["stpo", "criminal procedure"], ["smg", "narcotics"], ["jgg", "juveniles"]],
    "Tax": [["estg-1988", "income and wage tax"], ["ustg-1994", "VAT"], ["kstg-1988", "corporate tax"], ["bao", "procedure, appeals, limitation"], ["grestg-1987", "real estate transfer tax"]],
    "Business and self-employment": [["ugb", "commercial law and accounting"], ["gewo-1994", "trade licences and business premises"], ["gmbhg", "limited liability company"], ["aktg", "stock corporation"], ["gsvg", "social insurance of the self-employed"], ["uwg", "unfair competition"], ["io", "insolvency"]],
    "Social insurance and pensions": [["asvg", "health, accident and pension insurance"], ["apg", "pension account"], ["alvg", "unemployment benefit"], ["bpgg", "care allowance"], ["kbgg", "childcare allowance"], ["flag", "family allowance"]],
    "Internet, data, copyright": [["dsg", "data protection, read together with the GDPR"], ["ecg", "imprint and online services"], ["tkg-2021", "telecoms, cookies, cold calls"], ["urhg", "copyright and image rights"], ["medieng", "media"]],
    "Authorities and administrative procedure": [["avg", "administrative procedure: access to files § 17, duty to decide within six months § 73"], ["vstg", "administrative penalties"], ["vwgvg", "appeal to the administrative court"], ["zustg", "service of documents"], ["vwgg", "appeal to the VwGH"], ["vfgg", "complaint to the VfGH"]],
    "Courts and enforcement": [["zpo", "civil procedure, costs § 41, time limit for appeal § 464"], ["jn", "which court has jurisdiction"], ["eo", "enforcement, interim injunctions"], ["ggg", "court fees"], ["ratg", "lawyers' fees"]],
    "Residence and asylum": [["nag", "residence permits"], ["asylg-2005", "asylum"], ["fpg", "entry and removal"], ["auslbeg", "work permits"], ["stbg", "citizenship: by descent § 7, legitimation § 7a, naturalisation § 10 and § 11a, loss on acquiring a foreign nationality § 27, keeping it § 28, wrongly treated as a citizen § 57, descendants of persecuted persons § 58c"]],
    "Constitution and fundamental rights": [["b-vg", "federal constitution"], ["stgg", "fundamental rights of 1867"]],
  },
  aliases: {
    produkthaftungsgesetz: "PHG", "schulpflichtgesetz-1985": "SchPflG", "passgesetz-1992": "PassG",
    "erbschafts-und-schenkungssteuergesetz-1955": "ErbStG", hausbesorgergesetz: "HbG",
    "eisenbahn-befoerderungs-und-fahrgastrechtegesetz": "EisbBFG",
  },
  euNames: {
    AEUV: "12016E", EUV: "12016M", GRC: "12016P", "EU-GRC": "12016P", "EU-Grundrechtecharta": "12016P",
    DSGVO: "32016R0679", "Datenschutz-Grundverordnung": "32016R0679", "EuGVVO 2012": "32012R1215",
    EuErbVO: "32012R0650", EuKoPfVO: "32014R0655", UZK: "32013R0952",
  },
  // "§ 16 Abs 8 MRG", "§§ 16, 30 MRG", "Art 7 B-VG"
  citation: new RegExp(`(§§?|Art\\.?)\\s*(\\d+[a-z]?)((?:\\s*(?:,|und|u|bis|iVm)\\s*(?:§\\s*)?\\d+[a-z]?${B})*)${DETAIL}{0,6}\\s+(?:des\\s+|der\\s+)?${NAME}`, "g"),
  // "MRG §16"
  normList: /^(.+?)\s+(§|Art)\s*(\d+[a-z]?)/,
  reasoning: /^(?:Rechtliche Beurteilung|Entscheidungsgründe|Begründung|Erwägungen)/m,
  // The source repeats each paragraph in a spelled-out form without a separator, so a sentence can end without a space.
  sentenceEnd: /(?<=[a-zäöüß)\]]{2})[.;][“”"]?\s*(?=[A-ZÄÖÜ„[]|$)/gm,
  noText: "*No text in this corpus, open it in RIS.*",

  euCitations(text) {
    const out = new Set<string>();
    for (const [, a, b] of text.matchAll(EU_REGULATION)) {
      // Until 2014 "Nr. 44/2001", since 2015 "2016/679".
      const [year, number] = a.length === 4 && a >= "2015" ? [a, b] : [fullYear(b), a];
      if (validYear(year) && number.length <= 4) out.add(`3${year}R${number.padStart(4, "0")}`);
    }
    for (const [, a, b] of text.matchAll(EU_DIRECTIVE)) {
      if (a.length !== 3 && validYear(fullYear(a))) out.add(`3${fullYear(a)}L${b.padStart(4, "0")}`);
    }
    return out;
  },

  actUrl: (level, sourceId) => `${RIS}GeltendeFassung.wxe?Abfrage=${RIS_CODE[level]}&Gesetzesnummer=${sourceId}`,
  actUrlOn: (level, sourceId, day) => `${RIS}GeltendeFassung.wxe?Abfrage=${RIS_CODE[level]}&Gesetzesnummer=${sourceId}&FassungVom=${day}`,
  documentUrl: (level, id) => `${RIS}Dokument.wxe?Abfrage=${level === "bund" ? "Bundesnormen" : "Landesnormen"}&Dokumentnummer=${id}`,
  levelUrl: (level) => `${RIS}${level === "bund" ? "Bundesrecht" : RIS_CODE[level]}/`,
  caselawUrl(short, label) {
    const kind = label.includes("§") ? "§" : "Art";
    const m = label.match(new RegExp(`${kind}\\.?\\s*(\\w+)`));
    return m ? `${RIS}Ergebnis.wxe?Abfrage=Justiz&SucheNachRechtssatz=True&SucheNachText=True&Norm=${encodeURIComponent(`${short} ${kind}${m[1]}`)}` : undefined;
  },

  plannedLive: { "Ministerial drafts": `${RIS}Begut/`, "Government bills": `${RIS}RegV/` },
  /** Federal legislation planned in the last six months; at most four requests. */
  async planned() {
    const out: Record<string, PlannedItem[]> = {};
    for (const [app, [group, field]] of Object.entries(PLANNED)) {
      const first = await ris(app, 1);
      const refs = first.hits > 100 ? [...first.refs, ...(await ris(app, 2)).refs] : first.refs;
      out[group] = refs
        .map((x) => {
          const m = x.Data.Metadaten;
          const b = m.Bundesrecht;
          let title = String(b.Kurztitel || b.Titel || "").split(/\s+/).join(" ").slice(0, 200);
          if (b[app].EndeBegutachtungsfrist) title += ` (comments until ${b[app].EndeBegutachtungsfrist})`;
          return { date: b[app][field] || m.Allgemein.Geaendert || "", title, url: m.Allgemein.DokumentUrl };
        })
        .sort((x, y) => (x.date < y.date ? 1 : -1));
    }
    return out;
  },
};
