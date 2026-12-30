# File format

recht publishes two sets of files. Both are UTF-8 Markdown with Unix line endings.

| Set | Where | Purpose | Stability |
|---|---|---|---|
| Law book | `<country>/law/` | One file per act, written so that an amendment shows up as a small diff | Stable |
| Decisions | `<country>/caselaw/` | One file per decision, full text | Stable |
| Assistant files | `<country>/ai/` | Indexes and acts cut into small parts, with decisions under each provision | Regenerated weekly; follow the links, do not construct paths |

## Paths

```
<country>/law/<language>/<level>/<first letter>/<act>.md
<country>/law/status.json
```

- `<country>`: ISO 3166-1 alpha-2 in lower case (`at`, `es`, `be`); `eu` for the European Union.
- `<language>`: ISO 639-1 (`de`, `fr`, `nl`).
- `<level>`: the legislator, named as in the jurisdiction (`bund`, `burgenland`).
- `<first letter>`: first letter of the slug, `0-9` for digits; keeps folders small enough to browse.
- `<act>`: a slug taken from the source; it does not change when the act is amended.

`status.json` records the day of the last check and the date of each source: `{"checked": "2026-12-30", "law": {"bund": "2026-12-15"}, "caselaw": {…}}`.

## An act in the law book

```markdown
---
title: "Produkthaftungsgesetz"
short: "Produkthaftungsgesetz"
type: "bundesgesetze"
first_published: "BGBl. Nr. 99/1988"
source_id: "10002864"
source_url: "https://www.ris.bka.gv.at/GeltendeFassung.wxe?Abfrage=Bundesnormen&Gesetzesnummer=10002864"
provision_url: "https://www.ris.bka.gv.at/Dokument.wxe?Abfrage=Bundesnormen&Dokumentnummer={id}"
country: "at"
level: "bund"
language: "de"
language_status: "official"
---

# Produkthaftungsgesetz

## § 1
<!-- {"label":"§ 1","id":"NOR12036589","since":"1994-01-01","amended_by":"BGBl. Nr. 95/1993"} -->

**Haftung**
§ 1. (1) Wird durch den Fehler eines Produkts …
```

### Front matter

One `key: value` per line; every value is a JSON value, so the block parses as YAML and line by line as JSON.

| Key | Meaning |
|---|---|
| `title` | Full title in the original language |
| `short` | Official short title or abbreviation; equals `title` if there is none |
| `type` | Kind of act as named by the source |
| `first_published` | Citation of the original promulgation |
| `source_id` | Identifier of the act at the official source (Austria: RIS *Gesetzesnummer*; EU: CELEX) |
| `source_url` | The act as in force today at the official source |
| `provision_url` | Address of a single provision at the official source; replace `{id}` with the provision's `id` |
| `country`, `level`, `language` | As in the path |
| `language_status` | `official`: this language version has legal force. `translation`: it has none |

### Provisions

Each provision is a level-two heading with its label exactly as cited (`§ 16`, `Art. 6`, `Anl. 1`), followed by one HTML comment holding a JSON object, a blank line and the text. Provisions appear in the order of the act.

| Key | Meaning |
|---|---|
| `label` | Same as the heading |
| `id` | Identifier of this version of the provision at the official source (Austria: RIS document number `NOR…`) |
| `since` | First day this version is in force (ISO 8601) |
| `until` | Last day in force, if already fixed |
| `next_from` | First day of an enacted future version, or `"open"` if the date is not fixed yet |
| `next_id` | Identifier of that future version |
| `stale` | `true` if the source reports a newer version whose text has not arrived yet |
| `amended_by` | Citation of the amendment that produced this version |

A provision without text at the source (published as an image or PDF only) is kept with a placeholder so that the act remains listed.

## A decision

`<country>/caselaw/<language>/<court>/<year>/<month>/<id>.md` (date of the decision), with the identifier of the official source as file name.

```markdown
---
id: "JJT_19731206_OGH0002_0060OB00244_7300000_000"
ecli: "ECLI:AT:OGH0002:1973:0060OB00244.73.1206.000"
court: "OGH"
docket: "6Ob244/73"
decided: "1973-12-06"
summary: "…"
norms: ["ABGB §163 Abs1", "ZPO §503 Z2"]
keywords: "…"
source_url: "https://…"
country: "at"
language: "de"
language_status: "official"
---

# OGH 6Ob244/73
…
```

The text is the one of the official source. `norms` lists the provisions the court itself names as applied. `summary` is the court's own headnote where the source has one.

## Commits in the law book

One commit per amendment and day of entry into force.

```
2002-01-01: Kapitalberichtigungsgesetz, PHG (BGBl. I Nr. 98/2001)

In-force: 2002-01-01
Gazette: BGBl. I Nr. 98/2001
```

- Author and committer date: noon UTC on the day of entry into force. For days before 1970, which git cannot store, the first second of 1970; the `In-force` trailer always holds the real day.
- Author and committer: `github-actions[bot]`; the amending gazette is in the subject and in the `Gazette` trailer.
- Commits of the weekly update are titled `Law as of <date>` and carry the date of the run.

## Assistant files

Entry points: `start.md` (all jurisdictions), `<country>/ai/<language>/start.md` (one jurisdiction), `llms.txt`.

- No file exceeds roughly 24,000 characters; longer acts have an overview that links parts named after the provisions they hold (`p006_p008.md` for § 6 to § 8, `art001_art010.md`), each with the headings of its provisions as keywords. Lists of acts are split by letter (`acts/s-u.md`).
- Where several acts go by the same name, the principal act has the plain file name (`stbg.md`); the others are named by their title, or by name and number if the title is not theirs alone. Each of them starts with a NOTE that links the others. An act keeps its file name once it has one.
- `<act>.versions.md` lists every amendment of the act with a link to the whole act as it stood from that day (the file of that commit), a link to the diff of that amendment, and the address of the official text on any day.
- `index.tsv` holds one line per act (short name, title, type, level, address) for searching with a shell.
- Topics in the start file link straight to the part that holds a provision they name. The build fails if such a provision does not exist or a topic points to an act that is not the principal one of its name.
- Every link is an absolute URL, so a client that may only open links it has seen can still navigate.
- Dates are ISO 8601. Lines starting with `NOTE:` flag a version that is stale, expiring or about to be replaced.
- Under a provision, `Decisions (n of m)` lists up to eight decisions that cite it (the most recent and the most cited) as `[court docket](official URL) date: one-sentence excerpt`. `[before current version]` marks a decision older than the current wording.
- The last line of each file names the source and its licence.

## Traceability

Every text can be followed back to the official document it was taken from:

- an act by `source_url`, each provision by `provision_url` and its `id`;
- a decision by `source_url` in its front matter;
- an EU act by the CELEX number of the exact (consolidated) document, linked in the last line of each file;
- a raw record by its `url` and the day it was `fetched`;
- in the files for assistants, every provision ends with a link to its source, every decision listed links to the full text here, which in turn names its source.

A file without such a link is a defect; `node src/cli.ts check` fails on acts without one.

## Identifiers

recht does not mint identifiers. It carries those of the official sources: RIS document numbers, CELEX numbers for EU acts, docket numbers and, where the source provides them, ECLI for decisions.
