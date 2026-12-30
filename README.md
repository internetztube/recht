# recht

**The law in force as plain text: versioned in git, linked to case law, laid out for AI assistants.**

recht (German for *law*, and for *being right*) is an open law book. Every act is a Markdown file, every amendment is a dated git commit, every provision carries the court decisions that cite it, and a generated index lets an AI assistant walk from a plain question to the exact provision and the leading decisions with a handful of small fetches. No server, no API key, no MCP setup: static files only.

> Not an official publication and not legal advice. Only the official gazettes are binding. See [Limits](#limits).

## Use it with an AI assistant

Paste this link into a chat with web access (for example the Claude app on a phone) and ask your question:

```
https://raw.githubusercontent.com/internetztube/recht/main/start.md
```

Example: *"Answer only from https://raw.githubusercontent.com/internetztube/recht/main/at/ai/de/start.md and the files it links. If something is missing there, tell me before you look elsewhere. My landlord in Vienna raised the rent by 12 %. Is that allowed?"*

Say "answer only from", not "read": an assistant treats a link it is merely asked to read as background and may search the web instead.

The start file tells the assistant how to navigate: topic → act → provision → decisions → official source. Every file is small (about 7,000 tokens at most), every link is a full URL, and nothing needs JavaScript. An [`llms.txt`](https://raw.githubusercontent.com/internetztube/recht/main/llms.txt) is provided as well.

## Coverage

| Jurisdiction | Path | Law | Case law | Planned law |
|---|---|---|---|---|
| Austria, federal | `at/law/de/bund` | All 7,138 acts and ordinances in force | Supreme Court (OGH), Constitutional Court (VfGH), Supreme Administrative Court (VwGH): 312,000 decisions in full text, 1.7 million links to provisions | Ministerial drafts and government bills of the last six months |
| Austria, Burgenland | `at/law/de/burgenland` | All 1,428 state acts and ordinances | as above | – |
| Austria, other eight states | `at/law/de/<state>` | Being crawled from the official source, state by state; an act appears once all its provisions are stored | as above | – |
| Austria, municipalities | – | Not included | – | – |
| European Union | `eu/ai/de` | The treaties (TEU, TFEU) and the Charter of Fundamental Rights; the in-force regulations and directives most cited by the covered courts (currently 113), consolidated German text | Court of Justice and General Court: judgments in German, being fetched newest first (26,194 in total), listed under the treaty article or act they interpret; national decisions citing each article | – |

Not covered: legal maxims (*Rechtssätze*), lower and administrative courts of first instance, orders and Advocate General opinions of the EU courts, collective agreements.

Folders follow one rule: `<ISO country code>/<law|caselaw|ai|raw>/<language code>/…`, with `eu` for Union law. Adding a country means adding one module; see [CONTRIBUTING.md](CONTRIBUTING.md).

### Languages

Texts stay in their original language; everything written by this project (navigation, guides, code) is in English. Each file states its `language` and a `language_status`: `official` for a version with legal force, `translation` for one without. Austria is German-only. All 24 language versions of EU legislation are equally authentic; recht currently carries German. A judgment of the EU courts is authentic only in the language of the case: each file names that language and is marked `official` or `translation` accordingly.

## How it works

```
at/                  one folder per country (ISO code); eu/ for the European Union
  law/de/…          the law book: one file per act, one dated commit per amendment
  caselaw/de/…      the decisions in full text, one file each
  ai/de/…           generated files for assistants: indexes, acts in parts, decisions per provision
  raw/              what the official source returned, unchanged
src/                 the pipeline (TypeScript, runs on Node 24 without a build step or runtime dependencies)
```

A GitHub Actions workflow runs every Sunday:

1. **sync** – import the current version of every provision into `law/`; provisions that change soon are flagged with the date.
2. **caselaw** – scan all decisions for citations and attach the most recent and the most cited ones to each provision, with a one-sentence excerpt.
3. **planned** – list drafts and bills in the pipeline.
4. **eu** – fetch the consolidated text of the most cited EU acts.
5. **build** – write the files for assistants to `<country>/ai/`.

## History

Every amendment is one commit. Its date is the day the amendment entered into force, its subject names the gazette that made it, and its diff is exactly what changed in the text. The history reaches back as far as the official source records versions: the Austrian Civil Code starts in 1812, state law of Burgenland in 1919.

| Question | Command |
|---|---|
| Every change to the Tenancy Act | `git log -p at/law/de/bund/m/mrg.md` |
| Which amendment wrote each line | `git blame at/law/de/bund/m/mrg.md` |
| The act as it stood on 1 January 2018 | `git show $(git rev-list -1 --before=2018-01-02 main):at/law/de/bund/m/mrg.md` |
| Everything that entered into force in 2025 | `git log --since=2025-01-01 --until=2025-12-31 --stat` |

Git cannot store dates before 1970. Older commits carry the first second of 1970 and state the real day in the subject and in the `In-force` trailer; they are in the right order.

Run it locally:

```sh
npm ci
npm test
node src/cli.ts update --base https://raw.githubusercontent.com/internetztube/recht/main/
```

The file format is specified in [FORMAT.md](FORMAT.md).

## Build on it

recht is meant to be a source for other projects, so that nobody has to crawl the official systems again. Take the layer you need:

| Folder | Content | Use it for |
|---|---|---|
| `<country>/raw/` | Responses of the official source, unchanged | Your own parser or format |
| `<country>/law/` | One Markdown file per act, one dated commit per amendment | Diffs, point-in-time queries, search indexes, MCP servers |
| `<country>/caselaw/` | One Markdown file per decision, full text | Search, citation analysis, training and evaluation data |
| `<country>/ai/` | Small linked Markdown files with decisions under each provision | Retrieval by AI assistants without any server |

All three are plain files with a documented format ([FORMAT.md](FORMAT.md)) and are updated by GitHub Actions.

## Raw data

The folder `at/raw/` holds what the official source returned, unchanged: for every version of every provision the record of the search interface and the document itself. Everything else can be rebuilt from it, so a change to the conversion never causes a new download; the crawler only fetches what it does not have yet.

The crawler (`src/ris.ts`, workflow `crawl.yml`) keeps the rules of the Austrian legal information system for automated access: one request every two seconds, never in parallel, bulk queries only between 20:00 and 05:00 Vienna time, on weekends and on public holidays, and only after the operator has been told. Federal and state law together are about 730,000 documents, which takes several weeks at that pace.

## The law on a past date

For events in the past the law of that time applies. Every act has a list of its earlier versions (`<act>.versions.md` next to the act in `ai/`): one entry per amendment, linking to the whole act as it stood from that day. The same is available with git, see [History](#history).

## Traceability

Nothing here stands without its source. Every act names its address at the official source, every provision its document there, every decision its record, every EU text the CELEX number of the exact document used, and every raw record the address and day it was fetched ([FORMAT.md](FORMAT.md#traceability)). Before anything is published, `node src/cli.ts check` verifies that every link between the files resolves and that every act carries its source.

## Limits

- Updated weekly, and the upstream corpora have their own delay. Each file states the date of its data; the assistant is instructed to check the linked official source before relying on a provision.
- Citations are matched by pattern. A decision listed under a provision cites it; whether it supports a given argument is for the reader to judge. Decisions older than the current wording are marked.
- An AI assistant can misread the law even with the right text in front of it. For anything that matters, ask a lawyer.

## Sources and licences

- Austrian law and decisions: [Rechtsinformationssystem des Bundes (RIS)](https://www.ris.bka.gv.at/), licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), obtained through the [lexifina](https://github.com/lexifina) corpora and the RIS open data interface. This project is not an offering of the Republic of Austria.
- EU law: [EUR-Lex](https://eur-lex.europa.eu/) / Publications Office of the European Union, © European Union, reuse authorised with attribution. Consolidated texts are documentation tools without legal effect.
- Code: [MIT](LICENSE). Law texts are official works and not covered by the code licence.

Related work: [Akoma Ntoso / LegalDocML](http://www.akomantoso.org/), [ELI](https://eur-lex.europa.eu/eli-register/about.html) and [ECLI](https://e-justice.europa.eu/topics/legislation-and-case-law/european-case-law-identifier-ecli_en) are the formal standards for legal documents and identifiers. recht keeps their identifiers (RIS document numbers, CELEX, ECLI) and trades the XML for text an assistant can read cheaply.
