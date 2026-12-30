/**
 * Usage: node src/cli.ts <step> [--base URL] [--offline]
 *
 * Steps: sync, caselaw, planned, eu, build, or update for all of them in this order.
 *
 * Raw data from the official Austrian source, within its rules for automated access:
 * node src/cli.ts crawl [--into at/raw] [--minutes 300] [--limit N]
 *
 * Full text of the decisions, committed to the given repository under <country>/caselaw/ (only what is new or changed):
 * node src/cli.ts decisions --into <git repository> [--branch main]
 *
 * Law book from the stored raw data, for the levels that have no other source (or the ones named):
 * node src/cli.ts import [--levels wien,tirol]
 *
 * Judgments of the EU courts in German (fetches what is not stored yet, newest first):
 * node src/cli.ts cjeu [--minutes 300] [--limit N] [--offline]
 *
 * Once after a change to the naming rule (src/sync.ts, naming): node src/cli.ts sync --offline --rename
 *
 * Before publishing: links, acts, file and folder sizes (fails on any problem):
 * node src/cli.ts check --base URL
 *
 * Once, to create the dated history the weekly update continues:
 * node src/cli.ts history --into <git repository> [--branch main]
 */
import { join } from "node:path";
import { parseArgs } from "node:util";
import { build } from "./build.ts";
import { caselaw } from "./caselaw.ts";
import { countries } from "./countries/index.ts";
import { eu } from "./eu.ts";
import { history } from "./history.ts";
import { crawl } from "./ris.ts";
import { check } from "./check.ts";
import { cjeu } from "./cjeu.ts";
import { importRaw } from "./risimport.ts";
import { decisions } from "./decisions.ts";
import { CACHE, saveJson } from "./store.ts";
import { sync } from "./sync.ts";

const STEPS = ["sync", "caselaw", "planned", "eu", "build", "update"];

/** Network sources outside our control: a failure must not stop the update. */
async function optional(name: string, step: () => Promise<void>): Promise<void> {
  try {
    await step();
  } catch (e) {
    console.log(`::warning::${name} failed and is missing from this build: ${e}`);
  }
}

const { values, positionals } = parseArgs({ allowPositionals: true, options: { base: { type: "string" }, offline: { type: "boolean" }, rename: { type: "boolean" }, into: { type: "string" }, branch: { type: "string" }, minutes: { type: "string" }, limit: { type: "string" }, levels: { type: "string" } } });
const step = positionals[0];
if (step === "decisions" && values.into) {
  await decisions(countries, values.into, values.branch ?? "main");
  process.exit(0);
}
if (step === "import") {
  for (const country of countries) importRaw(country, values.levels?.split(","));
  process.exit(0);
}
if (step === "cjeu") {
  await cjeu(Number(values.minutes ?? 300), Number(values.limit ?? Infinity), values.offline);
  process.exit(0);
}
if (step === "check" && values.base) {
  check(values.base);
  process.exit(0);
}
if (step === "crawl") {
  await crawl(values.into ?? "at/raw", Number(values.minutes ?? 300), Number(values.limit ?? Infinity));
  process.exit(0);
}
if (step === "history" && values.into) {
  await history(countries, values.into, values.branch ?? "main");
  process.exit(0);
}
if (!STEPS.includes(step) || ((step === "build" || step === "update") && !values.base)) {
  console.error(`Usage: node src/cli.ts <${STEPS.join("|")}> [--base URL] [--offline]\n--base is the address the generated files are served from; build and update need it.`);
  process.exit(2);
}
const all = step === "update";
for (const country of countries) {
  if (all || step === "sync") sync(country, !values.offline, values.rename);
  if (all || step === "planned") {
    const run = async () => saveJson(join(CACHE, country.code, "planned.json"), await country.planned());
    await (all ? optional(`${country.code} planned legislation`, run) : run());
  }
  if (all || step === "caselaw") caselaw(country);
}
if (all) await optional("EU law", eu);
else if (step === "eu") await eu();
if (all || step === "build") build(values.base!);
