/**
 * One module per country, named by its ISO 3166-1 alpha-2 code (the country's top-level domain).
 *
 * A country module holds everything specific to that jurisdiction: where its law and case law come
 * from, how its courts cite provisions, and the links to the official sources. See at.ts for the
 * reference implementation and CONTRIBUTING.md for how to add a country.
 */
import { at } from "./at.ts";

export interface PlannedItem {
  date: string;
  title: string;
  url: string;
}

export interface Country {
  code: string;
  name: string;
  /** Language of the texts (ISO 639-1). */
  language: string;
  /** Whether that language is an official language of the law or a translation without legal force. */
  languageStatus: "official" | "translation";
  attribution: string;
  /** level -> source repository of lexifina/global-law. */
  lawSources: Record<string, string>;
  caselawSources: string[];
  /** Decisions are linked to the acts of this level. */
  caselawLevel: string;
  /** Folder of a court in the case law sources -> short name of the court. */
  courts: Record<string, string>;
  /** Every level of the jurisdiction, including those without a source yet. */
  levels: Record<string, string>;
  /** Type of act as the source names it -> label and the register it is listed in. */
  types: Record<string, { label: string; register?: string }>;
  registers: Record<string, string>;
  /** Type of act -> rank; if acts share a short name, the lowest rank wins. */
  rank: Record<string, number>;
  /** Entry by life situation: topic -> [act, what to find there]. */
  topics: Record<string, [string, string][]>;
  /** Common short names that the source does not record: act -> short name. */
  aliases: Record<string, string>;
  /** EU acts that courts cite by name instead of number: name -> CELEX. */
  euNames: Record<string, string>;
  /** A citation in running text; groups: kind, number, further numbers, name of the act. */
  citation: RegExp;
  /** An entry of a decision's list of norms; groups: name of the act, kind, number. */
  normList: RegExp;
  /** Heading that starts the court's own reasoning. */
  reasoning: RegExp;
  sentenceEnd: RegExp;
  /** Shown where an act has no text in the source. */
  noText: string;
  /** CELEX numbers of the EU regulations and directives a text cites. */
  euCitations(text: string): Set<string>;
  /** The act as in force today, from the official source. */
  actUrl(level: string, sourceId: string): string;
  /** The act as it stood on a day at the official source; the day is written as YYYY-MM-DD in the address. */
  actUrlOn(level: string, sourceId: string, day: string): string;
  documentUrl(level: string, id: string): string;
  levelUrl(level: string): string;
  /** Live search for decisions on a provision. */
  caselawUrl(short: string, label: string): string | undefined;
  plannedLive: Record<string, string>;
  /** Planned legislation by group, newest first. */
  planned(): Promise<Record<string, PlannedItem[]>>;
}

export const countries: Country[] = [at];
