# Contributing

## Ground rules

- Everything this project writes is in English: code, comments, paths, navigation, documentation, commit messages.
- Everything that comes from a source stays in its original language: law texts, titles, decisions, names of drafts.
- No runtime dependencies. The pipeline runs on Node 24 directly from the TypeScript sources; keep the syntax erasable (no enums, no parameter properties).
- Respect the terms of every source: rate limits, attribution, time windows for bulk access.

```sh
npm ci
npm run typecheck
npm test
node src/cli.ts check --base https://raw.githubusercontent.com/internetztube/recht/main/
```

## Adding a country

1. Create `src/countries/<code>.ts`, where `<code>` is the ISO 3166-1 alpha-2 code in lower case (`es`, `be`, `de`), and export an object that satisfies the `Country` interface in `src/countries/index.ts`. `at.ts` is the reference implementation.
2. Register it in the `countries` list in `src/countries/index.ts`.
3. Add tests for its citation patterns to `test/`.
4. Add a row to the coverage table in `README.md`.

A country module declares where its law and decisions come from, its levels (federal, states, regions), how its courts cite provisions, links to the official source, and a list of topics that maps everyday situations to acts.

## Languages and legal force

Before setting `language` and `languageStatus`, check at the official source which language versions have legal force, and cite that source in a comment. Do not rely on memory or on secondary sites.

- One folder per language: `<code>/law/<language>/…`, with ISO 639-1 codes.
- `official` means the version has legal force. `translation` means it is provided for information only.
- A jurisdiction can have several official versions (the EU has 24). Each goes in its own folder and is marked `official`.
- If only a translation is available for a language, mark it `translation` and link the binding version.

## Commits

Changes to `<country>/law/` are made by the weekly workflow only, so that the history of that folder is the history of the law. Do not edit those files by hand.
